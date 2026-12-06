import { Router } from 'express'

const router = Router()

/**
 * 健康检查。
 * 前端启动时用它确认后端存活；容器编排用它做就绪探针。
 */
router.get('/health', (_req, res) => {
    res.json({
        status: 'ok',
        service: 'workmind-server',
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
    })
})

export default router
