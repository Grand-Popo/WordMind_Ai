<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type {
    ApprovalMessage,
    ApprovalStep,
    MessageType,
    StepStatus,
} from '@/stores/erp'

/**
 * 审批面板：左侧审批流步骤，右侧对话气泡。
 *
 * 对应课程 5.7：
 * - 步骤四态：pending 灰 / running 蓝 + 动画 / approved 绿 / rejected 红
 * - 气泡左右布局：审批人靠左，申请人靠右（row-reverse）
 * - 三个点的打字动画
 */
const props = defineProps<{
    appId: string
    typeLabel: string
    title: string
    steps: ApprovalStep[]
    messages: ApprovalMessage[]
    finalStatus: '' | 'approved' | 'rejected'
    finalComment: string
    typingRole: string
}>()

const emit = defineEmits<{ restart: [] }>()

const chatRef = ref<HTMLElement | null>(null)

/** 正在打字的角色头像 */
const typingIcon = computed(
    () => props.steps.find((step) => step.status === 'running')?.icon ?? '审',
)

/** 步骤状态文案：流程已结束但这一步没轮到，显示「未进行」 */
function statusText(step: ApprovalStep): string {
    if (step.status === 'pending' && props.finalStatus) {
        return '未进行'
    }
    if (step.status === 'running') {
        return '审核中'
    }
    if (step.status === 'approved') {
        return '已通过'
    }
    if (step.status === 'rejected') {
        return '已驳回'
    }
    return '等待审批'
}

/** 消息类型文案 */
function typeText(type: MessageType): string {
    if (type === 'question') {
        return '提出追问'
    }
    if (type === 'answer') {
        return '申请人回答'
    }
    return '审批意见'
}

// 新消息或开始打字时滚动到底部
watch(
    () => [props.messages.length, props.typingRole] as const,
    async () => {
        await nextTick()
        const el = chatRef.value
        if (el) {
            el.scrollTop = el.scrollHeight
        }
    },
)
</script>

<template>
    <section class="approval">
        <header class="approval__head">
            <span class="approval__type">{{ typeLabel }}</span>
            <span class="approval__title">{{ title }}</span>
            <span class="approval__spacer" />
            <span class="approval__id">{{ appId }}</span>
            <el-button v-if="finalStatus" size="small" @click="emit('restart')">
                开始新申请
            </el-button>
        </header>

        <div class="approval__body">
            <!-- 审批流 -->
            <aside class="approval__rail">
                <div class="approval__rail-title">审批流程</div>
                <div v-for="(step, index) in steps" :key="step.id" class="step" :class="`step--${step.status}`">
                    <div class="step__track">
                        <span class="step__dot">{{ step.icon }}</span>
                        <span v-if="index < steps.length - 1" class="step__line" />
                    </div>
                    <div class="step__body">
                        <div class="step__name">{{ step.name }}</div>
                        <div class="step__status">{{ statusText(step) }}</div>
                    </div>
                </div>

                <el-tag v-if="finalStatus === 'approved'" type="success" effect="plain" class="approval__badge">
                    审批通过
                </el-tag>
                <el-tag v-else-if="finalStatus === 'rejected'" type="danger" effect="plain" class="approval__badge">
                    审批驳回
                </el-tag>
            </aside>

            <!-- 对话 -->
            <div ref="chatRef" class="approval__chat">
                <div v-for="message in messages" :key="message.id" class="msg"
                    :class="{ 'msg--applicant': message.from === 'applicant' }">
                    <span class="msg__avatar">{{ message.icon }}</span>
                    <div class="msg__content">
                        <div class="msg__meta">{{ message.fromName }}</div>
                        <div class="msg__bubble">{{ message.content }}</div>
                        <div class="msg__type">{{ typeText(message.type) }}</div>
                    </div>
                </div>

                <!-- 打字动画 -->
                <div v-if="typingRole && !finalStatus" class="msg">
                    <span class="msg__avatar">{{ typingIcon }}</span>
                    <div class="msg__content">
                        <div class="msg__meta">{{ typingRole }} 正在审核</div>
                        <div class="typing-dots">
                            <span />
                            <span />
                            <span />
                        </div>
                    </div>
                </div>

                <el-alert v-if="finalStatus" class="approval__final"
                    :type="finalStatus === 'approved' ? 'success' : 'error'"
                    :title="finalStatus === 'approved' ? '审批通过' : '审批驳回'" :description="finalComment" show-icon
                    :closable="false" />
            </div>
        </div>
    </section>
</template>

<style scoped>
.approval {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
}

/* ---------- 顶部 ---------- */
.approval__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    border-bottom: 1px solid var(--color-border);
}

.approval__type {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-primary);
}

.approval__title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.approval__spacer {
    flex: 1;
}

.approval__id {
    font-size: 12px;
    color: var(--color-text-muted);
}

/* ---------- 主体两栏 ---------- */
.approval__body {
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    /* 关键：不写行高时 grid 行按内容撑开，超出面板会被 overflow:hidden 裁掉 */
    grid-template-rows: minmax(0, 1fr);
    flex: 1;
    min-height: 0;
}

/* ---------- 审批流 ---------- */
.approval__rail {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-md);
    overflow-y: auto;
    min-height: 0;
    border-right: 1px solid var(--color-border-light);
}

.approval__rail-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-muted);
}

.step {
    display: flex;
    gap: var(--space-sm);
    min-height: 46px;
}

.step__track {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
}

.step__dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-muted);
    background-color: var(--color-surface-hover);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-full);
}

.step__line {
    flex: 1;
    width: 1px;
    background-color: var(--color-border);
}

.step__body {
    padding-top: 2px;
}

.step__name {
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text);
}

.step__status {
    font-size: 12px;
    color: var(--color-text-muted);
}

.step--running .step__dot {
    color: var(--color-primary);
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary);
    animation: dot-pulse 1.4s ease-in-out infinite;
}

.step--running .step__status {
    color: var(--color-primary);
}

.step--approved .step__dot {
    color: var(--color-text-inverse);
    background-color: var(--color-success);
    border-color: var(--color-success);
}

.step--approved .step__status {
    color: var(--color-success);
}

.step--rejected .step__dot {
    color: var(--color-text-inverse);
    background-color: var(--color-danger);
    border-color: var(--color-danger);
}

.step--rejected .step__status {
    color: var(--color-danger);
}

.step--skipped .step__status,
.step--pending .step__status {
    color: var(--color-text-muted);
}

.approval__badge {
    align-self: flex-start;
}

/* ---------- 对话 ---------- */
.approval__chat {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    overflow-y: auto;
    min-height: 0;
}

.msg {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-start;
    max-width: 92%;
    flex: none;
}

.msg--applicant {
    flex-direction: row-reverse;
    align-self: flex-end;
}

.msg__avatar {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-inverse);
    background-color: var(--color-primary);
    border-radius: var(--radius-full);
}

.msg--applicant .msg__avatar {
    background-color: var(--color-info);
}

.msg__content {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.msg--applicant .msg__content {
    align-items: flex-end;
}

.msg__meta {
    font-size: 12px;
    color: var(--color-text-muted);
}

.msg__bubble {
    padding: var(--space-sm) var(--space-md);
    font-size: 13px;
    line-height: 1.7;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.msg--applicant .msg__bubble {
    color: var(--color-text-inverse);
    background-color: var(--color-primary);
}

.msg__type {
    font-size: 11px;
    color: var(--color-text-muted);
}

/* ---------- 打字动画 ---------- */
.typing-dots {
    display: inline-flex;
    gap: 4px;
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.typing-dots span {
    width: 6px;
    height: 6px;
    background-color: var(--color-text-muted);
    border-radius: 50%;
    animation: typing 0.8s infinite;
}

.typing-dots span:nth-child(2) {
    animation-delay: 0.15s;
}

.typing-dots span:nth-child(3) {
    animation-delay: 0.3s;
}

@keyframes typing {

    0%,
    100% {
        opacity: 0.3;
        transform: scale(1);
    }

    50% {
        opacity: 1;
        transform: scale(1.2);
    }
}

@keyframes dot-pulse {

    0%,
    100% {
        opacity: 1;
    }

    50% {
        opacity: 0.45;
    }
}

.approval__final {
    flex: none;
    margin-top: auto;
}
</style>