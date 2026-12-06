import { describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '@/app'

/**
 * 统一错误结构回归测试（第一章「超出课程要求」里承诺过的事）。
 */
describe('统一错误结构', () => {
    it('未知接口返回 404 NOT_FOUND', async () => {
        const response = await request(createApp()).get('/api/v1/does-not-exist')

        expect(response.status).toBe(404)
        expect(response.body.error.code).toBe('NOT_FOUND')
        expect(response.body.error.message).toContain('接口不存在')
    })

    it('对话接口缺必填参数返回 400 VALIDATION_ERROR', async () => {
        const response = await request(createApp())
            .post('/api/v1/chat/stream')
            .send({ sessionId: 'session-1' })

        expect(response.status).toBe(400)
        expect(response.body.error.code).toBe('VALIDATION_ERROR')
    })

    it('对话接口拒绝未声明字段（Zod strict）', async () => {
        const response = await request(createApp())
            .post('/api/v1/chat/stream')
            .send({ message: '你好', sessionId: 'session-1', unknownField: 1 })

        expect(response.status).toBe(400)
        expect(response.body.error.code).toBe('VALIDATION_ERROR')
    })

    it('知识库查询拒绝空问题', async () => {
        const response = await request(createApp())
            .post('/api/v1/knowledge/query/stream')
            .send({ question: '' })

        expect(response.status).toBe(400)
        expect(response.body.error.code).toBe('VALIDATION_ERROR')
    })
})