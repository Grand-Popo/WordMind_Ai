import { createHash } from 'node:crypto'
import { config } from '@/config'
import { logger } from '@/utils/logger'

/**
 * 精确缓存（内存实现，原型阶段）。
 *
 * 课程 1.10 的设计：MD5(systemPrompt + message) 作为 key，
 * 命中时不调模型，直接把缓存内容切片模拟成流式返回。
 *
 * 本项目的调整：key 里额外包含「用户标识」与「会话上下文指纹」。
 *
 * 1. 为什么加 userId：
 * 缓存是全局的，若不按用户隔离，A 用户的答案可能被返回给 B 用户。
 * （画像注入后 systemPrompt 通常已含用户信息，但画像尚未提取时仍会串。）
 *
 * 2. 为什么加上下文指纹：
 * 模型回答依赖完整上下文（系统提示 + 历史 + 本轮提问）。
 * 若只按 (systemPrompt + message) 命中，
 * 「第 1 轮问」和「第 5 轮问同一句」会拿到同一个答案，
 * 后者明明应该结合中间的历史。
 *
 * 命中规则：
 * - 同一用户、同一问题、同一上下文 → 命中
 * - 同一用户、同一问题连发两次 → 命中（指纹会剔除重复轮次）
 * - 同一问题但中间聊过别的 → 不命中（上下文已变，答案本就该不同）
 * - 不同用户 → 永不命中
 *
 * 边界说明（docs/边界.md 第 6 节）：
 * 这是原型模式，服务重启后缓存丢失，上线前需替换为 Redis。
 */

export interface CacheEntry {
    content: string
    createdAt: number
}

/** 内存缓存：key -> 缓存条目 */
const store = new Map<string, CacheEntry>()

/**
 * 计算缓存 key。
 *
 * @param systemPrompt 角色预设提示词（含注入的用户画像）
 * @param userId 用户标识，用于隔离不同用户的缓存
 * @param contextFingerprint 会话上下文指纹（由历史消息计算得出）
 * @param message 本轮用户输入
 */
function buildKey(
    systemPrompt: string,
    userId: string,
    contextFingerprint: string,
    message: string,
): string {
    return createHash('md5')
        .update(`${systemPrompt}::${userId}::${contextFingerprint}::${message}`)
        .digest('hex')
}

/** 清理过期条目 */
function purgeExpired(now: number): void {
    for (const [key, entry] of store) {
        if (now - entry.createdAt > config.cache.ttl) {
            store.delete(key)
        }
    }
}

/** 查询缓存 */
export function getCache(
    systemPrompt: string,
    userId: string,
    contextFingerprint: string,
    message: string,
): CacheEntry | undefined {
    const key = buildKey(systemPrompt, userId, contextFingerprint, message)
    const entry = store.get(key)

    if (!entry) {
        return undefined
    }

    if (Date.now() - entry.createdAt > config.cache.ttl) {
        store.delete(key)
        return undefined
    }

    return entry
}

/** 写入缓存 */
export function setCache(
    systemPrompt: string,
    userId: string,
    contextFingerprint: string,
    message: string,
    content: string,
): void {
    const now = Date.now()
    purgeExpired(now)
    store.set(buildKey(systemPrompt, userId, contextFingerprint, message), {
        content,
        createdAt: now,
    })
    logger.debug('cache set', { size: store.size })
}

/** 清空缓存（测试与调试用） */
export function clearCache(): void {
    store.clear()
}

/** 当前缓存条目数 */
export function cacheSize(): number {
    return store.size
}
