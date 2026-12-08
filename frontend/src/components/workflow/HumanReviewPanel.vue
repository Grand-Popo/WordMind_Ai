<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChatLineSquare, VideoPause } from '@element-plus/icons-vue'
import type { WorkflowIntermediate } from '@/stores/workflow'

/**
 * 人工审核面板（课程 4.6.5）。
 *
 * 三件事：
 * 1. 展示前几步的中间产物（提炼的亮点、识别的风险……）
 * 2. 提供一个输入框填写修改意见
 * 3. 确认后把意见交回父组件，由 store 发起恢复请求
 */
const props = defineProps<{
    /** 中间产物 */
    intermediates: WorkflowIntermediate[]
    /** 正在恢复（按钮 loading + 禁止重复提交） */
    submitting: boolean
}>()

const emit = defineEmits<{
    (event: 'approve', feedback: string): void
    (event: 'cancel'): void
}>()

/** 修改意见 */
const feedback = ref('')

const hasFeedback = computed(() => feedback.value.trim().length > 0)

function handleApprove(): void {
    if (props.submitting) {
        return
    }
    emit('approve', feedback.value.trim())
}
</script>

<template>
    <div class="review-panel">
        <div class="review-panel__head">
            <el-icon color="var(--color-warning)">
                <VideoPause />
            </el-icon>
            <span class="review-panel__title">等待人工审核</span>
            <span class="review-panel__hint">
                AI 已完成前 {{ props.intermediates.length }} 步，确认后它会继续生成最终内容
            </span>
        </div>

        <div class="review-panel__items">
            <div
                v-for="item in props.intermediates"
                :key="item.nodeId"
                class="review-item"
            >
                <div class="review-item__label">
                    <el-icon>
                        <ChatLineSquare />
                    </el-icon>
                    {{ item.label }}
                </div>
                <div class="review-item__value">{{ item.value }}</div>
            </div>
        </div>

        <el-input
            v-model="feedback"
            type="textarea"
            :rows="3"
            resize="none"
            maxlength="500"
            show-word-limit
            :disabled="props.submitting"
            placeholder="有哪里需要调整？例如：亮点里补一条性能优化，风险部分别写测试人手不足"
        />

        <div class="review-panel__actions">
            <span class="review-panel__tip">不填意见直接确认也可以</span>
            <div class="review-panel__buttons">
                <el-button :disabled="props.submitting" @click="emit('cancel')">取消</el-button>
                <el-button
                    type="primary"
                    :loading="props.submitting"
                    @click="handleApprove"
                >
                    {{ hasFeedback ? '采纳意见并继续' : '确认并继续' }}
                </el-button>
            </div>
        </div>
    </div>
</template>

<style scoped>
.review-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md);
    background-color: var(--color-surface);
    border: 1px solid var(--color-warning);
    border-radius: var(--radius-lg);
}

.review-panel__head {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
}

.review-panel__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.review-panel__hint {
    font-size: 12px;
    color: var(--color-text-muted);
}

.review-panel__items {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
}

.review-item {
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.review-item__label {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    margin-bottom: 2px;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-sub);
}

.review-item__value {
    font-size: 13px;
    line-height: 1.7;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
}

.review-panel__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
}

.review-panel__tip {
    font-size: 12px;
    color: var(--color-text-muted);
}

.review-panel__buttons {
    display: flex;
    gap: var(--space-sm);
}
</style>