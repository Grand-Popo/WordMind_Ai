import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import http, { extractErrorMessage } from '@/utils/http'
import { fetchStream } from '@/utils/fetchStream'

/**
 * 内容生成工作流（前端）。
 *
 * 一条工作流要发两次请求：
 *   1. /workflow/start/stream  → 跑前几步，停在审核点（paused）
 *   2. /workflow/resume/stream → 带人工意见继续，直到 completed
 *
 * 所以状态机是：idle → running → paused → running → completed
 */

/** 节点状态 */
export type WorkflowNodeState = 'idle' | 'running' | 'done' | 'waiting'

/** 模板里的节点元数据（后端 /templates 下发，不含 prompt） */
export interface WorkflowNodeMeta {
    id: string
    label: string
    hint: string
    kind: 'llm' | 'review'
}

/** 输入区的字段 */
export interface WorkflowField {
    key: string
    label: string
    placeholder: string
    sample: string
    maxLength: number
    required: boolean
    rows: number
}

/** 模板 */
export interface WorkflowTemplate {
    id: string
    name: string
    description: string
    fields: WorkflowField[]
    nodes: WorkflowNodeMeta[]
}

/** 中间产物 */
export interface WorkflowIntermediate {
    nodeId: string
    label: string
    value: string
}

interface TemplateListResponse {
    templates: WorkflowTemplate[]
}

/** 把网络来的任意值收窄成对象 */
function toRecord(data: unknown): Record<string, unknown> {
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
}

function toText(value: unknown): string {
    return typeof value === 'string' ? value : ''
}

export const useWorkflowStore = defineStore('workflow', () => {
    /* ---------- 模板 ---------- */
    const templates = ref<WorkflowTemplate[]>([])
    const activeId = ref('')
    const loadingTemplates = ref(false)

    /* ---------- 表单值：字段 key → 用户输入 ---------- */
    const values = reactive<Record<string, string>>({})

    /* ---------- 执行状态 ---------- */
    const running = ref(false)
    const paused = ref(false)
    const threadId = ref('')
    const result = ref('')
    /** 最终节点的流式缓冲（completed 后用 result 覆盖） */
    const streamBuffer = ref('')
    const intermediates = ref<WorkflowIntermediate[]>([])
    const error = ref('')

    /** 每个节点的状态：idle / running / done / waiting */
    const nodeStates = reactive<Record<string, WorkflowNodeState>>({})
    /** 每个节点的输出预览 */
    const nodeOutputs = reactive<Record<string, string>>({})

    let abortController: AbortController | null = null

    const activeTemplate = computed(() =>
        templates.value.find((item) => item.id === activeId.value),
    )

    /** 当前阶段，视图用它决定显示什么 */
    const phase = computed<'idle' | 'running' | 'paused' | 'completed'>(() => {
        if (running.value) {
            return 'running'
        }
        if (paused.value) {
            return 'paused'
        }
        return result.value.length > 0 ? 'completed' : 'idle'
    })

    /** 当前预览文本：执行中显示流式缓冲，完成后显示结果 */
    const previewText = computed(() => (result.value.length > 0 ? result.value : streamBuffer.value))

    /** 必填字段是否都填了（决定「开始执行」按钮是否可点） */
    const canStart = computed(() => {
        const template = activeTemplate.value
        if (!template || running.value) {
            return false
        }
        return template.fields.every(
            (field) => !field.required || (values[field.key] ?? '').trim().length > 0,
        )
    })

    /** 重置表单值：切模板时按新模板的字段初始化 */
    function resetValues(template: WorkflowTemplate | undefined): void {
        for (const key of Object.keys(values)) {
            delete values[key]
        }
        if (!template) {
            return
        }
        for (const field of template.fields) {
            values[field.key] = ''
        }
    }

    /** 填入示例：每个字段各自填自己的 sample */
    function fillSamples(): void {
        const template = activeTemplate.value
        if (!template) {
            return
        }
        for (const field of template.fields) {
            values[field.key] = field.sample
        }
    }

    /** 把某模板的节点全部重置为 idle */
    function resetNodes(template: WorkflowTemplate | undefined): void {
        for (const key of Object.keys(nodeStates)) {
            delete nodeStates[key]
        }
        for (const key of Object.keys(nodeOutputs)) {
            delete nodeOutputs[key]
        }
        if (!template) {
            return
        }
        for (const node of template.nodes) {
            nodeStates[node.id] = 'idle'
        }
    }

    /** 拉模板列表 */
    async function loadTemplates(): Promise<boolean> {
        loadingTemplates.value = true
        try {
            const res = await http.get<TemplateListResponse>('/workflow/templates')
            templates.value = res.data.templates
            if (!activeId.value && templates.value.length > 0) {
                selectTemplate(templates.value[0]?.id ?? '')
            }
            error.value = ''
            return true
        } catch (err) {
            error.value = extractErrorMessage(err)
            return false
        } finally {
            loadingTemplates.value = false
        }
    }

    /** 切换模板：清掉上一次的执行状态与表单值 */
    function selectTemplate(id: string): void {
        stop()
        activeId.value = id
        result.value = ''
        streamBuffer.value = ''
        intermediates.value = []
        threadId.value = ''
        paused.value = false
        running.value = false
        error.value = ''
        resetValues(activeTemplate.value)
        resetNodes(activeTemplate.value)
    }

    /** 清空当前结果，保留模板与表单值 */
    function resetRun(): void {
        stop()
        result.value = ''
        streamBuffer.value = ''
        intermediates.value = []
        threadId.value = ''
        paused.value = false
        running.value = false
        error.value = ''
        resetNodes(activeTemplate.value)
    }

    // 缓冲区 + rAF 节流，避免每个 token 都触发渲染
    let pending = ''
    let frameId: number | null = null

    const flushNow = (): void => {
        if (frameId !== null) {
            cancelAnimationFrame(frameId)
            frameId = null
        }
        if (pending) {
            streamBuffer.value += pending
            pending = ''
        }
    }

    const scheduleFlush = (): void => {
        if (frameId !== null) {
            return
        }
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            flushNow()
            return
        }
        frameId = requestAnimationFrame(() => {
            frameId = null
            if (pending) {
                streamBuffer.value += pending
                pending = ''
            }
        })
    }

    /** 统一处理业务事件（start 和 resume 共用） */
    function handleEvent(event: string, data: unknown): void {
        const payload = toRecord(data)

        if (event === 'start') {
            threadId.value = toText(payload['threadId'])
            return
        }

        if (event === 'node_start') {
            const nodeId = toText(payload['nodeId'])
            if (nodeId) {
                nodeStates[nodeId] = 'running'
            }
            return
        }

        if (event === 'node_done') {
            const nodeId = toText(payload['nodeId'])
            if (nodeId) {
                nodeStates[nodeId] = 'done'
                nodeOutputs[nodeId] = toText(payload['preview'])
            }
            return
        }

        if (event === 'paused') {
            flushNow()
            running.value = false
            paused.value = true
            threadId.value = toText(payload['threadId']) || threadId.value
            const nextNode = toText(payload['nextNode'])
            if (nextNode) {
                // review 节点在 interrupt 之前已经发过 node_start，这里必须覆盖成 waiting
                nodeStates[nextNode] = 'waiting'
            }
            const list = payload['intermediates']
            intermediates.value = Array.isArray(list)
                ? (list as WorkflowIntermediate[]).filter(
                    (item) => typeof item === 'object' && item !== null,
                )
                : []
            return
        }

        if (event === 'completed') {
            flushNow()
            running.value = false
            paused.value = false
            result.value = toText(payload['result'])
            streamBuffer.value = ''
            for (const key of Object.keys(nodeStates)) {
                if (nodeStates[key] !== 'done') {
                    nodeStates[key] = 'done'
                }
            }
            return
        }

        if (event === 'error') {
            flushNow()
            running.value = false
            paused.value = false
            error.value = toText(payload['errorMessage']) || '工作流执行失败，请重试'
        }
    }

    /** 发起一次 SSE 请求（start / resume 共用） */
    async function request(url: string, body: Record<string, unknown>): Promise<void> {
        const controller = new AbortController()
        abortController = controller

        try {
            await fetchStream(
                url,
                body,
                {
                    onToken: (token) => {
                        pending += token
                        scheduleFlush()
                    },
                    onEvent: (event, data) => {
                        handleEvent(event, data)
                    },
                    onError: (data) => {
                        flushNow()
                        running.value = false
                        error.value = data.errorMessage ?? '请求失败，请重试'
                    },
                },
                controller.signal,
            )
        } catch (err) {
            if ((err as Error).name !== 'AbortError') {
                error.value = '请求中断，请重试'
            }
        } finally {
            flushNow()
            if (abortController === controller) {
                abortController = null
                if (running.value) {
                    running.value = false
                }
            }
        }
    }

    /** 启动工作流 */
    async function start(): Promise<boolean> {
        const template = activeTemplate.value
        if (!template || running.value) {
            return false
        }
        if (!canStart.value) {
            error.value = '请先填写必填项'
            return false
        }

        // 组装表单值，并按模板限长做一次本地校验
        const inputs: Record<string, string> = {}
        for (const field of template.fields) {
            const value = (values[field.key] ?? '').trim()
            if (value.length > field.maxLength) {
                error.value = `「${field.label}」过长（最多 ${field.maxLength} 字）`
                return false
            }
            inputs[field.key] = value
        }

        resetNodes(template)
        result.value = ''
        streamBuffer.value = ''
        intermediates.value = []
        paused.value = false
        error.value = ''
        running.value = true

        await request('/api/v1/workflow/start/stream', {
            workflowId: template.id,
            inputs,
        })
        return true
    }

    /** 带人工意见继续 */
    async function resume(feedback: string): Promise<boolean> {
        const template = activeTemplate.value
        if (!template || !paused.value || running.value) {
            return false
        }

        paused.value = false
        running.value = true
        error.value = ''

        await request('/api/v1/workflow/resume/stream', {
            workflowId: template.id,
            threadId: threadId.value,
            feedback: feedback.trim(),
        })
        return true
    }

    /** 中止当前请求 */
    function stop(): void {
        abortController?.abort()
        abortController = null
        running.value = false
    }

    return {
        templates,
        loadingTemplates,
        activeId,
        activeTemplate,
        values,
        running,
        paused,
        phase,
        threadId,
        result,
        streamBuffer,
        previewText,
        intermediates,
        error,
        nodeStates,
        nodeOutputs,
        canStart,
        loadTemplates,
        selectTemplate,
        resetRun,
        fillSamples,
        start,
        resume,
        stop,
    }
})