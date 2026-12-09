<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Delete, Plus, RefreshLeft, VideoPlay } from '@element-plus/icons-vue'
import { temperatureHint, usePromptStore, type PromptVersion } from '@/stores/prompt'
import ScoreCard from '@/components/prompt/ScoreCard.vue'
import { formatDateTime } from '@/utils/format'

/**
 * Prompt 调试工具（第六章）。
 *
 * 三个页签放在同一个页面里，用 v-if 切换：
 *   - 单次测试：SSE 流式输出 + 延迟/token 统计
 *   - A/B 对比：两侧 Prompt 同一问题，AI 分开评分后比较
 *   - 模板管理：保存模板、查看版本历史、回填旧版本
 */
const store = usePromptStore()

/** 当前页签（用 string，避免 el-radio-group 的泛型不匹配） */
const activeTab = ref('test')

/** 单次测试里「从模板加载」选中的 id */
const templatePick = ref('')

onMounted(() => {
    void store.loadTemplates()
})

onBeforeUnmount(() => {
    store.stopTest()
})

/** 当前选中的模板（模板页签右侧用） */
const activeTemplate = computed(() => store.activeTemplate)

/** 历史版本倒序展示，新的在上面 */
const versionsDesc = computed<PromptVersion[]>(() =>
    activeTemplate.value ? [...activeTemplate.value.versions].reverse() : [],
)

/** 运行单次测试 */
async function handleRun(): Promise<void> {
    const ok = await store.runTest()
    if (!ok && store.testError) {
        ElMessage.warning(store.testError)
    }
}

/** 清空输出 */
function handleClear(): void {
    store.clearOutput()
}

/** 复制输出 */
async function handleCopy(): Promise<void> {
    if (!store.output) {
        return
    }
    try {
        await navigator.clipboard.writeText(store.output)
        ElMessage.success('已复制')
    } catch {
        ElMessage.warning('复制失败，请手动选择文本')
    }
}

/** 从模板加载进单次测试 */
function handleTemplatePick(value: unknown): void {
    if (typeof value === 'string' && value) {
        store.applyTemplateToTest(value)
        ElMessage.success('已填入 System Prompt')
    }
}

/** 跑 A/B */
async function handleAb(): Promise<void> {
    const ok = await store.runAb()
    if (!ok && store.abError) {
        ElMessage.error(store.abError)
    }
}

/** 新建模板 */
function handleNewTemplate(): void {
    store.newTemplate()
}

/** 保存模板 */
async function handleSave(): Promise<void> {
    const ok = await store.saveTemplate()
    if (ok) {
        ElMessage.success('已保存，旧内容已进入版本历史')
    } else if (store.templatesError) {
        ElMessage.error(store.templatesError)
    }
}

/** 删除模板 */
async function handleDelete(): Promise<void> {
    const id = store.editing.id
    if (!id) {
        return
    }
    try {
        await ElMessageBox.confirm('删除后不可恢复，确定删除这个模板？', '删除模板', {
            type: 'warning',
            confirmButtonText: '删除',
            cancelButtonText: '取消',
        })
    } catch {
        return
    }

    const ok = await store.removeTemplate(id)
    if (ok) {
        ElMessage.success('已删除')
    } else if (store.templatesError) {
        ElMessage.error(store.templatesError)
    }
}

/** 恢复某个历史版本到编辑区 */
function handleRestore(version: PromptVersion): void {
    store.restoreVersion(version)
    ElMessage.success(`已回填 v${version.version}，保存后会生成新版本`)
}
</script>

<template>
    <div class="prompt-view">
        <header class="prompt-header">
            <h1 class="prompt-header__title">Prompt 调试</h1>
            <span class="prompt-header__sub">单次测试、A/B 对比、模板版本管理</span>
            <span class="prompt-header__spacer" />

            <el-radio-group v-model="activeTab" size="small">
                <el-radio-button value="test">单次测试</el-radio-button>
                <el-radio-button value="ab">A/B 对比</el-radio-button>
                <el-radio-button value="templates">模板管理</el-radio-button>
            </el-radio-group>

            <el-tag type="info" effect="plain" size="small">原型模式</el-tag>
        </header>

        <!-- ================= 单次测试 ================= -->
        <div v-if="activeTab === 'test'" class="prompt-body prompt-body--split">
            <section class="panel panel--scroll">
                <div class="field">
                    <div class="field__label">
                        从模板加载
                        <span class="field__hint">选填，会把内容填到下面的 System Prompt</span>
                    </div>
                    <el-select v-model="templatePick" placeholder="选择一个已有模板" clearable
                        @change="handleTemplatePick">
                        <el-option v-for="item in store.templates" :key="item.id" :label="item.name" :value="item.id" />
                    </el-select>
                </div>

                <div class="field">
                    <div class="field__label">System Prompt</div>
                    <el-input v-model="store.testConfig.systemPrompt" type="textarea" :rows="7" resize="none"
                        maxlength="8000" show-word-limit
                        placeholder="例如：你是一名严谨的技术顾问，回答先给结论，再给三条依据。" />
                </div>

                <div class="field">
                    <div class="field__label">User Message</div>
                    <el-input v-model="store.testConfig.userMessage" type="textarea" :rows="3" resize="none"
                        maxlength="2000" show-word-limit placeholder="输入要测试的问题" />
                </div>

                <div class="params">
                    <div class="param">
                        <div class="param__label">
                            Temperature
                            <span class="param__value">
                                {{ store.testConfig.temperature.toFixed(1) }}
                            </span>
                        </div>
                        <el-slider v-model="store.testConfig.temperature" :min="0" :max="2" :step="0.1"
                            :show-tooltip="false" />
                        <div class="param__hint">{{ temperatureHint(store.testConfig.temperature) }}</div>
                    </div>

                    <div class="param param--tokens">
                        <div class="param__label">Max Tokens</div>
                        <el-input-number v-model="store.testConfig.maxTokens" :min="16" :max="4096" :step="64"
                            controls-position="right" />
                    </div>
                </div>

                <div class="panel__actions">
                    <el-button :icon="Delete" :disabled="store.running" @click="handleClear">
                        清空输出
                    </el-button>
                    <el-button v-if="store.running" type="danger" plain @click="store.stopTest()">
                        停止
                    </el-button>
                    <el-button v-else type="primary" :icon="VideoPlay" :disabled="!store.canRunTest" @click="handleRun">
                        运行
                    </el-button>
                </div>
            </section>

            <section class="panel panel--scroll">
                <div class="panel__head">
                    <span class="panel__title">输出</span>
                    <div class="panel__head-right">
                        <el-tag v-if="store.testStats" size="small" effect="plain">
                            延迟 {{ store.testStats.latencyMs }} ms
                        </el-tag>
                        <el-tag v-if="store.testStats" size="small" effect="plain">
                            输入 {{ store.testStats.inputTokens }} tok
                        </el-tag>
                        <el-tag v-if="store.testStats" size="small" effect="plain">
                            输出 {{ store.testStats.outputTokens }} tok
                        </el-tag>
                        <el-button link size="small" :icon="CopyDocument" :disabled="!store.output" @click="handleCopy">
                            复制
                        </el-button>
                    </div>
                </div>

                <div v-if="store.output" class="output">{{ store.output }}</div>
                <div v-else class="empty">
                    {{ store.running ? '正在生成…' : '点击「运行」后，模型的流式输出会出现在这里' }}
                </div>

                <el-alert v-if="store.testError" :title="store.testError" type="error" show-icon :closable="false" />
            </section>
        </div>

        <!-- ================= A/B 对比 ================= -->
        <div v-else-if="activeTab === 'ab'" class="prompt-body prompt-body--stack">
            <section class="panel">
                <div class="ab-config">
                    <div class="field">
                        <div class="field__label">Prompt A</div>
                        <el-input v-model="store.abConfig.systemPromptA" type="textarea" :rows="4" resize="none"
                            maxlength="8000" placeholder="例如：你是严谨的工程师，回答控制在一句话内" />
                    </div>
                    <div class="field">
                        <div class="field__label">Prompt B</div>
                        <el-input v-model="store.abConfig.systemPromptB" type="textarea" :rows="4" resize="none"
                            maxlength="8000" placeholder="例如：你是爱举例的老师，用两个例子回答" />
                    </div>
                </div>

                <div class="field">
                    <div class="field__label">同一个问题</div>
                    <el-input v-model="store.abConfig.question" type="textarea" :rows="2" resize="none" maxlength="2000"
                        placeholder="例如：什么是向量数据库？" />
                </div>

                <div class="params">
                    <div class="param">
                        <div class="param__label">
                            Temperature
                            <span class="param__value">
                                {{ store.abConfig.temperature.toFixed(1) }}
                            </span>
                        </div>
                        <el-slider v-model="store.abConfig.temperature" :min="0" :max="2" :step="0.1"
                            :show-tooltip="false" />
                        <div class="param__hint">{{ temperatureHint(store.abConfig.temperature) }}</div>
                    </div>

                    <div class="param param--tokens">
                        <div class="param__label">Max Tokens</div>
                        <el-input-number v-model="store.abConfig.maxTokens" :min="16" :max="4096" :step="64"
                            controls-position="right" />
                    </div>

                    <el-button class="param__run" type="primary" :loading="store.abRunning" :disabled="!store.canRunAb"
                        @click="handleAb">
                        开始对比
                    </el-button>
                </div>
            </section>

            <!-- 对比中：骨架卡 + 等待动画 -->
            <div v-if="store.abRunning" class="ab-loading">
                <div class="ab-loading__cards">
                    <div v-for="side in ['A', 'B']" :key="side" class="ab-skeleton">
                        <div class="ab-skeleton__head">
                            <span class="ab-skeleton__side">Prompt {{ side }}</span>
                            <span class="ab-skeleton__dot" />
                        </div>
                        <div class="ab-skeleton__line" />
                        <div class="ab-skeleton__line ab-skeleton__line--short" />
                        <div class="ab-skeleton__line" />
                        <div class="ab-skeleton__line ab-skeleton__line--mid" />
                    </div>
                </div>

                <div class="ab-loading__hint">
                    <span class="typing-dots">
                        <span />
                        <span />
                        <span />
                    </span>
                    <span>两侧正在并发生成答案，生成完会由模型分别打分，请稍候…</span>
                </div>
            </div>

            <!-- 有结果 -->
            <div v-else-if="store.abResult" class="ab-result">
                <ScoreCard side="A" :answer="store.abResult.answerA" :score="store.abResult.scoreA"
                    :winner="store.abResult.winner === 'A'" />
                <ScoreCard side="B" :answer="store.abResult.answerB" :score="store.abResult.scoreB"
                    :winner="store.abResult.winner === 'B'" />

                <el-alert class="ab-reason" type="info" show-icon :closable="false" :title="store.abResult.winner === 'tie'
                        ? '两侧打平'
                        : `Prompt ${store.abResult.winner} 胜出`
                    " :description="store.abResult.reason" />
            </div>

            <!-- 空态 -->
            <el-alert v-else class="ab-hint" type="info" show-icon :closable="false" title="还没有对比结果"
                description="填好两侧 Prompt 和同一个问题，点「开始对比」。两侧会并发生成，再由模型分别打分。" />

            <el-alert v-if="store.abError" :title="store.abError" type="error" show-icon :closable="false" />
        </div>

        <!-- ================= 模板管理 ================= -->
        <div v-else class="prompt-body prompt-body--templates">
            <aside class="panel panel--list">
                <div class="panel__head">
                    <span class="panel__title">模板 ({{ store.templates.length }})</span>
                    <el-button type="primary" plain size="small" :icon="Plus" @click="handleNewTemplate">
                        新建
                    </el-button>
                </div>

                <div v-loading="store.templatesLoading" class="tpl-list">
                    <p v-if="store.templates.length === 0" class="empty">还没有模板</p>
                    <button v-for="item in store.templates" :key="item.id" type="button" class="tpl"
                        :class="{ 'tpl--active': item.id === store.activeTemplateId }" @click="store.selectTemplate(item.id)">
                        <div class="tpl__top">
                            <span class="tpl__name">{{ item.name }}</span>
                            <el-tag v-if="item.builtin" size="small" type="info" effect="plain">
                                内置
                            </el-tag>
                        </div>
                        <div class="tpl__meta">
                            {{ formatDateTime(item.updatedAt) }} · {{ item.versions.length }} 个历史版本
                        </div>
                    </button>
                </div>
            </aside>

            <section class="panel panel--scroll">
                <div class="field">
                    <div class="field__label">模板名</div>
                    <el-input v-model="store.editing.name" maxlength="40" placeholder="例如：技术方案评审" />
                </div>

                <div class="field">
                    <div class="field__label">System Prompt</div>
                    <el-input v-model="store.editing.systemPrompt" type="textarea" :rows="8" resize="none" maxlength="8000"
                        show-word-limit placeholder="这里写 System Prompt 正文" />
                </div>

                <div class="panel__actions">
                    <el-button :icon="Delete" :disabled="!store.editing.id || store.editing.builtin" @click="handleDelete">
                        删除
                    </el-button>
                    <el-button type="primary" :loading="store.saving" @click="handleSave">
                        保存
                    </el-button>
                </div>

                <el-alert v-if="store.templatesError" :title="store.templatesError" type="error" show-icon
                    :closable="false" />

                <div class="versions">
                    <div class="versions__title">
                        版本历史
                        <span class="versions__hint">最多保留 10 个，点「恢复」回填后再保存会生成新版本</span>
                    </div>

                    <p v-if="versionsDesc.length === 0" class="empty">
                        还没有历史版本，修改内容并保存后就会出现
                    </p>

                    <div v-for="version in versionsDesc" :key="version.version" class="version">
                        <div class="version__top">
                            <span class="version__no">v{{ version.version }}</span>
                            <span class="version__time">{{ formatDateTime(version.savedAt) }}</span>
                            <span class="version__spacer" />
                            <el-button link size="small" :icon="RefreshLeft" @click="handleRestore(version)">
                                恢复
                            </el-button>
                        </div>
                        <div class="version__preview">{{ version.systemPrompt }}</div>
                    </div>
                </div>
            </section>
        </div>
    </div>
</template>

<style scoped>
.prompt-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
}

/* ---------- 页头 ---------- */
.prompt-header {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.prompt-header__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
}

.prompt-header__sub {
    font-size: 12px;
    color: var(--color-text-muted);
}

.prompt-header__spacer {
    flex: 1;
}

/* ---------- 主体布局 ---------- */
.prompt-body {
    display: grid;
    flex: 1;
    min-height: 0;
    gap: var(--space-md);
    padding: var(--space-md);
    overflow: hidden;
}

/* 两栏视图：一屏铺满，面板内部各自滚动 */
.prompt-body--split {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
}

.prompt-body--templates {
    grid-template-columns: 260px minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
}

/* A/B 视图：内容比一屏高，用 flex 纵向排 + 整页滚动。
   不能沿用 grid 的固定行高，否则配置面板会被压成一行、内容溢出盖住结果 */
.prompt-body--stack {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
}

.prompt-body--stack > * {
    flex: none;
}

/* ---------- 面板 ---------- */
.panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
    min-height: 0;
    padding: var(--space-lg);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

.panel--scroll {
    overflow-y: auto;
}

.panel--list {
    padding: var(--space-md);
}

.panel__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    flex: none;
}

/* 模板列表头部：和下面的列表拉开一点距离 */
.panel--list .panel__head {
    padding-bottom: var(--space-sm);
    border-bottom: 1px solid var(--color-border-light);
}

.panel__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.panel__head-right {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
}

.panel__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--color-border-light);
}

/* ---------- 字段 ---------- */
.field {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    flex: none;
}

.field__label {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.field__hint {
    font-size: 12px;
    font-weight: 400;
    color: var(--color-text-muted);
}

/* ---------- 参数 ---------- */
.params {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-lg);
    padding: var(--space-md);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
    flex: none;
}

.param {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    flex: 1;
    min-width: 0;
}

.param--tokens {
    flex: none;
    width: 140px;
}

.param__label {
    font-size: 12px;
    color: var(--color-text-sub);
}

.param__value {
    margin-left: var(--space-xs);
    font-weight: 600;
    color: var(--color-primary);
}

.param__hint {
    font-size: 11px;
    color: var(--color-text-muted);
}

.param__run {
    flex: none;
    margin-bottom: 2px;
}

/* ---------- 输出 ---------- */
.output {
    flex: 1;
    min-height: 0;
    padding: var(--space-md);
    overflow-y: auto;
    font-size: 14px;
    line-height: 1.8;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.empty {
    margin: 0;
    font-size: 13px;
    color: var(--color-text-muted);
}

/* ---------- A/B ---------- */
.ab-config {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-md);
}

.ab-result {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-md);
    align-items: start;
}

.ab-reason {
    grid-column: 1 / -1;
}

.ab-hint {
    margin-top: var(--space-sm);
}

/* ---------- A/B 等待动画 ---------- */
.ab-loading {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
}

.ab-loading__cards {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-md);
}

.ab-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md);
    background-color: var(--color-surface);
    border: 1px dashed var(--color-border);
    border-radius: var(--radius-lg);
}

.ab-skeleton__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin-bottom: var(--space-xs);
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-muted);
}

/* 右上角呼吸点：提示正在生成 */
.ab-skeleton__dot {
    width: 8px;
    height: 8px;
    background-color: var(--color-primary);
    border-radius: 50%;
    animation: skeleton-pulse 1.2s ease-in-out infinite;
}

/* 流光骨架条 */
.ab-skeleton__line {
    height: 10px;
    background: linear-gradient(90deg,
            var(--color-border-light) 25%,
            var(--color-border) 50%,
            var(--color-border-light) 75%);
    background-size: 200% 100%;
    border-radius: var(--radius-full);
    animation: skeleton-shimmer 1.4s linear infinite;
}

.ab-skeleton__line--short {
    width: 55%;
}

.ab-skeleton__line--mid {
    width: 78%;
}

.ab-loading__hint {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    padding: var(--space-md);
    font-size: 13px;
    color: var(--color-text-sub);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
}

/* 三个点循环 */
.typing-dots {
    display: inline-flex;
    gap: 4px;
}

.typing-dots span {
    width: 6px;
    height: 6px;
    background-color: var(--color-primary);
    border-radius: 50%;
    animation: typing 0.9s infinite;
}

.typing-dots span:nth-child(2) {
    animation-delay: 0.15s;
}

.typing-dots span:nth-child(3) {
    animation-delay: 0.3s;
}

@keyframes typing {

    0%,
    100% {
        opacity: 0.3;
        transform: scale(1);
    }

    50% {
        opacity: 1;
        transform: scale(1.25);
    }
}

@keyframes skeleton-shimmer {
    from {
        background-position: 200% 0;
    }

    to {
        background-position: -200% 0;
    }
}

@keyframes skeleton-pulse {

    0%,
    100% {
        opacity: 1;
        transform: scale(1);
    }

    50% {
        opacity: 0.4;
        transform: scale(0.8);
    }
}

/* ---------- 模板列表 ---------- */
.tpl-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    min-height: 60px;
    overflow-y: auto;
}

.tpl {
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
    transition: border-color 0.15s ease, background-color 0.15s ease;
}

.tpl:hover {
    border-color: var(--color-primary-border);
    background-color: var(--color-primary-bg);
}

.tpl--active {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
}

.tpl__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
}

.tpl__name {
    overflow: hidden;
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tpl__meta {
    font-size: 11px;
    color: var(--color-text-muted);
}

/* ---------- 版本历史 ---------- */
.versions {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding-top: var(--space-md);
    border-top: 1px solid var(--color-border-light);
    flex: none;
}

.versions__title {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.versions__hint {
    font-size: 11px;
    font-weight: 400;
    color: var(--color-text-muted);
}

.version {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.version__top {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
}

.version__no {
    font-size: 12px;
    font-weight: 600;
    color: var(--color-primary);
}

.version__time {
    font-size: 11px;
    color: var(--color-text-muted);
}

.version__spacer {
    flex: 1;
}

.version__preview {
    display: -webkit-box;
    overflow: hidden;
    font-size: 12px;
    line-height: 1.6;
    color: var(--color-text-sub);
    white-space: pre-wrap;
    word-break: break-word;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
}

/* ---------- 窄屏 ---------- */
@media (max-width: 1200px) {

    .ab-config,
    .ab-result,
    .ab-loading__cards {
        grid-template-columns: minmax(0, 1fr);
    }
}
</style>