import { OpenAIEmbeddings } from '@langchain/openai'
import { config } from '@/config'

/**
 * Embedding 工厂：所有向量化必须从这里走。
 *
 * 与 services/model.ts 同理，统一入口才能统一换模型、统一统计。
 */

/** 向量化模型实例类型 */
export type EmbeddingModel = OpenAIEmbeddings

/**
 * 单次请求最多 10 条文本。
 *
 * 百炼 text-embedding-v3 对单次批量有上限，超过会直接 400。
 * 这里按 10 条自行切片，不依赖 SDK 内部的批量行为。
 */
const MAX_BATCH_SIZE = 10

/** 创建向量化模型 */
export function createEmbeddingModel(): EmbeddingModel {
    return new OpenAIEmbeddings({
        model: config.embedding.model,
        apiKey: config.embedding.apiKey,
        // 百炼兼容 OpenAI 协议，只改 baseURL 即可接入
        configuration: {
            baseURL: config.embedding.baseURL,
        },
        maxRetries: 2,
        timeout: 30_000,
    })
}

/** 全局单例，复用底层连接池 */
export const embeddingModel: EmbeddingModel = createEmbeddingModel()

/**
 * 批量向量化，自动按 MAX_BATCH_SIZE 切片。
 * @param texts 待向量化的文本数组
 * @returns 与输入等长、顺序一致的向量数组
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
        return []
    }

    const vectors: number[][] = []
    for (let start = 0; start < texts.length; start += MAX_BATCH_SIZE) {
        const batch = texts.slice(start, start + MAX_BATCH_SIZE)
        const batchVectors = await embeddingModel.embedDocuments(batch)
        vectors.push(...batchVectors)
    }
    return vectors
}

/**
 * 单条查询向量化。
 * @param text 用户问题
 * @returns 向量
 */
export async function embedQuery(text: string): Promise<number[]> {
    return embeddingModel.embedQuery(text)
}