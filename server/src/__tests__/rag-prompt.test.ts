import { describe, expect, it } from 'vitest'
import { buildContextPrompt } from '@/services/rag/query'
import type { RetrievedChunk } from '@/services/rag/query'

/**
 * 来源标注能落到具体文档，前提是 prompt 里每条都带编号和标题。
 */
describe('buildContextPrompt', () => {
    it('每条参考都带编号与来源标题', () => {
        const sources: RetrievedChunk[] = [
            { docId: 'd1', title: '员工手册', content: '年假 5 天', score: 0.82, chunkIndex: 0 },
            { docId: 'd2', title: '报销制度', content: '住宿 300 元', score: 0.71, chunkIndex: 1 },
        ]

        const prompt = buildContextPrompt(sources, '年假几天？')

        expect(prompt).toContain('[参考1] 来源：员工手册')
        expect(prompt).toContain('[参考2] 来源：报销制度')
        expect(prompt).toContain('问题：年假几天？')
    })

    it('没有来源时只保留问题和空参考段', () => {
        const prompt = buildContextPrompt([], '随便问问')
        expect(prompt).toContain('【参考文档】')
        expect(prompt).toContain('问题：随便问问')
    })
})