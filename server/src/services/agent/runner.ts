import { agentGraph, buildAgentInput } from '@/services/agent/graph'
import { getToolLabel } from '@/services/agent/tools'
import { logger } from '@/utils/logger'

/**
 * 执行 Agent，并把 streamEvents 的底层事件翻译成业务事件（课程 3.5 / 3.6）。
 *
 * 为什么要翻译：streamEvents 的 on_tool_start / on_tool_end 带着
 * LangChain 自己的 run_id、ToolMessage 序列化结构，前端不该关心这些。
 */

/** 业务事件 */
export type AgentEvent =
    | {
        type: 'tool_call'
        /** 一次工具执行的唯一 ID，用于和 tool_result 配对 */
        stepId: string
        /** 第几步，从 1 开始 */
        step: number
        toolName: string
        label: string
        args: unknown
        startedAt: number
    }
    | {
        type: 'tool_result'
        stepId: string
        toolName: string
        label: string
        ok: boolean
        result: string
        durationMs: number
    }
    | { type: 'token'; token: string }
    | {
        /** 回答需要重置（工具调用轮次里混进来的过渡正文） */
        type: 'answer_reset'
        /** 重置后的完整回答文本 */
        text: string
    }

/** 一次完整执行的结果 */
export interface AgentRunResult {
    /** 最终回答全文（已经逐个 token 推给前端，这里用于日志与测试） */
    answer: string
    /** 实际执行的工具步数 */
    steps: number
    /** 总耗时（毫秒） */
    durationMs: number
    /** 工具调用次数 */
    toolCalls: number
}

/** 单条工具结果推给前端前的截断长度 */
const RESULT_LIMIT = 4000

/** 单条工具入参推给前端前的截断长度 */
const ARGS_LIMIT = 2000

/**
 * 把工具返回值规整成可读文本。
 *
 * on_tool_end 的 data.output 有两种形态：
 * - 正常的 ToolMessage 实例（content 就是字符串）
 * - 序列化后的 ToolMessage（{ lc: 1, type: 'constructor', kwargs: { content } }），
 *   课程截图里那一大坨 JSON 就是直接把这个对象扔给了前端
 * @param output 工具原始输出
 * @returns 展示用文本
 */
export function normalizeToolOutput(output: unknown): string {
    if (typeof output === 'string') {
        return output
    }
    if (typeof output !== 'object' || output === null) {
        return String(output)
    }

    const record = output as Record<string, unknown>

    // ToolMessage 实例
    const direct = toText(record['content'])
    if (direct !== null) {
        return direct
    }

    // 序列化后的 ToolMessage
    const kwargs = record['kwargs']
    if (typeof kwargs === 'object' && kwargs !== null) {
        const nested = toText((kwargs as Record<string, unknown>)['content'])
        if (nested !== null) {
            return nested
        }
    }

    try {
        return JSON.stringify(output)
    } catch {
        return String(output)
    }
}

/** content 可能是字符串，也可能是 [{ type: 'text', text }] 这种块数组 */
function toText(content: unknown): string | null {
    if (typeof content === 'string') {
        return content
    }
    if (!Array.isArray(content)) {
        return null
    }
    const parts: string[] = []
    for (const block of content) {
        if (typeof block === 'string') {
            parts.push(block)
            continue
        }
        if (typeof block === 'object' && block !== null) {
            const text = (block as Record<string, unknown>)['text']
            if (typeof text === 'string') {
                parts.push(text)
            }
        }
    }
    return parts.length > 0 ? parts.join('') : null
}

/** 入参序列化：失败时不抛错 */
function serializeArgs(args: unknown): unknown {
    try {
        const text = JSON.stringify(args ?? {})
        if (text.length <= ARGS_LIMIT) {
            return args ?? {}
        }
        return `${text.slice(0, ARGS_LIMIT)}…`
    } catch {
        return {}
    }
}

/** 结果截断 */
function clipResult(text: string): string {
    return text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}…` : text
}

/**
 * 数一次模型输出里的工具调用个数。
 *
 * output 可能是 AIMessage 实例，也可能是序列化后的对象，两种都要兼容。
 * @param output on_chat_model_end 的 data.output
 * @returns 工具调用个数
 */
function countToolCalls(output: unknown): number {
    if (typeof output !== 'object' || output === null) {
        return 0
    }
    const record = output as Record<string, unknown>

    if (Array.isArray(record['tool_calls'])) {
        return record['tool_calls'].length
    }

    const kwargs = record['kwargs']
    if (typeof kwargs === 'object' && kwargs !== null) {
        const nested = (kwargs as Record<string, unknown>)['tool_calls']
        if (Array.isArray(nested)) {
            return nested.length
        }
    }
    return 0
}

/**
 * 执行一次 Agent 任务。
 * @param task 用户任务
 * @param onEvent 业务事件回调（路由层在这里写 SSE）
 * @param signal 中断信号：前端断连时用它提前结束
 * @returns 执行结果汇总
 */
export async function runAgent(
    task: string,
    onEvent: (event: AgentEvent) => void,
    signal?: AbortSignal,
): Promise<AgentRunResult> {
    const startedAt = Date.now()

    let answer = ''
    let toolCalls = 0

    /** 当前正在流式输出的那次模型调用的 run_id */
    let streamRunId = ''
    /** 这一次模型调用已经推送给前端的字符数（用于回滚） */
    let streamChars = 0

    /** run_id → 这次工具执行的上下文，用于配 tool_result */
    const running = new Map<
        string,
        { stepId: string; step: number; toolName: string; label: string; startedAt: number }
    >()

    const stream = agentGraph.streamEvents(buildAgentInput(task), { version: 'v2' })

    for await (const event of stream) {
        if (signal?.aborted) {
            break
        }

        const type = event.event
        const runId = String(event.run_id ?? '')

        if (type === 'on_chat_model_start') {
            streamRunId = runId
            streamChars = 0
            continue
        }

        if (type === 'on_tool_start') {
            toolCalls += 1

            const toolName = String(event.name ?? 'unknown')
            const stepId = runId || `s${toolCalls}`
            const label = getToolLabel(toolName)
            const args = (event.data as { input?: unknown } | undefined)?.input

            running.set(stepId, { stepId, step: toolCalls, toolName, label, startedAt: Date.now() })
            onEvent({
                type: 'tool_call',
                stepId,
                step: toolCalls,
                toolName,
                label,
                args: serializeArgs(args),
                startedAt: Date.now(),
            })
            continue
        }

        if (type === 'on_tool_end') {
            const context = running.get(runId)
            const toolName = String(event.name ?? context?.toolName ?? 'unknown')
            const result = clipResult(
                normalizeToolOutput((event.data as { output?: unknown } | undefined)?.output),
            )
            const durationMs = context ? Date.now() - context.startedAt : 0

            running.delete(runId)
            onEvent({
                type: 'tool_result',
                stepId: context?.stepId ?? runId,
                toolName,
                label: getToolLabel(toolName),
                ok: true,
                result,
                durationMs,
            })
            continue
        }

        if (type === 'on_tool_error') {
            const context = running.get(runId)
            const toolName = String(event.name ?? context?.toolName ?? 'unknown')
            const error = (event.data as { error?: unknown } | undefined)?.error
            const message = error instanceof Error ? error.message : String(error ?? '工具执行失败')

            running.delete(runId)
            onEvent({
                type: 'tool_result',
                stepId: context?.stepId ?? runId,
                toolName,
                label: getToolLabel(toolName),
                ok: false,
                result: message,
                durationMs: context ? Date.now() - context.startedAt : 0,
            })
            continue
        }

        if (type === 'on_chat_model_stream') {
            const chunk = (
                event.data as
                | { chunk?: { content?: unknown; tool_call_chunks?: unknown[] } }
                | undefined
            )?.chunk
            if (!chunk) {
                continue
            }
            // 工具决策阶段也会触发这个事件，必须过滤掉，否则前端会看到一堆空 token
            if (Array.isArray(chunk.tool_call_chunks) && chunk.tool_call_chunks.length > 0) {
                continue
            }
            const text = toText(chunk.content)
            if (!text) {
                continue
            }
            answer += text
            streamChars += text.length
            onEvent({ type: 'token', token: text })
            continue
        }

        if (type === 'on_chat_model_end') {
            const output = (event.data as { output?: unknown } | undefined)?.output
            const hasToolCalls = countToolCalls(output) > 0

            // 这一轮既输出了正文、又要调工具：正文是「过渡话术」，必须撤回
            if (hasToolCalls && streamChars > 0 && runId === streamRunId) {
                answer = answer.slice(0, Math.max(0, answer.length - streamChars))
                logger.info('丢弃工具调用轮次里的过渡正文', { chars: streamChars })
                onEvent({ type: 'answer_reset', text: answer })
            }
            streamChars = 0
            continue
        }
    }

    const result: AgentRunResult = {
        answer,
        steps: toolCalls,
        toolCalls,
        durationMs: Date.now() - startedAt,
    }
    logger.info('agent run finished', {
        toolCalls: result.toolCalls,
        durationMs: result.durationMs,
        answerChars: result.answer.length,
    })
    return result
}