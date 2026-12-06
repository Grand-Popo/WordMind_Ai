import type { ErrorRequestHandler, RequestHandler } from 'express'
import { ZodError } from 'zod'
import { AppError, ErrorCode } from '@/utils/errors'
import { logger } from '@/utils/logger'

/** 生成请求 ID，用于串联同一次请求的日志 */
function attachRequestId(): RequestHandler {
    return (req, res, next) => {
        const requestId = req.header('x-request-id') ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
        res.locals['requestId'] = requestId
        res.setHeader('X-Request-Id', requestId)
        next()
    }
}

/** 请求体日志：只记录方法、路径、状态，不记录完整请求体 */
function requestLogger(): RequestHandler {
    return (req, res, next) => {
        const startedAt = Date.now()
        res.on('finish', () => {
            logger.info('request', {
                requestId: res.locals['requestId'],
                method: req.method,
                path: req.originalUrl,
                status: res.statusCode,
                durationMs: Date.now() - startedAt,
            })
        })
        next()
    }
}

/** 404 兜底 */
function notFoundHandler(): RequestHandler {
    return (req, res) => {
        res.status(404).json({
            error: {
                code: ErrorCode.NOT_FOUND,
                message: `接口不存在: ${req.method} ${req.path}`,
            },
        })
    }
}

/**
 * 统一错误处理。
 * 关键约束：不向外暴露堆栈，不泄漏上游密钥。
 */
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    const requestId = res.locals['requestId']

    // Body 解析失败：express.json() 在 JSON 非法时抛出的 SyntaxError
    if (err instanceof SyntaxError && 'body' in err) {
        logger.warn('invalid json body', { requestId })
        res.status(400).json({
            error: {
                code: ErrorCode.VALIDATION_ERROR,
                message: '请求体不是合法的 JSON',
            },
        })
        return
    }

    if (err instanceof ZodError) {
        logger.warn('validation failed', { requestId, issues: err.issues })
        res.status(400).json({
            error: {
                code: ErrorCode.VALIDATION_ERROR,
                message: '请求参数校验失败',
                details: err.issues.map((issue) => ({
                    path: issue.path.join('.'),
                    message: issue.message,
                })),
            },
        })
        return
    }

    if (err instanceof AppError) {
        logger.warn('app error', { requestId, code: err.code, message: err.message })
        res.status(err.statusCode).json({
            error: {
                code: err.code,
                message: err.message,
                ...(err.details !== undefined ? { details: err.details } : {}),
            },
        })
        return
    }

    logger.error('unhandled error', {
        requestId,
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
    })
    res.status(500).json({
        error: {
            code: ErrorCode.INTERNAL_ERROR,
            message: '服务器内部错误',
        },
    })
}

export const middleware = {
    attachRequestId,
    requestLogger,
    notFoundHandler,
    errorHandler,
}
