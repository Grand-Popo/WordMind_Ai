<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { ElInput } from 'element-plus'

/**
 * Agent 页左栏：任务输入 + 示例任务 + 可用工具。
 * 对应课程截图里的左侧面板，保持同样的信息结构。
 */

/** 任务文本（v-model） */
const text = defineModel<string>({ required: true })

const props = defineProps<{
    /** 是否有任务在执行 */
    running: boolean
}>()

const emit = defineEmits<{
    (event: 'submit'): void
    (event: 'stop'): void
    (event: 'clear'): void
}>()

const textareaRef = ref<InstanceType<typeof ElInput>>()

/** 示例任务：点击只填入输入框，不直接执行，避免误触花钱 */
const examples = [
    {
        title: '技术调研',
        desc: '对比 Vue3 和 React 2024 年的最新状态，分别查询它们的最新版本和主要更新。',
    },
    {
        title: '费用计算',
        desc: '我出差 3 天，酒店每晚 580 元，机票往返 1200 元，餐费每天 150 元，帮我算总报销金额，并查一下公司差旅报销标准。',
    },
    {
        title: '工期计算',
        desc: '项目从 2024 年 3 月 1 日开始，需要 45 个工作日完成，帮我算预计完成日期。',
    },
    {
        title: '知识查询',
        desc: '从知识库查询公司的年假政策，算一下我今年还剩多少年假（假设已休 6 天，共 10 天）。',
    },
]

/** 可用工具（与 server/src/services/agent/tools.ts 的 TOOL_LABELS 保持一致） */
const tools = ['联网搜索', '检索知识库', '数学计算', '日期查询', '生成报告', '发送通知']

const trimmed = computed(() => text.value.trim())

/** 是否可提交：非空且没有任务在跑 */
const canSubmit = computed(() => !props.running && trimmed.value.length > 0)

function fillExample(desc: string): void {
    text.value = desc
    textareaRef.value?.focus()
}

function handleSubmit(): void {
    if (props.running) {
        return
    }
    if (trimmed.value.length === 0) {
        ElMessage.warning('请先描述你的任务')
        return
    }
    emit('submit')
}

/**
 * Ctrl / ⌘ + Enter 提交。
 *
 * Element Plus 把 keydown 的形参声明成 Event | KeyboardEvent，
 * 这里先窄化再取 key，避免函数参数逆变（参数只能更宽）导致的类型不兼容。
 * @param event 键盘事件
 */
function handleKeydown(event: Event | KeyboardEvent): void {
    if (!(event instanceof KeyboardEvent)) {
        return
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        handleSubmit()
    }
}

function handleClear(): void {
    text.value = ''
    emit('clear')
    textareaRef.value?.focus()
}
</script>

<template>
    <div class="task-sidebar">
        <div class="task-sidebar__head">
            <span class="task-sidebar__title">任务 Agent</span>
            <el-button link size="small" :disabled="props.running" @click="handleClear">
                清空
            </el-button>
        </div>

        <el-input ref="textareaRef" v-model="text" type="textarea" :rows="6" resize="none" maxlength="2000"
            show-word-limit placeholder="描述你的任务，Agent 会自动拆解步骤…" @keydown="handleKeydown" />

        <div class="task-sidebar__actions">
            <span class="task-sidebar__hint">Ctrl + Enter 执行</span>
            <el-button v-if="props.running" type="danger" plain @click="emit('stop')">
                停止
            </el-button>
            <el-button v-else type="primary" :disabled="!canSubmit" @click="handleSubmit">
                执行任务
            </el-button>
        </div>

        <div class="task-sidebar__section">
            <div class="task-sidebar__section-title">示例任务</div>
            <button v-for="item in examples" :key="item.title" type="button" class="example" :disabled="props.running"
                @click="fillExample(item.desc)">
                <span class="example__title">{{ item.title }}</span>
                <span class="example__desc">{{ item.desc }}</span>
            </button>
        </div>

        <div class="task-sidebar__section">
            <div class="task-sidebar__section-title">可用工具（{{ tools.length }}）</div>
            <div class="tool-tags">
                <span v-for="item in tools" :key="item" class="tool-tag">{{ item }}</span>
            </div>
        </div>
    </div>
</template>

<style scoped>
.task-sidebar {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-md);
    overflow-y: auto;
    background-color: var(--color-surface);
    border-right: 1px solid var(--color-border);
}

.task-sidebar__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.task-sidebar__title {
    font-size: 15px;
    font-weight: 600;
    color: var(--color-text);
}

.task-sidebar__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
}

.task-sidebar__hint {
    font-size: 12px;
    color: var(--color-text-muted);
}

.task-sidebar__section {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--color-border-light);
}

.task-sidebar__section-title {
    font-size: 12px;
    color: var(--color-text-muted);
}

.example {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-sm) var(--space-md);
    font: inherit;
    text-align: left;
    cursor: pointer;
    background-color: var(--color-surface-hover);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition: border-color 0.15s ease, background-color 0.15s ease;
}

.example:hover:not(:disabled) {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary-border);
}

.example:disabled {
    cursor: not-allowed;
    opacity: 0.6;
}

.example__title {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text);
}

.example__desc {
    font-size: 12px;
    line-height: 1.5;
    color: var(--color-text-muted);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.tool-tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
}

.tool-tag {
    padding: 2px 8px;
    font-size: 12px;
    color: var(--color-text-sub);
    background-color: var(--color-surface-hover);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-full);
}
</style>