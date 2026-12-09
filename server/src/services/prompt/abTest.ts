import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { contentToText, createChatModel } from '@/services/model'
import { UpstreamError } from '@/utils/errors'
import { logger } from '@/utils/logger'
import { ScoreSchema, type AbResult, type AbWinner, type Score } from './schema'

/**
 * A/B 测试（课程 6.4）。
 *
 * 三个关键决定：
 * 1. 用非流式：要等 A、B 都完成才能评分，两边用 Promise.all 并发，比串行快一倍；
 * 2. A 和 B 分开评分：让模型同时看两份答案会偏向先看到的那份；
 * 3. 评分用结构化输出，拿到五个维度的数字，胜者由代码比较得出。
 */

/** 评审的 System Prompt */
const EVAL_SYSTEM = `你是严格、客观的答案评审。根据【问题】给【回答】打分，六个维度各 1~5 分：
- relevance 相关性：是否正面回答了问题
- accuracy 准确性：内容是否正确、无明显事实错误
- clarity 清晰度：结构是否清楚、是否易读
- conciseness 简洁度：是否精炼、有没有废话
- instructionFollowing 指令遵循：是否严格遵守问题里对格式、字数、步骤、输出结构的要求（例如要求"只输出 JSON"却给了说明文字、要求"直接给答案"却写了推导过程，都要扣分）
- overall 综合评分

评分锚点（必须严格执行）：
5 = 无可挑剔，几乎没有改进空间
4 = 良好，有小瑕疵
3 = 合格，存在明显可改进点
2 = 有明显问题（事实错误、跑题、无视格式）
1 = 不可用

要求：
1. 同类合格答案最多给 4 分，只有明显优于常见水平才给 5 分
2. 不要因为答案长、排版漂亮就给高分
3. 只输出评分，不要解释，也不要去想另一份答案`

/** 平局阈值：综合分差小于它就算平局 */
export const TIE_THRESHOLD = 0.2

/** 四个可比较的维度（overall 只参与综合分，不单独比较） */
const DIMENSION_LABELS: Array<{ key: keyof Omit<Score, 'overall'>; label: string }> = [
    { key: 'relevance', label: '相关性' },
    { key: 'accuracy', label: '准确性' },
    { key: 'clarity', label: '清晰度' },
    { key: 'conciseness', label: '简洁度' },
    { key: 'instructionFollowing', label: '指令遵循' },
]

/**
 * 综合分：五个维度的平均，保留一位小数。
 * @param score 评分
 */
export function averageScore(score: Score): number {
    const total =
        score.relevance +
        score.accuracy +
        score.clarity +
        score.conciseness +
        score.instructionFollowing +
        score.overall
    return Math.round((total / 6) * 10) / 10
}

/**
 * 比较两侧评分，得出胜者。
 * @param scoreA A 侧评分
 * @param scoreB B 侧评分
 */
export function pickWinner(scoreA: Score, scoreB: Score): AbWinner {
    const diff = averageScore(scoreA) - averageScore(scoreB)
    if (Math.abs(diff) < TIE_THRESHOLD) {
        return 'tie'
    }
    return diff > 0 ? 'A' : 'B'
}

/**
 * 用分数拼一句人话理由（不额外调模型，避免再引入一次偏见）。
 * @param scoreA A 侧评分
 * @param scoreB B 侧评分
 * @param winner 胜者
 */
export function explainWinner(scoreA: Score, scoreB: Score, winner: AbWinner): string {
    const avgA = averageScore(scoreA)
    const avgB = averageScore(scoreB)

    if (winner === 'tie') {
        return `两侧综合评分接近（A ${avgA} 分，B ${avgB} 分），难分高下。`
    }

    const better = winner === 'A' ? scoreA : scoreB
    const worse = winner === 'A' ? scoreB : scoreA
    const winnerName = winner === 'A' ? 'A' : 'B'

    const wins = DIMENSION_LABELS.filter((item) => better[item.key] - worse[item.key] >= 0.5).map(
        (item) => item.label,
    )
    const losses = DIMENSION_LABELS.filter((item) => worse[item.key] - better[item.key] >= 0.5).map(
        (item) => item.label,
    )

    const parts = [`${winnerName} 侧综合评分更高（A ${avgA} 分，B ${avgB} 分）`]
    if (wins.length > 0) {
        parts.push(`在${wins.join('、')}上更优`)
    }
    if (losses.length > 0) {
        parts.push(`但在${losses.join('、')}上弱于另一侧`)
    }
    return `${parts.join('，')}。`
}

/**
 * 给一份答案打分。
 * @param question 用户问题
 * @param answer 模型答案
 * @param signal 中止信号
 */
export async function scoreAnswer(
    question: string,
    answer: string,
    signal?: AbortSignal,
): Promise<Score> {
    const model = createChatModel({ temperature: 0 })
    const runnable = model.withStructuredOutput(ScoreSchema, { name: 'answer_score' })

    try {
        const raw = await runnable.invoke(
            [
                new SystemMessage(EVAL_SYSTEM),
                new HumanMessage(`【问题】\n${question}\n\n【回答】\n${answer}`),
            ],
            signal ? { signal } : undefined,
        )
        // 结构化输出已经过 Schema 校验，这里再 parse 一次收窄成精确类型
        return ScoreSchema.parse(raw)
    } catch (error) {
        logger.warn('score answer failed', {
            message: error instanceof Error ? error.message : String(error),
        })
        throw new UpstreamError('答案评分失败，请稍后重试')
    }
}

/** A/B 测试入参 */
export interface AbTestInput {
    systemPromptA: string
    systemPromptB: string
    question: string
    temperature: number
    maxTokens: number
    signal?: AbortSignal
}

/**
 * 跑一次 A/B 测试：并发生成两份答案 → 分别评分 → 比较胜负。
 * @param input 两侧 Prompt、问题、参数
 */
export async function runAbTest(input: AbTestInput): Promise<AbResult> {
    const startedAt = Date.now()
    const model = createChatModel({
        temperature: input.temperature,
        maxTokens: input.maxTokens,
    })
    const config = input.signal ? { signal: input.signal } : undefined

    const [resA, resB] = await Promise.all([
        model.invoke(
            [new SystemMessage(input.systemPromptA), new HumanMessage(input.question)],
            config,
        ),
        model.invoke(
            [new SystemMessage(input.systemPromptB), new HumanMessage(input.question)],
            config,
        ),
    ])

    const answerA = contentToText(resA.content).trim()
    const answerB = contentToText(resB.content).trim()
    if (!answerA || !answerB) {
        throw new UpstreamError('有一侧没有返回内容，请重试')
    }

    const [scoreA, scoreB] = await Promise.all([
        scoreAnswer(input.question, answerA, input.signal),
        scoreAnswer(input.question, answerB, input.signal),
    ])

    const winner = pickWinner(scoreA, scoreB)
    const latencyMs = Date.now() - startedAt

    logger.info('ab test finished', { winner, latencyMs })

    return {
        question: input.question,
        answerA,
        answerB,
        scoreA,
        scoreB,
        winner,
        reason: explainWinner(scoreA, scoreB, winner),
        latencyMs,
    }
}