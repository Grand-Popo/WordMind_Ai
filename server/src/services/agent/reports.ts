import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '@/config'
import { logger } from '@/utils/logger'

/**
 * 报告存储（Agent 的 write_report 工具用）。
 *
 * 落盘结构：
 * - {dataDir}/reports.json   索引（标题 / 时间 / 字数）
 * - {dataDir}/reports/{id}.md 正文
 *
 * 索引单独存一份 JSON：文件名里只有 ID，
 * 重启后光看文件名还原不出标题和创建时间。
 */

/** 一条报告索引 */
export interface ReportMeta {
    id: string
    title: string
    /** 正文字数 */
    chars: number
    createdAt: string
}

/** 报告 ID 只允许字母数字：杜绝路径穿越 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const INDEX_FILE = 'reports.json'

/** 内存缓存：读走内存，写时同步落盘 */
const cache = new Map<string, ReportMeta>()

function indexFilePath(): string {
    return join(config.storage.dataDir, INDEX_FILE)
}

function reportsDir(): string {
    return join(config.storage.dataDir, 'reports')
}

function reportPath(id: string): string {
    return join(reportsDir(), `${id}.md`)
}

/**
 * 校验报告 ID。
 * 这个值会拼进文件路径，必须先过白名单再落地。
 */
export function isValidReportId(id: string): boolean {
    return ID_PATTERN.test(id)
}

/** 从磁盘读到的任意值里安全取出元数据，坏数据直接丢弃 */
function toMeta(value: unknown): ReportMeta | null {
    if (typeof value !== 'object' || value === null) {
        return null
    }
    const record = value as Record<string, unknown>
    const { id, title, chars, createdAt } = record

    if (
        typeof id !== 'string' ||
        !isValidReportId(id) ||
        typeof title !== 'string' ||
        typeof chars !== 'number' ||
        typeof createdAt !== 'string'
    ) {
        return null
    }
    return { id, title, chars, createdAt }
}

/** 原子写入：先写 .tmp 再 rename，避免写一半留下坏 JSON */
async function persist(): Promise<void> {
    const target = indexFilePath()
    const temp = `${target}.tmp`

    await mkdir(config.storage.dataDir, { recursive: true })
    await writeFile(temp, JSON.stringify([...cache.values()], null, 2), 'utf8')
    await rename(temp, target)
}

/**
 * 启动时加载索引。
 * 文件不存在 / 损坏都不阻塞启动：降级为空索引并打日志。
 */
export async function loadReports(): Promise<void> {
    try {
        const text = await readFile(indexFilePath(), 'utf8')
        const parsed: unknown = JSON.parse(text)
        cache.clear()
        for (const item of Array.isArray(parsed) ? parsed : []) {
            const meta = toMeta(item)
            if (meta) {
                cache.set(meta.id, meta)
            }
        }
        logger.info('report registry loaded', { count: cache.size })
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
            return
        }
        logger.warn('报告索引加载失败，从空索引开始', {
            message: error instanceof Error ? error.message : String(error),
        })
        cache.clear()
    }
}

/**
 * 保存报告。
 * @param title 标题（已由工具层截断）
 * @param content 正文
 * @returns 新报告的元数据
 */
export async function saveReport(title: string, content: string): Promise<ReportMeta> {
    const now = new Date()
    // ID 带时间戳方便排查；随机后缀避免同一毫秒撞号
    const id = `r${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`

    await mkdir(reportsDir(), { recursive: true })
    await writeFile(reportPath(id), `# ${title}\n\n${content}\n`, 'utf8')

    const meta: ReportMeta = {
        id,
        title,
        chars: content.length,
        createdAt: now.toISOString(),
    }
    cache.set(id, meta)
    await persist()
    return meta
}

/** 按创建时间倒序列出报告 */
export function listReports(): ReportMeta[] {
    return [...cache.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * 读取一份报告。
 * @param id 报告 ID
 * @returns 元数据与正文；不存在返回 null
 */
export async function readReport(id: string): Promise<{ meta: ReportMeta; content: string } | null> {
    if (!isValidReportId(id)) {
        return null
    }

    const meta = cache.get(id)
    if (!meta) {
        return null
    }

    try {
        const content = await readFile(reportPath(id), 'utf8')
        return { meta, content }
    } catch (error) {
        logger.warn('读取报告失败', {
            id,
            message: error instanceof Error ? error.message : String(error),
        })
        return null
    }
}