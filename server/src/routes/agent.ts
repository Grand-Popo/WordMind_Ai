import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { runAgent, type AgentEvent } from '@/services/agent/runner'
import { isValidReportId, listReports, readReport } from '@/services/agent/reports'
import { NotFoundError, ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'

const router = Router()

/** 任务长度上限：太短没意义，太长模型会被无关内容带偏 */
const MAX_TASK_LENGTH = 2000

/** 请求体校验 */
const runSchema = z
    .object({
        task: z
            .string()
            .trim()
            .min(1, '任务不能为空')
            .max(MAX_TASK_LENGTH, `任务不能超过 ${MAX_TASK_LENGTH} 字`),
    })
    .strict()

/** 发送一条 SSE 事件 */
function sendSse(res: import('express').Response, event: string, payload: unknown): void {
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** 业务事件 → SSE 帧 */
function forwardEvent(res: import('express').Response, event: AgentEvent): void {
    if (event.type === 'token') {
        sendSse(res, 'token', { token: event.token })
        return
    }

    if (event.type === 'answer_reset') {
        sendSse(res, 'answer_reset', { text: event.text })
        return
    }

    if (event.type === 'tool_call') {
        sendSse(res, 'tool_call', {
            stepId: event.stepId,
            step: event.step,
            toolName: event.toolName,
            label: event.label,
            args: event.args,
        })
        return
    }

    sendSse(res, 'tool_result', {
        stepId: event.stepId,
        toolName: event.toolName,
        label: event.label,
        ok: event.ok,
        result: event.result,
        durationMs: event.durationMs,
    })
}

/**
 * 执行任务（SSE）。
 *
 * 事件顺序：start → (tool_call → tool_result)* → token* → done
 * 任何一步失败都会发 error，前端据此把任务标红。
 */
router.post('/run', async (req, res) => {
    const parsed = runSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }
    const { task } = parsed.data

    // SSE 响应头必须在第一次 write 之前设置
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    const requestId = String(res.locals['requestId'] ?? '')
    const taskId = randomUUID()
    const startedAt = Date.now()

    // 客户端断连：只能靠 res.close + writableFinished 判断（与 chat 路由同理）
    const controller = new AbortController()
    res.on('close', () => {
        if (!res.writableFinished) {
            controller.abort()
        }
    })

    try {
        sendSse(res, 'start', { taskId, task, startedAt })

        const result = await runAgent(
            task,
            (event) => {
                if (controller.signal.aborted) {
                    return
                }
                forwardEvent(res, event)
            },
            controller.signal,
        )

        if (controller.signal.aborted) {
            logger.info('agent run aborted by client', { requestId, taskId })
            return
        }

        sendSse(res, 'done', {
            taskId,
            steps: result.steps,
            toolCalls: result.toolCalls,
            durationMs: result.durationMs,
        })
        res.end()
    } catch (error) {
        logger.error('agent run failed', {
            requestId,
            taskId,
            message: error instanceof Error ? error.message : String(error),
        })
        if (!res.writableEnded) {
            sendSse(res, 'error', {
                errorCode: 'UPSTREAM_ERROR',
                errorMessage: '任务执行失败，请稍后重试',
            })
            res.end()
        }
    }
})

/** 报告列表（write_report 工具的产物） */
router.get('/reports', (_req, res) => {
    res.json({ reports: listReports() })
})

/** 查看一份报告 */
router.get('/reports/:id', async (req, res) => {
    const { id } = req.params
    if (!id || !isValidReportId(id)) {
        throw new ValidationError('报告 ID 非法')
    }

    const report = await readReport(id)
    if (!report) {
        throw new NotFoundError('报告不存在')
    }
    res.json(report)
})

export default router