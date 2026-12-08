import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { WORKFLOWS, getWorkflow } from '@/services/workflow/defs'
import type { WorkflowDef } from '@/services/workflow/defs'
import { executeWorkflow, isPaused, type WorkflowEvent } from '@/services/workflow/runner'
import { NotFoundError, ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'

const router = Router()

/** 单个字段的硬上限（各模板自己的 maxLength 更严格） */
const MAX_FIELD_LENGTH = 8000

/** 人工意见长度上限 */
const MAX_FEEDBACK_LENGTH = 2000

/** 启动参数：inputs 是「字段 key → 值」 */
const startSchema = z
    .object({
        workflowId: z.string().min(1).max(50),
        inputs: z.record(z.string(), z.string().max(MAX_FIELD_LENGTH)),
    })
    .strict()

/** 恢复参数 */
const resumeSchema = z
    .object({
        workflowId: z.string().min(1).max(50),
        threadId: z.string().min(1).max(100),
        feedback: z.string().max(MAX_FEEDBACK_LENGTH).optional(),
    })
    .strict()

/** 写一条 SSE 事件 */
function sendSse(res: import('express').Response, event: string, payload: unknown): void {
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** 业务事件 → SSE 帧 */
function forwardEvent(res: import('express').Response, event: WorkflowEvent): void {
    if (event.type === 'token') {
        sendSse(res, 'token', { token: event.token })
        return
    }
    if (event.type === 'node_start') {
        sendSse(res, 'node_start', { nodeId: event.nodeId, label: event.label })
        return
    }
    if (event.type === 'node_done') {
        sendSse(res, 'node_done', {
            nodeId: event.nodeId,
            label: event.label,
            preview: event.preview,
        })
        return
    }
    if (event.type === 'paused') {
        sendSse(res, 'paused', {
            threadId: event.threadId,
            nextNode: event.nextNode,
            label: event.label,
            intermediates: event.intermediates,
        })
        return
    }
    sendSse(res, 'completed', { threadId: event.threadId, result: event.result })
}

/** SSE 响应头：必须在任何 write 之前设置 */
function openSse(res: import('express').Response): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
}

/**
 * 跑一次工作流并把事件写成 SSE，最后统一发 end。
 * @param res 响应对象
 * @param def 模板
 * @param threadId 会话 id
 * @param payload 启动的 inputs 或恢复的 feedback
 */
async function streamWorkflow(
    res: import('express').Response,
    def: WorkflowDef,
    threadId: string,
    payload: { inputs?: Record<string, string>; feedback?: string },
): Promise<void> {
    const requestId = String(res.locals['requestId'] ?? '')
    const controller = new AbortController()
    res.on('close', () => {
        if (!res.writableFinished) {
            controller.abort()
        }
    })

    try {
        await executeWorkflow({
            def,
            threadId,
            ...payload,
            onEvent: (event) => {
                if (controller.signal.aborted) {
                    return
                }
                forwardEvent(res, event)
            },
            signal: controller.signal,
        })

        if (controller.signal.aborted) {
            logger.info('workflow aborted by client', { requestId, threadId })
            return
        }
        sendSse(res, 'end', { threadId })
        res.end()
    } catch (error) {
        logger.error('workflow run failed', {
            requestId,
            workflow: def.id,
            threadId,
            message: error instanceof Error ? error.message : String(error),
        })
        if (!res.writableEnded) {
            sendSse(res, 'error', {
                errorCode: 'UPSTREAM_ERROR',
                errorMessage: '工作流执行失败，请稍后重试',
            })
            res.end()
        }
    }
}

/** 模板列表：前端卡片、表单与节点图都靠它 */
router.get('/templates', (_req, res) => {
    res.json({
        templates: WORKFLOWS.map((def) => ({
            id: def.id,
            name: def.name,
            description: def.description,
            fields: def.fields,
            nodes: def.nodes.map((node) => ({
                id: node.id,
                label: node.label,
                hint: node.hint ?? '',
                kind: node.kind,
            })),
        })),
    })
})

/**
 * 启动工作流（SSE）。
 * 事件：start → node_start/node_done* → paused（或 completed）→ end
 */
router.post('/start/stream', async (req, res) => {
    const parsed = startSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const def = getWorkflow(parsed.data.workflowId)
    if (!def) {
        throw new NotFoundError('工作流模板不存在')
    }

    // 按模板字段逐个校验：必填、长度
    const inputs: Record<string, string> = {}
    for (const field of def.fields) {
        const value = (parsed.data.inputs[field.key] ?? '').trim()
        if (field.required && value.length === 0) {
            throw new ValidationError(`「${field.label}」不能为空`)
        }
        if (value.length > field.maxLength) {
            throw new ValidationError(`「${field.label}」过长（最多 ${field.maxLength} 字）`)
        }
        inputs[field.key] = value
    }

    const threadId = `wf_${Date.now()}_${randomUUID().slice(0, 8)}`

    openSse(res)
    sendSse(res, 'start', { threadId, workflowId: def.id, name: def.name })
    await streamWorkflow(res, def, threadId, { inputs })
})

/**
 * 恢复工作流（SSE）。
 * 事件：node_start/node_done* → token* → completed → end
 */
router.post('/resume/stream', async (req, res) => {
    const parsed = resumeSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const def = getWorkflow(parsed.data.workflowId)
    if (!def) {
        throw new NotFoundError('工作流模板不存在')
    }

    const { threadId, feedback } = parsed.data
    if (!(await isPaused(def, threadId))) {
        throw new NotFoundError('工作流已过期或已完成，请重新开始')
    }

    openSse(res)
    await streamWorkflow(res, def, threadId, { feedback: feedback ?? '' })
})

export default router
