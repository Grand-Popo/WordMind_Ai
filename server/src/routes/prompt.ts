import { Router } from 'express'
import type { Response } from 'express'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { contentToText, createChatModel } from '@/services/model'
import { runAbTest } from '@/services/prompt/abTest'
import { deleteTemplate, getTemplate, listTemplates, saveTemplate } from '@/services/prompt/templates'
import {
    MAX_MAX_TOKENS,
    MAX_QUESTION_LENGTH,
    MAX_SYSTEM_PROMPT_LENGTH,
    MAX_TEMPERATURE,
    MAX_USER_MESSAGE_LENGTH,
    MIN_MAX_TOKENS,
    MIN_TEMPERATURE,
    TEST_DEFAULTS,
} from '@/services/prompt/schema'
import { NotFoundError, ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'
import { recordApiCall } from '@/services/monitor/store'

const router = Router()

/** 温度与 maxTokens 的公共校验 */
const temperatureSchema = z.number().min(MIN_TEMPERATURE).max(MAX_TEMPERATURE)
const maxTokensSchema = z.number().int().min(MIN_MAX_TOKENS).max(MAX_MAX_TOKENS)

/** 单次测试请求 */
const testSchema = z
    .object({
        systemPrompt: z
            .string()
            .trim()
            .min(1, 'System Prompt 不能为空')
            .max(MAX_SYSTEM_PROMPT_LENGTH),
        userMessage: z
            .string()
            .trim()
            .min(1, 'User Message 不能为空')
            .max(MAX_USER_MESSAGE_LENGTH),
        temperature: temperatureSchema.default(TEST_DEFAULTS.temperature),
        maxTokens: maxTokensSchema.default(TEST_DEFAULTS.maxTokens),
    })
    .strict()

/** A/B 测试请求 */
const abSchema = z
    .object({
        systemPromptA: z
            .string()
            .trim()
            .min(1, 'A 侧 System Prompt 不能为空')
            .max(MAX_SYSTEM_PROMPT_LENGTH),
        systemPromptB: z
            .string()
            .trim()
            .min(1, 'B 侧 System Prompt 不能为空')
            .max(MAX_SYSTEM_PROMPT_LENGTH),
        question: z.string().trim().min(1, '问题不能为空').max(MAX_QUESTION_LENGTH),
        temperature: temperatureSchema.default(0),
        maxTokens: maxTokensSchema.default(1024),
    })
    .strict()

/** 保存模板请求 */
const saveTemplateSchema = z
    .object({
        id: z.string().max(60).optional(),
        name: z.string().trim().min(1, '模板名不能为空').max(40),
        systemPrompt: z
            .string()
            .trim()
            .min(1, 'System Prompt 不能为空')
            .max(MAX_SYSTEM_PROMPT_LENGTH),
    })
    .strict()

/** 写一条 SSE 事件 */
function sendSse(res: Response, event: string, payload: unknown): void {
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** SSE 响应头：必须在任何 write 之前设置 */
function openSse(res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
}

/**
 * 单次测试（SSE）。
 *
 * 事件顺序：start → token* → done（延迟与 token 用量）或 error
 */
router.post('/test/stream', async (req, res) => {
    const parsed = testSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const { systemPrompt, userMessage, temperature, maxTokens } = parsed.data
    const requestId = String(res.locals['requestId'] ?? '')

    openSse(res)
    const controller = new AbortController()
    res.on('close', () => {
        if (!res.writableFinished) {
            controller.abort()
        }
    })

    const startedAt = Date.now()
    let inputTokens = 0
    let outputTokens = 0

    try {
        sendSse(res, 'start', { startedAt })

        const model = createChatModel({ temperature, maxTokens })
        const stream = await model.stream(
            [new SystemMessage(systemPrompt), new HumanMessage(userMessage)],
            { signal: controller.signal },
        )

        for await (const chunk of stream) {
            if (controller.signal.aborted) {
                break
            }
            const piece = contentToText(chunk.content)
            if (piece) {
                sendSse(res, 'token', { token: piece })
            }
            // 流式最后一个 chunk 才带 usage
            if (chunk.usage_metadata) {
                inputTokens = chunk.usage_metadata.input_tokens ?? 0
                outputTokens = chunk.usage_metadata.output_tokens ?? 0
            }
        }

        if (controller.signal.aborted) {
            logger.info('prompt test aborted by client', { requestId })
            return
        }

        const latencyMs = Date.now() - startedAt
        sendSse(res, 'done', { latencyMs, inputTokens, outputTokens })
        res.end()

        // 用量看板埋点：单次测试也要计入成本
        recordApiCall({
            feature: 'prompt',
            inputTokens,
            outputTokens,
            latencyMs,
            fromCache: false,
        })
    } catch (error) {
        if (controller.signal.aborted) {
            logger.info('prompt test aborted by client', { requestId })
            return
        }
        logger.error('prompt test failed', {
            requestId,
            message: error instanceof Error ? error.message : String(error),
        })
        if (!res.writableEnded) {
            sendSse(res, 'error', {
                errorCode: 'UPSTREAM_ERROR',
                errorMessage: '模型调用失败，请稍后重试',
            })
            res.end()
        }
    }
})

/**
 * A/B 测试（非流式）：两侧并发生成 + 分别评分。
 */
router.post('/ab/run', async (req, res) => {
    const parsed = abSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const result = await runAbTest({
        systemPromptA: parsed.data.systemPromptA,
        systemPromptB: parsed.data.systemPromptB,
        question: parsed.data.question,
        temperature: parsed.data.temperature,
        maxTokens: parsed.data.maxTokens,
    })

    res.json({ result })
})

/** 模板列表 */
router.get('/templates', (_req, res) => {
    res.json({ templates: listTemplates() })
})

/** 新建或更新模板（更新时自动产生历史版本） */
router.post('/templates', (req, res) => {
    const parsed = saveTemplateSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    // 带 id 但模板不存在时明确报错，避免"悄悄新建一条"
    if (parsed.data.id && !getTemplate(parsed.data.id)) {
        throw new NotFoundError('模板不存在或已被删除')
    }

    res.json({ template: saveTemplate(parsed.data) })
})

/** 删除模板：内置模板会被拒绝 */
router.delete('/templates/:id', (req, res) => {
    const id = String(req.params['id'] ?? '')
    if (!id) {
        throw new ValidationError('模板 id 不能为空')
    }

    const result = deleteTemplate(id)
    if (!result.ok) {
        throw new ValidationError(result.reason ?? '删除失败')
    }

    res.json({ ok: true })
})

export default router