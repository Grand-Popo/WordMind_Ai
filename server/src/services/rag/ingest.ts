import { embedTexts } from '@/services/embedding'
import { splitText } from '@/services/rag/chunk'
import { saveDocument } from '@/services/rag/registry'
import type { DocumentMeta } from '@/services/rag/registry'
import { getCollection } from '@/services/rag/vectorStore'
import { ValidationError } from '@/utils/errors'
import { logger } from '@/utils/logger'

/**
 * 单篇文档最多允许的片段数。
 *
 * 一个 5MB 的 Excel 或几百页 PDF 能切出几千片，embedding 会烧掉额度、
 * 请求也会超时。超过上限直接拒绝，让用户拆分，比默默跑半小时好。
 */
const MAX_CHUNKS = 200

/** 入库输入 */
export interface IngestInput {
    title: string
    category: string
    content: string
}

/** 入库结果 */
export interface IngestResult extends DocumentMeta {
    totalInCollection: number
}

/**
 * 文档入库：分片 → 向量化 → 写 Chroma → 元数据落盘。
 *
 * 顺序说明：先写向量再落元数据。
 * 反过来的话，向量写失败会在列表里留下一条「看得见但检索不到」的假记录。
 */
export async function ingestDocument(input: IngestInput): Promise<IngestResult> {
    const pieces = await splitText(input.content)
    if (pieces.length > MAX_CHUNKS) {
        throw new ValidationError(
            `文档过大：切出 ${pieces.length} 个片段，超过上限 ${MAX_CHUNKS}，请拆分后分批上传`,
        )
    }
    if (pieces.length === 0) {
        throw new ValidationError('文档内容为空，无法入库')
    }

    const docId = `doc_${Date.now()}`
    const vectors = await embedTexts(pieces)
    const collection = await getCollection()

    await collection.add({
        ids: pieces.map((_, index) => `${docId}_${index}`),
        embeddings: vectors,
        documents: pieces,
        metadatas: pieces.map((_, index) => ({
            docId,
            title: input.title,
            category: input.category,
            chunkIndex: index,
        })),
    })

    const meta: DocumentMeta = {
        docId,
        title: input.title,
        category: input.category,
        chunks: pieces.length,
        createdAt: new Date().toISOString(),
    }
    await saveDocument(meta)

    const totalInCollection = await collection.count()
    logger.info('document ingested', {
        docId,
        chunks: pieces.length,
        totalInCollection,
    })

    return { ...meta, totalInCollection }
}