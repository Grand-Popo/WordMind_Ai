<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { MagicStick, Tickets } from '@element-plus/icons-vue'
import {
    EXPENSE_SAMPLES,
    LEAVE_SAMPLES,
    LEAVE_TYPE_LABELS,
    useErpStore,
} from '@/stores/erp'
import ErpFormCard from '@/components/erp/ErpFormCard.vue'
import ApprovalPanel from '@/components/erp/ApprovalPanel.vue'
import ApplicationRecords from '@/components/erp/ApplicationRecords.vue'
import { formatMoney } from '@/utils/format'

/**
 * ERP 报销与请假页面（第五章）。
 *
 * 布局对照课程演示：
 *   左栏 = 报销/请假页签 + 自然语言输入 + 表单预览 + 提交卡
 *   右栏 = 空态提示 / 审批流 + 对话
 *   申请记录 = 页头按钮打开的抽屉（记录再多也不撑长左栏）
 */
const store = useErpStore()

onMounted(() => {
    void store.loadRecords()
})

// 离开页面时中断还在跑的审批流，避免组件卸载后继续写状态
onBeforeUnmount(() => {
    store.stop()
})

/** 申请记录抽屉开关 */
const recordsOpen = ref(false)

/** 当前选中的示例文案，用来做选中高亮 */
const activeSample = ref('')

/** 打开抽屉时顺带刷新一次，保证看到最新记录 */
async function openRecords(): Promise<void> {
    recordsOpen.value = true
    await store.loadRecords()
}

/** 点某条记录：载入详情并收起抽屉 */
async function handleSelectRecord(id: string): Promise<void> {
    const ok = await store.openRecord(id)
    if (ok) {
        recordsOpen.value = false
    }
}

/** 点示例：填进输入框，并高亮这一条 */
function handleSample(text: string): void {
    activeSample.value = text
    store.fillDraft(text)
}

// 用户手动改输入框时，取消示例高亮（改完内容就不再是「那条示例」了）
watch(
    () => store.drafts[store.formType],
    (value) => {
        if (value !== activeSample.value) {
            activeSample.value = ''
        }
    },
)

/** 输入框占位文案 */
const placeholder = computed(() =>
    store.formType === 'expense'
        ? '如："上周去北京出差，高铁来回820元，住宿两晚1160元，帮我填报销单"'
        : '如："我下周一至周三请年假，去外地旅游，请帮我走申请流程"',
)

/** 当前页签的示例 */
const samples = computed(() => (store.formType === 'expense' ? EXPENSE_SAMPLES : LEAVE_SAMPLES))

/** 右栏标题：报销显示「事由 · 金额」，请假显示「年假 · 3 个工作日」 */
const approvalTitle = computed(() => {
    const value = store.form
    if (!value) {
        return ''
    }
    if ('items' in value) {
        return `${value.reason || '报销申请'} · ${formatMoney(value.totalAmount)}`
    }
    return `${LEAVE_TYPE_LABELS[value.leaveType]} · ${value.workdays} 个工作日`
})

/** 顶部单据类型文案 */
const typeLabel = computed(() => (store.formType === 'expense' ? '报销申请' : '请假申请'))

/** 切换页签（el-tabs 的 name 是 string | number，这里收窄成 FormType） */
function handleTabChange(name: string | number): void {
    if (name === 'expense' || name === 'leave') {
        store.setFormType(name)
        activeSample.value = ''
    }
}

/** AI 解析 */
async function handleParse(): Promise<void> {
    const ok = await store.parse()
    if (!ok && store.error) {
        ElMessage.warning(store.error)
    }
}

/** 提交审批 */
async function handleSubmit(): Promise<void> {
    const ok = await store.submit()
    if (!ok && store.error) {
        ElMessage.error(store.error)
        return
    }
    if (ok) {
        ElMessage.success('已提交，审批人正在处理')
    }
}
</script>

<template>
    <div class="erp-view">
        <header class="erp-header">
            <h1 class="erp-header__title">ERP 报销与请假</h1>
            <span class="erp-header__sub">智能填单，AI 模拟审批流程</span>
            <span class="erp-header__spacer" />

            <el-button type="primary" class="erp-header__records" :icon="Tickets" @click="openRecords">
                申请记录
                <span class="erp-header__count">{{ store.records.length }}</span>
            </el-button>

            <el-tag type="info" effect="plain" size="small">原型模式</el-tag>
        </header>

        <div class="erp-body">
            <!-- 左栏：输入 + 表单 + 提交 -->
            <aside class="erp-left">
                <el-tabs :model-value="store.formType" class="erp-tabs" @tab-change="handleTabChange">
                    <el-tab-pane label="报销申请" name="expense" />
                    <el-tab-pane label="请假申请" name="leave" />
                </el-tabs>

                <section class="erp-input">
                    <div class="erp-input__label">用自然语言描述</div>

                    <div class="erp-input__samples">
                        <el-check-tag v-for="item in samples" :key="item" :checked="activeSample === item"
                            class="erp-sample" @change="handleSample(item)">
                            {{ item }}
                        </el-check-tag>
                    </div>

                    <el-input v-model="store.drafts[store.formType]" type="textarea" :rows="4" resize="none"
                        maxlength="500" show-word-limit :placeholder="placeholder" />

                    <div class="erp-input__actions">
                        <span class="erp-input__count">
                            {{ store.drafts[store.formType].length }} 字
                        </span>
                        <el-button type="primary" :icon="MagicStick" :loading="store.parsing"
                            :disabled="!store.canParse" @click="handleParse">
                            AI 解析
                        </el-button>
                    </div>
                </section>

                <ErpFormCard v-if="store.form" :form-type="store.formType" :form="store.form" />

                <section v-if="store.form" class="erp-submit">
                    <p class="erp-submit__hint">确认表单内容无误后，点击提交进入审批流程</p>
                    <div class="erp-submit__actions">
                        <el-button :disabled="store.submitting" @click="store.resetForm()">
                            重新填写
                        </el-button>
                        <el-button type="primary" :loading="store.submitting" :disabled="!store.canSubmit"
                            @click="handleSubmit">
                            提交审批
                        </el-button>
                    </div>
                </section>

                <el-alert v-if="store.error && !store.hasApproval" :title="store.error" type="error" show-icon
                    :closable="false" />
            </aside>

            <!-- 右栏：空态 / 审批 -->
            <section class="erp-right">
                <ApprovalPanel v-if="store.hasApproval" :app-id="store.appId" :type-label="typeLabel"
                    :title="approvalTitle" :steps="store.steps" :messages="store.messages"
                    :final-status="store.finalStatus" :final-comment="store.finalComment"
                    :typing-role="store.typingRole" @restart="store.startNew()" />

                <div v-else class="erp-hero">
                    <h2 class="erp-hero__title">ERP 智能报销与请假</h2>
                    <p class="erp-hero__desc">
                        在左侧用自然语言描述，AI 自动填表后提交，多个 Agent 模拟真实审批流程
                    </p>
                    <ul class="erp-hero__list">
                        <li>自然语言填单，告别繁琐表格</li>
                        <li>多 Agent 模拟真实审批对话</li>
                        <li>自动检测不合规费用</li>
                    </ul>
                    <p class="erp-hero__hint">先在左侧输入一句话，点击「AI 解析」开始</p>
                </div>
            </section>
        </div>

        <!-- 申请记录抽屉：记录再多也不撑长左栏 -->
        <el-drawer v-model="recordsOpen" size="460px">
            <template #header>
                <div class="drawer-head">
                    <span class="drawer-head__title">申请记录 ({{ store.records.length }})</span>
                    <el-tag size="small" type="info" effect="plain">原型模式 · 重启丢失</el-tag>
                    <span class="drawer-head__spacer" />
                    <el-button size="small" :loading="store.recordsLoading" @click="store.loadRecords()">
                        刷新
                    </el-button>
                </div>
            </template>

            <ApplicationRecords :records="store.records" :active-id="store.appId" :loading="store.recordsLoading"
                @select="handleSelectRecord" />
        </el-drawer>
    </div>
</template>

<style scoped>
.erp-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
}

/* ---------- 页头 ---------- */
.erp-header {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.erp-header__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
}

.erp-header__sub {
    font-size: 12px;
    color: var(--color-text-muted);
}

.erp-header__spacer {
    flex: 1;
}

/* 申请记录按钮：比默认高一档，实色更醒目 */
.erp-header__records {
    height: 34px;
    padding: 0 14px;
    font-weight: 500;
}

/* 按钮里的数量徽标：白底 + 主色数字，实色按钮上也看得清 */
.erp-header__count {
    display: inline-block;
    min-width: 18px;
    margin-left: 6px;
    padding: 0 5px;
    font-size: 11px;
    line-height: 16px;
    color: var(--color-primary);
    text-align: center;
    background-color: rgba(255, 255, 255, 0.92);
    border-radius: var(--radius-full);
}

/* ---------- 两栏 ---------- */
.erp-body {
    display: grid;
    grid-template-columns: 460px minmax(0, 1fr);
    /* 关键：不写行高时 grid 行按内容撑开，内容一多就会被 overflow:hidden 裁掉 */
    grid-template-rows: minmax(0, 1fr);
    flex: 1;
    min-height: 0;
}

.erp-left {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-md);
    overflow-y: auto;
    min-height: 0;
    background-color: var(--color-surface);
    border-right: 1px solid var(--color-border);
}

/* 左栏整体滚动，子卡片不许被 flex 压扁 */
.erp-left>* {
    flex: none;
}

.erp-tabs {
    flex: none;
}

/* ---------- 输入区 ---------- */
.erp-input {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
}

.erp-input__label {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.erp-input__samples {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-xs);
}

/* 示例：圆角胶囊 + 浅底，悬停和选中都有反馈 */
.erp-sample {
    max-width: 100%;
    padding: 4px 10px;
    overflow: hidden;
    font-size: 12px;
    font-weight: 400;
    line-height: 1.6;
    color: var(--color-text-sub);
    text-overflow: ellipsis;
    white-space: nowrap;
    background-color: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-full);
    transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
}

.erp-sample:hover {
    color: var(--color-primary);
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary-border);
}

.erp-sample.is-checked {
    font-weight: 500;
    color: var(--color-primary);
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
}

.erp-input__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.erp-input__count {
    font-size: 12px;
    color: var(--color-text-muted);
}

/* ---------- 提交卡 ---------- */
.erp-submit {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-lg);
}

.erp-submit__hint {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--color-text-sub);
}

.erp-submit__actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-sm);
}

/* ---------- 右栏 ---------- */
.erp-right {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    padding: var(--space-lg);
    overflow: hidden;
    background-color: var(--color-bg);
}

.erp-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    flex: 1;
    text-align: center;
}

.erp-hero__title {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    color: var(--color-text);
}

.erp-hero__desc {
    margin: 0;
    font-size: 13px;
    line-height: 1.8;
    color: var(--color-text-sub);
}

.erp-hero__list {
    margin: var(--space-sm) 0 0;
    padding: 0;
    font-size: 13px;
    line-height: 2;
    color: var(--color-text-muted);
    list-style: none;
}

.erp-hero__hint {
    margin-top: var(--space-md);
    font-size: 12px;
    color: var(--color-text-muted);
}

/* ---------- 申请记录抽屉 ---------- */
.drawer-head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    width: 100%;
}

.drawer-head__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.drawer-head__spacer {
    flex: 1;
}
</style>