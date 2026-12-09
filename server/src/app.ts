import express, { type Express } from 'express'
import cors from 'cors'
import { config } from '@/config'
import { middleware } from '@/middleware'
import healthRouter from '@/routes/health'
import chatRouter from '@/routes/chat'
import profileRouter from '@/routes/profile'
import knowledgeRouter from '@/routes/knowledge'
import agentRouter from '@/routes/agent'
import workflowRouter from '@/routes/workflow'
import erpRouter from '@/routes/erp'
import promptRouter from '@/routes/prompt'
import monitorRouter from '@/routes/monitor'

/**
 * 组装 Express 应用。
 * 与 index.ts 分离，便于测试时直接 import app 而不启动端口。
 */
export function createApp(): Express {
    const app = express()

    app.use(middleware.attachRequestId())
    app.use(middleware.requestLogger())

    // 跨域：开发期前端 5173，生产由同源代理或 Nginx 处理
    app.use(
        cors({
            origin: config.app.allowedOrigins,
            credentials: true,
        }),
    )

    app.use(express.json({ limit: '2mb' }))

    // 健康检查放在 /api/v1 之外，方便探针直接访问
    app.use('/', healthRouter)

    // 业务接口统一前缀
    app.use('/api/v1/chat', chatRouter)
    app.use('/api/v1/profile', profileRouter)
    app.use('/api/v1/knowledge', knowledgeRouter)
    app.use('/api/v1/agent', agentRouter)
    app.use('/api/v1/workflow', workflowRouter)
    app.use('/api/v1/erp', erpRouter)
    app.use('/api/v1/prompt', promptRouter)
    app.use('/api/v1/monitor', monitorRouter)
    
    app.use(middleware.notFoundHandler())
    app.use(middleware.errorHandler)

    return app
}