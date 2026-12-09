import { randomUUID } from 'node:crypto'
import { MAX_VERSIONS, type PromptTemplate, type PromptVersion } from './schema'

/**
 * Prompt 模板库（课程 6.5）。
 *
 * 与课程一致，先用内存 Map 存：服务重启模板就没了，
 * 换数据库时只替换本文件实现，路由与前端协议不用改。
 */

/** 内置模板：id 统一 t_default_ 前缀，界面上不可删除 */
const BUILTIN_SEEDS: Array<Pick<PromptTemplate, 'id' | 'name' | 'systemPrompt'>> = [
    {
        id: 't_default_assistant',
        name: '通用助手',
        systemPrompt:
            '你是 WorkMind AI 的通用助手。回答要准确、简洁，先用一句话给结论，再补充必要的要点；不确定的内容要明确说明，不要编造。',
    },
    {
        id: 't_default_analyst',
        name: '数据分析师',
        systemPrompt:
            '你是一名数据分析师。收到需求后先列出分析口径与假设，再给出结论和依据；涉及数字时必须说明来源与计算方式，不要凭直觉给结论。',
    },
    {
        id: 't_default_writer',
        name: '文案写作',
        systemPrompt:
            '你是资深文案。根据用户给定的主题与受众写短文，语气自然、有画面感，避免空话套话；不确定受众时先按通用职场读者处理。',
    },
]

/** 全部模板：id → 模板 */
const templates = new Map<string, PromptTemplate>()

/** 当前时间（ISO） */
function now(): string {
    return new Date().toISOString()
}

/** 去掉首尾空白并截断 */
function clip(value: string, maxLength: number): string {
    const text = value.trim()
    return text.length > maxLength ? text.slice(0, maxLength) : text
}

/** 写入内置模板（模块加载时执行一次） */
function seedBuiltins(): void {
    const timestamp = now()
    for (const seed of BUILTIN_SEEDS) {
        templates.set(seed.id, {
            id: seed.id,
            name: seed.name,
            systemPrompt: seed.systemPrompt,
            builtin: true,
            versions: [],
            createdAt: timestamp,
            updatedAt: timestamp,
        })
    }
}

seedBuiltins()

/**
 * 模板列表：内置模板排前面，其余按更新时间倒序。
 */
export function listTemplates(): PromptTemplate[] {
    const all = [...templates.values()]
    const builtins = all.filter((item) => item.builtin)
    const customs = all
        .filter((item) => !item.builtin)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return [...builtins, ...customs]
}

/**
 * 按 id 取模板。
 * @param id 模板 id
 */
export function getTemplate(id: string): PromptTemplate | undefined {
    return templates.get(id)
}

/**
 * 新建或更新模板。
 *
 * 更新时把「旧内容」压进版本历史，只保留最近 MAX_VERSIONS 个，
 * 这样改坏了能回退到上一版。
 * @param input 模板名、System Prompt，更新时带 id
 */
export function saveTemplate(input: {
    id?: string
    name: string
    systemPrompt: string
}): PromptTemplate {
    const name = clip(input.name, 40)
    const systemPrompt = clip(input.systemPrompt, 8000)
    const timestamp = now()

    const existing = input.id ? templates.get(input.id) : undefined

    if (!existing) {
        const record: PromptTemplate = {
            id: `t_${Date.now()}_${randomUUID().slice(0, 6)}`,
            name: name || '未命名模板',
            systemPrompt,
            builtin: false,
            versions: [],
            createdAt: timestamp,
            updatedAt: timestamp,
        }
        templates.set(record.id, record)
        return record
    }

    // 内容没变就不产生新版本，避免版本列表被"空保存"刷屏
    if (existing.systemPrompt !== systemPrompt) {
        const nextVersion = (existing.versions[existing.versions.length - 1]?.version ?? 0) + 1
        const archived: PromptVersion = {
            version: nextVersion,
            systemPrompt: existing.systemPrompt,
            savedAt: existing.updatedAt,
        }
        existing.versions = [...existing.versions, archived].slice(-MAX_VERSIONS)
    }

    existing.name = name || existing.name
    existing.systemPrompt = systemPrompt
    existing.updatedAt = timestamp
    return existing
}

/**
 * 删除模板：内置模板拒绝删除。
 * @param id 模板 id
 */
export function deleteTemplate(id: string): { ok: boolean; reason?: string } {
    const existing = templates.get(id)
    if (!existing) {
        return { ok: false, reason: '模板不存在或已被删除' }
    }
    if (existing.builtin) {
        return { ok: false, reason: '内置模板不能删除' }
    }
    templates.delete(id)
    return { ok: true }
}