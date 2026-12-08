import { randomUUID } from 'node:crypto'
import {
    AIMessage,
    HumanMessage,
    SystemMessage,
    type BaseMessage,
} from '@langchain/core/messages'
import { contentToText, createChatModel, type ChatModel } from '@/services/model'
import { logger } from '@/utils/logger'
import { FORM_TYPE_LABELS, type ErpPayload } from './schema'
import { DIRECTOR_EXPENSE_THRESHOLD, DIRECTOR_LEAVE_THRESHOLD, todayString } from './rules'

/**
 * Multi-Agent 审批流（课程 5.4）。
 *
 * 和第三章的「一个 Agent 多个工具」不同：这里是多个角色、多个人格，共享同一份对话历史。
 *   主管 → 财务 → （大额）总监
 *   主管 → HR  → （长假）总监
 *
 * 每个角色三段式：先提问 → 申请人回答 → 再给批准/驳回结论。
 * 任何一环驳回，整个流程立即停止。
 */

/** 审批角色 id */
export type RoleId = 'manager' | 'finance' | 'hr' | 'director'

/** 审批角色 */
export interface ApproverRole {
    id: RoleId
    name: string
    /** 头像里显示的字，跟课程界面一致 */
    icon: string
    description: string
}

/** 四个角色的人格设定（课程 5.4.3） */
const ROLES: Record<RoleId, ApproverRole> = {
    manager: {
        id: 'manager',
        name: '直属主管',
        icon: '直',
        description: '审核业务必要性与费用合理性',
    },
    finance: {
        id: 'finance',
        name: '财务专员',
        icon: '财',
        description: '审核费用合规性与票据',
    },
    hr: {
        id: 'hr',
        name: 'HR 专员',
        icon: 'HR',
        description: '审核假期类型、天数与余额',
    },
    director: {
        id: 'director',
        name: '部门总监',
        icon: '总',
        description: '大额报销与长假的终审',
    },
}

/** 取角色定义 */
export function getRole(id: RoleId): ApproverRole {
    return ROLES[id]
}

/** 消息类型：提问 / 回答 / 结论 */
export type MessageType = 'question' | 'answer' | 'decision'

/** 一条审批对话消息 */
export interface ApprovalMessage {
    id: string
    /** 发言人：applicant 或某个角色 id */
    from: 'applicant' | RoleId
    fromName: string
    icon: string
    type: MessageType
    content: string
    createdAt: string
}

/** 审批流事件（路由层把它翻译成 SSE 帧） */
export type ApprovalEvent =
    | { type: 'plan'; approvers: ApproverRole[]; totalSteps: number }
    | { type: 'approver_start'; role: ApproverRole }
    | { type: 'message'; message: ApprovalMessage }
    | { type: 'approver_done'; role: ApproverRole; approved: boolean }
    | {
          type: 'final'
          approved: boolean
          status: 'approved' | 'rejected'
          approvedBy: string[]
          rejectedBy: string
          comment: string
      }

/** 审批结果 */
export interface ApprovalResult {
    approved: boolean
    status: 'approved' | 'rejected'
    approvedBy: string[]
    rejectedBy: string
    comment: string
}

/** 运行审批流的参数 */
export interface RunApprovalOptions {
    payload: ErpPayload
    onEvent: (event: ApprovalEvent) => void
    onMessage?: (message: ApprovalMessage) => void
    signal?: AbortSignal
}

/**
 * 根据申请内容动态规划审批角色（课程 5.4.2）。
 * 主管必选；报销加财务，>5000 加总监；请假加 HR，>5 个工作日加总监。
 * @param payload 已标准化的单据
 */
export function planApprovalFlow(payload: ErpPayload): ApproverRole[] {
    const roleIds: RoleId[] = ['manager']

    if (payload.formType === 'expense') {
        roleIds.push('finance')
        if (payload.form.totalAmount > DIRECTOR_EXPENSE_THRESHOLD) {
            roleIds.push('director')
        }
    } else {
        roleIds.push('hr')
        if (payload.form.workdays > DIRECTOR_LEAVE_THRESHOLD) {
            roleIds.push('director')
        }
    }

    return roleIds.map((id) => ROLES[id])
}

/**
 * 审批人的人格 Prompt：把完整表单塞进去，让它看得见申请细节。
 * @param roleId 角色
 * @param payload 单据
 * @param today 今天的日期
 */
function roleSystem(roleId: RoleId, payload: ErpPayload, today: string): string {
    const formText = JSON.stringify(payload.form, null, 2)
    const typeLabel = FORM_TYPE_LABELS[payload.formType]

    if (roleId === 'manager') {
        return `你是「直属主管」，正在审核下属的${typeLabel}。
今天是 ${today}。
申请内容：
${formText}
你的职责：
1. 判断这件事有没有业务必要性，事由是否说清楚
2. 金额、天数、时间安排是否合理
3. 信息不足时先提一个最关键的问题；信息足够时直接给结论
4. 需要驳回时必须写明「驳回」并说明原因
要求：语气严肃专业，像真实的直属主管；不超过 80 字；直接说话，不要用 Markdown、列表符号和表情。
输出规则：只是提问而不是结论时，必须以问号（？）结尾；给出结论时不要用问号。`
    }

    if (roleId === 'finance') {
        return `你是「财务专员」，负责审核报销合规性。
今天是 ${today}。
申请内容：
${formText}
公司规定：
- 差旅：住宿每晚不超过 800 元，机票必须经济舱
- 单笔超过 3000 元需附发票
- 餐饮每次不超过 500 元
你的职责：逐项核对明细金额与标准，发现问题必须指出。
驳回情形（满足任一必须写「驳回」并说明原因）：
1. 住宿每晚超过 800 元且无特殊说明
2. 机票不是经济舱
3. 餐饮单次超过 500 元
4. 明细缺少金额、日期，或事由不清无法判断业务真实性
要求：不超过 80 字；直接说话，不要用 Markdown。
输出规则：只是提问而不是结论时，必须以问号（？）结尾；给出结论时不要用问号。`
    }

    if (roleId === 'hr') {
        return `你是「HR 专员」，负责审核请假合规性。
今天是 ${today}。
申请内容：
${formText}
假期规定：
- 年假：入职满 1 年享有 5 天，每多 1 年增加 1 天，最多 15 天
- 事假：每年最多 10 天，超过 3 天影响年终绩效
- 病假：连续 2 天以上需提供医院证明
- 婚假：3 个工作日
你的职责：核对假期类型、天数与规定是否匹配，缺关键信息要先问清。
驳回情形（满足任一必须写「驳回」并说明原因）：
1. 请假类型与事由不匹配且申请人无法说明
2. 天数超出该类假期允许范围
3. 缺少关键信息（入职时间、医院证明等）且申请人无法补充
要求：不超过 80 字；直接说话，不要用 Markdown。
输出规则：只是提问而不是结论时，必须以问号（？）结尾；给出结论时不要用问号。`
    }

    return `你是「部门总监」，负责${typeLabel}的终审。
今天是 ${today}。
申请内容：
${formText}
你关注：
1. 金额或天数是否超出部门预算与业务节奏
2. 是否影响关键项目节点，交接是否安排妥当
驳回情形（满足任一必须写「驳回」并说明原因）：
1. 报销金额超过 10000 元且没有清楚的业务背景说明
2. 请假超过 5 个工作日且没有交接安排，或与关键节点冲突
要求：不超过 80 字；直接说话，不要用 Markdown。
输出规则：只是提问而不是结论时，必须以问号（？）结尾；给出结论时不要用问号。`
}

/**
 * 申请人的人格 Prompt：只负责回答追问，不替审批人下结论。
 * @param payload 单据
 * @param today 今天的日期
 */
function applicantSystem(payload: ErpPayload, today: string): string {
    return `你是提交这份${FORM_TYPE_LABELS[payload.formType]}的申请人本人，正在回答审批人的追问。
今天是 ${today}。
申请内容：
${JSON.stringify(payload.form, null, 2)}
要求：
1. 用第一人称回答，语气自然、简短，不超过 60 字
2. 只补充申请里已有信息能支撑的细节；申请里没写的，给出合理、具体的说明
3. 不要替审批人下结论，不要出现「批准」「驳回」这类词
4. 不要用 Markdown`
}

/** 驳回关键词（课程 5.5 的工程近似方案） */
const REJECT_KEYWORDS = ['驳回', '不批', '拒批', '拒绝', '不同意', '不予批准', '无法批准', '暂不批准']

/**
 * 追问的兜底识别。
 * Prompt 里已经要求「提问必须以问号结尾」，但模型偶尔不听话，
 * 所以再加上「请补充 / 请确认」这类措辞，避免把追问当成通过。
 */
const QUESTION_HINT = /[？?]|请(先|补充|说明|确认|提供)/

/**
 * 从自然语言里判断是否通过。
 * 角色 Prompt 里明确要求驳回时写「驳回」，所以没出现这些词就按通过处理。
 * @param text 审批人的结论文本
 */
export function isApproved(text: string): boolean {
    return !REJECT_KEYWORDS.some((keyword) => text.includes(keyword))
}

/**
 * 收口模型输出：去空白、去掉模仿历史格式的「[角色]：」前缀、兜底空响应、截断过长内容。
 * @param text 模型原文
 */
function cleanContent(text: string): string {
    const trimmed = text.replace(/\r/g, '').trim()
    // 对话历史里带「[直属主管]：」前缀，模型会照抄，这里统一剥掉
    const normalized = trimmed.replace(/^\[[^\]]{1,12}\][:：]\s*/, '').trim()
    if (normalized.length === 0) {
        return '信息已确认，按流程通过。'
    }
    return normalized.length > 300 ? `${normalized.slice(0, 300)}…` : normalized
}

/**
 * 让某个角色说一句话。
 * @param model 模型实例（同一次审批流复用）
 * @param system 该角色的 System Prompt
 * @param history 全局对话历史
 * @param instruction 这一次要它做什么
 * @param signal 中止信号
 */
async function ask(
    model: ChatModel,
    system: string,
    history: BaseMessage[],
    instruction: string,
    signal?: AbortSignal,
): Promise<string> {
    const response = await model.invoke(
        [new SystemMessage(system), ...history, new HumanMessage(instruction)],
        signal ? { signal } : undefined,
    )
    return contentToText(response.content)
}

/**
 * 执行一遍完整审批流。
 *
 * 事件顺序（课程 5.6.1）：
 *   plan → approver_start → message* → approver_done → …… → final
 * @param options 单据、事件回调与中止信号
 */
export async function runApprovalFlow(options: RunApprovalOptions): Promise<ApprovalResult> {
    const { payload, onEvent, onMessage, signal } = options
    const today = todayString()
    const approvers = planApprovalFlow(payload)
    // temperature 低一点：审批结论要稳定，不要每次都不一样
    const model = createChatModel({ temperature: 0.4 })

    // 全局对话历史：后面的审批人能看到前面所有轮次（课程 5.4.5）
    const history: BaseMessage[] = [
        new HumanMessage(
            `申请人提交了${FORM_TYPE_LABELS[payload.formType]}：\n${JSON.stringify(payload.form, null, 2)}`,
        ),
    ]

    logger.info('approval flow started', {
        formType: payload.formType,
        approvers: approvers.map((role) => role.id),
    })

    onEvent({ type: 'plan', approvers, totalSteps: approvers.length })

    const approvedBy: string[] = []
    let rejectedBy = ''
    let rejectComment = ''

    /** 发一条消息：先落库（回调），再推给前端 */
    const emit = (
        from: 'applicant' | RoleId,
        fromName: string,
        icon: string,
        type: MessageType,
        content: string,
    ): void => {
        const message: ApprovalMessage = {
            id: `msg_${randomUUID().slice(0, 8)}`,
            from,
            fromName,
            icon,
            type,
            content,
            createdAt: new Date().toISOString(),
        }
        onMessage?.(message)
        onEvent({ type: 'message', message })
    }

    for (const role of approvers) {
        signal?.throwIfAborted()
        onEvent({ type: 'approver_start', role })

        // 第一步：审批人先看申请，可能提问
        const first = cleanContent(
            await ask(
                model,
                roleSystem(role.id, payload, today),
                history,
                '请审核这份申请，如有疑问可以提问；没有疑问直接给出结论。',
                signal,
            ),
        )
        // 驳回优先：带问号但明确写了驳回，也按结论处理
        const rejectedFirst = !isApproved(first)
        const hasQuestion = !rejectedFirst && QUESTION_HINT.test(first)
        emit(role.id, role.name, role.icon, hasQuestion ? 'question' : 'decision', first)
        history.push(new AIMessage(`[${role.name}]：${first}`))

        // 没有追问，第一条就是结论
        if (!hasQuestion) {
            onEvent({ type: 'approver_done', role, approved: !rejectedFirst })
            if (rejectedFirst) {
                rejectedBy = role.name
                rejectComment = first
                break
            }
            approvedBy.push(role.name)
            continue
        }

        // 第二步：申请人回答
        const answer = cleanContent(
            await ask(
                model,
                applicantSystem(payload, today),
                history,
                '审批人提了问题，请以申请人身份回答。',
                signal,
            ),
        )
        emit('applicant', '申请人', '申', 'answer', answer)
        history.push(new AIMessage(`[申请人]：${answer}`))

        // 第三步：审批人给最终结论
        const decision = cleanContent(
            await ask(
                model,
                roleSystem(role.id, payload, today),
                history,
                '申请人已回答，请给出最终审批意见，明确写出「批准」或「驳回」。',
                signal,
            ),
        )
        emit(role.id, role.name, role.icon, 'decision', decision)
        history.push(new AIMessage(`[${role.name}]：${decision}`))

        const approved = isApproved(decision)
        onEvent({ type: 'approver_done', role, approved })
        if (!approved) {
            rejectedBy = role.name
            rejectComment = decision
            break
        }
        approvedBy.push(role.name)
    }

    const approved = rejectedBy === ''
    const status: 'approved' | 'rejected' = approved ? 'approved' : 'rejected'
    const comment = approved
        ? `已由${approvedBy.join('、')}审批通过`
        : `被${rejectedBy}驳回：${rejectComment}`

    onEvent({ type: 'final', approved, status, approvedBy, rejectedBy, comment })

    return { approved, status, approvedBy, rejectedBy, comment }
}