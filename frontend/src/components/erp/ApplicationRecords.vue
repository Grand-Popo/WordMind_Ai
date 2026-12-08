<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ApplicationSummary, FormType } from '@/stores/erp'
import { formatDateTime, formatMoney } from '@/utils/format'

/**
 * 申请记录列表（抽屉内容）。
 *
 * 为什么做成抽屉：记录会有几十上百条，摊在左栏会把页面撑得很长。
 * 这里固定高度、内部滚动，并支持按单据类型筛选。
 */
const props = defineProps<{
    records: ApplicationSummary[]
    activeId: string
    loading: boolean
}>()

const emit = defineEmits<{ select: [id: string] }>()

/** 筛选：全部 / 报销 / 请假 */
const filter = ref<'all' | FormType>('all')

/** 筛选后的记录 */
const visibleRecords = computed(() =>
    filter.value === 'all'
        ? props.records
        : props.records.filter((item) => item.formType === filter.value),
)

/** 状态标签配色 */
function statusType(status: ApplicationSummary['status']): 'success' | 'danger' | 'info' {
    if (status === 'approved') {
        return 'success'
    }
    if (status === 'rejected') {
        return 'danger'
    }
    return 'info'
}

/** 状态文案 */
function statusText(status: ApplicationSummary['status']): string {
    if (status === 'approved') {
        return '已通过'
    }
    if (status === 'rejected') {
        return '已驳回'
    }
    return '审批中'
}

/** 金额或天数 */
function amountText(item: ApplicationSummary): string {
    return item.amount !== null ? formatMoney(item.amount) : `${item.workdays ?? 0} 个工作日`
}
</script>

<template>
    <div class="records">
        <el-radio-group v-model="filter" size="small" class="records__filter">
            <el-radio-button value="all">全部</el-radio-button>
            <el-radio-button value="expense">报销</el-radio-button>
            <el-radio-button value="leave">请假</el-radio-button>
        </el-radio-group>

        <div v-loading="loading" class="records__list">
            <p v-if="visibleRecords.length === 0" class="records__empty">
                {{ records.length === 0 ? '还没有申请记录' : '当前筛选下没有记录' }}
            </p>

            <button v-for="item in visibleRecords" :key="item.id" type="button" class="record"
                :class="{ 'record--active': item.id === activeId }" @click="emit('select', item.id)">
                <div class="record__top">
                    <span class="record__title">{{ item.title }}</span>
                    <el-tag size="small" :type="statusType(item.status)" effect="plain">
                        {{ statusText(item.status) }}
                    </el-tag>
                </div>
                <div class="record__meta">
                    <span>{{ amountText(item) }}</span>
                    <span>·</span>
                    <span>{{ formatDateTime(item.createdAt) }}</span>
                    <span>·</span>
                    <span class="record__id">{{ item.id }}</span>
                </div>
            </button>
        </div>
    </div>
</template>

<style scoped>
.records {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    height: 100%;
    min-height: 0;
}

.records__filter {
    flex: none;
}

/* 关键：列表内部滚动，抽屉高度固定，100 条也不会撑长页面 */
.records__list {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-xs);
    min-height: 0;
    overflow-y: auto;
}

.records__empty {
    margin: 0;
    font-size: 12px;
    color: var(--color-text-muted);
}

.record {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--space-sm) var(--space-md);
    font: inherit;
    text-align: left;
    cursor: pointer;
    background-color: var(--color-surface-hover);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition: border-color 0.15s ease;
}

.record:hover {
    border-color: var(--color-primary-border);
}

.record--active {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
}

.record__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
}

.record__title {
    overflow: hidden;
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.record__meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
    font-size: 12px;
    color: var(--color-text-muted);
}

.record__id {
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 11px;
}
</style>