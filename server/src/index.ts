import { createServer } from 'node:http'
import { createApp } from '@/app'
import { config } from '@/config'
import { validateConfig } from '@/config'
import { loadDocuments } from '@/services/rag/registry'
import { loadReports } from '@/services/agent/reports'
import { logger } from '@/utils/logger'

/**
 * 服务入口。
 * 职责：校验配置 → 加载元数据 → 创建服务 → 监听端口 → 注册优雅退出。
 */
async function bootstrap(): Promise<void> {
    try {
        validateConfig()
    } catch (error) {
        logger.error('配置校验失败，服务未启动', {
            message: error instanceof Error ? error.message : String(error),
        })
        process.exit(1)
    }

    // 文档元数据先读盘，再对外提供服务：
    // 否则启动瞬间的列表请求会拿到空结果，看起来像"数据丢了"。
    await loadDocuments()
    // 报告索引同理：重启后列表不能空，否则用户以为生成的报告丢了
    await loadReports()

    const app = createApp()
    const server = createServer(app)

    server.listen(config.app.port, () => {
        logger.info('WorkMind Server 已启动', {
            port: config.app.port,
            env: config.app.env,
            health: `http://localhost:${config.app.port}/health`,
        })
    })

    /** 优雅退出：收到 SIGTERM 后先停止接收新连接 */
    const shutdown = (signal: string): void => {
        logger.info('收到退出信号，开始优雅关闭', { signal })
        server.close(() => {
            logger.info('服务已关闭')
            process.exit(0)
        })
        // 兜底：10 秒内没关干净就强退
        setTimeout(() => {
            logger.warn('优雅关闭超时，强制退出')
            process.exit(1)
        }, 10_000).unref()
    }

    process.on('SIGTERM', () => {
        shutdown('SIGTERM')
    })
    process.on('SIGINT', () => {
        shutdown('SIGINT')
    })
}

void bootstrap()