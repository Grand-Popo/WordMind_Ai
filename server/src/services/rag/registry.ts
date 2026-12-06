import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '@/config'
import { logger } from '@/utils/logger'

/** 文档元数据（前端列表用） */
export interface DocumentMeta {
    docId: string
    title: string
    category: string
    chunks: number
    createdAt: string
}

const FILE_NAME = 'documents.json'

/** 内存缓存：读取走内存，写入时同步落盘 */
let cache = new Map<string, DocumentMeta>()

function filePath(): string {
    return join(config.storage.dataDir, FILE_NAME)
}

/**
 * 从磁盘读到的任意值里安全取出元数据。
 * 少一个字段就整条丢弃——宁可少一条，也不要让坏数据进列表。
 */
function toMeta(value: unknown): DocumentMeta | null {
    if (typeof value !== 'object' || value === null) {
        return null
    }
    const record = value as Record<string, unknown>
    const docId = record['docId']
    const title = record['title']
    const category = record['category']
    const chunks = record['chunks']
    const createdAt = record['createdAt']

    if (
        typeof docId !== 'string' ||
        typeof title !== 'string' ||
        typeof category !== 'string' ||
        typeof chunks !== 'number' ||
        typeof createdAt !== 'string'
    ) {
        return null
    }

    return { docId, title, category, chunks, createdAt }
}

/**
 * 启动时加载。
 * 文件不存在 / 内容损坏都不阻塞启动：降级为空列表并打日志。
 */
export async function loadDocuments(): Promise<void> {
    try {
        const text = await readFile(filePath(), 'utf8')
        const parsed: unknown = JSON.parse(text)
        cache = new Map()
        for (const item of Array.isArray(parsed) ? parsed : []) {
            const meta = toMeta(item)
            if (meta) {
                cache.set(meta.docId, meta)
            }
        }
        logger.info('document registry loaded', { count: cache.size, file: filePath() })
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
            logger.info('document registry 不存在，从空列表开始', { file: filePath() })
            return
        }
        logger.warn('document registry 加载失败，降级为空列表', {
            message: error instanceof Error ? error.message : String(error),
        })
        cache = new Map()
    }
}

/**
 * 原子写入：先写 .tmp 再 rename。
 * 避免进程在写一半时挂掉，留下半个 JSON 文件。
 */
async function persist(): Promise<void> {
    const records = [...cache.values()]
    const target = filePath()
    const temp = `${target}.tmp`

    await mkdir(config.storage.dataDir, { recursive: true })
    await writeFile(temp, JSON.stringify(records, null, 2), 'utf8')
    await rename(temp, target)
}

/** 全部文档，按入库时间倒序 */
export function listDocuments(): DocumentMeta[] {
    return [...cache.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** 新增 / 覆盖一条 */
export async function saveDocument(meta: DocumentMeta): Promise<void> {
    cache.set(meta.docId, meta)
    await persist()
}

/** 删除一条，返回被删的记录（不存在返回 undefined） */
export async function removeDocument(docId: string): Promise<DocumentMeta | undefined> {
    const meta = cache.get(docId)
    if (!meta) {
        return undefined
    }
    cache.delete(docId)
    await persist()
    return meta
}