import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { fetchStream, type StreamDoneData, type StreamErrorData } from '@/utils/fetchStream'
import { extractPlainText } from '@/utils/markdown'
import http from '@/utils/http'
import { CURRENT_USER_ID } from '@/constants/user'
import { ElMessage } from 'element-plus'


/** 消息角色 */
export type MessageRole = 'user' | 'assistant'

/** 聊天消息 */
export interface ChatMessage {
    id: string
    role: MessageRole
    content: string
    /** 是否正在流式接收中 */
    streaming?: boolean
    /** 是否来自缓存 */
    fromCache?: boolean
    /** token 用量 */
    inputTokens?: number
    outputTokens?: number
}

/** 会话 */
export interface ChatSession {
    id: string
    title: string
    role: string
    /** 分类标签，用于会话归类 */
    category?: string
    messages: ChatMessage[]
    createdAt: number
}

/** 服务端会话记忆的返回结构 */
interface ServerMessagesResponse {
    sessionId: string
    messages: Array<{ role: 'user' | 'assistant'; content: string }>
    totalSessions: number
}

let messageSeq = 0

/** 生成唯一 ID */
function nextId(prefix: string): string {
    messageSeq += 1
    return `${prefix}_${Date.now()}_${messageSeq}`
}

export const useChatStore = defineStore('chat', () => {
    const sessions = ref<ChatSession[]>([])
    const currentId = ref<string | null>(null)
    const loading = ref(false)
    /** 服务端保存的上下文条数，用于在界面上确认多轮记忆真的生效 */
    const serverContextCount = ref(0)
    /** 当前流式请求的中止控制器 */
    let abortController: AbortController | null = null

    const currentSession = computed(() =>
        sessions.value.find((session) => session.id === currentId.value),
    )

    const messages = computed<ChatMessage[]>(() => currentSession.value?.messages ?? [])

    /**
     * 拉取服务端保存的会话记忆条数。
     *
     * 失败不打扰用户：上下文条数只是辅助信息，
     * 拉取失败时保留上一次的值即可。
     */
    async function refreshServerContext(sessionId: string): Promise<void> {
        try {
            const res = await http.get<ServerMessagesResponse>(
                `/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
            )
            serverContextCount.value = res.data.messages.length
        } catch {
            // 静默失败，不影响主流程
        }
    }

    /** 清空服务端某个会话的记忆（前端删除会话时同步调用） */
    async function clearServerContext(sessionId: string): Promise<void> {
        try {
            await http.delete(`/chat/sessions/${encodeURIComponent(sessionId)}`)
        } catch {
            // 静默失败：服务端内存里的残留不影响新会话
        }
    }

    /** 新建会话 */
    function createSession(role = 'general'): ChatSession {
        const session: ChatSession = {
            id: nextId('session'),
            title: '新对话',
            role,
            messages: [],
            createdAt: Date.now(),
        }
        sessions.value.unshift(session)
        currentId.value = session.id
        serverContextCount.value = 0
        // 必须返回响应式代理：
        // 调用方拿到原始对象再改内容时不会触发 Vue 更新，界面会永远停在「思考中…」。
        return currentSession.value ?? session
    }

    /** 切换会话 */
    function switchSession(id: string): void {
        if (sessions.value.some((session) => session.id === id)) {
            currentId.value = id
            void refreshServerContext(id)
        }
    }

    /** 删除会话 */
    function deleteSession(id: string): void {
        sessions.value = sessions.value.filter((session) => session.id !== id)
        if (currentId.value === id) {
            currentId.value = sessions.value[0]?.id ?? null
            serverContextCount.value = 0
        }
        // 同步清掉服务端的记忆，避免下次用同一个 id 时带上旧上下文
        void clearServerContext(id)
    }

    /** 切换当前会话的角色 */
    function setRole(role: string): void {
        const session = currentSession.value
        if (session) {
            session.role = role
        }
    }

    /** 重命名会话 */
    function renameSession(id: string, title: string): void {
        const trimmed = title.trim()
        if (!trimmed) {
            return
        }
        // 从响应式数组里取会话，改的是代理对象，视图会同步刷新
        const session = sessions.value.find((item) => item.id === id)
        if (session) {
            session.title = trimmed
        }
    }

    /** 设置会话分类（传空字符串表示取消归类） */
    function setSessionCategory(id: string, category: string): void {
        const session = sessions.value.find((item) => item.id === id)
        if (session) {
            session.category = category.trim() || undefined
        }
    }

    /** 发送消息 */
    async function sendMessage(text: string): Promise<void> {
        const trimmed = text.trim()
        if (!trimmed || loading.value) {
            return
        }

        // 会话必须从 store 取响应式代理：
        // 首次发送时 currentSession 为空，若这里拿到原始对象，
        // 后续 token 写入不会触发视图更新，界面会一直停在「思考中…」。
        let session = currentSession.value
        if (!session) {
            createSession()
            session = currentSession.value
        }
        if (!session) {
            return
        }

        // 1. 追加用户消息
        session.messages.push({
            id: nextId('msg'),
            role: 'user',
            content: trimmed,
        })

        // 首条消息作为会话标题：提取纯文本，避免标题里出现 markdown 符号
        if (session.messages.length === 1) {
            session.title = extractPlainText(trimmed, 20)
        }


        // 2. 追加 AI 占位消息
        //
        // 关键：必须 push 后再从响应式数组里取回代理对象。
        // 直接闭包持有 push 进去的 raw 对象并修改它，不会触发 Vue 响应式，
        // 界面会永远停在「思考中…」。
        const replyId = nextId('msg')
        session.messages.push({
            id: replyId,
            role: 'assistant',
            content: '',
            streaming: true,
        })
        const reply = session.messages[session.messages.length - 1] as ChatMessage

        // 缓冲区 + rAF 节流：
        // token 到达速度远快于浏览器渲染帧率，直接逐个写入会白白丢掉大量中间帧。
        let pending = ''
        let frameId: number | null = null

        /** 立即把缓冲区写入响应式对象 */
        function flushNow(): void {
            if (frameId !== null) {
                cancelAnimationFrame(frameId)
                frameId = null
            }
            if (pending) {
                reply.content += pending
                pending = ''
            }
        }

        /** 下一帧再刷，保证一帧内最多触发一次渲染 */
        function scheduleFlush(): void {
            if (frameId !== null) {
                return
            }
            frameId = requestAnimationFrame(() => {
                frameId = null
                if (pending) {
                    reply.content += pending
                    pending = ''
                }
            })
        }

        loading.value = true
        abortController = new AbortController()

        try {
            await fetchStream(
                '/api/v1/chat/stream',
                {
                    message: trimmed,
                    sessionId: session.id,
                    role: session.role,
                     userId: CURRENT_USER_ID,
                },
                {
                    onToken: (token) => {
                        // 累积到缓冲区，由 rAF 批量刷进响应式对象。
                        // 每个 token 都直接改一次会触发上百次组件重渲染，长回复时明显卡顿。
                        pending += token
                        scheduleFlush()
                    },
                    onDone: (data: StreamDoneData) => {
                        flushNow()
                        reply.streaming = false
                        reply.fromCache = data.fromCache ?? false
                        reply.inputTokens = data.inputTokens
                        reply.outputTokens = data.outputTokens
                    },
                    onError: (data: StreamErrorData) => {
                        flushNow()
                        reply.streaming = false
                        ElMessage.error(data.errorMessage ?? '生成失败，请重试')
                    },
                },
                abortController.signal,
            )
        } catch (error) {
            if ((error as Error).name !== 'AbortError') {
                flushNow()
                reply.streaming = false
                ElMessage.error('发送失败，请重试')
            }
        } finally {
            flushNow()
            reply.streaming = false
            loading.value = false
            abortController = null
            // 拉一次服务端上下文条数，用于在界面上确认多轮记忆生效
            void refreshServerContext(session.id)
        }
    }

    /** 中止当前流式请求 */
    function stopStream(): void {
        abortController?.abort()
        abortController = null
        loading.value = false
    }

    return {
        sessions,
        currentId,
        currentSession,
        messages,
        loading,
        serverContextCount,
        createSession,
        switchSession,
        deleteSession,
        setRole,
        renameSession,
        setSessionCategory,
        sendMessage,
        stopStream,
        refreshServerContext,
    }
})
