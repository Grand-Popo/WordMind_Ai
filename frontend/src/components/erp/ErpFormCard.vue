<script setup lang="ts">
import { computed } from 'vue'
import {
    EXPENSE_CATEGORY_LABELS,
    LEAVE_TYPE_LABELS,
    type ErpFormData,
    type ExpenseFormData,
    type FormType,
    type LeaveFormData,
} from '@/stores/erp'
import { formatMoney } from '@/utils/format'

/**
 * 表单预览卡：AI 解析出来的结构，提交前给用户核对。
 *
 * 用 formType 决定标题，用 `'items' in form` 判断是哪一种单据，
 * 这样不需要 any 断言，模板里也能拿到强类型字段。
 */
const props = defineProps<{
    formType: FormType
    form: ErpFormData
}>()

const title = computed(() => (props.formType === 'expense' ? '报销申请单' : '请假申请单'))

const expense = computed<ExpenseFormData | null>(() => {
    const value = props.form
    return 'items' in value ? value : null
})

const leave = computed<LeaveFormData | null>(() => {
    const value = props.form
    return 'workdays' in value ? value : null
})

/** el-table 的合计行：列数必须和模板一致，所以是 3 项 */
function summaryMethod(): string[] {
    return ['合计', '', expense.value ? formatMoney(expense.value.totalAmount) : '—']
}
</script>

<template>
    <div class="form-card">
        <div class="form-card__head">
            <span class="form-card__title">{{ title }}</span>
            <el-tag size="small" type="info" effect="plain">AI 自动填写</el-tag>
        </div>

        <!-- 报销单：明细表格 + 合计行 -->
        <template v-if="expense">
            <div class="form-card__meta">
                <span>类型：{{ EXPENSE_CATEGORY_LABELS[expense.category] }}</span>
                <span>事由：{{ expense.reason || '—' }}</span>
            </div>
            <el-table :data="expense.items" size="small" show-summary :summary-method="summaryMethod"
                class="form-card__table">
                <el-table-column label="项目" min-width="130">
                    <template #default="scope">
                        <div class="item-name">{{ scope.row.name }}</div>
                        <div v-if="scope.row.note" class="item-note">{{ scope.row.note }}</div>
                    </template>
                </el-table-column>
                <el-table-column label="日期" width="100">
                    <template #default="scope">{{ scope.row.date }}</template>
                </el-table-column>
                <el-table-column label="金额" width="88" align="right">
                    <template #default="scope">{{ formatMoney(Number(scope.row.amount)) }}</template>
                </el-table-column>
            </el-table>
        </template>

        <!-- 请假单：字段少，用描述列表更清楚 -->
        <el-descriptions v-else-if="leave" :column="1" border size="small">
            <el-descriptions-item label="假期类型">
                {{ LEAVE_TYPE_LABELS[leave.leaveType] }}
            </el-descriptions-item>
            <el-descriptions-item label="起止日期">
                {{ leave.startDate }} ~ {{ leave.endDate }}
            </el-descriptions-item>
            <el-descriptions-item label="工作日">{{ leave.workdays }} 天</el-descriptions-item>
            <el-descriptions-item label="事由">{{ leave.reason || '—' }}</el-descriptions-item>
        </el-descriptions>

        <!-- 合规提示：模型发现的 + 规则引擎算出来的 -->
        <div v-if="form.warnings.length > 0" class="form-card__warnings">
            <div class="form-card__warnings-head">
                <el-tag size="small" type="warning" effect="light">温馨提示</el-tag>
                <span class="form-card__warnings-count">{{ form.warnings.length }} 条</span>
            </div>
            <ul class="form-card__warn-list">
                <li v-for="warning in form.warnings" :key="warning">{{ warning }}</li>
            </ul>
        </div>
    </div>
</template>

<style scoped>
.form-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

.form-card__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
}

.form-card__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.form-card__meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-md);
    font-size: 12px;
    color: var(--color-text-sub);
}

/* ---------- 明细表：压紧行高，避免在 460px 左栏里显得挤 ---------- */
.form-card__table :deep(.el-table__cell) {
    padding: 6px 0;
}

.form-card__table :deep(.el-table__cell .cell) {
    font-size: 12px;
    line-height: 1.5;
}

.form-card__table :deep(.el-table__footer-wrapper .cell) {
    font-weight: 600;
    color: var(--color-text);
}

.item-name {
    font-size: 13px;
    color: var(--color-text);
}

.item-note {
    margin-top: 2px;
    font-size: 11px;
    color: var(--color-text-muted);
}

/* ---------- 提示区：标签说清楚是什么，别再放看不懂的小图标 ---------- */
.form-card__warnings {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: var(--space-sm) var(--space-md);
    background-color: rgba(217, 119, 6, 0.06);
    border: 1px solid rgba(217, 119, 6, 0.22);
    border-radius: var(--radius-md);
}

.form-card__warnings-head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
}

.form-card__warnings-count {
    font-size: 11px;
    color: var(--color-text-muted);
}

.form-card__warn-list {
    margin: 0;
    padding-left: 18px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--color-text-sub);
    list-style: disc;
}
</style>