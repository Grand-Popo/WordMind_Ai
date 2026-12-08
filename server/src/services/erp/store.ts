import type { ApprovalMessage, ApproverRole, RoleId } from './approval'
import { FORM_TYPE_LABELS, LEAVE_TYPE_LABELS, type ErpForm, type FormType } from './schema'

/**
 * 申请记录的存储（课程 5.6.2）。
 *
 * 课程用 Map 存，本项目同样按技术文档第 9 节：原型阶段先用内存，
 * 进程重启数据就没了，所以界面上必须标注「原型模式」。
 * 换数据库时只需要替换本文件的实现，路由与前端协议不用改。
 */

/** 内存里最多保留多少条申请，防止长跑进程无限增长 */
const MAX_APPLICATIONS = 100

/** 申请状态 */
export type ApplicationStatus = 'pending' | 'approved' | 'rejected'

/** 审批步骤状态（课程 5.7.2 的四种视觉状态） */
export type StepStatus = 'pending' | 'running' | 'approved' | 'rejected'

/** 一条审批步骤 */
export interface ApprovalStepRecord {
    roleId: RoleId
    name: string
    icon: string
    description: string
    status: StepStatus
}

/** 申请记录（内存结构） */
export interface StoredApplication {
    id: string
    formType: FormType
    form: ErpForm
    status: ApplicationStatus
    steps: ApprovalStepRecord[]
    messages: ApprovalMessage[]
    comment: string
    createdAt: string
    updatedAt: string
}

/** 列表项：左侧申请记录只需要这些字段 */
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

/** 详情：打开历史记录时用 */
export interface ApplicationDetail extends ApplicationSummary {
    form: ErpForm
    steps: ApprovalStepRecord[]
    messages: ApprovalMessage[]
}

/** 全部申请：id → 记录 */
const applications = new Map<string, StoredApplication>()

/**
 * 生成单号：APP + 毫秒时间戳（跟课程界面一致）。
 * 同一毫秒内多次提交时往后顺延，保证唯一。
 */
function nextId(): string {
    let timestamp = Date.now()
    while (applications.has(`APP${timestamp}`)) {
        timestamp += 1
    }
    return `APP${timestamp}`
}

/**
 * 标题：报销用事由，请假用「年假 3 天」。
 * @param formType 单据类型
 * @param form 单据内容
 */
function buildTitle(formType: FormType, form: ErpForm): string {
    if (formType === 'expense' && 'totalAmount' in form) {
        return form.reason.trim() || '报销申请'
    }
    if (formType === 'leave' && 'leaveType' in form) {
        return `${LEAVE_TYPE_LABELS[form.leaveType]} ${form.workdays} 天`
    }
    return FORM_TYPE_LABELS[formType]
}

/**
 * 内存记录 → 列表项。
 * @param record 申请记录
 */
function toSummary(record: StoredApplication): ApplicationSummary {
    const expense = record.formType === 'expense' && 'totalAmount' in record.form ? record.form : null
    const leave = record.formType === 'leave' && 'workdays' in record.form ? record.form : null

    return {
        id: record.id,
        formType: record.formType,
        title: buildTitle(record.formType, record.form),
        amount: expense ? expense.totalAmount : null,
        workdays: leave ? leave.workdays : null,
        status: record.status,
        comment: record.comment,
        createdAt: record.createdAt,
        approverCount: record.steps.length,
    }
}

/**
 * 新建一条申请记录。
 * @param formType 单据类型
 * @param form 已标准化的单据
 */
export function createApplication(formType: FormType, form: ErpForm): StoredApplication {
    const now = new Date().toISOString()
    const record: StoredApplication = {
        id: nextId(),
        formType,
        form,
        status: 'pending',
        steps: [],
        messages: [],
        comment: '',
        createdAt: now,
        updatedAt: now,
    }
    applications.set(record.id, record)

    // 超出上限就淘汰最早的一条（Map 保持插入顺序）
    if (applications.size > MAX_APPLICATIONS) {
        const oldest = applications.keys().next()
        if (!oldest.done && typeof oldest.value === 'string') {
            applications.delete(oldest.value)
        }
    }

    return record
}

/**
 * 按 id 取记录。
 * @param id 申请编号
 */
export function getApplication(id: string): StoredApplication | undefined {
    return applications.get(id)
}

/**
 * 写入审批步骤（plan 事件到达时）。
 * @param id 申请编号
 * @param roles 审批角色
 */
export function setSteps(id: string, roles: ApproverRole[]): void {
    const record = applications.get(id)
    if (!record) {
        return
    }
    record.steps = roles.map((role) => ({
        roleId: role.id,
        name: role.name,
        icon: role.icon,
        description: role.description,
        status: 'pending',
    }))
    record.updatedAt = new Date().toISOString()
}

/**
 * 更新某一步的状态。
 * @param id 申请编号
 * @param roleId 角色 id
 * @param status 新状态
 */
export function updateStep(id: string, roleId: RoleId, status: StepStatus): void {
    const record = applications.get(id)
    if (!record) {
        return
    }
    const step = record.steps.find((item) => item.roleId === roleId)
    if (step) {
        step.status = status
    }
    record.updatedAt = new Date().toISOString()
}

/**
 * 追加一条对话消息。
 * @param id 申请编号
 * @param message 消息
 */
export function appendMessage(id: string, message: ApprovalMessage): void {
    const record = applications.get(id)
    if (!record) {
        return
    }
    record.messages.push(message)
    record.updatedAt = new Date().toISOString()
}

/**
 * 审批结束时落最终状态。
 * @param id 申请编号
 * @param status 通过或驳回
 * @param comment 结论说明
 */
export function finishApplication(id: string, status: ApplicationStatus, comment: string): void {
    const record = applications.get(id)
    if (!record) {
        return
    }
    record.status = status
    record.comment = comment
    record.updatedAt = new Date().toISOString()
}

/**
 * 申请记录列表（按创建时间倒序）。
 * @param formType 只看某一类单据，不传则全部
 * @param limit 最多返回几条
 */
export function listApplications(formType?: FormType, limit = 20): ApplicationSummary[] {
    const all = [...applications.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const filtered = formType ? all.filter((item) => item.formType === formType) : all
    return filtered.slice(0, limit).map(toSummary)
}

/**
 * 申请详情（含表单、步骤与全部对话）。
 * @param id 申请编号
 */
export function getDetail(id: string): ApplicationDetail | undefined {
    const record = applications.get(id)
    if (!record) {
        return undefined
    }
    return {
        ...toSummary(record),
        form: record.form,
        steps: record.steps,
        messages: record.messages,
    }
}