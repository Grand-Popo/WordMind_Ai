<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { featureLabel, useMonitorStore } from '@/stores/monitor'
import { formatDateTime } from '@/utils/format'

/**
 * 用量与成本看板（第七章）。
 *
 * 布局：
 *   4 张指标卡 → 近 7 日柱状图 → 今日模块分布 + 预算/延迟 → 最近调用记录
 * 数据每 10 秒自动刷新，离开页面清定时器。
 */
const store = useMonitorStore()

/** 预算输入（只在首次加载时同步后端值，避免轮询覆盖用户正在输入的内容） */
const budgetDraft = ref(10)
const savingBudget = ref(false)
let budgetInited = false

onMounted(async () => {
    await store.loadStats()
    if (store.stats && !budgetInited) {
        budgetDraft.value = store.stats.budget.budgetCNY
        budgetInited = true
    }
    store.startPolling()
})

onBeforeUnmount(() => {
    store.stopPolling()
})

const today = computed(() => store.stats?.today ?? null)
const budget = computed(() => store.stats?.budget ?? null)
const days = computed(() => store.stats?.last7Days ?? [])
const features = computed(() => store.stats?.byFeature ?? [])
const recentCalls = computed(() => store.stats?.recentCalls ?? [])

/** 输入 + 输出 token 总量 */
const totalTokens = computed(() =>
    today.value ? today.value.inputTokens + today.value.outputTokens : 0,
)

/** 柱子的最大刻度：输入、输出共用一套比例尺，才能横着比较 */
const maxToken = computed(() => {
    let max = 1
    for (const day of days.value) {
        max = Math.max(max, day.inputTokens, day.outputTokens)
    }
    return max
})

/** 今日各模块调用数总和（算占比用） */
const featureCalls = computed(() => features.value.reduce((sum, item) => sum + item.calls, 0))

/** 柱高：最高 120px，0 也给 2px 才能看见 */
function barHeight(value: number): string {
    return `${Math.max(2, Math.round((value / maxToken.value) * 120))}px`
}

/** 模块分布条宽度 */
function featureWidth(calls: number): string {
    if (featureCalls.value === 0) {
        return '0%'
    }
    return `${Math.round((calls / featureCalls.value) * 100)}%`
}

/** 金额保留 4 位：单次调用只有零点几厘，2 位会全显示成 ¥0 */
function formatCost(value: number): string {
    return `¥${value.toFixed(4)}`
}

/** token 数字加千分位 */
function formatTokens(value: number): string {
    return value.toLocaleString('zh-CN')
}

/** 保存预算 */
async function handleSaveBudget(): Promise<void> {
    savingBudget.value = true
    const ok = await store.saveBudget(budgetDraft.value)
    savingBudget.value = false
    if (ok) {
        ElMessage.success('日预算已更新')
    } else if (store.error) {
        ElMessage.error(store.error)
    }
}

/** 手动刷新 */
async function handleRefresh(): Promise<void> {
    await store.loadStats()
}
</script>

<template>
    <div class="monitor-view">
        <header class="monitor-header">
            <h1 class="monitor-header__title">用量与成本</h1>
            <span class="monitor-header__sub">调用次数、Token、费用、延迟与预算</span>
            <span class="monitor-header__spacer" />
            <span v-if="store.lastUpdated" class="monitor-header__time">
                更新于 {{ formatDateTime(store.lastUpdated) }}
            </span>
            <el-tag size="small" type="info" effect="plain">每 10 秒自动刷新</el-tag>
            <el-button size="small" :icon="Refresh" :loading="store.loading" @click="handleRefresh">
                刷新
            </el-button>
        </header>

        <div class="monitor-body">
            <el-alert v-if="store.error" :title="store.error" type="error" show-icon :closable="false" />

            <!-- 指标卡 -->
            <section class="cards">
                <div class="card">
                    <div class="card__label">今日调用次数</div>
                    <div class="card__value">{{ today ? formatTokens(today.calls) : '—' }}</div>
                    <div class="card__hint">含缓存命中</div>
                </div>
                <div class="card">
                    <div class="card__label">今日 Token</div>
                    <div class="card__value">{{ formatTokens(totalTokens) }}</div>
                    <div class="card__hint">
                        输入 {{ today ? formatTokens(today.inputTokens) : 0 }} / 输出
                        {{ today ? formatTokens(today.outputTokens) : 0 }}
                    </div>
                </div>
                <div class="card">
                    <div class="card__label">今日费用</div>
                    <div class="card__value">{{ today ? formatCost(today.costCNY) : '—' }}</div>
                    <div class="card__hint">缓存命中不计费</div>
                </div>
                <div class="card">
                    <div class="card__label">缓存命中率</div>
                    <div class="card__value">{{ today ? `${today.cacheHitRate}%` : '—' }}</div>
                    <div class="card__hint">同问题再问一次会命中</div>
                </div>
            </section>

            <!-- 近 7 日柱状图（纯 CSS，课程 7.5） -->
            <section class="panel">
                <div class="panel__head">
                    <span class="panel__title">近 7 日 Token 用量</span>
                    <div class="legend">
                        <span class="legend__item">
                            <span class="legend__dot legend__dot--input" />输入
                        </span>
                        <span class="legend__item">
                            <span class="legend__dot legend__dot--output" />输出
                        </span>
                    </div>
                </div>

                <div v-if="days.length > 0" class="chart">
                    <div v-for="day in days" :key="day.date" class="chart__col">
                        <div class="chart__bars">
                            <div class="chart__bar chart__bar--input" :style="{ height: barHeight(day.inputTokens) }"
                                :title="`${day.label} 输入 ${formatTokens(day.inputTokens)} tok`" />
                            <div class="chart__bar chart__bar--output" :style="{ height: barHeight(day.outputTokens) }"
                                :title="`${day.label} 输出 ${formatTokens(day.outputTokens)} tok`" />
                        </div>
                        <div class="chart__label">{{ day.label }}</div>
                        <div class="chart__cost">{{ formatCost(day.costCNY) }}</div>
                    </div>
                </div>
                <div v-else class="empty">还没有数据</div>
            </section>

            <div class="grid2">
                <!-- 模块分布 -->
                <section class="panel">
                    <div class="panel__head">
                        <span class="panel__title">今日调用分布</span>
                        <span class="panel__hint">按调用次数排序</span>
                    </div>

                    <div v-if="features.length > 0" class="features">
                        <div v-for="item in features" :key="item.feature" class="feature">
                            <div class="feature__top">
                                <span class="feature__name">{{ item.label }}</span>
                                <span class="feature__meta">
                                    {{ item.calls }} 次 · {{ formatCost(item.costCNY) }}
                                </span>
                            </div>
                            <div class="feature__track">
                                <div class="feature__fill" :style="{ width: featureWidth(item.calls) }" />
                            </div>
                        </div>
                    </div>
                    <div v-else class="empty">今天还没有调用</div>
                </section>

                <!-- 预算 + 延迟 -->
                <section class="panel">
                    <div class="panel__head">
                        <span class="panel__title">预算与延迟</span>
                    </div>

                    <div class="budget">
                        <div class="budget__top">
                            <span class="budget__label">今日预算</span>
                            <span class="budget__value">
                                {{ budget ? formatCost(budget.usedCNY) : '—' }} /
                                {{ budget ? formatCost(budget.budgetCNY) : '—' }}
                            </span>
                        </div>
                        <div class="budget__track">
                            <div class="budget__fill" :class="`budget__fill--${budget?.status ?? 'ok'}`"
                                :style="{ width: `${Math.min(budget?.usedPct ?? 0, 100)}%` }" />
                        </div>
                        <div class="budget__hint">
                            {{ budget ? `${budget.usedPct}%` : '0%' }}
                            <span v-if="budget?.status === 'warn'">· 已接近预算</span>
                            <span v-else-if="budget?.status === 'danger'">· 已超出预算</span>
                        </div>

                        <div class="budget__form">
                            <el-input-number v-model="budgetDraft" :min="0" :max="10000" :step="1" size="small"
                                controls-position="right" />
                            <el-button size="small" type="primary" :loading="savingBudget" @click="handleSaveBudget">
                                保存预算
                            </el-button>
                        </div>
                    </div>

                    <div class="latency">
                        <div class="latency__item">
                            <div class="latency__label">P50</div>
                            <div class="latency__value">{{ today ? `${today.p50} ms` : '—' }}</div>
                        </div>
                        <div class="latency__item">
                            <div class="latency__label">P90</div>
                            <div class="latency__value">{{ today ? `${today.p90} ms` : '—' }}</div>
                        </div>
                        <div class="latency__item">
                            <div class="latency__label">P99</div>
                            <div class="latency__value">{{ today ? `${today.p99} ms` : '—' }}</div>
                        </div>
                        <div class="latency__item">
                            <div class="latency__label">平均</div>
                            <div class="latency__value">
                                {{ today ? `${today.avgLatencyMs} ms` : '—' }}
                            </div>
                        </div>
                    </div>
                </section>
            </div>

            <!-- 最近调用 -->
            <section class="panel">
                <div class="panel__head">
                    <span class="panel__title">最近调用</span>
                    <span class="panel__hint">只保留最近 20 条</span>
                </div>

                <el-table :data="recentCalls" size="small" class="calls-table" style="width: 100%" :fit="true">
                    <el-table-column label="时间" min-width="120" align="left">
                        <template #default="scope">{{ formatDateTime(scope.row.time) }}</template>
                    </el-table-column>
                    <el-table-column label="功能" min-width="120" align="left">
                        <template #default="scope">{{ featureLabel(scope.row.feature) }}</template>
                    </el-table-column>
                    <el-table-column label="输入 T" min-width="120" align="center" header-align="center">
                        <template #default="scope">{{ formatTokens(scope.row.inputTokens) }}</template>
                    </el-table-column>
                    <el-table-column label="输出 T" min-width="120" align="center" header-align="center">
                        <template #default="scope">{{ formatTokens(scope.row.outputTokens) }}</template>
                    </el-table-column>
                    <el-table-column label="费用" min-width="120" align="center" header-align="center">
                        <template #default="scope">{{ formatCost(scope.row.costCNY) }}</template>
                    </el-table-column>
                    <el-table-column label="延迟" min-width="120" align="center" header-align="center">
                        <template #default="scope">{{ scope.row.latencyMs }} ms</template>
                    </el-table-column>
                    <el-table-column label="来源" min-width="120" align="center" header-align="center">
                        <template #default="scope">
                            <el-tag v-if="scope.row.fromCache" size="small" type="success" effect="plain">
                                缓存命中
                            </el-tag>
                            <el-tag v-else size="small" type="info" effect="plain">模型调用</el-tag>
                        </template>
                    </el-table-column>

                    <template #empty>
                        <span class="empty">暂无记录，进行示例后刷新</span>
                    </template>
                </el-table>
            </section>
        </div>
    </div>
</template>

<style scoped>
.monitor-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
}

/* ---------- 页头 ---------- */
.monitor-header {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.monitor-header__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
}

.monitor-header__sub {
    font-size: 12px;
    color: var(--color-text-muted);
}

.monitor-header__spacer {
    flex: 1;
}

.monitor-header__time {
    font-size: 12px;
    color: var(--color-text-muted);
}

/* ---------- 主体 ---------- */
.monitor-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    flex: 1;
    min-height: 0;
    padding: var(--space-md);
    overflow-y: auto;
    background-color: var(--color-bg);
}

/* ---------- 指标卡 ---------- */
.cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--space-md);
}

.card {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

.card__label {
    font-size: 12px;
    color: var(--color-text-muted);
}

.card__value {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--color-text);
}

.card__hint {
    font-size: 11px;
    color: var(--color-text-muted);
}

/* ---------- 面板 ---------- */
.panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
    padding: var(--space-lg);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

.panel__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
}

.panel__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.panel__hint {
    font-size: 11px;
    color: var(--color-text-muted);
}

.empty {
    font-size: 13px;
    color: var(--color-text-muted);
}

.grid2 {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-md);
}

/* ---------- 柱状图 ---------- */
.legend {
    display: flex;
    gap: var(--space-md);
    font-size: 12px;
    color: var(--color-text-sub);
}

.legend__item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.legend__dot {
    width: 8px;
    height: 8px;
    border-radius: 2px;
}

.legend__dot--input {
    background-color: var(--color-primary);
}

.legend__dot--output {
    background-color: var(--color-info);
}

.chart {
    display: flex;
    align-items: flex-end;
    gap: var(--space-md);
    padding: var(--space-md) 0 0;
}

.chart__col {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.chart__bars {
    display: flex;
    align-items: flex-end;
    gap: 4px;
    height: 120px;
}

.chart__bar {
    width: 16px;
    border-radius: 3px 3px 0 0;
    transition: height 0.3s ease;
}

.chart__bar--input {
    background-color: var(--color-primary);
}

.chart__bar--output {
    background-color: var(--color-info);
}

.chart__label {
    font-size: 12px;
    color: var(--color-text-sub);
}

.chart__cost {
    font-size: 11px;
    color: var(--color-text-muted);
}

/* ---------- 模块分布 ---------- */
.features {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
}

.feature {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.feature__top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
}

.feature__name {
    font-size: 13px;
    color: var(--color-text);
}

.feature__meta {
    font-size: 11px;
    color: var(--color-text-muted);
}

.feature__track {
    height: 6px;
    overflow: hidden;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-full);
}

.feature__fill {
    height: 100%;
    background-color: var(--color-primary);
    border-radius: var(--radius-full);
    transition: width 0.3s ease;
}

/* ---------- 预算 ---------- */
.budget {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
}

.budget__top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
    font-size: 12px;
    color: var(--color-text-sub);
}

.budget__track {
    height: 10px;
    overflow: hidden;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-full);
}

.budget__fill {
    height: 100%;
    border-radius: var(--radius-full);
    transition: width 0.3s ease, background-color 0.3s ease;
}

.budget__fill--ok {
    background-color: var(--color-success);
}

.budget__fill--warn {
    background-color: var(--color-warning);
}

.budget__fill--danger {
    background-color: var(--color-danger);
}

.budget__hint {
    font-size: 11px;
    color: var(--color-text-muted);
}

.budget__form {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin-top: var(--space-xs);
}

/* ---------- 延迟 ---------- */
.latency {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(80px, 1fr));
    gap: var(--space-sm);
    padding-top: var(--space-md);
    border-top: 1px solid var(--color-border-light);
}

.latency__item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-sm);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.latency__label {
    font-size: 11px;
    color: var(--color-text-muted);
}

.latency__value {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

/* ---------- 最近调用表 ---------- */
/* 表格撑满面板：功能列用 min-width 做伸缩列，el-table 才会铺满 */
.calls-table {
    width: 100%;
}

.calls-table :deep(.el-table__cell) {
    padding: 8px 0;
}

.calls-table :deep(.el-table__header .cell) {
    font-size: 12px;
    color: var(--color-text-muted);
}

.calls-table :deep(.el-table__body .cell) {
    font-size: 12px;
}

.calls-table :deep(.el-table__empty-text) {
    font-size: 12px;
    color: var(--color-text-muted);
}

@media (max-width: 1100px) {
    .grid2 {
        grid-template-columns: minmax(0, 1fr);
    }
}
</style>