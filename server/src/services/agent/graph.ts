import { Annotation, END, START, StateGraph, messagesStateReducer } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import { createChatModel } from '@/services/model'
import { agentTools, TOOL_CATALOG } from '@/services/agent/tools'

/**
 * 任务执行 Agent 的 LangGraph 图（课程 3.4）。
 *
 *   START → agent ⇄ tools → END
 *              ↘ cap_tools → finalize → END
 *
 * agent 节点让模型决定「继续调工具」还是「直接回答」；
 * 到达步数上限时先把未执行的工具调用补成结果消息，
 * 再让模型用已有信息收尾。
 */

/** 最大执行步数（课程 3.4：8~10 步通常够用） */
export const MAX_AGENT_STEPS = 8

/** 工具清单（拼进 System Prompt） */
const TOOL_LINES = TOOL_CATALOG.map(
    (item) => `- ${item.name}（${item.label}）：${item.description}`,
).join('\n')

/**
 * Agent 的 System Prompt（课程 3.8）。
 * 必须写清三件事：有哪些工具、工作原则、何时停止。
 */
export const AGENT_SYSTEM = `你是 WorkMind AI 任务助手，负责把用户的复杂任务拆成若干步骤，调用工具一步步完成。

可用工具：
${TOOL_LINES}

工作原则：
1. 先想清楚任务需要哪些信息，再决定调用哪些工具；能一步做完的不要拆成两步
2. 按最少的工具调用完成任务，不要为了「更全面」重复查同一个东西
3. 公司内部制度、报销标准、请假规则一律用 read_doc 查知识库，不要凭常识编
4. 涉及金额、天数、比例的计算必须用 calculate，不要心算
5. 涉及「今天」「X 天后」的日期必须用 get_date，不要猜
6. 拿到足够信息后立刻给出最终回答，不要继续无谓的工具调用
7. 工具返回「失败」「不可用」时，如实告诉用户缺什么，不要假装成功
8. 最终回答用中文，条理清晰；不要复述工具的原始 JSON
9. 能产出成果的任务（写大纲、写报告、写方案、写总结、写课件稿），必须用 write_report 落成文件，不要只在对话里说「我可以帮你写一份」；即使用户给的信息不全，也先按通用结构生成一份带占位说明的初稿并存档，再用一两句话说明要点、列出需要用户补充什么，而不是先反问、什么都不产出`

/** Agent 状态：消息列表 + 已执行步数 */
const AgentState = Annotation.Root({
    messages: Annotation<BaseMessage[], BaseMessage[]>({
        reducer: messagesStateReducer,
        default: () => [],
    }),
    steps: Annotation<number, number>({
        reducer: (_prev: number, next: number) => next,
        default: () => 0,
    }),
})

/** Agent 节点：让模型决定下一步 */
async function agentNode(
    state: typeof AgentState.State,
): Promise<{ messages: BaseMessage[]; steps: number }> {
    const model = createChatModel({ temperature: 0 }).bindTools(agentTools)
    const response = await model.invoke([
        new SystemMessage(AGENT_SYSTEM),
        ...state.messages,
    ])
    return { messages: [response], steps: state.steps + 1 }
}

/**
 * 达到步数上限时，把未执行的工具调用补成「未执行」结果。
 *
 * 不能直接跳到 finalize：OpenAI 兼容接口要求每条带 tool_calls 的
 * AIMessage 后面必须跟对应 tool_call_id 的 ToolMessage，否则直接 400。
 */
async function capToolsNode(
    state: typeof AgentState.State,
): Promise<{ messages: BaseMessage[] }> {
    const last = state.messages[state.messages.length - 1]
    const toolCalls = (last as { tool_calls?: { id?: string }[] } | undefined)?.tool_calls ?? []

    const messages = toolCalls.map(
        (call) =>
            new ToolMessage({
                content: `已达到本任务的最大执行步数（${MAX_AGENT_STEPS} 步），该工具没有执行。请基于已经拿到的信息给出最终回答。`,
                tool_call_id: call.id ?? '',
            }),
    )
    return { messages }
}

/** 收尾节点：步数用尽后，不再给工具，直接让模型总结 */
async function finalizeNode(
    state: typeof AgentState.State,
): Promise<{ messages: BaseMessage[] }> {
    const model = createChatModel({ temperature: 0 })
    const response = await model.invoke([
        new SystemMessage(
            `${AGENT_SYSTEM}\n\n注意：本次任务已经达到最大执行步数（${MAX_AGENT_STEPS} 步）。请直接基于已经获得的信息给出最终回答，不要再调用任何工具；信息不足的部分要明确说明。`,
        ),
        ...state.messages,
    ])
    return { messages: [response] }
}

/** 取最后一条消息里待执行的工具调用数 */
function pendingToolCalls(state: typeof AgentState.State): number {
    const last = state.messages[state.messages.length - 1]
    const toolCalls = (last as { tool_calls?: unknown[] } | undefined)?.tool_calls
    return Array.isArray(toolCalls) ? toolCalls.length : 0
}

/**
 * 路由：有工具调用 → tools；到上限 → cap_tools；否则结束。
 */
function routeAfterAgent(
    state: typeof AgentState.State,
): 'tools' | 'cap_tools' | '__end__' {
    const hasTools = pendingToolCalls(state) > 0

    if (state.steps >= MAX_AGENT_STEPS) {
        return hasTools ? 'cap_tools' : '__end__'
    }
    return hasTools ? 'tools' : '__end__'
}

/** 构建并编译 Agent 图 */
export function buildAgentGraph() {
    return new StateGraph(AgentState)
        .addNode('agent', agentNode)
        .addNode('tools', new ToolNode(agentTools))
        .addNode('cap_tools', capToolsNode)
        .addNode('finalize', finalizeNode)
        .addEdge(START, 'agent')
        .addConditionalEdges('agent', routeAfterAgent, {
            tools: 'tools',
            cap_tools: 'cap_tools',
            __end__: END,
        })
        .addEdge('tools', 'agent')
        .addEdge('cap_tools', 'finalize')
        .addEdge('finalize', END)
        .compile()
}

/** 全局单例：图本身无状态，每次执行传入新的 messages 即可 */
export const agentGraph = buildAgentGraph()

/**
 * 把用户任务包装成图的输入。
 * @param task 任务描述
 */
export function buildAgentInput(task: string): { messages: BaseMessage[]; steps: number } {
    return { messages: [new HumanMessage(task)], steps: 0 }
}