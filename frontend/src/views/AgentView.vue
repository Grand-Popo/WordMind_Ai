<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CopyDocument, Cpu, Loading } from '@element-plus/icons-vue'
import { useAgentStore } from '@/stores/agent'
import type { AgentTask } from '@/stores/agent'
import TaskSidebar from '@/components/agent/TaskSidebar.vue'
import ToolCallCard from '@/components/agent/ToolCallCard.vue'
import { renderMarkdown } from '@/utils/markdown'

const store = useAgentStore()

/** 左栏输入框的内容 */
const taskText = ref('')

/** 任务列表容器：用于自动滚到底部 */
const scrollRef = ref<HTMLElement | null>(null)

/* ---------------- Markdown 渲染 ---------------- */

/**
 * 渲染结果缓存。
 *
 * 渲染一条长回答要跑 marked + DOMPurify + 代码高亮，
 * 每次重渲染都重算会明显卡顿，所以按「任务 id + 内容长度」缓存。
 */
const renderCache = new Map<string, string>()
const RENDER_CACHE_LIMIT = 100

/**
 * 把回答渲染成可安全交给 v-html 的 HTML。
 *
 * 流式期间返回空串：此时模板走纯文本分支，
 * 避免每来一个 token 就重算一遍 Markdown。
 * @param task 当前任务
 */
function renderSafe(task: AgentTask): string {
    if (task.status === 'running' || task.answer.length === 0) {
        return ''
    }

    const key = `${task.id}:${task.answer.length}`
    const cached = renderCache.get(key)
    if (cached !== undefined) {
        return cached
    }

    const html = renderMarkdown(task.answer)
    if (renderCache.size >= RENDER_CACHE_LIMIT) {
        renderCache.clear()
    }
    renderCache.set(key, html)
    return html
}

/* ---------------- 展示辅助 ---------------- */

function formatTime(timestamp: number): string {
    return new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false })
}

function formatSeconds(ms: number): string {
    if (ms <= 0) {
        return ''
    }
    return `${(ms / 1000).toFixed(1)}s`
}

function statusType(status: AgentTask['status']): 'primary' | 'success' | 'danger' {
    if (status === 'running') {
        return 'primary'
    }
    return status === 'done' ? 'success' : 'danger'
}

function statusLabel(status: AgentTask['status']): string {
    if (status === 'running') {
        return '执行中'
    }
    return status === 'done' ? '已完成' : '失败'
}

/* ---------------- 交互 ---------------- */

async function scrollToBottom(): Promise<void> {
    await nextTick()
    const el = scrollRef.value
    if (el) {
        el.scrollTop = el.scrollHeight
    }
}

/**
 * 任务数 / 步数 / 回答长度任一变化就滚到底。
 * 用一个字符串信号聚合三处变化，避免写三个 watch。
 */
const contentSignal = computed(() => {
    const last = store.tasks.at(-1)
    return `${store.tasks.length}:${last?.steps.length ?? 0}:${last?.answer.length ?? 0}`
})

watch(contentSignal, () => void scrollToBottom())

async function handleSubmit(): Promise<void> {
    await store.run(taskText.value)
}

function handleClear(): void {
    store.clear()
}

async function copyAnswer(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text)
        ElMessage.success('已复制')
    } catch {
        ElMessage.warning('复制失败，请手动选择文本')
    }
}

/**
 * 代码块复制（事件委托）。
 *
 * 复制按钮是 Markdown 渲染出来的（v-html），没法直接绑事件，
 * 所以在内容容器上统一委托，逻辑与对话页、知识库页保持一致。
 */
async function handleContentClick(event: MouseEvent): Promise<void> {
    const target = event.target as HTMLElement | null
    const button = target?.closest('.code-block__copy') as HTMLButtonElement | null
    if (!button) {
        return
    }

    const code = button.closest('.code-block')?.querySelector('code')?.textContent ?? ''
    if (!code) {
        ElMessage.warning('没有可复制的内容')
        return
    }

    try {
        await navigator.clipboard.writeText(code)
        ElMessage.success('代码已复制')
    } catch {
        ElMessage.warning('复制失败，请手动选择')
    }
}
</script>

<template>
    <div class="agent-view">
        <!-- 左栏：输入 + 示例 + 工具清单 -->
        <TaskSidebar v-model="taskText" :running="store.running" @submit="handleSubmit" @stop="store.stop()"
            @clear="handleClear" />

        <!-- 右栏：任务与步骤 -->
        <section class="agent-main">
            <header class="agent-main__header">
                <div>
                    <h1 class="agent-main__title">任务执行 Agent</h1>
                    <p class="agent-main__subtitle">复杂任务自动拆解 · 工具调用可视化</p>
                </div>
                <el-tag v-if="store.running" type="primary" effect="plain" round>执行中</el-tag>
            </header>

            <div ref="scrollRef" class="agent-tasks">
                <!-- 空状态 -->
                <div v-if="store.tasks.length === 0" class="agent-empty">
                    <el-icon :size="48" color="var(--color-text-muted)">
                        <Cpu />
                    </el-icon>
                    <h2 class="agent-empty__title">描述一个任务，Agent 会自己拆步骤</h2>
                    <p class="agent-empty__desc">
                        例如「搜索 Vue3 最新版本，然后计算 1500 + 800 的总和」，
                        每一步的工具调用、入参、出参都会实时展示。
                    </p>
                </div>

                <!-- 任务列表 -->
                <article v-for="(task, index) in store.tasks" :key="task.id" class="task">
                    <div class="task__head">
                        <span class="task__index">任务 #{{ index + 1 }}</span>
                        <span class="task__time">{{ formatTime(task.startedAt) }}</span>
                        <span v-if="formatSeconds(task.durationMs)" class="task__duration">
                            {{ formatSeconds(task.durationMs) }}
                        </span>
                        <span class="task__spacer" />
                        <el-tag size="small" :type="statusType(task.status)" effect="plain">
                            {{ statusLabel(task.status) }}
                        </el-tag>
                    </div>

                    <p class="task__text">{{ task.text }}</p>

                    <!-- 步骤卡片 -->
                    <div v-if="task.steps.length > 0" class="task__steps">
                        <ToolCallCard v-for="step in task.steps" :key="step.stepId" :step="step" />
                    </div>

                    <!-- 最终回答 -->
                    <div v-if="task.answer || task.status === 'running'" class="task__answer">
                        <div class="task__answer-head">
                            <span>最终回答</span>
                            <el-button v-if="task.status === 'done' && task.answer" link size="small"
                                :icon="CopyDocument" @click="copyAnswer(task.answer)">
                                复制
                            </el-button>
                        </div>

                        <!-- 还没出字：转圈 -->
                        <div v-if="task.status === 'running' && task.answer.length === 0" class="task__thinking">
                            <el-icon class="is-loading">
                                <Loading />
                            </el-icon>
                            正在思考…
                        </div>

                        <!-- 流式期间：纯文本，不走 Markdown -->
                        <div v-else-if="task.status === 'running'" class="task__answer-raw">
                            {{ task.answer }}
                        </div>

                        <!-- 结束后：渲染 Markdown -->
                        <!-- eslint-disable vue/no-v-html -->
                        <!-- 已由 utils/markdown.ts 经 DOMPurify 消毒，禁止绕过 -->
                        <div v-else class="markdown-body" @click="handleContentClick" v-html="renderSafe(task)" />
                        <!-- eslint-enable vue/no-v-html -->
                    </div>

                    <el-alert v-if="task.error" :title="task.error" type="error" show-icon :closable="false" />
                </article>
            </div>
        </section>
    </div>
</template>

<style scoped>
.agent-view {
    display: grid;
    grid-template-columns: 320px 1fr;
    height: 100%;
    overflow: hidden;
}

/* ---------- 右栏 ---------- */
.agent-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100%;
    overflow: hidden;
}

.agent-main__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.agent-main__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
}

.agent-main__subtitle {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--color-text-muted);
}

.agent-tasks {
    flex: 1;
    min-height: 0;
    padding: var(--space-lg);
    overflow-y: auto;
}

/* ---------- 空状态 ---------- */
.agent-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    text-align: center;
}

.agent-empty__title {
    margin: var(--space-md) 0 var(--space-sm);
    font-size: 18px;
    font-weight: 500;
    color: var(--color-text);
}

.agent-empty__desc {
    max-width: 420px;
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--color-text-muted);
}

/* ---------- 任务块 ---------- */
.task {
    padding: var(--space-md);
    margin-bottom: var(--space-lg);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

.task__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    font-size: 12px;
    color: var(--color-text-muted);
}

.task__index {
    font-weight: 600;
    color: var(--color-text-sub);
}

.task__spacer {
    flex: 1;
}

.task__text {
    margin: var(--space-sm) 0 var(--space-md);
    font-size: 14px;
    line-height: 1.7;
    color: var(--color-text);
}

.task__steps {
    margin-bottom: var(--space-md);
}

/* ---------- 最终回答 ---------- */
.task__answer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--space-xs);
    font-size: 12px;
    color: var(--color-text-muted);
}

.task__thinking {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    font-size: 13px;
    color: var(--color-text-muted);
}

.task__answer-raw {
    font-size: 14px;
    line-height: 1.7;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
}

/* 小屏时左栏收窄，避免右栏被挤没 */
@media (max-width: 1100px) {
    .agent-view {
        grid-template-columns: 280px 1fr;
    }
}
</style>