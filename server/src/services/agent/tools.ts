import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { config } from '@/config'
import { logger } from '@/utils/logger'
import { retrieveDocs } from '@/services/rag/query'
import { saveReport } from '@/services/agent/reports'
import { evaluateExpression, formatNumber, MathEvalError } from '@/services/agent/mathEval'

/**
 * Agent 的 6 个工具（课程 3.3）。
 *
 * 约定（课程 3.9 / 3.11）：
 * - 每个工具自己 try/catch，失败时返回可读文本，绝不向图里抛异常，
 *   否则 ToolNode 会把整个 Agent 打断；
 * - description 要写清「做什么」和「什么时候用」，模型靠它选工具；
 * - 参数用 Zod 定义，模型生成入参时受它约束。
 */

/** 工具名 → 中文标签（前端步骤卡片上展示） */
export const TOOL_LABELS: Record<string, string> = {
    web_search: '联网搜索',
    read_doc: '检索知识库',
    calculate: '数学计算',
    get_date: '日期查询',
    write_report: '生成报告',
    send_notify: '发送通知',
}

/**
 * 取工具的中文标签。
 * @param name 工具名
 * @returns 中文标签；未登记的工具名原样返回
 */
export function getToolLabel(name: string): string {
    return TOOL_LABELS[name] ?? name
}

/** 错误对象转可读文本 */
function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.message
    }
    return String(error)
}

/* ------------------------------------------------------------------ */
/* web_search：Tavily                                                  */
/* ------------------------------------------------------------------ */

/** Tavily 返回的单条结果 */
interface TavilyResultItem {
    title?: string
    url?: string
    content?: string
}

/** Tavily /search 响应 */
interface TavilyResponse {
    answer?: string
    results?: TavilyResultItem[]
}

/** 单条结果正文截断长度：整段塞给模型会白烧 token */
const SEARCH_SNIPPET_LIMIT = 400

/** 拼接后的总长度上限 */
const SEARCH_OUTPUT_LIMIT = 3000

/** 联网搜索超时 */
const SEARCH_TIMEOUT_MS = 20_000

/**
 * 调用 Tavily 搜索。
 * @param query 搜索词
 * @returns 拼好的可读文本
 */
async function runTavilySearch(query: string): Promise<string> {
    if (!config.search.apiKey) {
        return '联网搜索不可用：服务端没有配置 TAVILY_API_KEY。请先在 server/.env 里补充后重启服务。'
    }

    const response = await fetch(`${config.search.baseURL}/search`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.search.apiKey}`,
        },
        body: JSON.stringify({
            query,
            max_results: config.search.maxResults,
            search_depth: 'basic',
            // 要一段现成的摘要：小模型自己归纳多段结果容易跑偏
            include_answer: true,
        }),
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    })

    if (!response.ok) {
        throw new Error(`搜索接口返回 HTTP ${response.status}`)
    }

    const data = (await response.json()) as TavilyResponse
    const results = Array.isArray(data.results) ? data.results : []

    if (results.length === 0) {
        return `没有搜到与「${query}」相关的结果。`
    }

    const blocks: string[] = []
    if (data.answer) {
        blocks.push(`摘要：${data.answer}`)
    }

    results.forEach((item, index) => {
        const title = item.title?.trim() || '（无标题）'
        const snippet = (item.content ?? '').replace(/\s+/g, ' ').trim()
        const clipped =
            snippet.length > SEARCH_SNIPPET_LIMIT
                ? `${snippet.slice(0, SEARCH_SNIPPET_LIMIT)}…`
                : snippet
        blocks.push(`[${index + 1}] ${title}\n${item.url ?? ''}\n${clipped}`)
    })

    const text = `联网搜索「${query}」的结果：\n\n${blocks.join('\n\n')}`
    return text.length > SEARCH_OUTPUT_LIMIT ? `${text.slice(0, SEARCH_OUTPUT_LIMIT)}…` : text
}

/** 联网搜索 */
export const webSearchTool = tool(
    async ({ query }): Promise<string> => {
        try {
            return await runTavilySearch(query)
        } catch (error) {
            logger.warn('web_search 失败', { message: describeError(error) })
            return `搜索失败：${describeError(error)}。可以换个关键词重试，或先基于已有信息回答。`
        }
    },
    {
        name: 'web_search',
        description:
            '联网搜索互联网，获取最新的技术资讯、版本号、产品信息和新闻。当问题涉及「最新」「现在」「今年」这类实时信息，或你不确定某个事实时使用。不要用它查公司内部资料。',
        schema: z.object({
            query: z.string().min(1).max(200).describe('搜索关键词，尽量具体，例如「Vue3 最新稳定版本」'),
        }),
    },
)

/* ------------------------------------------------------------------ */
/* get_date：日期查询与推算                                             */
/* ------------------------------------------------------------------ */

/** 日期字符串格式：YYYY-MM-DD */
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** 星期中文名（按 getUTCDay 的 0=周日 顺序） */
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 业务时区：日期以北京时间算，避免服务器在 UTC 时「今天」差一天 */
const BUSINESS_TIME_ZONE = 'Asia/Shanghai'

/**
 * 取指定时区的今天（YYYY-MM-DD）。
 */
function todayInBusinessZone(): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: BUSINESS_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date())
}

/**
 * 在 UTC 时间轴上做日期加减，避开时区与夏令时偏移。
 * @param date 基准日期 YYYY-MM-DD
 * @param offsetDays 偏移天数，可为负
 * @returns 结果日期 YYYY-MM-DD
 */
function addDays(date: string, offsetDays: number): string {
    const match = DATE_PATTERN.exec(date)
    if (!match) {
        throw new Error(`日期格式必须是 YYYY-MM-DD：${date}`)
    }
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const shifted = new Date(Date.UTC(year, month - 1, day) + offsetDays * 86_400_000)
    return shifted.toISOString().slice(0, 10)
}

/**
 * 取日期对应的星期。
 * @param date YYYY-MM-DD
 */
function weekdayOf(date: string): string {
    const match = DATE_PATTERN.exec(date)
    if (!match) {
        return ''
    }
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    return WEEKDAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? ''
}

/** 检索公司知识库（复用第二章的 RAG 检索） */
export const readDocTool = tool(
    async ({ question }): Promise<string> => {
        try {
            const chunks = await retrieveDocs(question, { topK: 4 })
            if (chunks.length === 0) {
                return `知识库里没有检索到与「${question}」相关的内容。如果这是公司制度类问题，可以如实告诉用户知识库中没有相关资料。`
            }

            const blocks = chunks.map(
                (chunk, index) =>
                    `[${index + 1}]《${chunk.title}》（相似度 ${Math.round(chunk.score * 100)}%）\n${chunk.content}`,
            )
            return `从公司知识库检索到 ${chunks.length} 个片段：\n\n${blocks.join('\n\n')}`
        } catch (error) {
            logger.warn('read_doc 失败', { message: describeError(error) })
            return `知识库检索失败：${describeError(error)}。可能是向量库未启动或未配置 Embedding。`
        }
    },
    {
        name: 'read_doc',
        description:
            '检索公司内部知识库（员工手册、制度、报销标准、请假规则等）。当用户问公司规定、政策、流程这类内部资料时使用；不要用它查公开的技术信息。',
        schema: z.object({
            question: z
                .string()
                .min(1)
                .max(200)
                .describe('要检索的问题或关键词，例如「公司差旅报销标准」'),
        }),
    },
)

/** 数学计算 */
export const calculateTool = tool(
    async ({ expression }): Promise<string> => {
        try {
            const value = evaluateExpression(expression)
            return `${expression} = ${formatNumber(value)}`
        } catch (error) {
            if (error instanceof MathEvalError) {
                return `计算失败：${error.message}`
            }
            logger.warn('calculate 失败', { message: describeError(error) })
            return `计算失败：${describeError(error)}`
        }
    },
    {
        name: 'calculate',
        description:
            '做四则运算（支持 + - * / % 和括号）。当任务里出现金额、天数、比例等需要精确计算的数字时使用。只能算数，不能执行代码。',
        schema: z.object({
            expression: z
                .string()
                .min(1)
                .max(200)
                .describe('数学表达式，例如「580 * 3 + 1200 + 150 * 3」'),
        }),
    },
)

/** 日期查询 */
export const getDateTool = tool(
    async ({ offsetDays, from }): Promise<string> => {
        try {
            const today = todayInBusinessZone()
            const base = from ?? today

            if (offsetDays === undefined) {
                return `今天是 ${base}（${weekdayOf(base)}）。`
            }

            const target = addDays(base, offsetDays)
            const direction = offsetDays >= 0 ? '后' : '前'
            const span = `${Math.abs(offsetDays)} 天${direction}`

            if (base === today) {
                return `今天是 ${base}（${weekdayOf(base)}）。${span}是 ${target}（${weekdayOf(target)}）。`
            }
            return `基准日期 ${base}（${weekdayOf(base)}）${span}是 ${target}（${weekdayOf(target)}）；今天是 ${today}（${weekdayOf(today)}）。`
        } catch (error) {
            return `日期计算失败：${describeError(error)}`
        }
    },
    {
        name: 'get_date',
        description:
            '查询今天是几号、星期几，或推算某个日期前后 N 天的日期。当任务涉及「今天」「X 天后」「多少天之后」时使用，不要靠猜日期。',
        schema: z.object({
            offsetDays: z
                .number()
                .int()
                .min(-3650)
                .max(3650)
                .optional()
                .describe('相对基准日期偏移的天数，正数往后、负数往前；不传则只查当天'),
            from: z
                .string()
                .regex(DATE_PATTERN, '日期格式必须是 YYYY-MM-DD')
                .optional()
                .describe('基准日期 YYYY-MM-DD，默认今天'),
        }),
    },
)

/** 生成报告 */
export const writeReportTool = tool(
    async ({ title, content }): Promise<string> => {
        try {
            const meta = await saveReport(title, content)
            const preview = content.replace(/\s+/g, ' ').slice(0, 120)
            return `报告已生成：《${meta.title}》（ID：${meta.id}，共 ${meta.chars} 字）\n预览：${preview}${content.length > 120 ? '…' : ''}`
        } catch (error) {
            logger.warn('write_report 失败', { message: describeError(error) })
            return `生成报告失败：${describeError(error)}`
        }
    },
    {
        name: 'write_report',
        description:
            '把整理好的分析、对比、总结写成一封正式报告并保存。当需要「生成报告」「输出文档」「整理成一份材料」时使用。content 要用 Markdown，写完整的正文而不是提纲。',
        schema: z.object({
            title: z.string().min(1).max(100).describe('报告标题'),
            content: z.string().min(1).max(8000).describe('报告正文，Markdown 格式'),
        }),
    },
)

/** 发送通知 */
export const sendNotifyTool = tool(
    async ({ channel, target, content }): Promise<string> => {
        // 课程演示阶段不接真实通道：明确标注「模拟」，避免误以为已真的发出去
        const receiver = target?.trim() || '默认接收人'
        const clipped = content.length > 80 ? `${content.slice(0, 80)}…` : content
        logger.info('send_notify（模拟）', { channel, receiver, chars: content.length })
        return `通知已发送（模拟）：渠道=${channel}，接收人=${receiver}，正文=${clipped}`
    },
    {
        name: 'send_notify',
        description:
            '给指定对象发送一条通知（课程演示为模拟发送，不会真的发到邮箱或群里）。当用户说「发给我」「通知一下」「发个消息」时使用。',
        schema: z.object({
            channel: z.enum(['邮件', '企业微信', '钉钉']).default('邮件').describe('发送渠道'),
            target: z.string().max(100).optional().describe('接收人，不填则用默认接收人'),
            content: z.string().min(1).max(1000).describe('通知正文'),
        }),
    },
)

/** 全部工具，顺序即 System Prompt 里的展示顺序 */
export const agentTools = [
    webSearchTool,
    readDocTool,
    calculateTool,
    getDateTool,
    writeReportTool,
    sendNotifyTool,
]

/** 供 System Prompt 使用：工具名 + 一句话说明 */
export const TOOL_CATALOG: { name: string; label: string; description: string }[] = [
    { name: 'web_search', label: '联网搜索', description: '查公开的最新信息（版本、新闻、产品）' },
    { name: 'read_doc', label: '检索知识库', description: '查公司内部制度、手册、报销标准' },
    { name: 'calculate', label: '数学计算', description: '四则运算，保证数字准确' },
    { name: 'get_date', label: '日期查询', description: '今天几号、N 天后是哪天' },
    { name: 'write_report', label: '生成报告', description: '把结论整理成正式报告' },
    { name: 'send_notify', label: '发送通知', description: '把结果通知给某人（模拟）' },
]