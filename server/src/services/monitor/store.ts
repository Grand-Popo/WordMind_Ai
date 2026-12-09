import { randomUUID } from 'node:crypto'
import {
    DEFAULT_DAILY_BUDGET_CNY,
    FEATURE_LABELS,
    MAX_CALL_RECORDS,
    PRICE_PER_MILLION,
    USD_TO_CNY,
    type ApiCallInput,
    type ApiCallRecord,
    type BudgetInfo,
    type DayBucket,
    type FeatureBucket,
    type StatsResponse,
    type TodayStats,
} from './schema'

/**
 * 用量监控的内存存储与聚合（课程 7.3）。
 *
 * 与课程一致：原始记录存数组，每次请求实时聚合。
 * 换数据库时只需要替换本文件，路由与前端协议不用改。
 */

/** 全部调用记录（按时间先后追加） */
const calls: ApiCallRecord[] = []

/** 当前日预算（元），可通过 PUT /monitor/budget 修改 */
let dailyBudgetCNY = DEFAULT_DAILY_BUDGET_CNY

/** 金额保留 6 位小数：单次调用只有零点几厘，保留 2 位会全变 0 */
function round6(value: number): number {
    return Math.round(value * 1_000_000) / 1_000_000
}

/** 本地日期键 YYYY-MM-DD */
export function dateKey(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 本地当天零点的时间戳 */
function startOfDay(now: Date): number {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}

/**
 * 按 token 数算人民币费用。
 * @param inputTokens 输入 token
 * @param outputTokens 输出 token
 */
export function calcCostCNY(inputTokens: number, outputTokens: number): number {
    const usd =
        (inputTokens / 1_000_000) * PRICE_PER_MILLION.input +
        (outputTokens / 1_000_000) * PRICE_PER_MILLION.output
    return round6(usd * USD_TO_CNY)
}

/**
 * 百分位（课程 7.3.3）：排序后取 ceil(n*p/100)-1。
 * @param values 数值数组
 * @param p 百分位，50/90/99
 */
export function percentile(values: number[], p: number): number {
    if (values.length === 0) {
        return 0
    }
    const sorted = [...values].sort((a, b) => a - b)
    const index = Math.max(0, Math.ceil((sorted.length * p) / 100) - 1)
    return sorted[index] ?? 0
}

/**
 * 记录一次 API 调用。
 * @param input 调用信息
 */
export function recordApiCall(input: ApiCallInput): ApiCallRecord {
    const inputTokens = Math.max(0, Math.round(input.inputTokens))
    const outputTokens = Math.max(0, Math.round(input.outputTokens))
    const record: ApiCallRecord = {
        id: `call_${randomUUID().slice(0, 8)}`,
        time: new Date().toISOString(),
        feature: input.feature,
        inputTokens,
        outputTokens,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        fromCache: input.fromCache,
        // 命中缓存不产生费用
        costCNY: input.fromCache ? 0 : calcCostCNY(inputTokens, outputTokens),
    }

    calls.push(record)
    if (calls.length > MAX_CALL_RECORDS) {
        calls.splice(0, calls.length - MAX_CALL_RECORDS)
    }
    return record
}

/**
 * 今日指标（课程 7.3.2 / 7.3.3）。
 * @param records 全部记录
 * @param now 当前时间
 */
export function summarizeToday(records: ApiCallRecord[], now: Date = new Date()): TodayStats {
    const start = startOfDay(now)
    const today = records.filter((item) => new Date(item.time).getTime() >= start)

    const cacheHits = today.filter((item) => item.fromCache).length
    const latencies = today
        .filter((item) => !item.fromCache && item.latencyMs > 0)
        .map((item) => item.latencyMs)

    const inputTokens = today.reduce((sum, item) => sum + item.inputTokens, 0)
    const outputTokens = today.reduce((sum, item) => sum + item.outputTokens, 0)
    const costCNY = round6(today.reduce((sum, item) => sum + item.costCNY, 0))
    const avgLatencyMs =
        latencies.length > 0
            ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
            : 0

    return {
        calls: today.length,
        inputTokens,
        outputTokens,
        costCNY,
        cacheHitRate: today.length > 0 ? Math.round((cacheHits / today.length) * 1000) / 10 : 0,
        avgLatencyMs,
        p50: percentile(latencies, 50),
        p90: percentile(latencies, 90),
        p99: percentile(latencies, 99),
    }
}

/**
 * 近 N 天桶（课程 7.5 的柱状图数据）。
 * @param records 全部记录
 * @param days 天数，含今天
 * @param now 当前时间
 */
export function buildDayBuckets(
    records: ApiCallRecord[],
    days: number,
    now: Date = new Date(),
): DayBucket[] {
    const buckets: DayBucket[] = []

    for (let offset = days - 1; offset >= 0; offset -= 1) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
        buckets.push({
            date: dateKey(day),
            label: `${day.getMonth() + 1}/${day.getDate()}`,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            costCNY: 0,
        })
    }

    const index = new Map(buckets.map((bucket) => [bucket.date, bucket]))

    for (const record of records) {
        const bucket = index.get(dateKey(new Date(record.time)))
        if (!bucket) {
            continue
        }
        bucket.calls += 1
        bucket.inputTokens += record.inputTokens
        bucket.outputTokens += record.outputTokens
        bucket.costCNY = round6(bucket.costCNY + record.costCNY)
    }

    return buckets
}

/**
 * 今日按模块聚合（课程 7.5 的「调用分布」）。
 * @param records 全部记录
 * @param now 当前时间
 */
export function groupByFeature(records: ApiCallRecord[], now: Date = new Date()): FeatureBucket[] {
    const start = startOfDay(now)
    const buckets = new Map<string, FeatureBucket>()

    for (const record of records) {
        if (new Date(record.time).getTime() < start) {
            continue
        }
        const existing = buckets.get(record.feature)
        if (existing) {
            existing.calls += 1
            existing.costCNY = round6(existing.costCNY + record.costCNY)
            continue
        }
        buckets.set(record.feature, {
            feature: record.feature,
            label: FEATURE_LABELS[record.feature],
            calls: 1,
            costCNY: record.costCNY,
        })
    }

    return [...buckets.values()].sort((a, b) => b.costCNY - a.costCNY)
}

/**
 * 预算使用情况（课程 7.6：80% 黄、100% 红）。
 * @param usedCNY 今日已用金额
 */
export function budgetInfo(usedCNY: number): BudgetInfo {
    const usedPct =
        dailyBudgetCNY > 0 ? Math.round((usedCNY / dailyBudgetCNY) * 1000) / 10 : 0
    const status: BudgetInfo['status'] =
        usedPct >= 100 ? 'danger' : usedPct >= 80 ? 'warn' : 'ok'
    return {
        budgetCNY: dailyBudgetCNY,
        usedCNY: round6(usedCNY),
        usedPct,
        status,
    }
}

/** 设置日预算 */
export function setDailyBudget(value: number): number {
    dailyBudgetCNY = Math.min(10_000, Math.max(0, value))
    return dailyBudgetCNY
}

/** 当前日预算 */
export function getDailyBudget(): number {
    return dailyBudgetCNY
}

/**
 * 最近 N 条调用记录（新的在前）。
 * @param limit 条数
 */
export function listCalls(limit: number): ApiCallRecord[] {
    return [...calls].slice(-limit).reverse()
}

/**
 * 看板一次返回的全部数据。
 * @param now 当前时间
 */
export function getStats(now: Date = new Date()): StatsResponse {
    const today = summarizeToday(calls, now)
    return {
        today,
        budget: budgetInfo(today.costCNY),
        last7Days: buildDayBuckets(calls, 7, now),
        byFeature: groupByFeature(calls, now),
        recentCalls: listCalls(20),
    }
}