import { embedQuery } from '@/services/embedding'
import { getCollection } from '@/services/rag/vectorStore'

/** 检索到的一个片段 */
export interface RetrievedChunk {
    docId: string
    /** 片段所属文档标题，用于来源标注 */
    title: string
    /** 片段正文 */
    content: string
    /** 相似度 0~1，越大越相关（= 1 - cosine 距离） */
    score: number
    /** 片段在原文中的序号 */
    chunkIndex: number
}

/**
 * 相似度阈值（课程 2.8 给了 0.3，但那是 OpenAI embedding 的经验值）。
 *
 * 本项目用百炼 text-embedding-v3，实测分布：
 * - 相关问题最高分 0.7374 / 0.5287
 * - 无关问题最高分 0.3684 / 0.3654
 * 因此取 0.45 作为切分点：相关全部召回，无关全部剔除。
 *
 * 换 embedding 模型后必须重新实测这个值。
 */
const SIMILARITY_THRESHOLD = 0.45

/**
 * 语义检索：问题向量化 → 在集合里找最相似的片段。
 * @param question 用户问题
 * @param options category 分类过滤、topK 返回条数
 * @returns 按相关度降序的片段，已过滤掉低分项
 */
export async function retrieveDocs(
    question: string,
    options: { category?: string; topK?: number } = {},
): Promise<RetrievedChunk[]> {
    const { category, topK = 4 } = options
    const queryVector = await embedQuery(question)
    const collection = await getCollection()

    // 有分类过滤时走带 where 的分支，避免把 undefined 塞进查询体
    const result = category
        ? await collection.query({
            queryEmbeddings: [queryVector],
            nResults: topK,
            where: { category },
        })
        : await collection.query({
            queryEmbeddings: [queryVector],
            nResults: topK,
        })

    const documents = result.documents?.[0] ?? []
    const distances = result.distances?.[0] ?? []
    const metadatas = result.metadatas?.[0] ?? []

    const chunks: RetrievedChunk[] = []
    for (let index = 0; index < documents.length; index += 1) {
        const content = documents[index]
        if (!content) {
            continue
        }

        // 没返回距离时按「完全无关」处理，宁可漏检不可误用
        const distance = distances[index] ?? 1
        const score = 1 - distance
        if (score < SIMILARITY_THRESHOLD) {
            continue
        }

        const meta = metadatas[index]
        chunks.push({
            docId: String(meta?.['docId'] ?? ''),
            title: String(meta?.['title'] ?? '未知文档'),
            content,
            score,
            chunkIndex: Number(meta?.['chunkIndex'] ?? 0),
        })
    }
    return chunks
}

/**
 * 把检索结果拼成注入 prompt 的参考段落。
 * 编号 + 标题是「来源标注」能落到具体文档的前提。
 */
export function buildContextPrompt(sources: RetrievedChunk[], question: string): string {
    const blocks = sources
        .map((source, index) => `[参考${index + 1}] 来源：${source.title}\n${source.content}`)
        .join('\n\n---\n\n')

    return `【参考文档】\n${blocks}\n\n问题：${question}`
}