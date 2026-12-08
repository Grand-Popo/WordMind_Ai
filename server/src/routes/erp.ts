import { Router } from 'express'
import type { Response } from 'express'
import { z } from 'zod'
import { runApprovalFlow, type ApprovalEvent } from '@/services/erp/approval'
import { normalizePayload, parseApplication } from '@/services/erp/parser'
import { MAX_DESCRIPTION_LENGTH } from '@/services/erp/rules'
import {
    appendMessage,
    createApplication,
    finishApplication,
    getDetail,
    listApplications,
    setSteps,
    updateStep,
} from '@/services/erp/store'
import { NotFoundError, ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'

const router = Router()

/** 单据类型：只允许报销与请假 */
const formTypeSchema = z.enum(['expense', 'leave'])

/** 解析请求 */
const parseRequestSchema = z
    .object({
        formType: formTypeSchema,
        text: z
            .string()
            .trim()
            .min(2, '描述太短，至少说清楚金额和事由')
            .max(MAX_DESCRIPTION_LENGTH, `描述不能超过 ${MAX_DESCRIPTION_LENGTH} 字`),
    })
    .strict()

/** 提交请求：form 由具体 Schema 再校验一次 */
const submitRequestSchema = z
    .object({
        formType: formTypeSchema,
        form: z.unknown(),
    })
    .strict()

/** 列表查询 */
const listQuerySchema = z.object({
    type: formTypeSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
})

/** 申请编号格式：APP + 毫秒时间戳 */
const APPLICATION_ID_PATTERN = /^APP\d{6,}$/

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

/** 业务事件 → SSE 帧 */
function forwardEvent(res: Response, event: ApprovalEvent): void {
    if (event.type === 'plan') {
        sendSse(res, 'plan', { approvers: event.approvers, totalSteps: event.totalSteps })
        return
    }
    if (event.type === 'approver_start') {
        sendSse(res, 'approver_start', { role: event.role })
        return
    }
    if (event.type === 'message') {
        sendSse(res, 'message', { message: event.message })
        return
    }
    if (event.type === 'approver_done') {
        sendSse(res, 'approver_done', {
            roleId: event.role.id,
            roleName: event.role.name,
            approved: event.approved,
        })
        return
    }
    sendSse(res, 'final', {
        approved: event.approved,
        status: event.status,
        approvedBy: event.approvedBy,
        rejectedBy: event.rejectedBy,
        comment: event.comment,
    })
}

/**
 * 自然语言 → 结构化表单。
 * 这一步可能要模型跑几秒，不走 SSE，前端展示 loading 即可。
 */
router.post('/parse', async (req, res) => {
    const parsed = parseRequestSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    const payload = await parseApplication(parsed.data.formType, parsed.data.text)
    res.json({
        formType: payload.formType,
        form: payload.form,
        warnings: payload.form.warnings,
    })
})

/**
 * 提交审批（SSE）。
 *
 * 事件顺序：start → plan → (approver_start → message* → approver_done)* → final → done
 * 驳回时流程提前结束，final 里的 status 为 rejected。
 */
router.post('/submit/stream', async (req, res) => {
    const parsed = submitRequestSchema.safeParse(req.body)
    if (!parsed.success) {
        throw new ValidationError('请求参数校验失败', parsed.error.issues)
    }

    // 不信任前端表单：重新校验并标准化（合计求和、工作日重算都在这做）
    const payload = normalizePayload(parsed.data.formType, parsed.data.form)
    const application = createApplication(payload.formType, payload.form)

    openSse(res)
    sendSse(res, 'start', {
        appId: application.id,
        formType: application.formType,
        createdAt: application.createdAt,
    })

    const requestId = String(res.locals['requestId'] ?? '')
    const controller = new AbortController()
    res.on('close', () => {
        if (!res.writableFinished) {
            controller.abort()
        }
    })

    try {
        const result = await runApprovalFlow({
            payload,
            onMessage: (message) => appendMessage(application.id, message),
            onEvent: (event) => {
                // 先落库再推前端：前端收到 final 立刻刷新列表时不会读到旧状态
                if (event.type === 'plan') {
                    setSteps(application.id, event.approvers)
                }
                if (event.type === 'approver_start') {
                    updateStep(application.id, event.role.id, 'running')
                }
                if (event.type === 'approver_done') {
                    updateStep(
                        application.id,
                        event.role.id,
                        event.approved ? 'approved' : 'rejected',
                    )
                }
                if (event.type === 'final') {
                    finishApplication(application.id, event.status, event.comment)
                }

                if (controller.signal.aborted) {
                    return
                }
                forwardEvent(res, event)
            },
            signal: controller.signal,
        })

        if (controller.signal.aborted) {
            logger.info('erp approval aborted by client', { requestId, appId: application.id })
            return
        }

        sendSse(res, 'done', {
            appId: application.id,
            status: result.status,
            comment: result.comment,
        })
        res.end()
    } catch (error) {
        if (controller.signal.aborted) {
            logger.info('erp approval aborted by client', { requestId, appId: application.id })
            return
        }
        logger.error('erp approval failed', {
            requestId,
            appId: application.id,
            message: error instanceof Error ? error.message : String(error),
        })
        if (!res.writableEnded) {
            sendSse(res, 'error', {
                errorCode: 'UPSTREAM_ERROR',
                errorMessage: '审批流执行失败，请稍后重试',
            })
            res.end()
        }
    }
})

/** 申请记录列表（可按类型过滤） */
router.get('/applications', (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query)
    if (!parsed.success) {
        throw new ValidationError('查询参数校验失败', parsed.error.issues)
    }

    res.json({
        applications: listApplications(parsed.data.type, parsed.data.limit ?? 20),
    })
})

/** 申请详情：打开历史记录时用 */
router.get('/applications/:id', (req, res) => {
    const id = String(req.params['id'] ?? '')
    if (!APPLICATION_ID_PATTERN.test(id)) {
        throw new ValidationError('申请编号非法')
    }

    const detail = getDetail(id)
    if (!detail) {
        throw new NotFoundError('申请记录不存在或已被清理')
    }

    res.json({ application: detail })
})

export default router