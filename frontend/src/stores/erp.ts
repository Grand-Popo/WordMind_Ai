import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import http, { extractErrorMessage } from '@/utils/http'
import { fetchStream } from '@/utils/fetchStream'

/**
 * ERP 报销与请假（前端）。
 *
 * 一次完整的申请要发三次请求：
 *   1. /erp/parse            → 自然语言解析成结构化表单（普通 JSON）
 *   2. /erp/submit/stream    → 提交审批，SSE 推进审批人 / 消息 / 结论
 *   3. /erp/applications     → 左侧申请记录（提交完成后本地追加一条，不必立刻重拉）
 *
 * 所以状态机是：idle（输入）→ parsed（已出表单）→ approving（审批中）→ finished（通过/驳回）
 */

/** 单据类型 */
export type FormType = 'expense' | 'leave'

/** 费用类型 */
export type ExpenseCategory = 'travel' | 'meal' | 'office' | 'training' | 'other'

/** 假期类型 */
export type LeaveType = 'annual' | 'sick' | 'personal' | 'marriage' | 'other'

/** 一条费用明细 */
export interface ExpenseItem {
    name: string
    amount: number
    date: string
    note: string
    category: ExpenseCategory
}

/** 报销单 */
export interface ExpenseFormData {
    category: ExpenseCategory
    items: ExpenseItem[]
    totalAmount: number
    reason: string
    warnings: string[]
}

/** 请假单 */
export interface LeaveFormData {
    leaveType: LeaveType
    startDate: string
    endDate: string
    workdays: number
    reason: string
    warnings: string[]
}

/** 任意一种单据 */
export type ErpFormData = ExpenseFormData | LeaveFormData

/** 解析接口响应 */
interface ParsedResponse {
    formType: FormType
    form: ErpFormData
    warnings: string[]
}

/** 审批角色（后端下发） */
export interface ApproverSummary {
    id: string
    name: string
    icon: string
    description: string
}

/** 步骤状态：等待 / 审核中 / 通过 / 驳回 */
export type StepStatus = 'pending' | 'running' | 'approved' | 'rejected'

/** 一个审批步骤 */
export interface ApprovalStep extends ApproverSummary {
    status: StepStatus
}

/** 消息类型 */
export type MessageType = 'question' | 'answer' | 'decision'

/** 一条审批对话 */
export interface ApprovalMessage {
    id: string
    from: string
    fromName: string
    icon: string
    type: MessageType
    content: string
    createdAt: string
}

/** 申请状态 */
export type ApplicationStatus = 'pending' | 'approved' | 'rejected'

/** 申请记录列表项 */
export interface ApplicationSummary {
    id: string
    formType: FormType
    title: string
    amount: number | null
    workdays: number | null
    status: ApplicationStatus
    comment: string
    createdAt: string
    approverCount: number
}

/** 后端详情里的步骤：用 roleId 而不是 id */
interface ApiStep {
    roleId: string
    name: string
    icon: string
    description: string
    status: StepStatus
}

/** 后端返回的申请详情 */
interface ApiDetail extends Omit<ApplicationSummary, 'approverCount'> {
    form: ErpFormData
    steps: ApiStep[]
    messages: ApprovalMessage[]
}

/** 中文名与示例文案 */
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
    travel: '差旅',
    meal: '餐饮',
    office: '办公用品',
    training: '培训',
    other: '其他',
}

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
    annual: '年假',
    sick: '病假',
    personal: '事假',
    marriage: '婚假',
    other: '其他假期',
}

/** 报销示例：点一下就填进输入框 */
export const EXPENSE_SAMPLES = [
    '上周去上海出差，高铁票来回980元，住宿两晚1100元，餐饮三天420元',
    '购买了两本技术书籍，共168元，用于团队学习',
    '和客户吃工作餐，消费460元，请帮我填报销单',
] as const

/** 请假示例 */
export const LEAVE_SAMPLES = [
    '我下周一到周三请年假，去外地旅游',
    '我明天需要请一天事假，去医院体检',
    '我想请婚假，婚礼在下个月5号',
] as const

/** 把网络来的任意值收窄成对象 */
function toRecord(data: unknown): Record<string, unknown> {
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
}

/** 取字符串字段 */
function toText(value: unknown): string {
    return typeof value === 'string' ? value : ''
}

/** 收窄成一条审批消息 */
function isApprovalMessage(value: unknown): value is ApprovalMessage {
    if (typeof value !== 'object' || value === null) {
        return false
    }
    const record = value as Record<string, unknown>
    return typeof record['id'] === 'string' && typeof record['content'] === 'string'
}

/** 标题：报销用事由，请假用「年假 3 天」 */
function buildTitle(form: ErpFormData): string {
    if ('items' in form) {
        return form.reason.trim() || '报销申请'
    }
    return `${LEAVE_TYPE_LABELS[form.leaveType]} ${form.workdays} 天`
}

export const useErpStore = defineStore('erp', () => {
    /* ---------- 输入区 ---------- */
    const formType = ref<FormType>('expense')
    /** 两个页签各留一份草稿，切换时不会互相覆盖 */
    const drafts = reactive<Record<FormType, string>>({ expense: '', leave: '' })

    const parsing = ref(false)
    const submitting = ref(false)
    const form = ref<ErpFormData | null>(null)
    const error = ref('')

    /* ---------- 审批区 ---------- */
    const appId = ref('')
    const steps = ref<ApprovalStep[]>([])
    const messages = ref<ApprovalMessage[]>([])
    const finalStatus = ref<'' | 'approved' | 'rejected'>('')
    const finalComment = ref('')
    /** 正在「打字」的审批人名字，用于三点动画 */
    const typingRole = ref('')
    /** 打开历史记录时为 true，此时不允许再次提交 */
    const readonly = ref(false)

    /* ---------- 申请记录 ---------- */
    const records = ref<ApplicationSummary[]>([])
    const recordsLoading = ref(false)

    let abortController: AbortController | null = null

    /* ---------- 派生状态 ---------- */

    const draft = computed(() => drafts[formType.value])

    const canParse = computed(
        () => !parsing.value && !submitting.value && drafts[formType.value].trim().length >= 2,
    )

    const canSubmit = computed(() => form.value !== null && !submitting.value && !readonly.value)

    /** 报销表单（模板里需要强类型，所以单独算一次） */
    const expenseForm = computed<ExpenseFormData | null>(() => {
        const value = form.value
        return value && 'items' in value ? value : null
    })

    /** 请假表单 */
    const leaveForm = computed<LeaveFormData | null>(() => {
        const value = form.value
        return value && 'workdays' in value ? value : null
    })

    /** 右栏是否进入审批视图 */
    const hasApproval = computed(() => appId.value.length > 0)

    /* ---------- 内部方法 ---------- */

    /** 更新某一步的状态 */
    function setStepStatus(roleId: string, status: StepStatus): void {
        steps.value = steps.value.map((step) =>
            step.id === roleId ? { ...step, status } : step,
        )
    }

    /** 追加一条消息（整体替换数组，保证响应式） */
    function pushMessage(message: ApprovalMessage): void {
        messages.value = [...messages.value, message]
    }

    /** 审批结束后把这条记录插到列表最前面 */
    function prependRecord(): void {
        const current = form.value
        if (!current || !appId.value) {
            return
        }
        const summary: ApplicationSummary = {
            id: appId.value,
            formType: formType.value,
            title: buildTitle(current),
            amount: 'items' in current ? current.totalAmount : null,
            workdays: 'workdays' in current ? current.workdays : null,
            status: finalStatus.value === 'rejected' ? 'rejected' : 'approved',
            comment: finalComment.value,
            createdAt: new Date().toISOString(),
            approverCount: steps.value.length,
        }
        records.value = [summary, ...records.value.filter((item) => item.id !== summary.id)]
    }

    /** SSE 事件分发 */
    function handleEvent(event: string, data: unknown): void {
        const payload = toRecord(data)

        if (event === 'start') {
            appId.value = toText(payload['appId'])
            return
        }

        if (event === 'plan') {
            const list = payload['approvers']
            steps.value = Array.isArray(list)
                ? (list as ApproverSummary[]).map((role) => ({
                    id: role.id,
                    name: role.name,
                    icon: role.icon,
                    description: role.description,
                    status: 'pending' as StepStatus,
                }))
                : []
            return
        }

        if (event === 'approver_start') {
            const role = toRecord(payload['role'])
            setStepStatus(toText(role['id']), 'running')
            typingRole.value = toText(role['name'])
            return
        }

        if (event === 'message') {
            const message = payload['message']
            if (isApprovalMessage(message)) {
                pushMessage(message)
                typingRole.value = ''
            }
            return
        }

        if (event === 'approver_done') {
            const approved = payload['approved'] === true
            setStepStatus(toText(payload['roleId']), approved ? 'approved' : 'rejected')
            typingRole.value = ''
            return
        }

        if (event === 'final') {
            finalStatus.value = payload['status'] === 'rejected' ? 'rejected' : 'approved'
            finalComment.value = toText(payload['comment'])
            typingRole.value = ''
            submitting.value = false
            prependRecord()
        }
    }

    /* ---------- 对外操作 ---------- */

    /** 切换报销/请假页签 */
    function setFormType(next: FormType): void {
        if (submitting.value || next === formType.value) {
            return
        }
        formType.value = next
        // 切页签保留草稿，但清掉上一张解析结果，避免把报销单当请假单提交
        form.value = null
        error.value = ''
    }

    /** 点示例：填进当前页签的输入框 */
    function fillDraft(text: string): void {
        drafts[formType.value] = text
        error.value = ''
    }

    /** AI 解析 */
    async function parse(): Promise<boolean> {
        if (!canParse.value) {
            return false
        }
        parsing.value = true
        error.value = ''
        try {
            const res = await http.post<ParsedResponse>('/erp/parse', {
                formType: formType.value,
                text: drafts[formType.value].trim(),
            })
            form.value = res.data.form
            return true
        } catch (err) {
            error.value = extractErrorMessage(err)
            return false
        } finally {
            parsing.value = false
        }
    }

    /** 重新填写：丢掉解析结果，回到输入态 */
    function resetForm(): void {
        form.value = null
        error.value = ''
    }

    /** 提交审批（SSE） */
    async function submit(): Promise<boolean> {
        const current = form.value
        if (!current || !canSubmit.value) {
            return false
        }

        submitting.value = true
        error.value = ''
        appId.value = ''
        steps.value = []
        messages.value = []
        finalStatus.value = ''
        finalComment.value = ''
        typingRole.value = ''
        readonly.value = false

        const controller = new AbortController()
        abortController = controller

        try {
            await fetchStream(
                '/api/v1/erp/submit/stream',
                { formType: formType.value, form: current },
                {
                    onEvent: (event, data) => {
                        handleEvent(event, data)
                    },
                    onDone: () => {
                        submitting.value = false
                    },
                    onError: (data) => {
                        submitting.value = false
                        typingRole.value = ''
                        error.value = data.errorMessage ?? '审批流执行失败，请稍后重试'
                    },
                },
                controller.signal,
            )
            return true
        } catch (err) {
            if ((err as Error).name !== 'AbortError') {
                error.value = '请求中断，请重试'
            }
            return false
        } finally {
            submitting.value = false
            typingRole.value = ''
            if (abortController === controller) {
                abortController = null
            }
        }
    }

    /** 中断当前审批流（离开页面时调用） */
    function stop(): void {
        abortController?.abort()
        abortController = null
        submitting.value = false
        typingRole.value = ''
    }

    /** 拉申请记录 */
    async function loadRecords(): Promise<void> {
        recordsLoading.value = true
        try {
            const res = await http.get<{ applications: ApplicationSummary[] }>(
                '/erp/applications',
                { params: { limit: 20 } },
            )
            records.value = res.data.applications
        } catch (err) {
            error.value = extractErrorMessage(err)
        } finally {
            recordsLoading.value = false
        }
    }

    /** 打开一条历史记录 */
    async function openRecord(id: string): Promise<boolean> {
        if (!id) {
            return false
        }
        try {
            const res = await http.get<{ application: ApiDetail }>(`/erp/applications/${id}`)
            const detail = res.data.application
            appId.value = detail.id
            formType.value = detail.formType
            form.value = detail.form
            steps.value = detail.steps.map((step) => ({
                id: step.roleId,
                name: step.name,
                icon: step.icon,
                description: step.description,
                status: step.status,
            }))
            messages.value = detail.messages
            finalStatus.value = detail.status === 'pending' ? '' : detail.status
            finalComment.value = detail.comment
            typingRole.value = ''
            readonly.value = true
            error.value = ''
            return true
        } catch (err) {
            error.value = extractErrorMessage(err)
            return false
        }
    }

    /** 开始新申请：清空整个右栏与输入框，保留记录列表 */
    function startNew(): void {
        stop()
        appId.value = ''
        steps.value = []
        messages.value = []
        finalStatus.value = ''
        finalComment.value = ''
        typingRole.value = ''
        readonly.value = false
        form.value = null
        drafts[formType.value] = ''
        error.value = ''
    }

    return {
        formType,
        drafts,
        draft,
        parsing,
        submitting,
        form,
        error,
        appId,
        steps,
        messages,
        finalStatus,
        finalComment,
        typingRole,
        readonly,
        records,
        recordsLoading,
        canParse,
        canSubmit,
        expenseForm,
        leaveForm,
        hasApproval,
        setFormType,
        fillDraft,
        parse,
        resetForm,
        submit,
        stop,
        loadRecords,
        openRecord,
        startNew,
    }
})