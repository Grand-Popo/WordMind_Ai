import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { fetchStream } from '@/utils/fetchStream'

/**
 * 任务执行 Agent（前端）。
 *
 * 一条任务的生命周期：
 *   running → 收到 tool_call 就加一步 → 收到 tool_result 把该步改成完成
 *           → token 逐字追加最终回答 → done 收尾
 *
 * 步骤与结果的匹配用 stepId（后端给的 run_id），
 * 不用索引：并行工具调用时返回顺序不固定（课程 3.11）。
 */

/** 单步状态 */
export type AgentStepStatus = 'running' | 'done' | 'error'

/** 一步工具执行 */
export interface AgentStep {
    stepId: string
    /** 第几步，从 1 开始 */
    step: number
    toolName: string
    /** 中文标签，如「数学计算」 */
    label: string
    /** 工具入参（后端已序列化） */
    args: unknown
    /** 工具结果文本 */
    result: string
    status: AgentStepStatus
    /** 该步开始时间戳 */
    startedAt: number
    /** 执行耗时（毫秒） */
    durationMs: number
}

/** 一次任务 */
export interface AgentTask {
    id: string
    text: string
    startedAt: number
    durationMs: number
    steps: AgentStep[]
    /** 最终回答（流式追加） */
    answer: string
    status: 'running' | 'done' | 'error'
    error: string
    toolCalls: number
}

/** 任务长度上限，与后端 runSchema 一致 */
const MAX_TASK_LENGTH = 2000

/** 把网络来的任意值规整成对象 */
function toRecord(data: unknown): Record<string, unknown> {
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
}

function toText(value: unknown): string {
    return typeof value === 'string' ? value : ''
}

function toNumber(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export const useAgentStore = defineStore('agent', () => {
    /** 任务列表，最新的在最后 */
    const tasks = ref<AgentTask[]>([])
    /** 是否有任务正在执行 */
    const running = computed(() => tasks.value.some((task) => task.status === 'running'))

    let abortController: AbortController | null = null
    let sequence = 0

    /**
     * 跑一个任务。
     * @param text 任务描述
     * @returns 是否成功发起（本地校验失败返回 false）
     */
    async function run(text: string): Promise<boolean> {
        const trimmed = text.trim()
        if (trimmed.length === 0 || running.value) {
            return false
        }
        if (trimmed.length > MAX_TASK_LENGTH) {
            return false
        }

        sequence += 1
        const task: AgentTask = {
            id: `t${sequence}-${Date.now()}`,
            text: trimmed,
            startedAt: Date.now(),
            durationMs: 0,
            steps: [],
            answer: '',
            status: 'running',
            error: '',
            toolCalls: 0,
        }
        tasks.value.push(task)

        // 必须从响应式数组重新取一次：直接持有 push 前的对象，视图不会更新
        const current = tasks.value.at(-1)
        if (!current) {
            return false
        }

        // 缓冲区 + rAF 节流：每个 token 都触发渲染会明显掉帧
        let pending = ''
        let frameId: number | null = null

        const flushNow = (): void => {
            if (frameId !== null) {
                cancelAnimationFrame(frameId)
                frameId = null
            }
            if (pending) {
                current.answer += pending
                pending = ''
            }
        }

        const scheduleFlush = (): void => {
            if (frameId !== null) {
                return
            }
            // 后台标签页里 rAF 不触发，token 会一直堆在缓冲区
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                flushNow()
                return
            }
            frameId = requestAnimationFrame(() => {
                frameId = null
                if (pending) {
                    current.answer += pending
                    pending = ''
                }
            })
        }

        const controller = new AbortController()
        abortController = controller

        try {
            await fetchStream(
                '/api/v1/agent/run',
                { task: trimmed },
                {
                    onToken: (token) => {
                        pending += token
                        scheduleFlush()
                    },
                    onEvent: (event, data) => {
                        if (event === 'answer_reset') {
                            // 后端已经把「过渡正文」扣掉了，这里整体替换并清空缓冲
                            pending = ''
                            if (frameId !== null) {
                                cancelAnimationFrame(frameId)
                                frameId = null
                            }
                            current.answer = toText(toRecord(data)['text'])
                            return
                        }
                        if (event === 'tool_call') {
                            const payload = toRecord(data)
                            current.steps.push({
                                stepId: toText(payload['stepId']) || `s${current.steps.length + 1}`,
                                step: toNumber(payload['step']) || current.steps.length + 1,
                                toolName: toText(payload['toolName']),
                                label: toText(payload['label']) || toText(payload['toolName']),
                                args: payload['args'] ?? {},
                                result: '',
                                status: 'running',
                                startedAt: Date.now(),
                                durationMs: 0,
                            })
                            return
                        }

                        if (event === 'tool_result') {
                            const payload = toRecord(data)
                            const stepId = toText(payload['stepId'])
                            const toolName = toText(payload['toolName'])
                            // 先按 stepId 精确匹配；拿不到 stepId 时退回「最后一个同名且执行中」的步骤
                            const target =
                                current.steps.find((item) => item.stepId === stepId) ??
                                [...current.steps]
                                    .reverse()
                                    .find(
                                        (item) =>
                                            item.toolName === toolName && item.status === 'running',
                                    )

                            if (!target) {
                                return
                            }
                            target.result = toText(payload['result'])
                            target.status = payload['ok'] === false ? 'error' : 'done'
                            target.durationMs = toNumber(payload['durationMs'])
                            return
                        }
                    },
                    onDone: (data) => {
                        flushNow()
                        current.status = 'done'
                        current.durationMs = toNumber(toRecord(data)['durationMs'])
                        current.toolCalls = toNumber(toRecord(data)['toolCalls'])
                        // 兜底：还有没闭合的步骤（理论上不该发生），标成完成
                        for (const step of current.steps) {
                            if (step.status === 'running') {
                                step.status = 'done'
                            }
                        }
                    },
                    onError: (data) => {
                        flushNow()
                        current.status = 'error'
                        current.error = data.errorMessage ?? '任务执行失败，请重试'
                    },
                },
                controller.signal,
            )
        } catch (error) {
            if ((error as Error).name !== 'AbortError') {
                current.status = 'error'
                current.error = '请求中断，请重试'
            }
        } finally {
            flushNow()
            if (current.status === 'running') {
                // 断流（服务重启、网络抖动）时不能一直转圈
                current.status = controller.signal.aborted ? 'error' : 'done'
                if (controller.signal.aborted) {
                    current.error = '任务已停止'
                }
                for (const step of current.steps) {
                    if (step.status === 'running') {
                        step.status = controller.signal.aborted ? 'error' : 'done'
                    }
                }
            }
            if (abortController === controller) {
                abortController = null
            }
        }
        return true
    }

    /** 中止当前任务 */
    function stop(): void {
        abortController?.abort()
        abortController = null
    }

    /** 清空全部任务记录 */
    function clear(): void {
        stop()
        tasks.value = []
    }

    return {
        tasks,
        running,
        run,
        stop,
        clear,
    }
})