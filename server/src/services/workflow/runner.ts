import { Command } from '@langchain/langgraph'
import { buildWorkflowGraph } from '@/services/workflow/graph'
import type { WorkflowDef } from '@/services/workflow/defs'
import { logger } from '@/utils/logger'

/**
 * 工作流执行层：跑图、翻译事件、判断「暂停」还是「完成」。
 *
 * 为什么暂停判断要放在「流结束后」而不是事件里：
 * interrupt() 是靠抛 GraphInterrupt 停下的，没有专门的 SSE 事件，
 * 只能等 streamEvents 结束，再用 getState().next 判断。
 */

/** 中间产物（审核面板展示用） */
export interface WorkflowIntermediate {
    nodeId: string
    label: string
    value: string
}

/** 业务事件 */
export type WorkflowEvent =
    | { type: 'node_start'; nodeId: string; label: string }
    | { type: 'node_done'; nodeId: string; label: string; preview: string }
    | {
          type: 'paused'
          threadId: string
          nextNode: string
          label: string
          intermediates: WorkflowIntermediate[]
      }
    | { type: 'completed'; threadId: string; result: string }
    | { type: 'token'; token: string }

/** 执行参数 */
export interface WorkflowRunOptions {
    def: WorkflowDef
    threadId: string
    /** 启动时传表单值；恢复时不传 */
    inputs?: Record<string, string>
    /** 恢复时传人工意见；启动时不传 */
    feedback?: string
    onEvent: (event: WorkflowEvent) => void
    signal?: AbortSignal
}

/** 编译好的图缓存：同一个模板只建一次 */
const graphCache = new Map<string, ReturnType<typeof buildWorkflowGraph>>()

/**
 * 取（或首次创建）模板对应的图。
 * @param def 模板定义
 */
function graphOf(def: WorkflowDef) {
    const cached = graphCache.get(def.id)
    if (cached) {
        return cached
    }
    const graph = buildWorkflowGraph(def)
    graphCache.set(def.id, graph)
    return graph
}

/** 图配置：thread_id 是恢复时找回存档的钥匙 */
function configOf(threadId: string) {
    return { configurable: { thread_id: threadId } }
}

/** 节点 id → 中文标签 */
function nodeLabel(def: WorkflowDef, nodeId: string): string {
    return def.nodes.find((node) => node.id === nodeId)?.label ?? nodeId
}

/**
 * 从节点输出里取一段可展示的预览文本。
 *
 * 节点返回的是增量对象，例如 { outputs: { highlights: '• ...' } }，
 * 结构不固定，所以递归找第一个非空字符串。
 * @param output 节点输出
 * @param limit 截断长度
 */
export function extractPreview(output: unknown, limit = 200): string {
    const pick = (value: unknown): string => {
        if (typeof value === 'string') {
            return value
        }
        if (typeof value !== 'object' || value === null) {
            return ''
        }
        for (const inner of Object.values(value as Record<string, unknown>)) {
            const text = pick(inner)
            if (text.trim()) {
                return text
            }
        }
        return ''
    }

    const text = pick(output).trim()
    return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** 从状态里安全取出 outputs 字典 */
function outputsOf(values: unknown): Record<string, string> {
    if (typeof values !== 'object' || values === null) {
        return {}
    }
    const outputs = (values as { outputs?: unknown }).outputs
    if (typeof outputs !== 'object' || outputs === null) {
        return {}
    }
    return outputs as Record<string, string>
}

/**
 * 执行一次工作流。
 *
 * 两种用法：
 * - 启动：传 inputs，跑到 review 节点暂停（发 paused 事件）
 * - 恢复：传 feedback，从暂停处继续，直到 completed
 * @param options 执行参数
 */
export async function executeWorkflow(options: WorkflowRunOptions): Promise<void> {
    const { def, threadId, onEvent, signal } = options
    const graph = graphOf(def)
    const config = configOf(threadId)

    // 最后一个 llm 节点负责流式输出最终结果，其它节点的 token 不推
    const lastLlm = [...def.nodes].reverse().find((node) => node.kind === 'llm')
    const nodeIds = new Set(def.nodes.map((node) => node.id))
    let activeNode = ''

    const streamInput =
        options.inputs !== undefined
            ? { inputs: options.inputs }
            : new Command({ resume: options.feedback ?? '' })

    const stream = graph.streamEvents(streamInput, { ...config, version: 'v2' })

    for await (const event of stream) {
        if (signal?.aborted) {
            break
        }

        const nodeId = String(event.name ?? '')

        if (event.event === 'on_chain_start' && nodeIds.has(nodeId)) {
            activeNode = nodeId
            onEvent({ type: 'node_start', nodeId, label: nodeLabel(def, nodeId) })
            continue
        }

        if (event.event === 'on_chain_end' && nodeIds.has(nodeId)) {
            onEvent({
                type: 'node_done',
                nodeId,
                label: nodeLabel(def, nodeId),
                preview: extractPreview((event.data as { output?: unknown } | undefined)?.output),
            })
            continue
        }

        if (event.event === 'on_chat_model_stream' && lastLlm && activeNode === lastLlm.id) {
            const chunk = (event.data as { chunk?: { content?: unknown } } | undefined)?.chunk
            const text = typeof chunk?.content === 'string' ? chunk.content : ''
            if (text) {
                onEvent({ type: 'token', token: text })
            }
        }
    }

    if (signal?.aborted) {
        return
    }

    // 流结束不等于跑完：interrupt 停下的图，getState().next 里还有下一个节点
    const snapshot = await graph.getState(config)
    const next = Array.isArray(snapshot.next) ? snapshot.next : []

    if (next.length > 0) {
        const nextNode = String(next[0])
        const tasks = snapshot.tasks ?? []
        const interrupted = tasks.find((task) => (task.interrupts?.length ?? 0) > 0)
        const payload = interrupted?.interrupts?.[0]?.value as
            | { intermediates?: WorkflowIntermediate[] }
            | undefined

        onEvent({
            type: 'paused',
            threadId,
            nextNode,
            label: nodeLabel(def, nextNode),
            intermediates: payload?.intermediates ?? [],
        })
        logger.info('workflow paused', { workflow: def.id, threadId, nextNode })
        return
    }

    const result = outputsOf(snapshot.values)[def.resultKey] ?? ''
    onEvent({ type: 'completed', threadId, result })
    logger.info('workflow completed', { workflow: def.id, threadId, chars: result.length })
}

/**
 * 判断某个 thread 是否停在审核节点。
 * 恢复前用它区分「真的暂停了」和「thread 不存在/已过期」。
 * @param def 模板定义
 * @param threadId 会话 id
 */
export async function isPaused(def: WorkflowDef, threadId: string): Promise<boolean> {
    const graph = graphOf(def)
    const snapshot = await graph.getState(configOf(threadId))
    return (snapshot.next?.length ?? 0) > 0
}
