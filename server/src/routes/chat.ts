import { Router } from 'express'
import { z } from 'zod'
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'
import { chatModel } from '@/services/model'
import { getRolePreset } from '@/services/chat/roles'
import {
    appendMessage,
    clearSession,
    getContextFingerprint,
    getHistory,
    sessionCount,
    type StoredMessage,
} from '@/services/chat/memory'
import { getCache, setCache } from '@/services/cache'
import { composeSystemPrompt, getProfile } from '@/services/chat/profile'
import { extractProfileInBackground } from '@/services/chat/profileExtractor'
import { ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'
import { recordApiCall } from '@/services/monitor/store'

const router = Router()

/** 请求体校验：拒绝越界与未知字段 */
const chatStreamSchema = z
    .object({
        message: z.string().min(1, '消息不能为空').max(4000, '消息过长'),
        sessionId: z.string().min(1).max(100),
        role: z.string().max(50).optional(),
        userId: z.string().max(100).optional(),
    })
    .strict()

/** SSE 事件数据结构 */
interface SsePayload {
    token?: string
    fromCache?: boolean
    inputTokens?: number
    outputTokens?: number
    errorCode?: string
    errorMessage?: string
}

/** 写入一条 SSE 事件 */
function sendSse(res: import('express').Response, event: string, payload: SsePayload): void {
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** 休眠：用于缓存命中时模拟流式节奏 */
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

/** 未指定 userId 时使用的默认用户（原型阶段没有登录体系） */
const DEFAULT_USER_ID = 'demo-user'

/**
 * 把历史消息转成 LangChain 消息。
 *
 * 历史本身来自服务端内存，不含用户可控的结构化字段，
 * 因此这里按 role 严格映射，不做其他处理。
 */
function toLangChainMessages(history: StoredMessage[]): BaseMessage[] {
    return history.map((item) =>
        item.role === 'user' ? new HumanMessage(item.content) : new AIMessage(item.content),
    )
}

/**
 * 流式对话接口。
 *
 * 流程（课程 1.10）：
 * 拼 system prompt → 查精确缓存 → 取历史 → 调模型流式 → 逐 token 推送 → 收尾
 *
 * 历史裁剪由 services/chat/memory.ts 负责（条数 + 字符双限制）。
 */
router.post('/stream', async (req, res) => {
    // 1. 参数校验
    const parsed = chatStreamSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }
    const { message, sessionId, role, userId } = parsed.data

    // 2. SSE 响应头：必须在任何 write 之前设置
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    const requestId = String(res.locals['requestId'] ?? '')
    const startedAt = Date.now()

    // 客户端断连标记
    //
    // 注意：Express 5 中 req.on('close') 在「请求体解析完毕」时就会触发（实测 0ms），
    // 不代表客户端已断开。用它做断连判断会导致第一个 chunk 就 break，流式输出恒为空。
    // 正确做法：监听 res 的 close，并用 writableFinished 区分「正常结束」与「提前断开」。
    let clientClosed = false
    res.on('close', () => {
        if (!res.writableFinished) {
            clientClosed = true
        }
    })

    try {
        // 3. 拼 system prompt：角色设定 + 用户画像
        //
        // 画像注入后 systemPrompt 会变，缓存 key 也会跟着变——
        // 这是正确的：画像变了，回答本来就该变。
        const rolePreset = getRolePreset(role)
        const effectiveUserId = userId ?? DEFAULT_USER_ID
        const systemPrompt = composeSystemPrompt(rolePreset.systemPrompt, getProfile(effectiveUserId))

        // 4. 取历史 + 计算上下文指纹
        //
        // 顺序很关键：必须先拿到历史，才能算出上下文指纹，
        // 缓存 key 才有意义。指纹相同才允许命中缓存。
        //
        // 传入本轮 message：若用户把同一个问题又问了一遍，
        // 指纹会剔除那一轮，使「同问题连发两次」能命中缓存。
        const history = getHistory(sessionId)
        const contextFingerprint = getContextFingerprint(sessionId, message)

        // 5. 查精确缓存
        const cached = getCache(systemPrompt, effectiveUserId, contextFingerprint, message)
        if (cached) {
            logger.info('cache hit', { requestId, sessionId })
            // 命中：按 3 字符切片模拟流式，不调模型
            for (let i = 0; i < cached.content.length; i += 3) {
                if (clientClosed) {
                    return
                }
                sendSse(res, 'token', { token: cached.content.slice(i, i + 3) })
                await sleep(6)
            }
            // 命中缓存同样要写入历史，否则这一轮对话在服务端会缺一段
            appendMessage(sessionId, 'user', message)
            appendMessage(sessionId, 'assistant', cached.content)
            sendSse(res, 'done', { fromCache: true, inputTokens: 0, outputTokens: 0 })
            res.end()

            // 缓存命中不产生费用，但要计入调用数与命中率
            recordApiCall({
                feature: 'chat',
                inputTokens: 0,
                outputTokens: 0,
                latencyMs: Date.now() - startedAt,
                fromCache: true,
            })
            // 缓存命中也要触发画像提取，否则纯缓存会话永远攒不出画像
            void extractProfileInBackground(effectiveUserId, sessionId)
            return
        }

        // 6. 构造消息体：系统提示 + 历史裁剪结果 + 本轮提问
        const messages: BaseMessage[] = [
            new SystemMessage(systemPrompt),
            ...toLangChainMessages(history),
            new HumanMessage(message),
        ]

        const stream = await chatModel.stream(messages)

        let fullReply = ''
        let inputTokens = 0
        let outputTokens = 0

        // 7. 逐 chunk 推送
        for await (const chunk of stream) {
            if (clientClosed) {
                logger.info('client disconnected, abort stream', { requestId })
                break
            }

            const text = typeof chunk.content === 'string' ? chunk.content : ''
            if (text) {
                fullReply += text
                sendSse(res, 'token', { token: text })
            }

            const usage = chunk.usage_metadata
            if (usage) {
                inputTokens = usage.input_tokens ?? inputTokens
                outputTokens = usage.output_tokens ?? outputTokens
            }
        }

        // 8. 收尾：写记忆 + 写缓存 + 发 done
        //
        // 只有这一轮完整结束才写入历史：
        // 中途断连的回复是残缺的，写进历史会污染后续上下文。
        if (fullReply && !clientClosed) {
            appendMessage(sessionId, 'user', message)
            appendMessage(sessionId, 'assistant', fullReply)
            setCache(systemPrompt, effectiveUserId, contextFingerprint, message, fullReply)
        }
        sendSse(res, 'done', {
            fromCache: false,
            inputTokens,
            outputTokens,
        })
        res.end()

        // 用量看板埋点
        recordApiCall({
            feature: 'chat',
            inputTokens,
            outputTokens,
            latencyMs: Date.now() - startedAt,
            fromCache: false,
        })

        // 9. 异步提取用户画像
        //
        // 关键：放在 res.end() 之后，且不 await。
        // 用户已经在等答案了，画像提取属于「锦上添花」，
        // 绝不能拖慢本轮响应。内部有节流和失败兜底。
        void extractProfileInBackground(effectiveUserId, sessionId)
    } catch (error) {
        logger.error('chat stream failed', {
            requestId,
            message: error instanceof Error ? error.message : String(error),
        })
        // 出错时也要发 SSE error 事件，前端才能拿到可读提示
        sendSse(res, 'error', {
            errorCode: 'UPSTREAM_ERROR',
            errorMessage: '模型服务异常，请稍后重试',
        })
        res.end()
    }
})

/** 路径参数校验：sessionId 必须合法 */
const sessionParamSchema = z.object({
    sessionId: z.string().min(1).max(100),
})

/**
 * 查看某个会话的服务端记忆。
 *
 * 用途：验证多轮上下文是否真的生效（Apifox 可直接调用）。
 * 说明：这是内存实现，服务重启后数据丢失。
 */
router.get('/sessions/:sessionId/messages', (req, res) => {
    const parsed = sessionParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { sessionId } = parsed.data
    res.json({
        sessionId,
        messages: getHistory(sessionId),
        totalSessions: sessionCount(),
    })
})

/**
 * 清空某个会话的服务端记忆。
 *
 * 用途：清缓存 / 重新开始一段对话。
 */
router.delete('/sessions/:sessionId', (req, res) => {
    const parsed = sessionParamSchema.safeParse(req.params)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { sessionId } = parsed.data
    clearSession(sessionId)
    res.json({
        sessionId,
        cleared: true,
    })
})

export default router
