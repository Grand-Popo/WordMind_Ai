import { HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'
import { contentToText, createChatModel } from '@/services/model'
import { UpstreamError, ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'
import { ExpenseFormSchema, LeaveFormSchema, type ErpPayload, type FormType } from './schema'
import { normalizeExpense, normalizeLeave, todayString } from './rules'

/**
 * 自然语言 → 结构化表单（课程 5.3）。
 *
 * 两个关键点：
 * 1. `withStructuredOutput` 让模型直接返回符合 Zod Schema 的对象，不用手写 JSON 解析；
 * 2. 必须把「今天」写进 System Prompt，否则「上周一」「下周三」这类相对时间推算不出来。
 *
 * 代价是：有些 OpenAI 兼容接口不支持 function calling。所以这里做了兜底，
 * 结构化输出失败时退化成「让它输出 JSON 文本，我们自己 parse」。
 */

/** 报销解析提示词（业务规则写在 Prompt 里，Schema 只管字段） */
function expenseSystem(today: string): string {
    return `你是报销单填写助手，负责把用户的口语描述整理成结构化报销单。
今天是 ${today}。
规则：
1. 用户说"上周""昨天""上周五"时，按今天日期推算具体日期，date 一律输出 YYYY-MM-DD
2. 金额只填数字：用户说"980""980元""约980"都填 980
3. 每个费用项目拆成一条明细，name 用简短名词，如"高铁票""住宿费""餐饮费"
4. note 写补充信息，如"两晚住宿""来回高铁票""三天餐饮"；没有就填空字符串
5. totalAmount 必须等于所有 items 的 amount 相加
6. 单笔超过 3000 元要提醒附发票、超过 5000 元属于超标；住宿没说晚数、事由不明确时，把疑点写进 warnings
7. 用户没提到的信息不要编造；确实推断不出来的，给合理占位并在 warnings 里说明
8. category 选最贴近的费用类型，拿不准就填 other
只输出结构化结果，不要输出解释文字。`
}

/** 请假解析提示词 */
function leaveSystem(today: string): string {
    return `你是请假单填写助手，负责把用户的口语描述整理成结构化请假单。
今天是 ${today}。
规则：
1. 相对时间（"下周一""明天""下个月 5 号"）按今天日期推算，日期一律输出 YYYY-MM-DD
2. workdays 只算周一到周五，不含周末
3. 按关键词判断 leaveType：年假 annual、病假 sick、事假 personal、婚假 marriage、其他 other
4. 用户只说了开始日期和天数时，自行推算结束日期
5. 事由与假期类型不匹配、天数可疑时，把疑点写进 warnings
6. 用户没提到的信息不要编造
只输出结构化结果，不要输出解释文字。`
}

/** 兜底方案用的字段说明：让模型照着这个形状输出 JSON */
const EXPENSE_JSON_HINT = `{
  "category": "travel | meal | office | training | other",
  "items": [
    { "name": "高铁票", "amount": 980, "date": "2026-04-20", "note": "来回高铁票", "category": "travel" }
  ],
  "totalAmount": 980,
  "reason": "上海出差",
  "warnings": []
}`

/** 兜底方案用的字段说明：请假单 */
const LEAVE_JSON_HINT = `{
  "leaveType": "annual | sick | personal | marriage | other",
  "startDate": "2026-04-20",
  "endDate": "2026-04-22",
  "workdays": 3,
  "reason": "去外地旅游",
  "warnings": []
}`

/**
 * 去掉模型可能包上的 Markdown 代码围栏。
 * @param text 模型原文
 */
function stripCodeFence(text: string): string {
    const trimmed = text.trim()
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
    if (fenced) {
        return (fenced[1] ?? '').trim()
    }
    return trimmed
}

/**
 * 兜底解析：要求模型输出 JSON 文本，自己 JSON.parse。
 * @param formType 单据类型
 * @param messages 已经组装好的对话
 * @param signal 中止信号
 */
async function extractJsonText(
    formType: FormType,
    messages: BaseMessage[],
    signal?: AbortSignal,
): Promise<unknown> {
    const hint = formType === 'expense' ? EXPENSE_JSON_HINT : LEAVE_JSON_HINT
    const model = createChatModel({ temperature: 0 })
    const response = await model.invoke(
        [
            ...messages,
            new HumanMessage(
                `只输出一个 JSON 对象，不要 Markdown 代码块、不要任何解释，字段形状如下：\n${hint}`,
            ),
        ],
        signal ? { signal } : undefined,
    )

    try {
        return JSON.parse(stripCodeFence(contentToText(response.content))) as unknown
    } catch {
        throw new UpstreamError('AI 解析结果不是合法 JSON，请换个说法再试')
    }
}

/**
 * 调用模型抽取结构化字段。
 * @param formType 单据类型
 * @param description 用户的自然语言描述
 * @param today 今天的日期
 * @param signal 中止信号
 */
async function extract(
    formType: FormType,
    description: string,
    today: string,
    signal?: AbortSignal,
): Promise<unknown> {
    const model = createChatModel({ temperature: 0 })
    const messages: BaseMessage[] = [
        new SystemMessage(formType === 'expense' ? expenseSystem(today) : leaveSystem(today)),
        new HumanMessage(description),
    ]
    const config = signal ? { signal } : undefined

    try {
        // 首选：结构化输出，模型按 function calling 直接给出符合 Schema 的对象
        if (formType === 'expense') {
            const runnable = model.withStructuredOutput(ExpenseFormSchema, { name: 'expense_form' })
            const result: unknown = await runnable.invoke(messages, config)
            return result
        }
        const runnable = model.withStructuredOutput(LeaveFormSchema, { name: 'leave_form' })
        const result: unknown = await runnable.invoke(messages, config)
        return result
    } catch (error) {
        logger.warn('structured output failed, fallback to json text', {
            formType,
            message: error instanceof Error ? error.message : String(error),
        })
    }

    return extractJsonText(formType, messages, signal)
}

/**
 * 解析用户描述，返回标准化后的单据。
 * @param formType 报销还是请假
 * @param description 用户原话
 * @param signal 中止信号（前端断开时停止后续请求）
 */
export async function parseApplication(
    formType: FormType,
    description: string,
    signal?: AbortSignal,
): Promise<ErpPayload> {
    const raw = await extract(formType, description, todayString(), signal)

        if (formType === 'expense') {
        const parsed = ExpenseFormSchema.safeParse(raw)
        if (!parsed.success) {
            logger.warn('expense parse mismatch', { issues: parsed.error.issues })
            throw new UpstreamError('没能把这段话整理成报销单，请补充金额和事由后再试')
        }
        const form = normalizeExpense(parsed.data)
        // 请假/无金额的描述被硬凑成报销单时，金额是 0，直接拒绝，别生成脏记录
        if (form.totalAmount <= 0) {
            throw new UpstreamError('没识别到报销金额，请说明每项费用多少钱；如果是请假请切到「请假申请」页签')
        }
        return { formType, form }
    }

    const parsed = LeaveFormSchema.safeParse(raw)
    if (!parsed.success) {
        logger.warn('leave parse mismatch', { issues: parsed.error.issues })
        throw new UpstreamError('没能把这段话整理成请假单，请补充日期和事由后再试')
    }
    return { formType, form: normalizeLeave(parsed.data) }
}

/**
 * 校验并标准化前端提交的表单。
 * 用户可能改过表单或直接调接口，这里不信任客户端数据。
 * @param formType 单据类型
 * @param input 前端提交的表单对象
 */
export function normalizePayload(formType: FormType, input: unknown): ErpPayload {
    if (formType === 'expense') {
        const parsed = ExpenseFormSchema.safeParse(input)
        if (!parsed.success) {
            throw new ValidationError('报销单内容不合法', parsed.error.issues)
        }
        return { formType, form: normalizeExpense(parsed.data) }
    }

    const parsed = LeaveFormSchema.safeParse(input)
    if (!parsed.success) {
        throw new ValidationError('请假单内容不合法', parsed.error.issues)
    }
    return { formType, form: normalizeLeave(parsed.data) }
}