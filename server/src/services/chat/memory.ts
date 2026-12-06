import { createHash } from 'node:crypto'
import { logger } from '@/utils/logger'

/**
 * 会话记忆（服务端内存实现，原型阶段）。
 *
 * 课程 1.10 的服务端流程第 3 步是「获取会话历史（最近 N 条消息）」，
 * 技术文档 6.1 也把 `services/chat/memory.ts` 列为必须存在的文件。
 *
 * 边界说明（docs/边界.md 第 6 节）：
 * 这是原型模式，服务重启后会话历史全部丢失，上线前必须替换为 Redis 或数据库。
 */

/** 会话中的一条消息 */
export interface StoredMessage {
    role: 'user' | 'assistant'
    content: string
}

/** 一个会话的完整记录 */
export interface SessionRecord {
    id: string
    messages: StoredMessage[]
    createdAt: number
    updatedAt: number
}

/** 历史裁剪参数：条数上限 + 字符预算 */
const MAX_HISTORY_MESSAGES = 12
const MAX_HISTORY_CHARS = 4000

/** 内存中最多保留的会话数，超出后淘汰最久未更新的会话 */
const MAX_SESSIONS = 200

/** 内存存储：sessionId -> 会话 */
const sessions = new Map<string, SessionRecord>()

/**
 * 获取会话，不存在则创建。
 * 内存实现下 sessionId 完全由客户端决定，因此这里不校验其真实性。
 */
export function getOrCreateSession(sessionId: string): SessionRecord {
    const existing = sessions.get(sessionId)
    if (existing) {
        return existing
    }

    const now = Date.now()
    const created: SessionRecord = {
        id: sessionId,
        messages: [],
        createdAt: now,
        updatedAt: now,
    }
    sessions.set(sessionId, created)

    // 会话数超限时淘汰最久未更新的一个，避免原型阶段内存无限增长
    if (sessions.size > MAX_SESSIONS) {
        let oldestId = ''
        let oldestTime = Number.POSITIVE_INFINITY
        for (const [id, record] of sessions) {
            if (record.updatedAt < oldestTime) {
                oldestTime = record.updatedAt
                oldestId = id
            }
        }
        if (oldestId) {
            sessions.delete(oldestId)
            logger.debug('session evicted', { sessionId: oldestId })
        }
    }

    return created
}

/** 往会话里追加一条消息（内容为空时忽略） */
export function appendMessage(sessionId: string, role: StoredMessage['role'], content: string): void {
    if (!content) {
        return
    }
    const session = getOrCreateSession(sessionId)
    session.messages.push({ role, content })
    session.updatedAt = Date.now()
}

/**
 * 取历史消息，用于拼进模型上下文。
 *
 * 裁剪策略（先条数后字符）：
 * 1. 只取最近 MAX_HISTORY_MESSAGES 条；
 * 2. 再从最新一条往回累加字符，超过 MAX_HISTORY_CHARS 就丢弃更旧的部分。
 *
 * 这样既保证上下文新鲜，又不会让单条超长回答把 prompt 撑爆。
 */
export function getHistory(sessionId: string): StoredMessage[] {
    const session = sessions.get(sessionId)
    if (!session || session.messages.length === 0) {
        return []
    }

    const recent = session.messages.slice(-MAX_HISTORY_MESSAGES)

    let budget = 0
    const kept: StoredMessage[] = []
    for (let i = recent.length - 1; i >= 0; i -= 1) {
        const item = recent[i]
        if (!item) {
            continue
        }
        if (budget + item.content.length > MAX_HISTORY_CHARS) {
            if (kept.length === 0) {
                // 最新一条自己就超预算：截断后保留，绝不能把上下文清空
                kept.unshift({
                    role: item.role,
                    content: item.content.slice(0, MAX_HISTORY_CHARS),
                })
            }
            break
        }
        budget += item.content.length
        kept.unshift(item)
    }

    return kept
}

/**
 * 取「用户说过的话」，专供画像提取使用。
 *
 * 为什么不能复用 getHistory：
 * getHistory 是给模型拼上下文用的，字符预算只有 4000，
 * AI 一旦给出长回答，早期的用户发言就会被裁掉。
 * 画像提取如果也用它，模型看不到用户早先说过的偏好和目标，
 * 画像就会一直缺字段，甚至把用户的话题误当成技术栈。
 *
 * 这里独立取数：
 * - 只取 role === 'user'，助手的话一律不算用户信息
 * - 从新到旧收集，最新发言一定在
 * - 单条截断 + 总量上限，避免 prompt 过长
 */
export function getUserStatements(sessionId: string): string[] {
    const session = sessions.get(sessionId)
    if (!session) {
        return []
    }

    const MAX_STATEMENTS = 10
    const MAX_STATEMENT_CHARS = 400
    const MAX_TOTAL_CHARS = 3000

    const result: string[] = []
    let total = 0

    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
        const item = session.messages[i]
        if (!item || item.role !== 'user') {
            continue
        }
        const text = item.content.trim()
        if (!text) {
            continue
        }
        const clipped =
            text.length > MAX_STATEMENT_CHARS ? text.slice(0, MAX_STATEMENT_CHARS) : text
        if (result.length > 0 && total + clipped.length > MAX_TOTAL_CHARS) {
            break
        }
        total += clipped.length
        result.unshift(clipped)
        if (result.length >= MAX_STATEMENTS) {
            break
        }
    }

    return result
}


/** 清空某个会话的历史 */
export function clearSession(sessionId: string): void {
    sessions.delete(sessionId)
}

/**
 * 计算会话上下文指纹。
 *
 * 用途：作为精确缓存 key 的一部分。
 * 上下文相同 → 指纹相同 → 可复用缓存；
 * 上下文变了 → 指纹变了 → 必须重新调模型。
 *
 * 用 MD5 是为了把长历史压成固定长度，避免 key 过长。
 *
 * @param sessionId 会话标识
 * @param currentMessage 本轮用户提问（可选）。
 *        传入后会剔除「与本轮提问重复的上一轮」，
 *        使「同一个问题连发两次」能命中缓存（课程 1.14 验收项）。
 */
export function getContextFingerprint(sessionId: string, currentMessage?: string): string {
    const history = getHistory(sessionId)
    if (history.length === 0) {
        return 'empty'
    }

    let effective = history

    if (currentMessage !== undefined) {
        const trimmedCurrent = currentMessage.trim()

        // 循环剔除「与本轮提问重复的轮次」。
        //
        // 为什么循环：命中缓存的那一轮也会把问答写回历史，
        // 连发三次同一问题时历史里会有多轮重复，
        // 必须全部剔除才能让指纹与首次提问时一致。
        for (; ;) {
            // 找最后一条用户消息的位置
            let lastUserIndex = -1
            for (let i = effective.length - 1; i >= 0; i -= 1) {
                const item = effective[i]
                if (item && item.role === 'user') {
                    lastUserIndex = i
                    break
                }
            }

            if (lastUserIndex < 0) {
                break
            }

            const lastUser = effective[lastUserIndex]
            if (!lastUser || lastUser.content.trim() !== trimmedCurrent) {
                break
            }

            // 截断到该用户消息之前：同时去掉它和它后面的助手回答
            effective = effective.slice(0, lastUserIndex)
        }
    }

    if (effective.length === 0) {
        return 'empty'
    }

    const raw = effective.map((item) => `${item.role}:${item.content}`).join('\n')
    return createHash('md5').update(raw).digest('hex')
}

/** 当前会话数 */
export function sessionCount(): number {
    return sessions.size
}
