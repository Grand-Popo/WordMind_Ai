<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft, ArrowRight, Delete, Refresh, User } from '@element-plus/icons-vue'
import { useProfileStore } from '@/stores/profile'

const profileStore = useProfileStore()

const profile = computed(() => profileStore.profile)

/**
 * 面板是否折叠。
 *
 * 课程 1.12 要求画像面板「可折叠」，之前没有折叠入口。
 * 窄屏（≤1100px）默认折叠，避免挤占对话区。
 */
const collapsed = ref(false)

/** 窄屏断点，必须与 ChatView.vue 里的媒体查询保持一致 */
const NARROW_MEDIA = '(max-width: 1100px)'

let narrowQuery: MediaQueryList | null = null

function handleNarrowChange(event: MediaQueryListEvent): void {
    collapsed.value = event.matches
}

onMounted(() => {
    narrowQuery = window.matchMedia(NARROW_MEDIA)
    collapsed.value = narrowQuery.matches
    narrowQuery.addEventListener('change', handleNarrowChange)
})

onBeforeUnmount(() => {
    narrowQuery?.removeEventListener('change', handleNarrowChange)
})

/** 切换折叠状态 */
function toggleCollapsed(): void {
    collapsed.value = !collapsed.value
}

/**
 * 空态文案：区分两种「空」
 * - 完全没有画像记录 → 引导用户去聊天
 * - 有记录但字段全空 → 说明是提取质量问题，可重新提取
 */
const emptyText = computed(() => {
    if (profileStore.hasProfile) {
        return '画像记录存在但暂无有效信息，可点上方刷新按钮重新提取'
    }
    return '还没有画像，先聊几句试试'
})

/** 手动触发提取 */
async function handleExtract(): Promise<void> {
    const ok = await profileStore.extractNow()
    if (ok) {
        ElMessage.success('画像已更新')
    } else {
        ElMessage.error(profileStore.lastError || '提取失败，请稍后重试')
    }
}

/** 清空画像 */
async function handleClear(): Promise<void> {
    try {
        await ElMessageBox.confirm('确定清空当前用户画像？', '清空确认', {
            confirmButtonText: '清空',
            cancelButtonText: '取消',
            type: 'warning',
        })
    } catch {
        return
    }

    const ok = await profileStore.clearProfile()
    if (ok) {
        ElMessage.success('画像已清空')
    } else {
        ElMessage.error(profileStore.lastError || '清空失败，请稍后重试')
    }
}
</script>

<template>
    <aside class="profile-panel" :class="{ 'profile-panel--collapsed': collapsed }">
        <!-- 标题栏 -->
        <div class="profile-panel__header">
            <el-icon class="profile-panel__icon">
                <User />
            </el-icon>

            <span v-if="!collapsed" class="profile-panel__title">用户画像</span>

            <template v-if="!collapsed">
                <el-button class="profile-panel__action" circle size="small" :icon="Refresh"
                    :loading="profileStore.loading" title="重新提取画像" @click="handleExtract" />
                <el-button v-if="profileStore.hasProfile" class="profile-panel__action" circle size="small"
                    :icon="Delete" title="清空画像" @click="handleClear" />
            </template>

            <!-- 折叠 / 展开按钮：面板在右侧，收起时箭头朝左表示向左展开 -->
            <el-button class="profile-panel__toggle" circle size="small" :icon="collapsed ? ArrowLeft : ArrowRight"
                :title="collapsed ? '展开画像' : '折叠画像'" @click="toggleCollapsed" />
        </div>

        <div v-show="!collapsed" class="profile-panel__body">
            <!-- 空态：既覆盖「没有记录」，也覆盖「有记录但字段全空」 -->
            <el-empty v-if="profileStore.isEmpty" :description="emptyText" :image-size="60" />

            <template v-else>
                <!-- 称呼 -->
                <div v-if="profile?.name" class="profile-panel__section">
                    <div class="profile-panel__label">称呼</div>
                    <div class="profile-panel__text">{{ profile.name }}</div>
                </div>

                <!-- 职业岗位 -->
                <div v-if="profile?.occupation" class="profile-panel__section">
                    <div class="profile-panel__label">职业岗位</div>
                    <div class="profile-panel__text">{{ profile.occupation }}</div>
                </div>

                <!-- 熟悉的技术与领域 -->
                <div v-if="profile && profile.expertise.length > 0" class="profile-panel__section">
                    <div class="profile-panel__label">熟悉的技术与领域</div>
                    <div class="profile-panel__tags">
                        <el-tag v-for="item in profile.expertise" :key="item" size="small" effect="plain" type="info">
                            {{ item }}
                        </el-tag>
                    </div>
                </div>

                <!-- 回答偏好 -->
                <div v-if="profile && profile.preferences.length > 0" class="profile-panel__section">
                    <div class="profile-panel__label">回答偏好</div>
                    <ul class="profile-panel__list">
                        <li v-for="item in profile.preferences" :key="item">{{ item }}</li>
                    </ul>
                </div>

                <!-- 当前关注 -->
                <div v-if="profile && profile.goals.length > 0" class="profile-panel__section">
                    <div class="profile-panel__label">当前关注</div>
                    <ul class="profile-panel__list">
                        <li v-for="item in profile.goals" :key="item">{{ item }}</li>
                    </ul>
                </div>
            </template>

            <!-- 错误提示：接口失败原因内联展示，不弹窗打扰 -->
            <div v-if="profileStore.lastError" class="profile-panel__error">
                {{ profileStore.lastError }}
            </div>

            <!-- 元信息 -->
            <div v-if="profileStore.hasProfile" class="profile-panel__meta">
                第 {{ profile?.revision ?? 0 }} 次更新 · {{ profileStore.updatedAtLabel }}
            </div>

            <!-- 原型模式说明 -->
            <div class="profile-panel__notice">
                原型模式，画像存服务端内存，服务重启后丢失
            </div>
        </div>
    </aside>
</template>

<style scoped>
.profile-panel {
    width: 240px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background-color: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    transition: width 0.2s ease;
}

/* 折叠态：收成一条竖向窄条，只保留图标和展开按钮 */
.profile-panel--collapsed {
    width: 44px;
}

.profile-panel--collapsed .profile-panel__header {
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: var(--space-sm);
    padding: var(--space-sm) 0;
    border-bottom: none;
}

.profile-panel__header {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    padding: var(--space-md);
    border-bottom: 1px solid var(--color-border);
}

.profile-panel__icon {
    color: var(--color-primary);
    flex-shrink: 0;
}

.profile-panel__title {
    flex: 1;
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text);
}

.profile-panel__action {
    flex-shrink: 0;
}

.profile-panel__toggle {
    flex-shrink: 0;
}

.profile-panel__body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
}

.profile-panel__section {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
}

.profile-panel__label {
    font-size: 11px;
    color: var(--color-text-muted);
}

.profile-panel__text {
    font-size: 13px;
    color: var(--color-text);
    line-height: 1.6;
}

.profile-panel__tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
}

.profile-panel__list {
    margin: 0;
    padding-left: 16px;
    font-size: 12px;
    color: var(--color-text-sub);
    line-height: 1.7;
}

.profile-panel__error {
    font-size: 11px;
    line-height: 1.6;
    color: var(--color-danger);
    padding: var(--space-sm);
    background-color: var(--color-surface-hover);
    border: 1px solid var(--color-danger);
    border-radius: var(--radius-sm);
}

.profile-panel__meta {
    font-size: 11px;
    color: var(--color-text-muted);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--color-border-light);
}

.profile-panel__notice {
    font-size: 11px;
    color: var(--color-text-muted);
    line-height: 1.6;
    padding: var(--space-sm);
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-sm);
}
</style>
