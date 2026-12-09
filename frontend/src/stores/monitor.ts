import { defineStore } from 'pinia'
import { ref } from 'vue'
import http, { extractErrorMessage } from '@/utils/http'

/**
 * 用量与成本看板（前端）。
 *
 * 数据全由后端聚合好一次返回（/monitor/stats），前端只负责展示与轮询：
 *   进页面立即拉一次 → 每 10 秒轮询 → 离开页面清定时器。
 */

/** 功能模块 */
export type FeatureKey = 'chat' | 'rag' | 'agent' | 'workflow' | 'prompt' | 'erp'

/** 模块中文名（后端也会下发 label，这里留一份用于记录表兜底） */
export const FEATURE_LABELS: Record<FeatureKey, string> = {
    chat: '智能对话',
    rag: '知识库问答',
    agent: '任务 Agent',
    workflow: '内容工作流',
    prompt: 'Prompt 调试',
    erp: '报销审批',
}

/** 一条调用记录 */
export interface ApiCallRecord {
    id: string
    time: string
    feature: FeatureKey
    inputTokens: number
    outputTokens: number
    latencyMs: number
    fromCache: boolean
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

/** 模块聚合 */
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
    cacheHitRate: number
    avgLatencyMs: number
    p50: number
    p90: number
    p99: number
}

/** 预算 */
export interface BudgetInfo {
    budgetCNY: number
    usedCNY: number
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

/** 取模块中文名，未知模块原样显示 */
export function featureLabel(feature: string): string {
    return FEATURE_LABELS[feature as FeatureKey] ?? feature
}

/** 轮询间隔（毫秒） */
export const POLL_INTERVAL_MS = 10_000

export const useMonitorStore = defineStore('monitor', () => {
    const stats = ref<StatsResponse | null>(null)
    const loading = ref(false)
    const error = ref('')
    /** 最近一次成功拉取的时间（ISO），页头显示用 */
    const lastUpdated = ref('')

    let timer: number | null = null

    /** 拉一次看板数据 */
    async function loadStats(): Promise<void> {
        loading.value = true
        try {
            const res = await http.get<StatsResponse>('/monitor/stats')
            stats.value = res.data
            lastUpdated.value = new Date().toISOString()
            error.value = ''
        } catch (err) {
            error.value = extractErrorMessage(err)
        } finally {
            loading.value = false
        }
    }

    /** 修改日预算，成功后重新拉数据让进度条立刻更新 */
    async function saveBudget(budgetCNY: number): Promise<boolean> {
        try {
            await http.put('/monitor/budget', { budgetCNY })
            await loadStats()
            return true
        } catch (err) {
            error.value = extractErrorMessage(err)
            return false
        }
    }

    /** 开始轮询（重复调用会先清掉旧的） */
    function startPolling(intervalMs: number = POLL_INTERVAL_MS): void {
        stopPolling()
        timer = window.setInterval(() => {
            void loadStats()
        }, intervalMs)
    }

    /** 停止轮询 */
    function stopPolling(): void {
        if (timer !== null) {
            window.clearInterval(timer)
            timer = null
        }
    }

    return {
        stats,
        loading,
        error,
        lastUpdated,
        loadStats,
        saveBudget,
        startPolling,
        stopPolling,
    }
})