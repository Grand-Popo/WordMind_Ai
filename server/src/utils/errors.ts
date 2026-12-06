/** 统一错误码 */
export const ErrorCode = {
    VALIDATION_ERROR: 'VALIDATION_ERROR',
    NOT_FOUND: 'NOT_FOUND',
    CONFLICT: 'CONFLICT',
    RATE_LIMITED: 'RATE_LIMITED',
    UPSTREAM_ERROR: 'UPSTREAM_ERROR',
    INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 统一错误响应体 */
export interface ApiErrorBody {
    error: {
        code: ErrorCodeValue
        message: string
        details?: unknown
    }
}

/** 业务异常基类：所有可预期的错误都继承它 */
export class AppError extends Error {
    readonly statusCode: number
    readonly code: ErrorCodeValue
    readonly details?: unknown

    constructor(
        statusCode: number,
        code: ErrorCodeValue,
        message: string,
        details?: unknown,
    ) {
        super(message)
        this.name = 'AppError'
        this.statusCode = statusCode
        this.code = code
        this.details = details
    }
}

/** 参数校验失败 */
export class ValidationError extends AppError {
    constructor(message: string, details?: unknown) {
        super(400, ErrorCode.VALIDATION_ERROR, message, details)
        this.name = 'ValidationError'
    }
}

/** 资源不存在 */
export class NotFoundError extends AppError {
    constructor(message = '资源不存在', details?: unknown) {
        super(404, ErrorCode.NOT_FOUND, message, details)
        this.name = 'NotFoundError'
    }
}

/** 上游（模型服务）异常 */
export class UpstreamError extends AppError {
    constructor(message = '上游服务异常', details?: unknown) {
        super(502, ErrorCode.UPSTREAM_ERROR, message, details)
        this.name = 'UpstreamError'
    }
}

/** 内部错误 */
export class InternalError extends AppError {
    constructor(message = '服务器内部错误', details?: unknown) {
        super(500, ErrorCode.INTERNAL_ERROR, message, details)
        this.name = 'InternalError'
    }
}
