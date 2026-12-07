<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, CircleCheck, Loading, WarningFilled } from '@element-plus/icons-vue'
import type { AgentStep } from '@/stores/agent'

/**
 * 一步工具执行的卡片（课程 3.7）。
 *
 * 三种状态用左边框颜色区分：执行中 / 完成 / 失败。
 * 与课程截图不同的是，这里展示的是「工具真正的入参与返回文本」，
 * 而不是 LangChain 的 ToolMessage 序列化对象。
 */
const props = defineProps<{ step: AgentStep }>()

/** 默认展开：用户最想看的就是每一步到底调了什么、拿到了什么 */
const expanded = ref(true)

/** 超过这个长度（或含换行）的字符串参数，按原文渲染，不做 JSON 转义 */
const LONG_TEXT_LIMIT = 120

/** 一条入参 */
interface ArgEntry {
    key: string
    value: unknown
    /** 长文本：用 pre-wrap 展示真实换行 */
    isLongText: boolean
}

/**
 * 拆解入参。
 *
 * JSON.stringify 会把换行转义成字面量 \n，
 * 像 write_report 的 content（上千字正文）直接塞进 JSON 里根本没法读。
 * 所以把「长文本」单独拎出来按原文渲染，其余短字段仍然走 JSON。
 */
const argEntries = computed<ArgEntry[]>(() => {
    const args = props.step.args

    // 兜底：入参被截断成字符串时，整体按长文本展示
    if (typeof args === 'string') {
        return [{ key: '参数', value: args, isLongText: true }]
    }
    if (typeof args !== 'object' || args === null) {
        return []
    }

    return Object.entries(args as Record<string, unknown>).map(([key, value]) => ({
        key,
        value,
        isLongText:
            typeof value === 'string' &&
            (value.length > LONG_TEXT_LIMIT || value.includes('\n')),
    }))
})

/** 长文本参数（如 write_report 的 content） */
const longTextEntries = computed(() => argEntries.value.filter((entry) => entry.isLongText))

/** 其余短参数：仍按 JSON 展示，便于看清结构 */
const shortArgsText = computed(() => {
    const rest: Record<string, unknown> = {}
    for (const entry of argEntries.value) {
        if (!entry.isLongText) {
            rest[entry.key] = entry.value
        }
    }
    try {
        return JSON.stringify(rest, null, 2)
    } catch {
        return ''
    }
})

/** 有短参数才渲染 JSON 块 */
const hasShortArgs = computed(
    () => Object.keys(JSON.parse(shortArgsText.value || '{}') as object).length > 0,
)

/** 完全没有入参时不展示「输入参数」区块 */
const hasArgs = computed(() => argEntries.value.length > 0)

/** 结果文本：执行中给一句占位说明 */
const resultText = computed(() => {
    if (props.step.status === 'running') {
        return '正在执行…'
    }
    return props.step.result || '（无返回内容）'
})

/** 耗时展示：执行中不显示，小于 1ms 显示 1ms */
const durationText = computed(() => {
    if (props.step.status === 'running') {
        return ''
    }
    return `${Math.max(1, props.step.durationMs)} ms`
})

const statusText = computed(() => {
    if (props.step.status === 'running') {
        return '执行中'
    }
    return props.step.status === 'done' ? '完成' : '失败'
})
</script>

<template>
    <div class="tool-card" :class="`tool-card--${props.step.status}`">
        <button type="button" class="tool-card__head" @click="expanded = !expanded">
            <span class="tool-card__index">#{{ props.step.step }}</span>

            <span class="tool-card__label">{{ props.step.label }}</span>
            <code class="tool-card__name">{{ props.step.toolName }}</code>

            <span class="tool-card__spacer" />

            <span v-if="durationText" class="tool-card__duration">{{ durationText }}</span>
            <span class="tool-card__status">
                <el-icon v-if="props.step.status === 'running'" class="is-loading">
                    <Loading />
                </el-icon>
                <el-icon v-else-if="props.step.status === 'done'" color="var(--color-success)">
                    <CircleCheck />
                </el-icon>
                <el-icon v-else color="var(--color-danger)">
                    <WarningFilled />
                </el-icon>
                {{ statusText }}
            </span>
            <el-icon class="tool-card__arrow" :class="{ 'is-open': expanded }">
                <ArrowRight />
            </el-icon>
        </button>

        <el-collapse-transition>
            <div v-show="expanded" class="tool-card__body">
                <div v-if="hasArgs" class="tool-card__field">
                    <div class="tool-card__field-title">输入参数</div>

                    <!-- 短参数：保留 JSON 结构 -->
                    <pre v-if="hasShortArgs" class="tool-card__pre">{{ shortArgsText }}</pre>

                    <!-- 长文本参数：按原文展示，换行不转义 -->
                    <div v-for="entry in longTextEntries" :key="entry.key" class="tool-card__long">
                        <span class="tool-card__long-key">{{ entry.key }}</span>
                        <pre class="tool-card__pre">{{ entry.value }}</pre>
                    </div>
                </div>

                <div class="tool-card__field">
                    <div class="tool-card__field-title">
                        {{ props.step.status === 'error' ? '错误信息' : '执行结果' }}
                    </div>
                    <pre class="tool-card__pre"
                        :class="{ 'tool-card__pre--error': props.step.status === 'error' }">{{ resultText }}</pre>
                </div>
            </div>
        </el-collapse-transition>
    </div>
</template>

<style scoped>
.tool-card {
    margin-bottom: var(--space-sm);
    overflow: hidden;
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-left: 3px solid var(--color-border);
    border-radius: var(--radius-md);
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.tool-card--running {
    border-left-color: var(--color-primary);
    box-shadow: 0 0 0 3px var(--color-primary-bg);
}

.tool-card--done {
    border-left-color: var(--color-success);
}

.tool-card--error {
    border-left-color: var(--color-danger);
}

.tool-card__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    width: 100%;
    padding: 10px var(--space-md);
    font: inherit;
    color: var(--color-text);
    text-align: left;
    cursor: pointer;
    background-color: transparent;
    border: none;
}

.tool-card__head:hover {
    background-color: var(--color-surface-hover);
}

.tool-card__index {
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    color: var(--color-text-muted);
}

.tool-card__label {
    font-size: 14px;
    font-weight: 600;
}

.tool-card__name {
    padding: 1px 6px;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 11px;
    color: var(--color-text-muted);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-sm);
}

.tool-card__spacer {
    flex: 1;
}

.tool-card__duration {
    font-size: 12px;
    color: var(--color-text-muted);
}

.tool-card__status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--color-text-sub);
}

.tool-card__arrow {
    color: var(--color-text-muted);
    transition: transform 0.2s ease;
}

.tool-card__arrow.is-open {
    transform: rotate(90deg);
}

.tool-card__body {
    padding: 0 var(--space-md) var(--space-md);
}

.tool-card__field+.tool-card__field {
    margin-top: var(--space-sm);
}

.tool-card__field-title {
    margin-bottom: var(--space-xs);
    font-size: 12px;
    color: var(--color-text-muted);
}

.tool-card__pre {
    margin: 0;
    max-height: 320px;
    padding: var(--space-sm) var(--space-md);
    overflow: auto;
    font-family: 'Cascadia Code', Consolas, 'Courier New', monospace;
    font-size: 12px;
    line-height: 1.6;
    color: var(--color-text-sub);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--color-surface-hover);
    border: 1px solid var(--color-border-light);
    border-radius: var(--radius-sm);
}

.tool-card__pre--error {
    color: var(--color-danger);
}

.tool-card__long {
    margin-top: var(--space-sm);
}

.tool-card__long-key {
    display: inline-block;
    margin-bottom: var(--space-xs);
    padding: 1px 6px;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 11px;
    color: var(--color-text-muted);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-sm);
}
</style>