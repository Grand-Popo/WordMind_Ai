<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Promotion, VideoPause } from '@element-plus/icons-vue'
import { CURRENT_USER_ID } from '@/constants/user'
import { useChatStore } from '@/stores/chat'
import { useProfileStore } from '@/stores/profile'
import MessageItem from '@/components/chat/MessageItem.vue'
import SessionList from '@/components/chat/SessionList.vue'
import ProfilePanel from '@/components/chat/ProfilePanel.vue'

const chatStore = useChatStore()
const profileStore = useProfileStore()

const inputText = ref('')
const scrollRef = ref<HTMLElement | null>(null)

/** 滚动到底部 */
async function scrollToBottom(): Promise<void> {
    await nextTick()
    const el = scrollRef.value
    if (el) {
        el.scrollTop = el.scrollHeight
    }
}

// 流式期间内容持续增长，自动跟随到底部。
// watch 的是「最后一条消息的内容长度」，避免深度监听整个数组带来的性能开销。
watch(
    () => {
        const list = chatStore.messages
        const last = list[list.length - 1]
        return last ? last.content.length : 0
    },
    () => {
        void scrollToBottom()
    },
)

// 记录当前会话，供画像手动提取使用
watch(
    () => chatStore.currentId,
    (sessionId) => {
        if (sessionId) {
            profileStore.setCurrentSession(sessionId)
        }
    },
    { immediate: true },
)

/**
 * 对话结束后拉取画像。
 *
 * 后端画像提取是**后台异步任务**：本轮响应发出后才会开始调模型，
 * 首次提取还要攒够 3 条用户发言或等空闲兜底，耗时不确定。
 * 所以改成轮询：拿到「有内容」的画像就停，最多 6 次（约 9 秒）。
 */
const PROFILE_POLL_INTERVAL = 1500
const PROFILE_POLL_MAX_TIMES = 6

let profilePollTimer = 0

function stopProfilePolling(): void {
    if (profilePollTimer) {
        window.clearTimeout(profilePollTimer)
        profilePollTimer = 0
    }
}

async function pollProfile(times: number): Promise<void> {
    if (times <= 0) {
        return
    }
    // silent = true：不切换 loading，刷新按钮不会一直转圈
    const hasContent = await profileStore.fetchProfile(CURRENT_USER_ID, true)
    if (hasContent) {
        return
    }
    profilePollTimer = window.setTimeout(() => {
        void pollProfile(times - 1)
    }, PROFILE_POLL_INTERVAL)
}

watch(
    () => chatStore.loading,
    (loading, previous) => {
        // 开始新一轮对话：停掉上一轮的轮询
        if (loading === true) {
            stopProfilePolling()
            return
        }
        if (previous === true && loading === false) {
            void pollProfile(PROFILE_POLL_MAX_TIMES)
        }
    },
)

onBeforeUnmount(() => {
    stopProfilePolling()
})


// 进入页面先拉一次（非静默，刷新按钮会短暂转圈）
void profileStore.fetchProfile()

async function handleSend(): Promise<void> {
    const text = inputText.value
    if (!text.trim()) {
        return
    }
    inputText.value = ''
    await scrollToBottom()
    // 不 await 整个流：sendMessage 内部会等流结束才 resolve，
    // 这里先触发请求，滚动交给上面的 watch 处理。
    void chatStore.sendMessage(text)
}

function handleStop(): void {
    chatStore.stopStream()
    ElMessage.info('已停止生成')
}
</script>

<template>
    <div class="chat-view">
        <!-- 会话列表（角色选择 + 新建会话 + 会话管理） -->
        <aside class="chat-view__sessions">
            <SessionList />
        </aside>

        <!-- 对话主区 -->
        <div class="chat-view__main">
            <div ref="scrollRef" class="chat-view__body">
                <el-empty v-if="chatStore.messages.length === 0" description="开始一段新的对话" />

                <MessageItem v-for="message in chatStore.messages" :key="message.id" :message="message" />
            </div>

            <div class="chat-view__input">
                <div class="chat-input">
                    <el-input v-model="inputText" type="textarea" :rows="3" resize="none"
                        placeholder="输入消息，Enter 发送，Shift+Enter 换行" @keydown.enter.exact.prevent="handleSend" />

                    <!-- 发送按钮固定在输入框右下角，生成中变为暂停 -->
                    <el-button class="chat-input__send" circle :type="chatStore.loading ? 'danger' : 'primary'"
                        :icon="chatStore.loading ? VideoPause : Promotion" :title="chatStore.loading ? '暂停生成' : '发送'"
                        @click="chatStore.loading ? handleStop() : void handleSend()" />
                </div>
            </div>
        </div>

        <!-- 用户画像面板 -->
        <ProfilePanel class="chat-view__profile" />
    </div>
</template>

<style scoped>
.chat-view {
    display: flex;
    height: 100%;
    gap: var(--space-md);
    padding: var(--space-md);
    box-sizing: border-box;
}

.chat-view__sessions {
    width: 240px;
    flex-shrink: 0;
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
}

.chat-view__main {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
    min-height: 0;
}

/*
 * 窄屏：画像面板改为右上角浮层，不占用布局宽度。
 * 默认折叠成小条（ProfilePanel 内部用 matchMedia 自动折叠），
 * 展开时浮在对话区上方，可用面板上的箭头收起。
 */
@media (max-width: 1100px) {
    .chat-view {
        position: relative;
    }

    .chat-view__profile {
        position: absolute;
        top: var(--space-md);
        right: var(--space-md);
        max-height: 70%;
        z-index: 20;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
    }
}


.chat-view__body {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-height: 0;
}

.chat-view__input {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
}

/* 输入框容器：发送按钮绝对定位在右下角 */
.chat-input {
    position: relative;
}

.chat-input__send {
    position: absolute;
    right: 10px;
    bottom: 10px;
}

/* 给右下角按钮让出空间，避免文字被遮挡 */
.chat-input :deep(.el-textarea__inner) {
    padding-right: 48px;
    padding-bottom: 46px;
}
</style>
