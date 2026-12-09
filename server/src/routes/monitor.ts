import { Router } from 'express'
import type { Request } from 'express'
import { z } from 'zod'
import {
    DEFAULT_CALLS_LIMIT,
    MAX_CALLS_LIMIT,
} from '@/services/monitor/schema'
import { getStats, listCalls, setDailyBudget } from '@/services/monitor/store'
import { ValidationError } from '@/utils/errors'

const router = Router()

/** 预算设置 */
const budgetSchema = z
    .object({
        budgetCNY: z.number().min(0).max(10_000),
    })
    .strict()

/** limit 查询参数 */
const limitSchema = z.object({
    limit: z.coerce.number().int().min(1).max(MAX_CALLS_LIMIT).optional(),
})

/**
 * 取查询参数里的 limit（0 或非法值回落到默认值）。
 * @param req 请求对象
 */
function readLimit(req: Request): number {
    const parsed = limitSchema.safeParse(req.query)
    if (!parsed.success) {
        throw new ValidationError('查询参数校验失败', parsed.error.issues)
    }
    return parsed.data.limit ?? DEFAULT_CALLS_LIMIT
}

/** 看板聚合数据：今日指标 + 预算 + 近 7 日 + 模块分布 + 最近调用 */
router.get('/stats', (_req, res) => {
    res.json(getStats())
})

/** 调用记录（分页前的简单版：只要最近的 N 条） */
router.get('/calls', (req, res) => {
    res.json({ calls: listCalls(readLimit(req)) })
})

/** 修改日预算（原型阶段存内存） */
router.put('/budget', (req, res) => {
    const parsed = budgetSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }
    const budgetCNY = setDailyBudget(parsed.data.budgetCNY)
    res.json({ budgetCNY })
})

export default router