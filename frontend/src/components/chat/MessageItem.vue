<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import { ChatDotRound, User, Lightning } from '@element-plus/icons-vue'
import { renderMarkdown } from '@/utils/markdown'
import type { ChatMessage } from '@/stores/chat'

const props = defineProps<{
    message: ChatMessage
}>()

/**
 * 消毒后的 HTML，可安全交给 v-html。
 *
 * 性能考虑：流式接收过程中不做 Markdown 渲染。
 * 因为每来一个 token 都会重算整段 Markdown + 消毒 + 代码高亮，
 * 长回复时会把主线程打满，表现为「卡住不动」。
 * 流结束后再一次性渲染完整 Markdown。
 */
const safeHtml = computed(() => {
    if (props.message.streaming) {
        return ''
    }
    return renderMarkdown(props.message.content)
})

/** 流式期间显示纯文本（保留换行），流结束后显示渲染后的 Markdown */
const isStreaming = computed(() => props.message.streaming === true)

const isUser = computed(() => props.message.role === 'user')
const avatarIcon = computed(() => (isUser.value ? User : ChatDotRound))

/** 兼容非安全上下文（http + 局域网 IP）的复制实现 */
async function copyText(text: string): Promise<boolean> {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text)
            return true
        } catch {
            // 继续走兜底实现
        }
    }

    try {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', 'true')
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(textarea)
        return ok
    } catch {
        return false
    }
}

/**
 * 内容区点击事件委托。
 *
 * 代码块里的复制按钮由 markdown 渲染生成（v-html），无法直接绑定事件，
 * 因此在容器上统一委托：命中 .code-block__copy 时复制对应代码块内容。
 */
async function handleContentClick(event: MouseEvent): Promise<void> {
    const target = event.target as HTMLElement | null
    const button = target?.closest('.code-block__copy') as HTMLButtonElement | null
    if (!button) {
        return
    }

    const block = button.closest('.code-block')
    const code = block?.querySelector('code')?.textContent ?? ''
    if (!code) {
        ElMessage.warning('没有可复制的内容')
        return
    }

    const ok = await copyText(code)
    if (!ok) {
        ElMessage.error('复制失败，请手动选择复制')
        return
    }

    const original = button.textContent
    button.textContent = '已复制'
    ElMessage.success('复制成功')
    window.setTimeout(() => {
        button.textContent = original
    }, 1500)
}
</script>

<template>
    <div class="message-item" :class="{ 'message-item--user': isUser }">
        <el-avatar :size="34" :icon="avatarIcon" class="message-item__avatar" />

        <div class="message-item__body">
            <div class="message-item__meta">
                <span class="message-item__name">{{ isUser ? '我' : 'AI 助手' }}</span>

                <el-tag v-if="message.fromCache" size="small" type="warning">
                    <el-icon>
                        <Lightning />
                    </el-icon>
                    缓存命中
                </el-tag>

                <el-tag v-if="isStreaming" size="small" type="info">生成中…</el-tag>

                <span v-if="message.outputTokens" class="message-item__tokens">
                    {{ message.inputTokens ?? 0 }} in / {{ message.outputTokens }} out
                </span>
            </div>

            <!-- eslint-disable vue/no-v-html -->
            <!-- 已通过 DOMPurify.sanitize() 消毒，见 utils/markdown.ts -->
            <div v-if="message.content" class="message-item__content" @click="handleContentClick">
                <!-- 流式期间用纯文本，避免每 token 重算 Markdown/消毒/高亮 -->
                <div v-if="isStreaming" class="markdown-body markdown-body--raw">{{ message.content }}</div>
                <!-- 流结束后一次性渲染完整 Markdown -->
                <div v-else class="markdown-body" v-html="safeHtml" />
            </div>
            <el-text v-else type="info">思考中…</el-text>
        </div>
    </div>
</template>

<style scoped>
.message-item {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-start;
}

.message-item--user {
    flex-direction: row-reverse;
}

.message-item--user .message-item__body {
    align-items: flex-end;
}

.message-item__avatar {
    flex-shrink: 0;
}

.message-item__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    max-width: 78%;
    min-width: 0;
}

.message-item__meta {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    font-size: 12px;
    color: var(--color-text-muted);
}

.message-item__name {
    font-weight: 500;
    color: var(--color-text-sub);
}

.message-item__tokens {
    font-size: 11px;
    color: var(--color-text-muted);
}

.message-item__content {
    padding: var(--space-sm) var(--space-md);
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    word-break: break-word;
}

.message-item--user .message-item__content {
    background-color: var(--color-primary-bg);
    border-color: var(--color-primary-border);
}

/* 流式期间的纯文本：保留换行与空格，不做 Markdown 渲染 */
.markdown-body--raw {
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
