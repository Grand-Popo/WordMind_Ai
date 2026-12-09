/**
 * 用量与成本看板的数据结构（课程 7.2 ~ 7.6）。
 *
 * 价格、汇率、预算上限都集中在这里，前端只消费聚合后的结果。
 */

/** 功能模块（埋点时要标清楚是哪条链路花的钱） */
export const FEATURES = ['chat', 'rag', 'agent', 'workflow', 'prompt', 'erp'] as const
export type FeatureKey = (typeof FEATURES)[number]

/** 模块中文名 */
export const FEATURE_LABELS: Record<FeatureKey, string> = {
    chat: '智能对话',
    rag: '知识库问答',
    agent: '任务 Agent',
    workflow: '内容工作流',
    prompt: 'Prompt 调试',
    erp: '报销审批',
}

/** DeepSeek 单价：美元 / 百万 token（课程 7.2） */
export const PRICE_PER_MILLION = {
    input: 0.27,
    output: 1.1,
} as const

/** 美元兑人民币汇率（课程 7.2 用的 7.2） */
export const USD_TO_CNY = 7.2

/** 默认日预算（元） */
export const DEFAULT_DAILY_BUDGET_CNY = 10

/** 内存里最多保留多少条调用记录 */
export const MAX_CALL_RECORDS = 5000

/** 列表接口默认/最大条数 */
export const DEFAULT_CALLS_LIMIT = 50
export const MAX_CALLS_LIMIT = 200

/** 一次调用要记录的内容 */
export interface ApiCallInput {
    feature: FeatureKey
    inputTokens: number
    outputTokens: number
    latencyMs: number
    /** 命中缓存时不产生费用 */
    fromCache: boolean
}

/** 一条调用记录 */
export interface ApiCallRecord extends ApiCallInput {
    id: string
    time: string
    costCNY: number
}

/** 单日桶 */
export interface DayBucket {
    date: string
    label: string
    calls: number
    inputTokens: number
    outputTokens: number
    costCNY: number
}

/** 按模块聚合 */
export interface FeatureBucket {
    feature: FeatureKey
    label: string
    calls: number
    costCNY: number
}

/** 今日指标 */
export interface TodayStats {
    calls: number
    inputTokens: number
    outputTokens: number
    costCNY: number
    /** 0~100 的百分比 */
    cacheHitRate: number
    avgLatencyMs: number
    p50: number
    p90: number
    p99: number
}

/** 预算信息 */
export interface BudgetInfo {
    budgetCNY: number
    usedCNY: number
    /** 0~100+ 的百分比 */
    usedPct: number
    status: 'ok' | 'warn' | 'danger'
}

/** 看板接口返回 */
export interface StatsResponse {
    today: TodayStats
    budget: BudgetInfo
    last7Days: DayBucket[]
    byFeature: FeatureBucket[]
    recentCalls: ApiCallRecord[]
}