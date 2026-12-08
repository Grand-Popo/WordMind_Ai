import type { ExpenseForm, LeaveForm } from './schema'

/**
 * ERP 的规则引擎与表单标准化（课程 5.3.4、5.9）。
 *
 * 为什么模型之外还要一层规则：
 * - 模型擅长理解「大概 600 的餐费」这种模糊表达；
 * - 精确的数字比较（每晚 550 是否超 800）必须由代码算，不受模型随机性影响。
 *
 * 本文件只放纯函数：日期、金额、工作日、住宿晚数、合规检查、提示合并、表单标准化。
 * 调模型的部分在 parser.ts，这样规则可以脱离模型单独跑单测。
 */

/* ============================ 阈值 ============================ */

/** 差旅住宿每晚上限（元） */
export const HOTEL_PRICE_PER_NIGHT = 800

/** 单笔费用上限（元），超过需附发票 */
export const MAX_SINGLE_ITEM = 5_000

/** 餐饮单次上限（元） */
export const MAX_MEAL_AMOUNT = 500

/** 机票金额超过它就提示确认舱位（元） */
export const FLIGHT_ALERT_AMOUNT = 3_000

/** 报销超过这个金额需要总监审批（元） */
export const DIRECTOR_EXPENSE_THRESHOLD = 5_000

/** 请假超过这个工作日数需要总监审批（天） */
export const DIRECTOR_LEAVE_THRESHOLD = 5

/** 病假达到这个天数需要医院证明（天） */
export const SICK_LEAVE_PROOF_DAYS = 2

/** 用户自然语言描述的长度上限 */
export const MAX_DESCRIPTION_LENGTH = 500

/** 最多保留几条提示，避免前端弹一屏 */
export const MAX_WARNINGS = 10

/* ============================ 日期 ============================ */

/** 数字补零 */
function pad(value: number): string {
    return String(value).padStart(2, '0')
}

/**
 * 今天的日期（服务器本地时区，YYYY-MM-DD）。
 * 必须把今天告诉模型，「上周一到周三」才能推算成具体日期。
 * @param date 可注入指定时间，方便测试
 */
export function todayString(date: Date = new Date()): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 把 YYYY-MM-DD 解析成 UTC 零点，非法日期返回 null。
 * 用 UTC 是为了避免本地时区把日期算偏一天。
 * @param value 日期字符串
 */
export function parseDateOnly(value: string): Date | null {
    const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
    if (!matched) {
        return null
    }
    const year = Number(matched[1] ?? 0)
    const month = Number(matched[2] ?? 0)
    const day = Number(matched[3] ?? 0)
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return null
    }
    const date = new Date(Date.UTC(year, month - 1, day))
    // 2026-02-30 这类日期 Date 会自动进位，必须反查一次
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ) {
        return null
    }
    return date
}

/**
 * 把模型给的日期收口成 YYYY-MM-DD。
 * 兼容 2026-4-20、4/20、4月20日 几种常见写法，解析不出来就用 fallback。
 * @param value 模型返回的日期
 * @param fallback 兜底日期
 */
export function normalizeDate(value: string, fallback: string): string {
    const text = value.trim()
    const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
    if (full) {
        return `${full[1] ?? ''}-${pad(Number(full[2] ?? 0))}-${pad(Number(full[3] ?? 0))}`
    }
    const short = /^(\d{1,2})\s*[-/月]\s*(\d{1,2})/.exec(text)
    if (short) {
        return `${fallback.slice(0, 4)}-${pad(Number(short[1] ?? 0))}-${pad(Number(short[2] ?? 0))}`
    }
    return fallback
}

/**
 * 统计 [start, end] 之间的工作日天数（含首尾，跳过周六周日）。
 * 只按周末算，法定节假日不在原型范围内。
 * @param start 开始日期
 * @param end 结束日期
 */
export function countWorkdays(start: Date, end: Date): number {
    if (end.getTime() < start.getTime()) {
        return 0
    }
    let days = 0
    const cursor = new Date(start.getTime())
    // 上限 60 天：防止模型给出离谱日期时死循环
    while (cursor.getTime() <= end.getTime() && days < 60) {
        const weekday = cursor.getUTCDay()
        if (weekday !== 0 && weekday !== 6) {
            days += 1
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    return days
}

/* ============================ 金额与晚数 ============================ */

/**
 * 金额保留两位小数。
 * @param value 原始金额
 */
export function roundMoney(value: number): number {
    if (!Number.isFinite(value)) {
        return 0
    }
    return Math.round(value * 100) / 100
}

/** 中文数字（只覆盖住宿晚数常见范围） */
const CHINESE_DIGITS: Record<string, number> = {
    一: 1,
    两: 2,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
}

/**
 * 从备注里解析住宿晚数：「两晚住宿」「住 2 晚」「3 晚」都能识别。
 * 解析不出来返回 null，交给上层提示「未注明晚数」，不要瞎猜。
 * @param text 备注或项目名
 */
export function parseNights(text: string): number | null {
    const arabic = /(\d{1,2})\s*(?:晚|夜)/.exec(text)
    if (arabic) {
        const nights = Number(arabic[1] ?? 0)
        return nights > 0 ? nights : null
    }
    const chinese = /([一两二三四五六七八九十])\s*(?:晚|夜)/.exec(text)
    if (chinese) {
        return CHINESE_DIGITS[chinese[1] ?? ''] ?? null
    }
    return null
}

/* ============================ 合规检查 ============================ */

/**
 * 报销单的规则检查（课程 5.3.4）。
 * @param form 已标准化的报销单
 */
export function checkExpenseCompliance(form: ExpenseForm): string[] {
    const alerts: string[] = []

    for (const item of form.items) {
        if (item.amount > MAX_SINGLE_ITEM) {
            alerts.push(
                `「${item.name}」¥${item.amount} 超过单笔限额 ¥${MAX_SINGLE_ITEM}，需附发票并说明`,
            )
        }

        if (item.category === 'meal' && item.amount > MAX_MEAL_AMOUNT) {
            alerts.push(`「${item.name}」¥${item.amount} 超过餐饮单次 ¥${MAX_MEAL_AMOUNT} 的标准`)
        }

        // 住宿按「每晚多少钱」判断，只看总额会把两晚 1100 误判成超标
        if (item.category === 'travel' && item.name.includes('住宿')) {
            const nights = parseNights(`${item.note}${item.name}`)
            if (nights === null) {
                alerts.push(`「${item.name}」未注明住宿晚数，无法核对每晚是否超过 ¥${HOTEL_PRICE_PER_NIGHT}`)
            } else {
                const perNight = roundMoney(item.amount / nights)
                if (perNight > HOTEL_PRICE_PER_NIGHT) {
                    alerts.push(
                        `住宿 ¥${item.amount} / ${nights} 晚，每晚 ¥${perNight}，超过 ¥${HOTEL_PRICE_PER_NIGHT} 标准`,
                    )
                }
            }
        }

        if (item.name.includes('机票') && item.amount >= FLIGHT_ALERT_AMOUNT) {
            alerts.push(`机票 ¥${item.amount} 金额偏高，需确认是否为经济舱`)
        }
    }

    if (form.reason.trim().length < 2) {
        alerts.push('报销事由不明确，请补充说明')
    }

    if (form.totalAmount > DIRECTOR_EXPENSE_THRESHOLD) {
        alerts.push(
            `合计 ¥${form.totalAmount} 超过 ¥${DIRECTOR_EXPENSE_THRESHOLD}，审批流将增加总监`,
        )
    }

    return alerts
}

/**
 * 请假单的规则检查。
 * @param form 已标准化的请假单
 */
export function checkLeaveCompliance(form: LeaveForm): string[] {
    const alerts: string[] = []

    if (form.workdays > DIRECTOR_LEAVE_THRESHOLD) {
        alerts.push(
            `请假 ${form.workdays} 个工作日超过 ${DIRECTOR_LEAVE_THRESHOLD} 天，审批流将增加总监`,
        )
    }

    if (form.leaveType === 'sick' && form.workdays >= SICK_LEAVE_PROOF_DAYS) {
        alerts.push(`病假 ${form.workdays} 天，需提供医院证明`)
    }

    if (form.leaveType === 'annual' && form.workdays > 5) {
        alerts.push('年假超过 5 天，需核实年假余额（入职满 1 年 5 天，每多 1 年 +1 天，最多 15 天）')
    }

    if (form.leaveType === 'marriage' && form.workdays > 3) {
        alerts.push('婚假通常为 3 个工作日，请核对天数是否包含周末')
    }

    if (form.reason.trim().length < 2) {
        alerts.push('请假事由不明确，请补充说明')
    }

    return alerts
}

/**
 * 合并「模型自己发现的疑点」和「规则引擎算出来的问题」。
 * 去重并截断到 MAX_WARNINGS 条。
 * @param modelWarnings 模型给的提示
 * @param ruleWarnings 规则引擎给的提示
 */
export function mergeWarnings(modelWarnings: string[], ruleWarnings: string[]): string[] {
    const seen = new Set<string>()
    const merged: string[] = []

    for (const raw of [...modelWarnings, ...ruleWarnings]) {
        const text = raw.trim()
        if (!text || seen.has(text)) {
            continue
        }
        seen.add(text)
        merged.push(text.length > 80 ? `${text.slice(0, 78)}…` : text)
        if (merged.length >= MAX_WARNINGS) {
            break
        }
    }

    return merged
}

/* ============================ 表单标准化 ============================ */

/**
 * 去掉首尾空白并截断，模型偶尔会给出超长字段。
 * @param value 原始文本
 * @param maxLength 最大长度
 */
function clip(value: string, maxLength: number): string {
    const text = value.trim()
    return text.length > maxLength ? text.slice(0, maxLength) : text
}

/**
 * 报销单标准化。
 * 强制 totalAmount = 明细求和（课程 5.9 的第一个坑），再跑规则检查。
 * @param form 模型或前端给的报销单
 */
export function normalizeExpense(form: ExpenseForm): ExpenseForm {
    const today = todayString()
    const items = form.items.map((item) => ({
        name: clip(item.name, 40) || '费用',
        amount: roundMoney(Math.max(0, item.amount)),
        date: normalizeDate(item.date, today),
        note: clip(item.note, 40),
        category: item.category,
    }))
    const totalAmount = roundMoney(items.reduce((sum, item) => sum + item.amount, 0))
    const warnings = mergeWarnings(
        form.warnings,
        checkExpenseCompliance({ ...form, items, totalAmount }),
    )

    return {
        category: form.category,
        items,
        totalAmount,
        reason: clip(form.reason, 60),
        warnings,
    }
}

/**
 * 请假单标准化。
 * 日期能解析时按日期重算工作日，模型数错天数就以代码为准。
 * @param form 模型或前端给的请假单
 */
export function normalizeLeave(form: LeaveForm): LeaveForm {
    const today = todayString()
    const startDate = normalizeDate(form.startDate, today)
    const endDate = normalizeDate(form.endDate, startDate)
    const start = parseDateOnly(startDate)
    const end = parseDateOnly(endDate)

    let workdays = Math.max(0, Math.round(form.workdays))
    const extra: string[] = []

    if (!start || !end) {
        extra.push('日期格式不完整，请核对开始与结束日期')
    } else if (end.getTime() < start.getTime()) {
        extra.push('结束日期早于开始日期，请核对')
    } else {
        const counted = countWorkdays(start, end)
        if (counted === 0) {
            extra.push('所选日期不含工作日')
            workdays = 0
        } else if (counted !== workdays) {
            extra.push(`按日期推算应为 ${counted} 个工作日，已按推算值修正`)
            workdays = counted
        }
    }

    const warnings = mergeWarnings(form.warnings, [
        ...extra,
        ...checkLeaveCompliance({ ...form, workdays }),
    ])

    return {
        leaveType: form.leaveType,
        startDate,
        endDate,
        workdays,
        reason: clip(form.reason, 60),
        warnings,
    }
}