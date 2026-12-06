import { describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '@/app'

describe('GET /health', () => {
    it('返回服务健康状态', async () => {
        const response = await request(createApp()).get('/health')

        expect(response.status).toBe(200)
        expect(response.body).toMatchObject({
            status: 'ok',
            service: 'workmind-server',
        })
        expect(typeof response.body.uptime).toBe('number')
    })
})