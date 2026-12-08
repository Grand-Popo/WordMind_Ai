import { Annotation, END, START, StateGraph, interrupt } from '@langchain/langgraph'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { createChatModel } from '@/services/model'
import type { WorkflowDef, WorkflowNodeDef } from '@/services/workflow/defs'
import { checkpointer } from '@/services/workflow/checkpointer'

/**
 * 按模板定义动态建图（课程 4.3）。
 *
 * 与第三章的区别：这里没有「模型决定走哪条边」，
 * 节点的顺序完全由 defs.ts 里的 nodes 数组决定，边是写死的。
 *
 * 4 个模板共用一套 State：
 *   inputs   用户填的表单（key → 值）
 *   outputs  各节点的输出（按 outputKey 存成字典）
 *   feedback 人工审核意见（interrupt 恢复时写入）
 */

/** 工作流状态（所有模板共用） */
const WorkflowState = Annotation.Root({
    inputs: Annotation<Record<string, string>, Record<string, string>>({
        reducer: (prev: Record<string, string>, next: Record<string, string>) => ({
            ...prev,
            ...next,
        }),
        default: () => ({}),
    }),
    outputs: Annotation<Record<string, string>, Record<string, string>>({
        reducer: (prev: Record<string, string>, next: Record<string, string>) => ({
            ...prev,
            ...next,
        }),
        default: () => ({}),
    }),
    feedback: Annotation<string, string>({
        reducer: (_prev: string, next: string) => next,
        default: () => '',
    }),
})

/** 状态 Schema 的类型别名 */
type StateDefinitionOf = typeof WorkflowState

/** 节点函数拿到的状态形状 */
export type WorkflowStateShape = StateDefinitionOf['State']

/** 节点函数返回的增量 */
type WorkflowUpdate = StateDefinitionOf['Update']

/**
 * 把 prompt 里的 {{key}} 替换成状态里的值。
 *
 * 查找顺序：表单字段 → feedback → 前面节点的输出。
 * @param template 含 {{key}} 的模板
 * @param state 当前状态
 */
export function renderTemplate(template: string, state: WorkflowStateShape): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_match: string, key: string) => {
        const fromInputs = state.inputs[key]
        if (typeof fromInputs === 'string') {
            return fromInputs
        }
        if (key === 'feedback') {
            return state.feedback.length > 0 ? state.feedback : '（无）'
        }
        return state.outputs[key] ?? ''
    })
}

/**
 * 造一个 llm 节点：调模型 → 把结果写进 outputs[outputKey]。
 * @param node 节点定义
 */
function buildLlmNode(node: WorkflowNodeDef) {
    return async (state: WorkflowStateShape): Promise<WorkflowUpdate> => {
        const outputKey = node.outputKey
        if (!outputKey) {
            return { outputs: {} }
        }

        const model = createChatModel({ temperature: 0.7 })
        const response = await model.invoke([
            new SystemMessage(renderTemplate(node.system ?? '', state)),
            new HumanMessage(renderTemplate(node.user ?? '', state)),
        ])

        const text = typeof response.content === 'string' ? response.content : ''
        return { outputs: { [outputKey]: text } }
    }
}

/**
 * 造一个审核节点：用 interrupt() 暂停，等人工确认后把意见写进 feedback。
 *
 * 两个必须遵守的约束：
 * 1. 节点里不要用 try/catch 包住 interrupt()——它靠抛 GraphInterrupt 生效；
 * 2. interrupt() 之前不要有副作用，恢复时整个节点会从头重跑。
 * @param node 节点定义
 * @param def 所属模板（用于收集中间产物）
 */
function buildReviewNode(node: WorkflowNodeDef, def: WorkflowDef) {
    return async (state: WorkflowStateShape): Promise<WorkflowUpdate> => {
        const intermediates = def.nodes
            .filter((item) => item.kind === 'llm' && item.outputKey)
            .map((item) => ({
                nodeId: item.id,
                label: item.label,
                value: state.outputs[item.outputKey ?? ''] ?? '',
            }))
            .filter((item) => item.value.length > 0)

        // 这部分会随 paused 事件推给前端，审核面板直接用
        const feedback = interrupt({
            nextNode: node.id,
            label: node.label,
            intermediates,
        })

        return { feedback: typeof feedback === 'string' ? feedback : '' }
    }
}

/**
 * 按模板建图并编译。
 *
 * 注意泛型参数：LangGraph 默认把节点名推断成字面量联合类型，
 * 而我们的节点名来自运行时数据（defs.ts），所以显式把节点名类型放宽成 string。
 * @param def 模板定义
 * @returns 编译好的图（带 MemorySaver 存档点）
 */
export function buildWorkflowGraph(def: WorkflowDef) {
    const first = def.nodes[0]
    if (!first) {
        throw new Error(`工作流 ${def.id} 没有定义任何节点`)
    }

    const builder = new StateGraph<
        StateDefinitionOf,
        WorkflowStateShape,
        WorkflowUpdate,
        string
    >(WorkflowState)

    for (const node of def.nodes) {
        builder.addNode(
            node.id,
            node.kind === 'review' ? buildReviewNode(node, def) : buildLlmNode(node),
        )
    }

    builder.addEdge(START, first.id)
    for (let index = 0; index < def.nodes.length - 1; index += 1) {
        const current = def.nodes[index]
        const next = def.nodes[index + 1]
        if (current && next) {
            builder.addEdge(current.id, next.id)
        }
    }
    const last = def.nodes[def.nodes.length - 1]
    if (last) {
        builder.addEdge(last.id, END)
    }

    return builder.compile({ checkpointer })
}
