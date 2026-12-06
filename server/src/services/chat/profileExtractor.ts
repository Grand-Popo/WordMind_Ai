import { z } from 'zod'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { chatModel } from '@/services/model'
import { getUserStatements } from '@/services/chat/memory'
import { getProfile, saveProfile, type ProfilePatch } from '@/services/chat/profile'
import { logger } from '@/utils/logger'

/**
 * 用户画像异步提取。
 *
 * 流程：
 * 1. 从会话历史里取出**用户说过的话**（只看 user 消息，AI 的话不算用户信息）
 * 2. 调模型做结构化提取
 * 3. 合并写回画像存储
 *
 * 关键约束：
 * - **异步且不阻塞**：对话结束后在后台跑，用户不受等待影响
 * - **有节流**：不是每轮对话都调模型，避免成本失控
 * - **失败不影响主流程**：提取失败只记日志，聊天照常
 * - **不采敏感信息**：只提取职业、技术栈、偏好、目标四类，不碰身份证、银行卡等
 */

/** 结构化提取结果的校验规则 */
const profileExtractSchema = z.object({
    /** 用户希望被称呼的名字或昵称 */
    name: z.string().max(50).optional().describe('用户主动告知的名字或昵称，例如「我叫大伟」'),
    /** 职业或岗位 */
    occupation: z.string().max(100).optional().describe('用户的职业或岗位，例如「前端团队技术负责人」'),
    /** 熟悉的技术栈、工具或专业领域 */
    expertise: z
        .array(z.string().max(50))
        .max(10)
        .optional()
        .describe('用户熟悉或正在使用的技术、工具、领域'),
    /** 对回答方式、语言、粒度的明确偏好 */
    preferences: z
        .array(z.string().max(100))
        .max(10)
        .optional()
        .describe('用户明确表达过的回答偏好，例如「先给代码」「不要长篇大论」'),
    /** 当前的任务目标或关注点 */
    goals: z
        .array(z.string().max(100))
        .max(10)
        .optional()
        .describe('用户当前正在做的事或关注的问题'),
})

/** 提取用的系统提示词 */
const EXTRACT_SYSTEM_PROMPT = `你是一个用户信息提取器。

从对话中提取用户画像，只提取以下五类信息：
- name：用户主动告知的名字或昵称
- occupation：用户的职业或岗位
- expertise：用户熟悉或正在使用的技术、工具、领域
- preferences：用户明确表达过的**回答偏好**（怎么回答、回答多详细、用什么语言）
- goals：用户想做的事、想了解的内容、正在推进的任务

严格规则：
1. 只提取对话中**用户本人**说过或明确表达过的信息，不要从助手的话里推断
2. 没有依据的字段直接省略，不要猜测、不要编造
3. 不要提取身份证号、银行卡号、手机号、密码、地址等敏感信息
4. 数组元素保持简短，每条不超过 30 个字

分类路由（最容易出错的地方，务必按此判断）：
- 用户说「我用什么 / 我会什么 / 我是做某领域的」→ expertise
  例：说「用 Vue3」→ expertise: ["Vue3"]；说「我做前端开发」→ expertise: ["前端开发"]
- 用户说「我想了解X / 我要学X / 我想搞懂X / 帮我搞X」→ goals
  例：说「想了解 TypeScript 学习进度」→ goals: ["想了解 TypeScript 学习进度"]
- 用户说「回答时先给代码 / 别啰嗦 / 多给例子 / 直接告诉我改哪里」→ preferences
- 用户说「我叫X / 叫我X」→ name；说「我是X负责人 / 我做X」→ occupation

反例（务必避免）：
- 把用户的诉求写进 expertise：「想了解 TypeScript 学习进度」不是技术栈，应放 goals
- 把用户的问题当偏好：「后端接口怎么设计」不是回答偏好，应放 goals
- 把助手说过的话当用户信息
`


/** 两次提取之间，至少需要新增这么多条用户消息 */
const MIN_NEW_MESSAGES = 3

/**
 * 首次提取所需的最小用户发言数。
 *
 * 为什么不能只发 1 条就提取：
 * 单条发言通常只能带出「职业」这类显式信息，
 * 而「回答偏好」「当前目标」往往在第 2、3 句才出现。
 * 如果第 1 句就触发提取，后续新信息又会被节流挡住（要等 30 秒 + 3 条新增），
 * 结果是画像永远停留在第一次提取的那点信息。
 *
 * 所以首次提取等到攒够 MIN_INITIAL_STATEMENTS 条再触发。
 */
const MIN_INITIAL_STATEMENTS = 3

/** 两次提取之间的最小时间间隔（毫秒），防止短时间内连续触发 */
const MIN_INTERVAL = 30_000

/** 每个用户的上次提取状态 */
interface ExtractState {
    /** 上次提取时的用户消息条数 */
    messageCount: number
    /** 上次提取时间 */
    at: number
    /** 是否正在提取中，避免并发重复调用模型 */
    running: boolean
}

/** 提取状态：userId -> 状态 */
const states = new Map<string, ExtractState>()

/**
 * 待触发的延迟提取定时器：userId -> timer
 *
 * 用途：用户只说了 1~2 句话就停下时，永远等不到 MIN_INITIAL_STATEMENTS 条，
 * 画像会一直为空。这里在「信息量不足但已有发言」时挂一个延迟任务，
 * 等用户不再说话了就把已有信息提取出来。
 */
const pendingTimers = new Map<string, NodeJS.Timeout>()

/** 延迟提取的等待时长（毫秒） */
const IDLE_DELAY = 8_000

/** 取出会话历史里的用户发言，拼成一段纯文本 */
function collectUserStatements(sessionId: string): string[] {
    return getUserStatements(sessionId)
}

/**
 * 判断是否该做一次提取。
 *
 * 规则：
 * - 正在提取中 → 跳过
 * - 首次提取：用户发言不足 MIN_INITIAL_STATEMENTS 条 → 跳过（信息量不够，提取出来也不全）
 * - 距上次提取不足 MIN_INTERVAL → 跳过
 * - 新增用户消息不足 MIN_NEW_MESSAGES → 跳过
 */
function shouldExtract(userId: string, userMessageCount: number): boolean {
    const state = states.get(userId)

    if (!state) {
        // 首次提取：攒够 enough 条用户发言再触发，避免画像只带出职业而漏掉偏好
        return userMessageCount >= MIN_INITIAL_STATEMENTS
    }

    if (state.running) {
        return false
    }

    if (Date.now() - state.at < MIN_INTERVAL) {
        return false
    }

    return userMessageCount - state.messageCount >= MIN_NEW_MESSAGES
}

/**
 * 调模型提取画像，失败时降级为原始 JSON 解析。
 *
 * 为什么要降级：
 * withStructuredOutput 走的是 function calling，模型偶尔会返回不合 schema 的结构
 * （实测 DeepSeek 在 jsonMode 下会自创字段名）。降级路径保证「提取不到也不崩」。
 */
async function callExtractor(statements: string[]): Promise<ProfilePatch | null> {
    const transcript = statements.map((text, index) => `[用户第 ${index + 1} 句] ${text}`).join('\n')

    const messages = [
        new SystemMessage(EXTRACT_SYSTEM_PROMPT),
        new HumanMessage(transcript),
    ]

    try {
        const structured = chatModel.withStructuredOutput(profileExtractSchema, {
            method: 'functionCalling',
        })
        const result = await structured.invoke(messages)
        return result as ProfilePatch
    } catch (error) {
        logger.warn('profile extract structured output failed, fallback to raw json', {
            message: error instanceof Error ? error.message : String(error),
        })
    }

    try {
        const response = await chatModel.invoke([
            new SystemMessage(EXTRACT_SYSTEM_PROMPT),
            new HumanMessage(`${transcript}\n\n只输出 JSON 对象，字段为 name、occupation、expertise、preferences、goals。`),
        ])

        const content = typeof response.content === 'string' ? response.content : ''
        // 模型偶尔会带上 ```json 包裹，需要剥掉
        const cleaned = content.replace(/```json?/g, '').replace(/```/g, '').trim()
        const start = cleaned.indexOf('{')
        const end = cleaned.lastIndexOf('}')
        if (start === -1 || end <= start) {
            return null
        }

        const parsed = profileExtractSchema.safeParse(JSON.parse(cleaned.slice(start, end + 1)))
        return parsed.success ? (parsed.data as ProfilePatch) : null
    } catch (error) {
        logger.warn('profile extract fallback failed', {
            message: error instanceof Error ? error.message : String(error),
        })
        return null
    }
}

/**
 * 安排一次延迟提取。
 *
 * 触发场景：用户发言数不足 MIN_INITIAL_STATEMENTS，且短时间内没有新消息。
 * 延迟到 IDLE_DELAY 后，如果发言数仍没涨（用户不说话了），就把现有信息提取出来。
 *
 * 每次调用都会重置定时器——用户持续聊天时定时器一直被推后，
 * 直到真正安静下来才提取。
 */
function scheduleIdleExtraction(userId: string, sessionId: string, currentCount: number): void {
    const existing = pendingTimers.get(userId)
    if (existing) {
        clearTimeout(existing)
    }

    const timer = setTimeout(() => {
        pendingTimers.delete(userId)

        // 期间用户又说话了：交给正常流程处理
        const statements = collectUserStatements(sessionId)
        if (statements.length > currentCount) {
            return
        }

        // 已经有画像了：说明正常流程提取过，无需重复
        if (states.get(userId)) {
            return
        }

        if (statements.length === 0) {
            return
        }

        logger.info('profile extract triggered by idle', { userId, statements: statements.length })
        // 走强制路径：绕开 shouldExtract 的「首次需 3 条」限制
        void extractProfileNow(userId, sessionId)
    }, IDLE_DELAY)

    // 不阻塞进程退出
    timer.unref?.()
    pendingTimers.set(userId, timer)
}

/**
 * 异步提取并保存画像。
 *
 * 这是**后台任务**：调用方不应 await 它，也不应因它失败而中断业务流程。
 */
export async function extractProfileInBackground(userId: string, sessionId: string): Promise<void> {
    const statements = collectUserStatements(sessionId)

    if (statements.length === 0) {
        return
    }

    if (!shouldExtract(userId, statements.length)) {
        // 信息量不足但已有发言：挂一个延迟任务，用户不再说话就把已有信息提出来
        scheduleIdleExtraction(userId, sessionId, statements.length)
        return
    }

    // 先占位，避免并发重复调用模型
    const runningState: ExtractState = {
        messageCount: statements.length,
        at: Date.now(),
        running: true,
    }
    states.set(userId, runningState)
    try {
        const patch = await callExtractor(statements)

        if (!patch) {
            logger.info('profile extract returned nothing', { userId })
            return
        }

        const saved = saveProfile(userId, patch)
        logger.info('profile extracted', {
            userId,
            revision: saved.revision,
            hasOccupation: saved.occupation.length > 0,
            expertise: saved.expertise.length,
            preferences: saved.preferences.length,
            goals: saved.goals.length,
        })
    } catch (error) {
        logger.error('profile extract failed', {
            userId,
            message: error instanceof Error ? error.message : String(error),
        })
    } finally {
        // running 标记清除；即使失败也更新计数，避免失败一次就疯狂重试
        states.set(userId, {
            messageCount: statements.length,
            at: Date.now(),
            running: false,
        })
    }
}

/**
 * 强制提取一次（忽略节流）。
 *
 * 用途：
 * - 手动触发接口
 * - 延迟空闲提取（用户只说了几句就停下）
 */
export async function extractProfileNow(userId: string, sessionId: string): Promise<boolean> {
    const statements = collectUserStatements(sessionId)

    if (statements.length === 0) {
        logger.info('profile extract skipped: no user statements', { userId })
        return false
    }

    const patch = await callExtractor(statements)

    if (!patch) {
        return false
    }

    saveProfile(userId, patch)
    states.set(userId, {
        messageCount: statements.length,
        at: Date.now(),
        running: false,
    })
    return true
}

/**
 * 清除某个用户的提取状态（清空画像时同步调用）。
 *
 * 同时取消待触发的延迟任务，避免清空后又被旧任务写回。
 */
export function resetExtractState(userId: string): void {
    states.delete(userId)

    const timer = pendingTimers.get(userId)
    if (timer) {
        clearTimeout(timer)
        pendingTimers.delete(userId)
    }
}

/** 画像是否已存在（供路由判断要不要提示用户） */
export function hasProfile(userId: string): boolean {
    return getProfile(userId) !== undefined
}
