import type { ErrorCodeValue } from './http'

/** SSE 事件类型 */
export type StreamEventName =
    | 'token'
    | 'status'
    | 'sources'
    | 'step'
    | 'tool'
    | 'source'
    | 'approval'
    | 'cache_hit'
    | 'start'
    | 'tool_call'
    | 'tool_result'
    | 'done'
    | 'error'
    | 'answer_reset'
    | 'node_start'
    | 'node_done'
    | 'paused'
    | 'completed'
    | 'plan'
    | 'approver_start'
    | 'approver_done'
    | 'message'
    | 'final'

/** done 事件数据 */
export interface StreamDoneData {
    fromCache?: boolean
    inputTokens?: number
    outputTokens?: number
    /** Prompt 调试用来显示本次响应耗时 */
    latencyMs?: number
}

/** error 事件数据 */
export interface StreamErrorData {
    errorCode?: ErrorCodeValue
    errorMessage?: string
}

/** 回调集合 */
export interface StreamCallbacks {
    /** 文本增量 */
    onToken?: (token: string) => void
    /** 通用事件分发 */
    onEvent?: (event: StreamEventName, data: unknown) => void
    /** 正常结束 */
    onDone?: (data: StreamDoneData) => void
    /** 异常结束 */
    onError?: (data: StreamErrorData) => void
}

/** 流式请求的请求体 */
export interface StreamRequestBody {
    message: string
    sessionId: string
    role?: string
    userId?: string
}

/**
 * SSE 流式请求。
 *
 * 不用 axios：axios 会等响应结束才返回，无法逐 chunk 消费。
 * 用原生 fetch + ReadableStream 手动解析 SSE 帧。
 */
export async function fetchStream<TBody extends object = StreamRequestBody>(
    url: string,
    body: TBody,
    callbacks: StreamCallbacks,
    signal?: AbortSignal,
): Promise<void> {
    let response: Response

    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal,
        })
    } catch (error) {
        if ((error as Error).name === 'AbortError') {
            throw error
        }
        callbacks.onError?.({
            errorCode: 'INTERNAL_ERROR',
            errorMessage: '无法连接服务器，请确认后端已启动',
        })
        return
    }

    if (!response.ok || !response.body) {
        let message = `请求失败（HTTP ${response.status}）`
        try {
            const data = (await response.json()) as ApiErrorShape
            if (data?.error?.message) {
                message = data.error.message
            }
        } catch {
            // 响应体不是 JSON，保留默认提示
        }
        callbacks.onError?.({
            errorCode: 'INTERNAL_ERROR',
            errorMessage: message,
        })
        return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
        while (true) {
            const { value, done } = await reader.read()
            if (done) {
                break
            }

            buffer += decoder.decode(value, { stream: true })

            // SSE 以空行（\n\n）分隔帧
            const frames = buffer.split('\n\n')
            buffer = frames.pop() ?? ''

            for (const frame of frames) {
                if (!frame.trim()) {
                    continue
                }

                let event: StreamEventName = 'token'
                const dataLines: string[] = []

                for (const line of frame.split('\n')) {
                    if (line.startsWith('event:')) {
                        event = line.slice(6).trim() as StreamEventName
                    } else if (line.startsWith('data:')) {
                        dataLines.push(line.slice(5).trim())
                    }
                }

                if (dataLines.length === 0) {
                    continue
                }

                const raw = dataLines.join('\n')
                let data: unknown
                try {
                    data = JSON.parse(raw)
                } catch {
                    data = raw
                }

                switch (event) {
                    case 'token': {
                        const payload = data as { token?: string }
                        if (payload.token) {
                            callbacks.onToken?.(payload.token)
                        }
                        break
                    }
                    case 'done': {
                        callbacks.onDone?.(data as StreamDoneData)
                        break
                    }
                    case 'error': {
                        callbacks.onError?.(data as StreamErrorData)
                        break
                    }
                    default: {
                        callbacks.onEvent?.(event, data)
                        break
                    }
                }
            }
        }
    } catch (error) {
        if ((error as Error).name === 'AbortError') {
            throw error
        }
        callbacks.onError?.({
            errorCode: 'INTERNAL_ERROR',
            errorMessage: '流式连接中断，请重试',
        })
    } finally {
        reader.releaseLock()
    }
}

/** 内部：错误响应体形状 */
interface ApiErrorShape {
    error?: {
        code?: ErrorCodeValue
        message?: string
    }
}
