import { config } from '@/config'

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_WEIGHT: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
}

function currentLevel(): LogLevel {
    const raw = config.app.logLevel.toLowerCase()
    if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
        return raw
    }
    return 'info'
}

function shouldLog(level: LogLevel): boolean {
    return LEVEL_WEIGHT[level] >= LEVEL_WEIGHT[currentLevel()]
}

/** 需要脱敏的字段名 */
const SENSITIVE_KEYS = new Set(['apikey', 'api_key', 'authorization', 'password', 'token'])

/** 递归脱敏：日志中禁止出现完整密钥 */
function sanitize(value: unknown, depth = 0): unknown {
    if (depth > 4 || value === null || typeof value !== 'object') {
        return value
    }

    if (Array.isArray(value)) {
        return value.slice(0, 50).map((item) => sanitize(item, depth + 1))
    }

    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEYS.has(key.toLowerCase())) {
            result[key] = '***REDACTED***'
        } else {
            result[key] = sanitize(item, depth + 1)
        }
    }
    return result
}

/** 结构化 JSON 日志输出 */
function write(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (!shouldLog(level)) {
        return
    }

    const payload = {
        level,
        time: new Date().toISOString(),
        message,
        ...(context ? { context: sanitize(context) } : {}),
    }

    const text = JSON.stringify(payload)
    if (level === 'error') {
        console.error(text)
    } else if (level === 'warn') {
        console.warn(text)
    } else {
        console.log(text)
    }
}

export const logger = {
    debug: (message: string, context?: Record<string, unknown>): void =>
        write('debug', message, context),
    info: (message: string, context?: Record<string, unknown>): void =>
        write('info', message, context),
    warn: (message: string, context?: Record<string, unknown>): void =>
        write('warn', message, context),
    error: (message: string, context?: Record<string, unknown>): void =>
        write('error', message, context),
}
