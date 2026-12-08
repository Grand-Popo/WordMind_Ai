<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CopyDocument, MagicStick, RefreshRight, VideoPlay } from '@element-plus/icons-vue'
import { useWorkflowStore } from '@/stores/workflow'
import WorkflowGraph from '@/components/workflow/WorkflowGraph.vue'
import HumanReviewPanel from '@/components/workflow/HumanReviewPanel.vue'
import { renderMarkdown } from '@/utils/markdown'

/**
 * 内容生成工作流页面（第四章）。
 *
 * 布局对齐课程演示：
 *   左栏 = 模板选择 + 执行流程
 *   右栏 = 空态 / 输入表单 / 审核卡 / 结果卡，由 store.phase 驱动
 */
const store = useWorkflowStore()

const resultRef = ref<HTMLElement | null>(null)

onMounted(() => {
    void store.loadTemplates()
})

/* ---------------- Markdown 渲染 ---------------- */

const renderCache = new Map<string, string>()
const RENDER_CACHE_LIMIT = 50

/**
 * 渲染最终结果为可安全插入 DOM 的 HTML。
 * 流式期间返回空串，模板走纯文本分支。
 * @param text 结果文本
 */
function renderResult(text: string): string {
    if (store.phase !== 'completed' || text.length === 0) {
        return ''
    }
    const key = `${text.length}`
    const cached = renderCache.get(key)
    if (cached !== undefined) {
        return cached
    }
    const html = renderMarkdown(text)
    if (renderCache.size >= RENDER_CACHE_LIMIT) {
        renderCache.clear()
    }
    renderCache.set(key, html)
    return html
}

/* ---------------- 派生状态 ---------------- */

const activeTemplate = computed(() => store.activeTemplate)

/** 正在执行的节点标签（右栏「执行中」提示用） */
const runningLabel = computed(() => {
    const template = activeTemplate.value
    if (!template) {
        return ''
    }
    const running = template.nodes.find((node) => store.nodeStates[node.id] === 'running')
    return running?.label ?? template.nodes[0]?.label ?? ''
})

/** 左栏是否展示执行流程 */
const showSteps = computed(() => Boolean(activeTemplate.value) && store.phase !== 'idle')

/* ---------------- 交互 ---------------- */

function handleSelect(id: string): void {
    if (store.phase === 'running' || id === store.activeId) {
        return
    }
    store.selectTemplate(id)
}

async function handleStart(): Promise<void> {
    await store.start()
}

async function handleResume(feedback: string): Promise<void> {
    const ok = await store.resume(feedback)
    if (!ok) {
        ElMessage.warning('工作流已不在审核状态，请重新开始')
    }
}

function handleCancel(): void {
    store.resetRun()
}

async function copyResult(): Promise<void> {
    if (!store.result) {
        return
    }
    try {
        await navigator.clipboard.writeText(store.result)
        ElMessage.success('已复制')
    } catch {
        ElMessage.warning('复制失败，请手动选择文本')
    }
}

/** 阶段变化时把右栏滚到底（审核卡 / 结果出现时尤其需要） */
watch(
    () => `${store.phase}:${store.previewText.length}`,
    async () => {
        await nextTick()
        const el = resultRef.value
        if (el) {
            el.scrollTop = el.scrollHeight
        }
    },
)
</script>

<template>
    <div class="wf-view">
        <header class="wf-header">
            <h1 class="wf-header__title">内容生成工作流</h1>
            <span class="wf-header__sub">周报、纪要、邮件、PRD 一键生成</span>
            <span class="wf-header__spacer" />
            <el-tag v-if="store.phase === 'running'" type="primary" effect="plain" round>
                执行中
            </el-tag>
        </header>

        <div class="wf-grid">
            <!-- 左栏：模板 + 执行流程 -->
            <aside class="wf-side">
                <div class="wf-side__title">选择工作流模板</div>

                <div v-loading="store.loadingTemplates" class="wf-side__templates">
                    <button
                        v-for="item in store.templates"
                        :key="item.id"
                        type="button"
                        class="wf-template"
                        :class="{ 'wf-template--active': item.id === store.activeId }"
                        :disabled="store.phase === 'running'"
                        @click="handleSelect(item.id)"
                    >
                        <span class="wf-template__name">{{ item.name }}</span>
                        <span class="wf-template__desc">{{ item.description }}</span>
                    </button>
                </div>

                <template v-if="showSteps && activeTemplate">
                    <div class="wf-side__title">执行流程</div>
                    <WorkflowGraph
                        :nodes="activeTemplate.nodes"
                        :states="store.nodeStates"
                        :outputs="store.nodeOutputs"
                    />
                </template>
            </aside>

            <!-- 右栏：空态 / 表单 / 审核 / 结果 -->
            <section ref="resultRef" class="wf-main">
                <!-- 空态 -->
                <div v-if="store.phase === 'idle' && !activeTemplate" class="wf-empty">
                    <el-icon :size="44" color="var(--color-text-muted)">
                        <MagicStick />
                    </el-icon>
                    <h2 class="wf-empty__title">选择一个工作流模板</h2>
                    <p class="wf-empty__desc">从左侧选择工作流类型，然后输入内容开始执行</p>
                </div>

                <!-- 表单 -->
                <div v-else-if="store.phase === 'idle' && activeTemplate" class="panel">
                    <div class="panel__head">
                        <span class="panel__title">{{ activeTemplate.name }}</span>
                        <span class="panel__desc">{{ activeTemplate.description }}</span>
                    </div>

                    <div
                        v-for="field in activeTemplate.fields"
                        :key="field.key"
                        class="field"
                    >
                        <div class="field__label">
                            {{ field.label }}
                            <span v-if="!field.required" class="field__optional">选填</span>
                        </div>
                        <el-input
                            v-if="field.rows === 1"
                            v-model="store.values[field.key]"
                            :placeholder="field.placeholder"
                            :maxlength="field.maxLength"
                            clearable
                        />
                        <el-input
                            v-else
                            v-model="store.values[field.key]"
                            type="textarea"
                            :rows="field.rows"
                            resize="none"
                            :placeholder="field.placeholder"
                            :maxlength="field.maxLength"
                            show-word-limit
                        />
                    </div>

                    <div class="panel__actions">
                        <el-button link @click="store.fillSamples()">填入示例</el-button>
                        <el-button
                            type="primary"
                            :icon="VideoPlay"
                            :disabled="!store.canStart"
                            @click="handleStart"
                        >
                            开始执行
                        </el-button>
                    </div>
                </div>

                <!-- 执行中 -->
                <div v-else-if="store.phase === 'running'" class="panel">
                    <div class="panel__head">
                        <span class="panel__title">
                            <el-icon class="is-loading"><MagicStick /></el-icon>
                            正在执行：{{ runningLabel }}
                        </span>
                        <el-button type="danger" plain size="small" @click="store.stop()">
                            停止
                        </el-button>
                    </div>
                    <div v-if="store.previewText" class="panel__stream">
                        {{ store.previewText }}
                    </div>
                    <div v-else class="panel__waiting">请稍候，每一步的输出会实时出现在左侧流程里…</div>
                </div>

                <!-- 暂停：人工审核 -->
                <HumanReviewPanel
                    v-else-if="store.phase === 'paused'"
                    :intermediates="store.intermediates"
                    :submitting="store.running"
                    @approve="handleResume"
                    @cancel="handleCancel"
                />

                <!-- 完成：结果 -->
                <div v-else-if="store.phase === 'completed'" class="panel">
                    <div class="panel__head">
                        <span class="panel__title">生成结果</span>
                        <div class="panel__head-actions">
                            <el-button link size="small" :icon="RefreshRight" @click="store.resetRun()">
                                重新生成
                            </el-button>
                            <el-button link size="small" :icon="CopyDocument" @click="copyResult">
                                复制
                            </el-button>
                        </div>
                    </div>
                    <div class="markdown-body" v-html="renderResult(store.result)" />
                </div>

                <el-alert
                    v-if="store.error"
                    class="wf-error"
                    :title="store.error"
                    type="error"
                    show-icon
                    :closable="false"
                />
            </section>
        </div>
    </div>
</template>

<style scoped>
.wf-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
}

/* ---------- 页面标题 ---------- */
.wf-header {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.wf-header__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
}

.wf-header__sub {
    font-size: 12px;
    color: var(--color-text-muted);
}

.wf-header__spacer {
    flex: 1;
}

/* ---------- 两栏 ---------- */
.wf-grid {
    display: grid;
    grid-template-columns: 300px 1fr;
    flex: 1;
    min-height: 0;
}

.wf-side {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md);
    overflow-y: auto;
    background-color: var(--color-surface);
    border-right: 1px solid var(--color-border);
}

.wf-side__title {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.wf-side__templates {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin-bottom: var(--space-sm);
}

.wf-template {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-sm) var(--space-md);
    font: inherit;
    text-align: left;
    cursor: pointer;
    background-color: var(--color-surface-hover);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition: border-color 0.15s ease, background-color 0.15s ease;
}

.wf-template:hover:not(:disabled) {
    border-color: var(--color-primary-border);
}

.wf-template--active {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
}

.wf-template:disabled {
    cursor: not-allowed;
    opacity: 0.6;
}

.wf-template__name {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text);
}

.wf-template__desc {
    font-size: 12px;
    line-height: 1.5;
    color: var(--color-text-muted);
}

/* ---------- 右栏 ---------- */
.wf-main {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
    padding: var(--space-lg);
    overflow-y: auto;
    background-color: var(--color-bg);
}

.wf-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    text-align: center;
}

.wf-empty__title {
    margin: var(--space-md) 0 var(--space-sm);
    font-size: 18px;
    font-weight: 500;
    color: var(--color-text);
}

.wf-empty__desc {
    margin: 0;
    font-size: 13px;
    color: var(--color-text-muted);
}

/* ---------- 面板 ---------- */
.panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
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
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    font-size: 15px;
    font-weight: 600;
    color: var(--color-text);
}

.panel__desc {
    font-size: 12px;
    color: var(--color-text-muted);
}

.panel__head-actions {
    display: flex;
    gap: var(--space-sm);
}

.panel__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--color-border-light);
}

.panel__stream {
    max-height: 420px;
    padding: var(--space-md);
    overflow-y: auto;
    font-size: 14px;
    line-height: 1.7;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.panel__waiting {
    font-size: 13px;
    color: var(--color-text-muted);
}

/* ---------- 字段 ---------- */
.field {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
}

.field__label {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.field__optional {
    margin-left: var(--space-xs);
    font-size: 11px;
    font-weight: 400;
    color: var(--color-text-muted);
}

.wf-error {
    margin-top: auto;
}
</style>
