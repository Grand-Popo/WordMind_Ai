import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import http, { extractErrorMessage, postFormWithProgress } from '@/utils/http'
import { fetchStream } from '@/utils/fetchStream'

/**
 * 知识库（前端）。
 * - 文档管理：上传 / 列表 / 删除
 * - 问答：SSE 流式 + 来源
 */

/** 后端返回的文档元数据 */
export interface KnowledgeDocument {
    docId: string
    title: string
    category: string
    chunks: number
    createdAt: string
}

/** 一条检索来源 */
export interface KnowledgeSource {
    docId: string
    title: string
    /** 相似度 0~1 */
    score: number
    chunkIndex: number
    content: string
}

/** 一条问答消息 */
export interface KnowledgeMessage {
    id: string
    role: 'user' | 'assistant'
    content: string
    sources: KnowledgeSource[]
    /** 过程提示，如「正在检索相关文档...」 */
    status: string
    streaming: boolean
    error: string
}

interface DocumentListResponse {
    documents: KnowledgeDocument[]
    totalInCollection: number
}

interface UploadResponse extends KnowledgeDocument {
    totalInCollection: number
}

/** 入库要分片 + 向量化：20MB 的 PDF 可能跑好几分钟，默认超时不够用 */
const UPLOAD_TIMEOUT_MS = 300_000

/** 进度条里「传文件」占的比例，剩下留给服务端分片与向量化 */
const UPLOAD_TRANSFER_RATIO = 0.8

/** 后端支持的扩展名，与 server/src/services/rag/extract.ts 保持一致 */
const SUPPORTED_EXTENSIONS = ['.txt', '.md', '.markdown', '.docx', '.pdf']

/** 单文件上限 20MB，与后端 multer 的限制一致 */
const MAX_FILE_SIZE = 20 * 1024 * 1024

/** 问题长度上限，与后端 querySchema 保持一致：超长在本地就拦掉 */
const MAX_QUESTION_LENGTH = 2000

/** 取小写扩展名（含点），如 '.md' */
function getExtension(name: string): string {
    const dotIndex = name.lastIndexOf('.')
    return dotIndex >= 0 ? name.slice(dotIndex).toLowerCase() : ''
}

/**
 * 把 SSE 的 sources 事件数据规整成合法的来源数组。
 *
 * 网络数据的形状不可信：直接赋值 payload.sources，
 * 一旦它不是数组，视图里的 message.sources.length 就会抛错，整页渲染中断。
 */
function toSources(data: unknown): KnowledgeSource[] {
    if (typeof data !== 'object' || data === null) {
        return []
    }
    const payload = data as { sources?: unknown }
    if (!Array.isArray(payload.sources)) {
        return []
    }
    return payload.sources.filter(
        (item): item is KnowledgeSource => typeof item === 'object' && item !== null,
    )
}

/**
 * 从 status 事件里取提示文案。
 *
 * 同样按「网络数据不可信」处理：data 可能是 null 或字符串，
 * 直接读 payload.message 会在运行时抛错，中断整个流式回调。
 */
function toStatusText(data: unknown): string {
    if (typeof data !== 'object' || data === null) {
        return ''
    }
    const payload = data as { message?: unknown }
    return typeof payload.message === 'string' ? payload.message : ''
}

export const useKnowledgeStore = defineStore('knowledge', () => {
    /* ---------- 文档管理 ---------- */
    const documents = ref<KnowledgeDocument[]>([])
    const totalInCollection = ref(0)
    const loading = ref(false)
    const uploading = ref(false)
    /** 上传进度 0~100 */
    const uploadProgress = ref(0)
    /** 上传阶段：uploading=传文件，processing=服务端分片与向量化 */
    const uploadPhase = ref<'uploading' | 'processing'>('uploading')
    const lastError = ref('')

    /* ---------- 问答 ---------- */
    const messages = ref<KnowledgeMessage[]>([])
    const asking = ref(false)
    let abortController: AbortController | null = null
    let sequence = 0

    const isEmpty = computed(() => documents.value.length === 0)

    /** 已入库文档的分类集合，供「搜索范围」下拉使用 */
    const categories = computed(() => {
        const set = new Set<string>()
        for (const doc of documents.value) {
            set.add(doc.category)
        }
        return [...set]
    })

    async function fetchDocuments(): Promise<boolean> {
        loading.value = true
        try {
            const res = await http.get<DocumentListResponse>('/knowledge/documents')
            documents.value = res.data.documents
            totalInCollection.value = res.data.totalInCollection
            lastError.value = ''
            return true
        } catch (error) {
            lastError.value = extractErrorMessage(error)
            return false
        } finally {
            loading.value = false
        }
    }

    /**
     * 上传入库。
     *
     * 用原生 XHR（postFormWithProgress）而不是 axios：
     * axios 的 onUploadProgress 只在请求体发完时给到 100%，
     * 拿不到「服务端还在分片 / 向量化」的阶段，
     * 所以这里把进度拆成「传输 0~80% + 处理 80~100%」两段展示。
     *
     * @param file 待上传的文件
     * @param category 分类，空字符串表示「未分类」
     * @returns 入库后的文档元数据；失败返回 null，错误原因见 lastError
     */
    async function uploadDocument(
        file: File,
        category: string,
    ): Promise<KnowledgeDocument | null> {
        // 本地先校验一次：非法文件直接给可读提示，别浪费一次上传
        const ext = getExtension(file.name)
        if (!SUPPORTED_EXTENSIONS.includes(ext)) {
            lastError.value = `不支持的文件类型：${ext || '未知'}，仅支持 ${SUPPORTED_EXTENSIONS.join(' / ')}`
            return null
        }
        if (file.size > MAX_FILE_SIZE) {
            lastError.value = `文件超过 ${Math.round(MAX_FILE_SIZE / 1024 / 1024)}MB 上限，请先拆分`
            return null
        }

        uploading.value = true
        uploadProgress.value = 0
        uploadPhase.value = 'uploading'
        lastError.value = ''

        const form = new FormData()
        form.append('file', file)
        const trimmed = category.trim()
        if (trimmed.length > 0) {
            form.append('category', trimmed)
        }

        try {
            const res = await postFormWithProgress<UploadResponse>(
                '/knowledge/documents',
                form,
                {
                    timeoutMs: UPLOAD_TIMEOUT_MS,
                    onProgress: (percent) => {
                        if (percent >= 100) {
                            // 请求体已发完，剩下是服务端在分片与向量化
                            uploadPhase.value = 'processing'
                            uploadProgress.value = Math.round(UPLOAD_TRANSFER_RATIO * 100)
                            return
                        }
                        uploadProgress.value = Math.round(percent * UPLOAD_TRANSFER_RATIO)
                    },
                },
            )

            uploadPhase.value = 'processing'
            uploadProgress.value = 100
            totalInCollection.value = res.totalInCollection
            const meta: KnowledgeDocument = {
                docId: res.docId,
                title: res.title,
                category: res.category,
                chunks: res.chunks,
                createdAt: res.createdAt,
            }
            // 服务端列表按入库时间倒序，这里保持同样的顺序
            documents.value = [meta, ...documents.value].sort((a, b) =>
                b.createdAt.localeCompare(a.createdAt),
            )
            return meta
        } catch (error) {
            // postFormWithProgress 抛出的是带中文消息的普通 Error，
            // 这里不能再走 axios 的错误映射，否则可读提示会被覆盖掉
            lastError.value = error instanceof Error ? error.message : '上传失败，请重试'
            return null
        } finally {
            uploading.value = false
        }
    }

    async function deleteDocument(docId: string): Promise<boolean> {
        try {
            await http.delete(`/knowledge/documents/${encodeURIComponent(docId)}`)
            // 先本地移除，界面立即响应；再拉一次列表同步服务端的片段总数
            documents.value = documents.value.filter((item) => item.docId !== docId)
            await fetchDocuments()
            lastError.value = ''
            return true
        } catch (error) {
            lastError.value = extractErrorMessage(error)
            return false
        }
    }

    /**
     * 往会话里追加一条「只有错误、没有正文」的气泡。
     *
     * 视图统一用 message.error 渲染 el-alert，
     * 所以本地校验失败也走同一条通道，保证提示一定看得见。
     */
    function pushErrorMessage(text: string): void {
        sequence += 1
        messages.value.push({
            id: `e${sequence}`,
            role: 'assistant',
            content: '',
            sources: [],
            status: '',
            streaming: false,
            error: text,
        })
    }

    /**
     * 提问：检索 + 流式回答。
     *
     * @param question 用户问题
     * @param category 搜索范围，空字符串表示全部文档
     */
    async function ask(question: string, category: string): Promise<void> {
        const trimmed = question.trim()
        if (trimmed.length === 0 || asking.value) {
            return
        }
        if (trimmed.length > MAX_QUESTION_LENGTH) {
            const message = `问题过长（最多 ${MAX_QUESTION_LENGTH} 字），请精简后再试`
            lastError.value = message
            // 视图在调用前就清空了输入框：只写 lastError 的话用户什么都看不到，
            // 提问内容也一起丢了。补一条错误气泡，让原因留在会话里。
            pushErrorMessage(message)
            return
        }

        // 分类必须去掉首尾空格：
        // 只传一个空格会让后端按「空格」过滤，检索结果永远为空
        const scope = category.trim()

        lastError.value = ''

        sequence += 1
        messages.value.push({
            id: `q${sequence}`,
            role: 'user',
            content: trimmed,
            sources: [],
            status: '',
            streaming: false,
            error: '',
        })

        sequence += 1
        messages.value.push({
            id: `a${sequence}`,
            role: 'assistant',
            content: '',
            sources: [],
            status: '正在检索相关文档...',
            streaming: true,
            error: '',
        })

        // 必须从响应式数组重新取一次：闭包直接持有 push 前的原始对象，视图不会更新
        const answer = messages.value.at(-1)
        if (!answer) {
            return
        }

        // 缓冲区 + rAF 节流，避免每个 token 都触发一次渲染（课程 1 章踩过的坑）
        let pending = ''
        let frameId: number | null = null

        // 用箭头函数常量而不是 function 声明：
        // function 声明会提升，TypeScript 在闭包内不再沿用 answer 的「非空」收窄，
        // 直接报 TS18048（answer 可能为 undefined），构建会失败。
        const flushNow = (): void => {
            if (frameId !== null) {
                cancelAnimationFrame(frameId)
                frameId = null
            }
            if (pending) {
                answer.content += pending
                pending = ''
            }
        }

        const scheduleFlush = (): void => {
            if (frameId !== null) {
                return
            }
            // 后台标签页里 requestAnimationFrame 不会触发，
            // token 会一直堆在缓冲区，用户切回来才看到内容——这里直接同步刷一次
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                flushNow()
                return
            }
            frameId = requestAnimationFrame(() => {
                frameId = null
                if (pending) {
                    answer.content += pending
                    pending = ''
                }
            })
        }

        asking.value = true
        // 控制器存到局部变量再挂到 store 上：
        // 只用共享变量的话，「停止 → 立刻再问」时旧请求的收尾会清掉新请求的控制器
        const controller = new AbortController()
        abortController = controller

        const body: { question: string; category?: string } = { question: trimmed }
        if (scope.length > 0) {
            body.category = scope
        }

        try {
            await fetchStream(
                '/api/v1/knowledge/query/stream',
                body,
                {
                    onToken: (token) => {
                        pending += token
                        scheduleFlush()
                        answer.status = ''
                    },
                    onEvent: (event, data) => {
                        if (event === 'status') {
                            answer.status = toStatusText(data)
                        } else if (event === 'sources') {
                            answer.sources = toSources(data)
                        }
                    },
                    onDone: () => {
                        flushNow()
                        answer.streaming = false
                        answer.status = ''
                    },
                    onError: (data) => {
                        flushNow()
                        answer.streaming = false
                        answer.status = ''
                        answer.error = data.errorMessage ?? '检索或生成失败，请重试'
                    },
                },
                controller.signal,
            )
        } catch (error) {
            if ((error as Error).name !== 'AbortError') {
                answer.error = '请求中断，请重试'
            }
        } finally {
            // 收尾统一放这里：onDone / onError / 断流三种路径都可能不走收尾回调
            flushNow()
            answer.streaming = false
            answer.status = ''
            // 只有共享的还是本次请求时才复位：
            // 否则旧请求的收尾会误伤已经开始的新请求
            if (abortController === controller) {
                abortController = null
                asking.value = false
            }
        }
    }

    /**
     * 中止当前回答。
     *
     * 立刻复位 asking：否则按钮会一直转圈，
     * 而且 asking 为 true 时新提问会被直接忽略掉。
     */
    function stop(): void {
        abortController?.abort()
        abortController = null
        asking.value = false
    }

    /**
     * 清空问答记录。
     * 先中止进行中的请求，否则流式回调会继续往已被清空的会话里写内容。
     */
    function clearMessages(): void {
        stop()
        messages.value = []
    }

    return {
        documents,
        totalInCollection,
        loading,
        uploading,
        uploadProgress,
        uploadPhase,
        lastError,
        messages,
        asking,
        isEmpty,
        categories,
        fetchDocuments,
        uploadDocument,
        deleteDocument,
        ask,
        stop,
        clearMessages,
    }
})
