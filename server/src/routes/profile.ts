import { Router } from 'express'
import { z } from 'zod'
import {
    clearProfile,
    getProfile,
    profileCount,
    saveProfile,
    type UserProfile,
} from '@/services/chat/profile'
import {
    extractProfileNow,
    hasProfile,
    resetExtractState,
} from '@/services/chat/profileExtractor'
import { getHistory } from '@/services/chat/memory'
import { ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'

const router = Router()

/** 路径参数校验 */
const userParamSchema = z.object({
    userId: z.string().min(1).max(100),
})

/** 手动更新画像的请求体 */
const profileBodySchema = z
    .object({
        name: z.string().max(50).optional(),
        occupation: z.string().max(100).optional(),
        expertise: z.array(z.string().max(50)).max(20).optional(),
        preferences: z.array(z.string().max(100)).max(20).optional(),
        goals: z.array(z.string().max(100)).max(20).optional(),
    })
    .strict()

/**
 * 查看用户画像。
 *
 * 用途：前端画像面板的数据来源，Apifox 也可直接调用验证。
 * 说明：内存实现，服务重启后数据丢失。
 */
router.get('/:userId', (req, res) => {
    const parsed = userParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { userId } = parsed.data
    const profile = getProfile(userId)

    res.json({
        userId,
        profile: profile ?? null,
        exists: profile !== undefined,
        totalProfiles: profileCount(),
    })
})

/**
 * 手动更新用户画像。
 *
 * 用途：用户主动纠正画像（例如模型把岗位理解错了）。
 * 与异步提取并存：手动写入同样走合并策略，不会丢掉已有条目。
 */
router.put('/:userId', (req, res) => {
    const parsed = userParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const bodyParsed = profileBodySchema.safeParse(req.body ?? {})
    if (!bodyParsed.success) {
        throw new ValidationError('请求参数校验失败', bodyParsed.error.issues)
    }

    const { userId } = parsed.data
    const saved: UserProfile = saveProfile(userId, bodyParsed.data)

    res.json({
        userId,
        profile: saved,
    })
})

/**
 * 清空用户画像。
 *
 * 注意：只清画像，不清会话记忆。两个是独立维度。
 */
router.delete('/:userId', (req, res) => {
    const parsed = userParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { userId } = parsed.data
    const cleared = clearProfile(userId)
    resetExtractState(userId)

    res.json({
        userId,
        cleared,
    })
})

/**
 * 手动触发一次画像提取（忽略节流）。
 *
 * 请求体：{ "sessionId": "..." }
 * 用途：不想等后台异步，直接看提取结果；也用于 Apifox 验证提取链路。
 */
router.post('/:userId/extract', async (req, res) => {
    const parsed = userParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const bodySchema = z
        .object({
            sessionId: z.string().min(1).max(100),
        })
        .strict()

    const bodyParsed = bodySchema.safeParse(req.body ?? {})
    if (!bodyParsed.success) {
        throw new ValidationError('请求参数校验失败', bodyParsed.error.issues)
    }

    const { userId } = parsed.data
    const { sessionId } = bodyParsed.data

    const ok = await extractProfileNow(userId, sessionId)

    if (!ok) {
        logger.info('manual profile extract produced nothing', { userId, sessionId })
        res.status(422).json({
            error: {
                code: 'VALIDATION_ERROR',
                message: '未能从该会话提取到用户画像，请确认会话里已有用户发言',
            },
        })
        return
    }

    res.json({
        userId,
        profile: getProfile(userId),
        sessionId,
        sessionMessages: getHistory(sessionId).length,
    })
})

/**
 * 查询画像提取状态（是否已有画像、是否有正在进行的提取）。
 */
router.get('/:userId/status', (req, res) => {
    const parsed = userParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { userId } = parsed.data
    res.json({
        userId,
        hasProfile: hasProfile(userId),
        revision: getProfile(userId)?.revision ?? 0,
        totalProfiles: profileCount(),
    })
})

export default router
