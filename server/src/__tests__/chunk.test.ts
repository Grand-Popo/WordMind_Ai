import { describe, expect, it } from 'vitest'
import { splitText } from '@/services/rag/chunk'

/** 造一段远超 500 字的文本，用来验证真的会切分 */
const LONG_TEXT = Array.from(
    { length: 6 },
    (_, index) => `第${index + 1}段：${'这是一段用于测试分片的中文内容。'.repeat(6)}`,
).join('\n\n')

describe('splitText 分片', () => {
    it('空白文本返回空数组', async () => {
        expect(await splitText('   \n\n  ')).toEqual([])
    })

    it('短文本不切分', async () => {
        const chunks = await splitText('差旅报销每天 300 元。')
        expect(chunks).toHaveLength(1)
    })

    it('长文本切成多片，且每片不超过 500 字', async () => {
        const chunks = await splitText(LONG_TEXT)

        expect(chunks.length).toBeGreaterThan(1)
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(500)
        }
    })

    it('不产出空片段', async () => {
        const chunks = await splitText(LONG_TEXT)
        expect(chunks.every((chunk) => chunk.trim().length > 0)).toBe(true)
    })
})