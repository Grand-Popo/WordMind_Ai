import { ChromaClient } from 'chromadb'
import type { Collection } from 'chromadb'
import { config } from '@/config'
import { embedTexts } from '@/services/embedding'

/**
 * 把配置里的 URL 拆成 host/port/ssl。
 *
 * Chroma 客户端新版已废弃 path 参数，直接传会打 deprecation 警告；
 * 而 .env 里保留完整 URL 对使用者更直观，所以在这里解析。
 */
const chromaUrl = new URL(config.chroma.url)
const isSecure = chromaUrl.protocol === 'https:'
const defaultPort = isSecure ? 443 : 80

const client = new ChromaClient({
    ssl: isSecure,
    host: chromaUrl.hostname,
    port: Number(chromaUrl.port || defaultPort),
})

/**
 * 自定义 embedding function。
 *
 * 不装 @chroma-core/default-embed（它会在首次使用时下载 ONNX 模型），
 * 我们的向量统一由 services/embedding.ts 产出。
 * 显式传入这个函数还能避免客户端反复打印 DefaultEmbeddingFunction 警告。
 */
const embeddingFunction = {
    generate: (texts: string[]): Promise<number[][]> => embedTexts(texts),
}

let collectionPromise: Promise<Collection> | undefined

/**
 * 获取（不存在则创建）文档集合。
 * 首次调用后缓存 Promise，避免并发请求重复建集合。
 * @returns 集合句柄
 */
export function getCollection(): Promise<Collection> {
    if (collectionPromise === undefined) {
        collectionPromise = client.getOrCreateCollection({
            name: config.chroma.collection,
            // cosine 距离：与余弦相似度对应，值越小越相近
            metadata: { 'hnsw:space': 'cosine' },
            embeddingFunction,
        })
    }
    return collectionPromise
}

/**
 * 删除并重建集合。
 * 用途：重新全量入库、清掉演示数据。
 */
export async function resetCollection(): Promise<void> {
    collectionPromise = undefined
    await client.deleteCollection({ name: config.chroma.collection })
}