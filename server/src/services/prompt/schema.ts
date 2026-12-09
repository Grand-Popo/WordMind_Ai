import { z } from 'zod'

/**
 * Prompt 调试工具的数据结构（课程 6.3 ~ 6.5）。
 *
 * 约束集中在这里，路由与前端都引用同一份上限，避免两边写死不同数字。
 */

/** System Prompt 长度上限 */
export const MAX_SYSTEM_PROMPT_LENGTH = 8000

/** User Message 长度上限 */
export const MAX_USER_MESSAGE_LENGTH = 2000

/** A/B 问题长度上限 */
export const MAX_QUESTION_LENGTH = 2000

/** Template 名称长度上限 */
export const MAX_TEMPLATE_NAME_LENGTH = 40

/** Temperature 取值范围（课程 6.3：0~2） */
export const MIN_TEMPERATURE = 0
export const MAX_TEMPERATURE = 2

/** Max Tokens 取值范围 */
export const MIN_MAX_TOKENS = 16
export const MAX_MAX_TOKENS = 4096

/** 每个模板最多保留多少个历史版本（课程 6.5：slice(-10)） */
export const MAX_VERSIONS = 10

/** 单次测试的默认参数 */
export const TEST_DEFAULTS = {
    temperature: 0.7,
    maxTokens: 1024,
} as const

/**
 * A/B 评分：五个维度各 1~5 分。
 * 只让模型打分，不让它直接选胜者，避免"先看到的更好"的位置偏见。
 */
export const ScoreSchema = z.object({
    relevance: z.number().min(1).max(5).describe('相关性：是否正面回答了问题'),
    accuracy: z.number().min(1).max(5).describe('准确性：内容是否正确、无明显错误'),
    clarity: z.number().min(1).max(5).describe('清晰度：表达是否清楚、容易读懂'),
    conciseness: z.number().min(1).max(5).describe('简洁度：是否精炼、没有废话'),
    instructionFollowing: z
        .number()
        .min(1)
        .max(5)
        .describe('指令遵循：是否严格遵守问题里对格式、字数、步骤、输出结构的全部要求'),
    overall: z.number().min(1).max(5).describe('综合评分'),
})

export type Score = z.infer<typeof ScoreSchema>

/** A/B 胜者 */
export type AbWinner = 'A' | 'B' | 'tie'

/** 一个模板的历史版本 */
export interface PromptVersion {
    version: number
    systemPrompt: string
    savedAt: string
}

/** Prompt 模板 */
export interface PromptTemplate {
    id: string
    name: string
    systemPrompt: string
    /** 内置模板不允许删除 */
    builtin: boolean
    versions: PromptVersion[]
    createdAt: string
    updatedAt: string
}

/** A/B 测试结果 */
export interface AbResult {
    question: string
    answerA: string
    answerB: string
    scoreA: Score
    scoreB: Score
    winner: AbWinner
    reason: string
    latencyMs: number
}

/** 单次测试结束时的用量统计 */
export interface TestUsage {
    latencyMs: number
    inputTokens: number
    outputTokens: number
}