/**
 * 展示用的格式化函数。
 * 金额与时间格式在多个组件里复用，集中放这里，避免各写一份。
 */

/**
 * 金额：¥2,500 / ¥98.5
 * @param value 金额（元）
 */
export function formatMoney(value: number): string {
    if (!Number.isFinite(value)) {
        return '¥0'
    }
    return `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
}

/**
 * 时间：4/27 12:12（申请记录列表里的紧凑写法）
 * @param iso ISO 时间字符串
 */
export function formatDateTime(iso: string): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) {
        return '—'
    }
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}