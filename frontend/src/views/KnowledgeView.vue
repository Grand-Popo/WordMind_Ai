<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { UploadFile, UploadInstance } from 'element-plus'
import { Delete, FolderOpened, Promotion, Upload } from '@element-plus/icons-vue'
import { useKnowledgeStore } from '@/stores/knowledge'
import type { KnowledgeMessage } from '@/stores/knowledge'
import { renderMarkdown } from '@/utils/markdown'

const store = useKnowledgeStore()

/* ---------- 文档管理抽屉 ---------- */
const drawerVisible = ref(false)
const uploadRef = ref<UploadInstance>()
const selectedFile = ref<File | null>(null)
const category = ref('')
const MAX_FILE_SIZE = 20 * 1024 * 1024

/* ---------- 问答 ---------- */
const question = ref('')
/** 搜索范围：'' 表示全部文档 */
const scope = ref('')
const listRef = ref<HTMLElement | null>(null)

const sampleQuestions = [
    '请介绍一下员工请假的相关规定',
    '差旅费报销标准是多少？',
    '产品的主要功能有哪些？',
]

const scopeOptions = computed(() => [
    { label: '全部文档', value: '' },
    ...store.categories.map((item) => ({ label: item, value: item })),
])

/** 上传过程中的说明文案：区分"传文件"和"服务端在处理" */
const uploadProgressText = computed(() => {
    if (!store.uploading) {
        return ''
    }
    return store.uploadPhase === 'uploading'
        ? '正在上传文件…'
        : '正在分片与向量化，文件越大越慢，请勿关闭页面'
})

onMounted(() => {
    void store.fetchDocuments()
})

/** 新消息或流式内容变化时滚到底部 */
async function scrollToBottom(): Promise<void> {
    await nextTick()
    const el = listRef.value
    if (el) {
        el.scrollTop = el.scrollHeight
    }
}

watch(
    () => store.messages.length,
    () => void scrollToBottom(),
)

/* ---------- Markdown 渲染 ---------- */

/**
 * 渲染结果缓存。
 *
 * 渲染一条长回答要跑 marked + DOMPurify + 代码高亮，
 * 每次组件重渲染都重算会明显卡顿，所以按「消息 id + 内容长度」缓存。
 */
const renderCache = new Map<string, string>()
const RENDER_CACHE_LIMIT = 200

/**
 * 把回答渲染成可安全交给 v-html 的 HTML。
 *
 * 流式期间返回空串：此时模板走纯文本分支，
 * 避免每来一个 token 就重算一遍 Markdown。
 */
function renderSafe(message: KnowledgeMessage): string {
    if (message.streaming || message.content.length === 0) {
        return ''
    }

    const key = `${message.id}:${message.content.length}`
    const cached = renderCache.get(key)
    if (cached !== undefined) {
        return cached
    }

    const html = renderMarkdown(message.content)
    if (renderCache.size >= RENDER_CACHE_LIMIT) {
        renderCache.clear()
    }
    renderCache.set(key, html)
    return html
}

/**
 * 代码块复制（事件委托）。
 *
 * 复制按钮是 Markdown 渲染出来的（v-html），没法直接绑事件，
 * 所以在内容容器上统一委托，逻辑与对话页 MessageItem 保持一致。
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
    } catch {
        ElMessage.error('复制失败，请手动选择复制')
        return
    }

    const original = button.textContent
    button.textContent = '已复制'
    ElMessage.success('复制成功')
    window.setTimeout(() => {
        button.textContent = original
    }, 1500)
}

/* ---------- 上传 ---------- */
function handleFileChange(file: UploadFile): void {
    const raw = file.raw
    if (!raw) {
        return
    }
    if (raw.size > MAX_FILE_SIZE) {
        ElMessage.error('文件超过 20MB，请先拆分')
        uploadRef.value?.clearFiles()
        selectedFile.value = null
        return
    }
    selectedFile.value = raw
}

function handleExceed(): void {
    ElMessage.warning('一次只能上传一个文件，已替换')
    uploadRef.value?.clearFiles()
}

async function handleUpload(): Promise<void> {
    const file = selectedFile.value
    if (!file) {
        ElMessage.warning('请先选择一个 .txt / .md / .docx / .pdf 文件')
        return
    }

    const meta = await store.uploadDocument(file, category.value)
    if (!meta) {
        ElMessage.error(store.lastError || '入库失败')
        return
    }

    ElMessage.success(`已入库《${meta.title}》，${meta.chunks} 个片段`)
    uploadRef.value?.clearFiles()
    selectedFile.value = null
    category.value = ''
}

/* ---------- 删除 ---------- */
async function handleDelete(docId: string, title: string): Promise<void> {
    try {
        await ElMessageBox.confirm(
            `删除《${title}》会连同它的所有向量片段一起删除，且不可恢复。`,
            '确认删除',
            { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
        )
    } catch {
        return
    }

    if (await store.deleteDocument(docId)) {
        ElMessage.success('已删除')
    } else {
        ElMessage.error(store.lastError || '删除失败')
    }
}

/* ---------- 提问 ---------- */
async function handleAsk(): Promise<void> {
    const text = question.value.trim()
    if (text.length === 0 || store.asking) {
        return
    }
    question.value = ''
    await store.ask(text, scope.value)
    await scrollToBottom()
}

function handleUseSample(text: string): void {
    question.value = text
    void handleAsk()
}

function formatTime(raw: string): string {
    return new Date(raw).toLocaleString('zh-CN')
}

function formatScore(score: number): string {
    return `${(score * 100).toFixed(0)}%`
}
</script>

<template>
    <div class="kb-view">
        <!-- 顶部工具条 -->
        <div class="kb-toolbar">
            <div class="kb-toolbar__scope">
                <span class="kb-toolbar__label">搜索范围</span>
                <el-select v-model="scope" size="default" style="width: 180px">
                    <el-option v-for="item in scopeOptions" :key="item.value" :label="item.label" :value="item.value" />
                </el-select>
            </div>

            <div class="kb-toolbar__actions">
                <el-button type="primary" :icon="Promotion" :loading="store.asking" @click="handleAsk">
                    提问
                </el-button>
                <el-button :icon="FolderOpened" @click="drawerVisible = true">
                    文档管理
                </el-button>
            </div>
        </div>

        <!-- 消息区 -->
        <div ref="listRef" class="kb-messages">
            <!-- 空状态 -->
            <div v-if="store.messages.length === 0" class="kb-empty">
                <div class="kb-empty__icon">🔍</div>
                <h2 class="kb-empty__title">向知识库提问</h2>
                <p class="kb-empty__desc">AI 会检索相关文档，给出带来源标注的回答</p>

                <div class="kb-empty__samples">
                    <el-button v-for="item in sampleQuestions" :key="item" round @click="handleUseSample(item)">
                        {{ item }}
                    </el-button>
                </div>
            </div>

            <!-- 消息列表 -->
            <div v-for="message in store.messages" :key="message.id" class="kb-message"
                :class="`kb-message--${message.role}`">
                <div class="kb-message__bubble">
                    <!-- 来源 -->
                    <div v-if="message.sources.length > 0" class="kb-sources">
                        <div class="kb-sources__title">参考来源</div>
                        <el-collapse class="kb-sources__list">
                            <el-collapse-item v-for="(source, index) in message.sources" :key="`${message.id}-${index}`"
                                :name="`${message.id}-${index}`">
                                <template #title>
                                    <div class="kb-source-title">
                                        <el-tag size="small" type="success" effect="plain">
                                            {{ formatScore(source.score) }}
                                        </el-tag>
                                        <span>{{ index + 1 }}. {{ source.title }}</span>
                                    </div>
                                </template>
                                <div class="kb-source-content">{{ source.content }}</div>
                            </el-collapse-item>
                        </el-collapse>
                    </div>

                    <!-- 正文：用户提问是纯文本 -->
                    <div v-if="message.role === 'user'" class="kb-message__content kb-message__content--raw">
                        {{ message.content }}
                    </div>

                    <!-- 正文：AI 回答，流式期间纯文本，结束后渲染 Markdown -->
                    <template v-else>
                        <div v-if="message.streaming" class="kb-message__content kb-message__content--raw">
                            {{ message.content }}
                        </div>
                        <!-- eslint-disable vue/no-v-html -->
                        <!-- 已由 utils/markdown.ts 经 DOMPurify 消毒，禁止绕过 -->
                        <div v-else-if="message.content" class="kb-message__content markdown-body"
                            @click="handleContentClick" v-html="renderSafe(message)" />
                        <!-- eslint-enable vue/no-v-html -->
                    </template>

                    <!-- 过程状态 -->
                    <div v-if="message.status" class="kb-message__status">
                        <el-icon class="is-loading">
                            <Promotion />
                        </el-icon>
                        {{ message.status }}
                    </div>

                    <!-- 错误 -->
                    <el-alert v-if="message.error" :title="message.error" type="error" show-icon :closable="false" />
                </div>
            </div>
        </div>

        <!-- 输入区 -->
        <div class="kb-composer">
            <el-input v-model="question" type="textarea" :rows="2" resize="none"
                placeholder="向知识库提问…（Enter 发送，Shift+Enter 换行）" @keydown.enter.exact.prevent="handleAsk" />
            <div class="kb-composer__actions">
                <el-button v-if="store.asking" type="danger" plain @click="store.stop()">停止</el-button>
                <el-button type="primary" :icon="Promotion" :loading="store.asking" :disabled="!question.trim()"
                    @click="handleAsk">
                    提问
                </el-button>
            </div>
        </div>

        <!-- 文档管理抽屉 -->
        <el-drawer v-model="drawerVisible" title="文档管理" size="560px" direction="rtl">
            <el-alert type="info" :closable="false" show-icon
                title="元数据持久化在 data/documents.json，向量存在 Chroma 卷，重启后都还在；删除文档会同步清掉它的全部片段。" />

            <el-upload ref="uploadRef" class="kb-upload" :auto-upload="false" :limit="1" accept=".txt,.md,.markdown,.docx,.pdf"
                :on-change="handleFileChange" :on-exceed="handleExceed" drag>
                <el-icon class="kb-upload__icon">
                    <Upload />
                </el-icon>
                <div class="kb-upload__text">把 .txt / .md / .docx / .pdf 拖到这里，或点击选择</div>
            </el-upload>

            <el-input v-model="category" class="kb-upload__category" placeholder="分类（可留空，默认「未分类」）" maxlength="50"
                clearable />

            <el-button type="primary" class="kb-upload__button" :loading="store.uploading" @click="handleUpload">
                {{ store.uploading ? '正在入库…' : '入库' }}
            </el-button>

            <!-- 上传进度：0~80% 传文件，80~100% 服务端处理 -->
            <div v-if="store.uploading" class="kb-upload__progress">
                <el-progress :percentage="store.uploadProgress" :stroke-width="10"
                    :striped="store.uploadPhase === 'uploading'" striped-flow />
                <div class="kb-upload__progress-text">{{ uploadProgressText }}</div>
            </div>

            <div class="kb-stats">
                <span>已入库文档 <el-tag size="small" effect="plain">{{ store.documents.length }} 篇</el-tag></span>
                <span>向量片段 <el-tag size="small" effect="plain">{{ store.totalInCollection }} 片</el-tag></span>
            </div>

            <el-table v-loading="store.loading" :data="store.documents" stripe size="small" class="kb-table">
                <el-table-column prop="title" label="标题" min-width="200" show-overflow-tooltip />
                <el-table-column prop="category" label="分类" width="110">
                    <template #default="{ row }">
                        <el-tag size="small" effect="plain">{{ row.category }}</el-tag>
                    </template>
                </el-table-column>
                <el-table-column prop="chunks" label="片段" width="70" align="right" />
                <el-table-column label="入库时间" width="160">
                    <template #default="{ row }">
                        {{ formatTime(row.createdAt) }}
                    </template>
                </el-table-column>
                <el-table-column label="操作" width="80" align="center">
                    <template #default="{ row }">
                        <el-button type="danger" link :icon="Delete" @click="handleDelete(row.docId, row.title)">
                            删除
                        </el-button>
                    </template>
                </el-table-column>
            </el-table>
        </el-drawer>
    </div>
</template>

<style scoped>
.kb-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
}

/* ---------- 工具条 ---------- */
.kb-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
}

.kb-toolbar__scope {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
}

.kb-toolbar__label {
    font-size: 13px;
    color: var(--color-text-sub);
}

.kb-toolbar__actions {
    display: flex;
    gap: var(--space-sm);
}

/* ---------- 消息区 ---------- */
.kb-messages {
    flex: 1;
    min-height: 0;
    padding: var(--space-lg);
    overflow-y: auto;
}

.kb-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    text-align: center;
}

.kb-empty__icon {
    font-size: 48px;
    line-height: 1;
}

.kb-empty__title {
    margin: var(--space-md) 0 var(--space-sm);
    font-size: 20px;
    font-weight: 500;
    color: var(--color-text);
}

.kb-empty__desc {
    margin: 0 0 var(--space-lg);
    font-size: 13px;
    color: var(--color-text-muted);
}

.kb-empty__samples {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    justify-content: center;
}

.kb-message {
    display: flex;
    margin-bottom: var(--space-md);
}

.kb-message--user {
    justify-content: flex-end;
}

.kb-message--assistant {
    justify-content: flex-start;
}

.kb-message__bubble {
    max-width: 78%;
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
}

.kb-message--user .kb-message__bubble {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary-border);
}

.kb-message__content {
    font-size: 14px;
    line-height: 1.7;
    color: var(--color-text);
    word-break: break-word;
}

/* 纯文本分支（用户提问、以及流式中的 AI 回答）保留换行 */
.kb-message__content--raw {
    white-space: pre-wrap;
}

.kb-message__status {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    margin-top: var(--space-sm);
    font-size: 12px;
    color: var(--color-text-muted);
}

/* ---------- 来源 ---------- */
.kb-sources {
    margin-bottom: var(--space-sm);
    padding-bottom: var(--space-sm);
    border-bottom: 1px dashed var(--color-border);
}

.kb-sources__title {
    margin-bottom: var(--space-xs);
    font-size: 12px;
    color: var(--color-text-muted);
}

.kb-sources__list {
    border: none;
}

.kb-source-title {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    font-size: 13px;
}

.kb-source-content {
    font-size: 12px;
    line-height: 1.7;
    color: var(--color-text-sub);
    white-space: pre-wrap;
}

/* ---------- 输入区 ---------- */
.kb-composer {
    padding: var(--space-sm) var(--space-md) var(--space-md);
    background-color: var(--color-surface);
    border-top: 1px solid var(--color-border);
}

.kb-composer__actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-sm);
    margin-top: var(--space-sm);
}

/* ---------- 抽屉 ---------- */
.kb-upload {
    margin-top: var(--space-md);
}

.kb-upload__icon {
    font-size: 36px;
    color: var(--color-text-muted);
}

.kb-upload__text {
    margin-top: var(--space-xs);
    font-size: 13px;
    color: var(--color-text-sub);
}

/* 选中的文件名给个底色，别只是一行灰字 */
:deep(.el-upload-list__item) {
    margin-top: var(--space-sm);
    padding: var(--space-xs) var(--space-sm);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

:deep(.el-upload-list__item:hover) {
    background-color: var(--color-border-light);
}

.kb-upload__category {
    margin-top: var(--space-md);
}

.kb-upload__button {
    width: 100%;
    margin-top: var(--space-sm);
}

/* 进度条 */
.kb-upload__progress {
    margin-top: var(--space-md);
}

.kb-upload__progress-text {
    margin-top: var(--space-xs);
    font-size: 12px;
    color: var(--color-text-muted);
}

.kb-stats {
    display: flex;
    gap: var(--space-lg);
    margin: var(--space-md) 0;
    font-size: 13px;
    color: var(--color-text-sub);
}

.kb-table {
    margin-top: var(--space-sm);
}
</style>