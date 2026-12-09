import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import http, { extractErrorMessage } from '@/utils/http'
import { fetchStream } from '@/utils/fetchStream'

/**
 * Prompt 调试工具（前端）。
 *
 * 三个页签共用这个 store：
 *   单次测试 = SSE 流式，逐 token 追加
 *   A/B 对比 = 一次非流式请求，后端并发生成 + 分别评分
 *   模板管理 = 列表 / 保存（产生版本）/ 删除 / 回填旧版本
 */

/** 单次测试的用量统计 */
export interface TestStats {
    latencyMs: number
    inputTokens: number
    outputTokens: number
}

/** A/B 评分（五个维度各 1~5） */
export interface Score {
    relevance: number
    accuracy: number
    clarity: number
    conciseness: number
    instructionFollowing: number
    overall: number
}

/** A/B 胜者 */
export type AbWinner = 'A' | 'B' | 'tie'

/** A/B 结果 */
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

/** 模板历史版本 */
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
    builtin: boolean
    versions: PromptVersion[]
    createdAt: string
    updatedAt: string
}

/** Temperature 说明文字（课程 6.6.2） */
export function temperatureHint(value: number): string {
    if (value <= 0.3) {
        return '确定性强，适合代码/分析'
    }
    if (value <= 0.7) {
        return '平衡创意和准确性'
    }
    if (value <= 1.2) {
        return '较有创意，答案多样'
    }
    return '高度随机，可能发散'
}

export const usePromptStore = defineStore('prompt', () => {
    /* ---------- 单次测试 ---------- */
    const testConfig = reactive({
        systemPrompt: '',
        userMessage: '',
        temperature: 0.7,
        maxTokens: 1024,
    })
    const running = ref(false)
    const output = ref('')
    const testStats = ref<TestStats | null>(null)
    const testError = ref('')

    /* ---------- A/B 对比 ---------- */
    const abConfig = reactive({
        systemPromptA: '',
        systemPromptB: '',
        question: '',
        temperature: 0,
        maxTokens: 1024,
    })
    const abRunning = ref(false)
    const abResult = ref<AbResult | null>(null)
    const abError = ref('')

    /* ---------- 模板管理 ---------- */
    const templates = ref<PromptTemplate[]>([])
    const templatesLoading = ref(false)
    const templatesError = ref('')
    const activeTemplateId = ref('')
    const editing = reactive<{
        id?: string
        name: string
        systemPrompt: string
        builtin: boolean
    }>({
        id: undefined,
        name: '',
        systemPrompt: '',
        builtin: false,
    })
    const saving = ref(false)

    let abortController: AbortController | null = null

    /* ---------- 派生状态 ---------- */

    const canRunTest = computed(
        () =>
            !running.value &&
            testConfig.systemPrompt.trim().length > 0 &&
            testConfig.userMessage.trim().length > 0,
    )

    const canRunAb = computed(
        () =>
            !abRunning.value &&
            abConfig.systemPromptA.trim().length > 0 &&
            abConfig.systemPromptB.trim().length > 0 &&
            abConfig.question.trim().length > 0,
    )

    const activeTemplate = computed(() =>
        templates.value.find((item) => item.id === activeTemplateId.value),
    )

    /* ---------- 单次测试 ---------- */

    /** 运行单次测试（SSE） */
    async function runTest(): Promise<boolean> {
        if (!canRunTest.value) {
            return false
        }

        running.value = true
        output.value = ''
        testStats.value = null
        testError.value = ''

        const controller = new AbortController()
        abortController = controller

        try {
            await fetchStream(
                '/api/v1/prompt/test/stream',
                {
                    systemPrompt: testConfig.systemPrompt.trim(),
                    userMessage: testConfig.userMessage.trim(),
                    temperature: testConfig.temperature,
                    maxTokens: testConfig.maxTokens,
                },
                {
                    onToken: (token) => {
                        output.value += token
                    },
                    onDone: (data) => {
                        testStats.value = {
                            latencyMs: data.latencyMs ?? 0,
                            inputTokens: data.inputTokens ?? 0,
                            outputTokens: data.outputTokens ?? 0,
                        }
                        running.value = false
                    },
                    onError: (data) => {
                        testError.value = data.errorMessage ?? '模型调用失败，请稍后重试'
                        running.value = false
                    },
                },
                controller.signal,
            )
            return true
        } catch (err) {
            if ((err as Error).name !== 'AbortError') {
                testError.value = '请求中断，请重试'
            }
            return false
        } finally {
            running.value = false
            if (abortController === controller) {
                abortController = null
            }
        }
    }

    /** 停止生成 */
    function stopTest(): void {
        abortController?.abort()
        abortController = null
        running.value = false
    }

    /** 清空输出（不动配置） */
    function clearOutput(): void {
        output.value = ''
        testStats.value = null
        testError.value = ''
    }

    /* ---------- A/B 对比 ---------- */

    /** 运行 A/B 对比（非流式，后端并发生成 + 分别评分） */
    async function runAb(): Promise<boolean> {
        if (!canRunAb.value) {
            return false
        }

        abRunning.value = true
        abError.value = ''
        abResult.value = null

        try {
            const res = await http.post<{ result: AbResult }>(
                '/prompt/ab/run',
                {
                    systemPromptA: abConfig.systemPromptA.trim(),
                    systemPromptB: abConfig.systemPromptB.trim(),
                    question: abConfig.question.trim(),
                    temperature: abConfig.temperature,
                    maxTokens: abConfig.maxTokens,
                },
                // 两侧生成 + 两次评分，最多 4 次模型调用，默认 30s 不够
                { timeout: 180_000 },
            )
            abResult.value = res.data.result
            return true
        } catch (err) {
            abError.value = extractErrorMessage(err)
            return false
        } finally {
            abRunning.value = false
        }
    }

    /* ---------- 模板管理 ---------- */

    /** 拉模板列表 */
    async function loadTemplates(): Promise<void> {
        templatesLoading.value = true
        try {
            const res = await http.get<{ templates: PromptTemplate[] }>('/prompt/templates')
            templates.value = res.data.templates
            if (!activeTemplateId.value && templates.value.length > 0) {
                const first = templates.value[0]
                if (first) {
                    selectTemplate(first.id)
                }
            }
            templatesError.value = ''
        } catch (err) {
            templatesError.value = extractErrorMessage(err)
        } finally {
            templatesLoading.value = false
        }
    }

    /** 选中某个模板，填进编辑区 */
    function selectTemplate(id: string): void {
        const found = templates.value.find((item) => item.id === id)
        if (!found) {
            return
        }
        activeTemplateId.value = found.id
        editing.id = found.id
        editing.name = found.name
        editing.systemPrompt = found.systemPrompt
        editing.builtin = found.builtin
        templatesError.value = ''
    }

    /** 新建空白模板 */
    function newTemplate(): void {
        activeTemplateId.value = ''
        editing.id = undefined
        editing.name = ''
        editing.systemPrompt = ''
        editing.builtin = false
        templatesError.value = ''
    }

    /** 保存模板：带 id 时由后端压入版本历史 */
    async function saveTemplate(): Promise<boolean> {
        if (!editing.name.trim() || !editing.systemPrompt.trim()) {
            templatesError.value = '模板名和 System Prompt 都不能为空'
            return false
        }

        saving.value = true
        templatesError.value = ''

        const payload: { name: string; systemPrompt: string; id?: string } = {
            name: editing.name.trim(),
            systemPrompt: editing.systemPrompt.trim(),
        }
        if (editing.id) {
            payload.id = editing.id
        }

        try {
            const res = await http.post<{ template: PromptTemplate }>('/prompt/templates', payload)
            await loadTemplates()
            selectTemplate(res.data.template.id)
            return true
        } catch (err) {
            templatesError.value = extractErrorMessage(err)
            return false
        } finally {
            saving.value = false
        }
    }

    /** 删除模板（内置模板后端会拒绝） */
    async function removeTemplate(id: string): Promise<boolean> {
        templatesError.value = ''
        try {
            await http.delete(`/prompt/templates/${id}`)
            if (activeTemplateId.value === id) {
                newTemplate()
            }
            await loadTemplates()
            return true
        } catch (err) {
            templatesError.value = extractErrorMessage(err)
            return false
        }
    }

    /** 恢复历史版本：只回填编辑区，再保存才产生新版本 */
    function restoreVersion(version: PromptVersion): void {
        editing.systemPrompt = version.systemPrompt
    }

    /** 把模板内容填进单次测试的 System Prompt */
    function applyTemplateToTest(id: string): void {
        const found = templates.value.find((item) => item.id === id)
        if (found) {
            testConfig.systemPrompt = found.systemPrompt
        }
    }

    return {
        testConfig,
        running,
        output,
        testStats,
        testError,
        abConfig,
        abRunning,
        abResult,
        abError,
        templates,
        templatesLoading,
        templatesError,
        activeTemplateId,
        activeTemplate,
        editing,
        saving,
        canRunTest,
        canRunAb,
        runTest,
        stopTest,
        clearOutput,
        runAb,
        loadTemplates,
        selectTemplate,
        newTemplate,
        saveTemplate,
        removeTemplate,
        restoreVersion,
        applyTemplateToTest,
    }
})