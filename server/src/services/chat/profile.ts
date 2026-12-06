import { logger } from '@/utils/logger'

/**
 * 用户画像（服务端内存实现，原型阶段）。
 *
 * 技术文档 8 节把「用户画像」列为智能对话模块的核心数据结构之一。
 *
 * 设计要点：
 * - 画像挂在 userId 上，**跨会话共享**。同一个用户在 A 会话说「我叫大伟」，
 *   在 B 会话问「我叫什么」时也能答对。
 * - 画像由模型异步提取后写入（见 profileExtractor.ts），本文件只负责存储与注入。
 * - 画像内容会拼进 system prompt，因此画像变化也会让精确缓存自然失效。
 *
 * 边界说明（docs/边界.md 第 6、9 节）：
 * 内存存储，服务重启后全部丢失，上线前必须替换为 Redis 或数据库。
 */

/** 单个画像分类下最多保留的条目数 */
const MAX_ITEMS_PER_CATEGORY = 10

/** 内存中最多保留的用户画像数，超出后淘汰最久未更新的一个 */
const MAX_PROFILES = 500

/** 一个用户的画像 */
export interface UserProfile {
    /** 用户标识 */
    userId: string
    /** 用户希望被称呼的名字或昵称 */
    name: string
    /** 职业或岗位 */
    occupation: string
    /** 用户熟悉或正在使用的技术栈、工具、领域 */
    expertise: string[]
    /** 用户对回答方式、语言、粒度的明确偏好 */
    preferences: string[]
    /** 用户当前的任务目标或关注点 */
    goals: string[]
    /** 最后更新时间（毫秒时间戳） */
    updatedAt: number
    /** 累计更新次数，用于观察画像是否真的在迭代 */
    revision: number
}

/** 画像的可写字段（合并时的补丁） */
export interface ProfilePatch {
    name?: string
    occupation?: string
    expertise?: string[]
    preferences?: string[]
    goals?: string[]
}

/** 内存存储：userId -> 画像 */
const profiles = new Map<string, UserProfile>()

/** 去掉首尾空白并过滤空串 */
function normalizeText(value: string): string {
    return value.trim()
}

/**
 * 归一化字符串数组：
 * - 逐项 trim
 * - 过滤空串
 * - 按内容去重（保留首次出现的顺序）
 * - 截断到上限
 */
function normalizeList(items: string[] | undefined): string[] {
    if (!items) {
        return []
    }

    const seen = new Set<string>()
    const result: string[] = []

    for (const item of items) {
        if (typeof item !== 'string') {
            continue
        }
        const text = normalizeText(item)
        if (!text || seen.has(text)) {
            continue
        }
        seen.add(text)
        result.push(text)
        if (result.length >= MAX_ITEMS_PER_CATEGORY) {
            break
        }
    }

    return result
}

/** 读取某个用户的画像，不存在返回 undefined */
export function getProfile(userId: string): UserProfile | undefined {
    return profiles.get(userId)
}

/** 当前画像数量 */
export function profileCount(): number {
    return profiles.size
}

/** 列出全部画像（调试用） */
export function listProfiles(): UserProfile[] {
    return Array.from(profiles.values())
}

/**
 * 合并写入画像。
 *
 * 合并策略：
 * - 字符串字段：新值非空则覆盖（画像是「越来越准」，不是「多次拼接」）
 * - 数组字段：与旧值取并集，保留顺序并去重
 */
export function saveProfile(userId: string, patch: ProfilePatch): UserProfile {
    const existing = profiles.get(userId)
    const now = Date.now()

    // 字符串字段：新值非空才覆盖，空值一律保留旧值
    const name = patch.name !== undefined ? normalizeText(patch.name) : (existing?.name ?? '')
    const occupation =
        patch.occupation !== undefined ? normalizeText(patch.occupation) : (existing?.occupation ?? '')

    const merged: UserProfile = {
        userId,
        name: name || (existing?.name ?? ''),
        occupation: occupation || (existing?.occupation ?? ''),
        expertise: normalizeList([...(existing?.expertise ?? []), ...(patch.expertise ?? [])]),
        preferences: normalizeList([...(existing?.preferences ?? []), ...(patch.preferences ?? [])]),
        goals: normalizeList([...(existing?.goals ?? []), ...(patch.goals ?? [])]),
        updatedAt: now,
        revision: (existing?.revision ?? 0) + 1,
    }

    profiles.set(userId, merged)

    // 画像数超限时淘汰最久未更新的一个，避免原型阶段内存无限增长
    if (profiles.size > MAX_PROFILES) {
        let oldestId = ''
        let oldestTime = Number.POSITIVE_INFINITY
        for (const [id, profile] of profiles) {
            if (profile.updatedAt < oldestTime) {
                oldestTime = profile.updatedAt
                oldestId = id
            }
        }
        if (oldestId) {
            profiles.delete(oldestId)
            logger.debug('profile evicted', { userId: oldestId })
        }
    }

    logger.info('profile saved', {
        userId,
        revision: merged.revision,
        expertise: merged.expertise.length,
        preferences: merged.preferences.length,
        goals: merged.goals.length,
    })

    return merged
}

/** 清空某个用户的画像，返回是否真的清掉了 */
export function clearProfile(userId: string): boolean {
    return profiles.delete(userId)
}

/**
 * 把画像拼成一段可以注入 system prompt 的自然语言。
 *
 * 没有画像时返回空字符串，调用方据此跳过注入。
 */
export function buildProfilePrompt(profile: UserProfile | undefined): string {
    if (!profile) {
        return ''
    }

    const lines: string[] = []

    if (profile.name) {
        lines.push(`- 称呼：${profile.name}`)
    }
    if (profile.occupation) {
        lines.push(`- 职业岗位：${profile.occupation}`)
    }
    if (profile.expertise.length > 0) {
        lines.push(`- 熟悉的技术与领域：${profile.expertise.join('、')}`)
    }
    if (profile.preferences.length > 0) {
        lines.push(`- 回答偏好：${profile.preferences.join('；')}`)
    }
    if (profile.goals.length > 0) {
        lines.push(`- 当前关注：${profile.goals.join('；')}`)
    }

    if (lines.length === 0) {
        return ''
    }

    return [
        '',
        '## 用户画像（系统自动维护，仅用于调整回答方式，不要主动向用户复述）',
        ...lines,
    ].join('\n')
}

/**
 * 组合最终的系统提示词：角色设定 + 画像。
 */
export function composeSystemPrompt(rolePrompt: string, profile: UserProfile | undefined): string {
    const profilePrompt = buildProfilePrompt(profile)
    return profilePrompt ? `${rolePrompt}\n${profilePrompt}` : rolePrompt
}
