<script setup lang="ts">
import { CircleCheck, Loading } from '@element-plus/icons-vue'
import type { WorkflowNodeMeta, WorkflowNodeState } from '@/stores/workflow'

/**
 * 执行流程（竖排节点卡，课程 4.6.3 的形态）。
 *
 * 只做展示：状态和预览都来自 store，组件自己不改任何数据。
 * 连线点亮规则：前一个节点 done，则它与当前节点之间的线变绿。
 */
const props = defineProps<{
    nodes: WorkflowNodeMeta[]
    /** nodeId → 状态 */
    states: Record<string, WorkflowNodeState>
    /** nodeId → 输出预览 */
    outputs: Record<string, string>
}>()

/** 状态 → 中文标签 */
const STATUS_TEXT: Record<WorkflowNodeState, string> = {
    idle: '等待',
    running: '进行中',
    done: '完成',
    waiting: '待审核',
}

function stateOf(id: string): WorkflowNodeState {
    return props.states[id] ?? 'idle'
}

function previewOf(id: string): string {
    return props.outputs[id] ?? ''
}

/** 前一个节点是否已完成（决定两卡之间的连线是否点亮） */
function isLit(index: number): boolean {
    const prev = props.nodes[index - 1]
    return prev ? stateOf(prev.id) === 'done' : false
}
</script>

<template>
    <div class="wf-steps">
        <template v-for="(node, index) in props.nodes" :key="node.id">
            <div class="step" :class="`step--${stateOf(node.id)}`">
                <div class="step__head">
                    <span class="step__index">
                        <el-icon v-if="stateOf(node.id) === 'done'">
                            <CircleCheck />
                        </el-icon>
                        <el-icon v-else-if="stateOf(node.id) === 'running'" class="is-loading">
                            <Loading />
                        </el-icon>
                        <span v-else-if="stateOf(node.id) === 'waiting'">⏸</span>
                        <span v-else>{{ index + 1 }}</span>
                    </span>
                    <span class="step__label">{{ node.label }}</span>
                    <el-tag
                        v-if="node.kind === 'review'"
                        size="small"
                        type="warning"
                        effect="plain"
                    >
                        人工
                    </el-tag>
                    <span class="step__spacer" />
                    <span class="step__status">{{ STATUS_TEXT[stateOf(node.id)] }}</span>
                </div>

                <div v-if="previewOf(node.id)" class="step__preview" :title="previewOf(node.id)">
                    {{ previewOf(node.id) }}
                </div>
                <div v-else class="step__hint">{{ node.hint }}</div>
            </div>

            <div
                v-if="index < props.nodes.length - 1"
                class="step-line"
                :class="{ 'step-line--lit': isLit(index + 1) }"
            />
        </template>
    </div>
</template>

<style scoped>
.wf-steps {
    display: flex;
    flex-direction: column;
}

.step {
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface-hover);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition: border-color 0.2s ease, background-color 0.2s ease;
}

.step--running {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
}

.step--done {
    background-color: var(--color-surface);
    border-color: var(--color-border);
}

.step--waiting {
    background-color: var(--color-surface);
    border-color: var(--color-warning);
}

.step__head {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
}

.step__index {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 11px;
    color: var(--color-text-muted);
}

.step--done .step__index {
    color: var(--color-success);
}

.step--running .step__index {
    color: var(--color-primary);
}

.step--waiting .step__index {
    color: var(--color-warning);
}

.step__label {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text);
}

.step__spacer {
    flex: 1;
}

.step__status {
    font-size: 11px;
    color: var(--color-text-muted);
}

.step--running .step__status {
    color: var(--color-primary);
}

.step--done .step__status {
    color: var(--color-success);
}

.step--waiting .step__status {
    color: var(--color-warning);
}

.step__preview {
    margin-top: 2px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--color-text-sub);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
}

.step__hint {
    margin-top: 2px;
    font-size: 12px;
    color: var(--color-text-muted);
}

.step-line {
    width: 2px;
    height: 12px;
    margin-left: 19px;
    background-color: var(--color-border);
    transition: background-color 0.3s ease;
}

.step-line--lit {
    background-color: var(--color-success);
}
</style>
