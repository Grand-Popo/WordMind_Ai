import { z } from 'zod'

/**
 * ERP 报销与请假的数据结构（课程 5.3.1）。
 *
 * 这里的 Zod Schema 有两个用途：
 * 1. 交给模型做结构化输出，`describe()` 会被一起发给模型，告诉它每个字段填什么；
 * 2. 收到模型结果、以及前端提交表单时，再做一次严格校验，防止脏数据入库。
 */

/** 单据类型：报销 / 请假 */
export const FORM_TYPES = ['expense', 'leave'] as const
export type FormType = (typeof FORM_TYPES)[number]

/** 单据类型的中文名 */
export const FORM_TYPE_LABELS: Record<FormType, string> = {
    expense: '报销申请',
    leave: '请假申请',
}

/** 费用类型 */
export const EXPENSE_CATEGORIES = ['travel', 'meal', 'office', 'training', 'other'] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

/** 费用类型中文名 */
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
    travel: '差旅',
    meal: '餐饮',
    office: '办公用品',
    training: '培训',
    other: '其他',
}

/** 假期类型 */
export const LEAVE_TYPES = ['annual', 'sick', 'personal', 'marriage', 'other'] as const
export type LeaveType = (typeof LEAVE_TYPES)[number]

/** 假期类型中文名 */
export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
    annual: '年假',
    sick: '病假',
    personal: '事假',
    marriage: '婚假',
    other: '其他假期',
}

/** 一条费用明细 */
export const ExpenseItemSchema = z.object({
    name: z.string().min(1).max(40).describe('费用项目名称，如"高铁票""住宿费""餐饮费"'),
    amount: z.number().min(0).max(100_000).describe('金额，单位：元，只填数字，不要带货币符号'),
    date: z.string().max(20).describe('发生日期，格式 YYYY-MM-DD；用户说"上周"时按今天日期推算'),
    note: z.string().max(40).describe('备注，如"两晚住宿""来回高铁票"；没有就填空字符串'),
    category: z
        .enum(['travel', 'meal', 'office', 'training', 'other'])
        .describe('费用类型：travel 差旅、meal 餐饮、office 办公用品、training 培训、other 其他'),
})

/** 报销单 */
export const ExpenseFormSchema = z.object({
    category: z
        .enum(['travel', 'meal', 'office', 'training', 'other'])
        .describe('本次报销的主类型'),
    items: z.array(ExpenseItemSchema).min(1).max(20).describe('费用明细列表，每一项都要有金额'),
    totalAmount: z.number().min(0).max(200_000).describe('所有明细金额之和，必须等于 items 金额相加'),
    reason: z.string().max(60).describe('报销事由，20 字以内'),
    warnings: z
        .array(z.string().max(80))
        .max(10)
        .describe('你发现的可疑点（金额异常、事由不清等），没有就给空数组'),
})

/** 请假单 */
export const LeaveFormSchema = z.object({
    leaveType: z
        .enum(['annual', 'sick', 'personal', 'marriage', 'other'])
        .describe('假期类型：annual 年假、sick 病假、personal 事假、marriage 婚假、other 其他'),
    startDate: z.string().max(20).describe('开始日期，格式 YYYY-MM-DD'),
    endDate: z.string().max(20).describe('结束日期，格式 YYYY-MM-DD'),
    workdays: z.number().min(0).max(60).describe('请假的工作日天数，不含周末'),
    reason: z.string().max(60).describe('请假事由，20 字以内'),
    warnings: z
        .array(z.string().max(80))
        .max(10)
        .describe('你发现的可疑点（天数与事由不匹配等），没有就给空数组'),
})

export type ExpenseItem = z.infer<typeof ExpenseItemSchema>
export type ExpenseForm = z.infer<typeof ExpenseFormSchema>
export type LeaveForm = z.infer<typeof LeaveFormSchema>
export type ErpForm = ExpenseForm | LeaveForm

/** 带类型的单据负载：用 formType 区分，下游可以安全收窄 */
export type ErpPayload =
    | { formType: 'expense'; form: ExpenseForm }
    | { formType: 'leave'; form: LeaveForm }