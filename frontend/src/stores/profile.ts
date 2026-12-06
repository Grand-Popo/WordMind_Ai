import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import http, { extractErrorMessage } from '@/utils/http'
import { CURRENT_USER_ID } from '@/constants/user'

/**
 * 用户画像（前端）。
 *
 * 画像由后端异步提取，前端只负责读取与展示。
 * 触发时机：对话结束后延迟拉取（后端提取是后台任务，不是同步返回）。
 */

/** 统一从 constants 引入，同时保留这里的再导出方便外部引用 */
export { CURRENT_USER_ID }

/** 用户画像，与后端 UserProfile 字段对齐 */
export interface UserProfile {
    userId: string
    name: string
    occupation: string
    expertise: string[]
    preferences: string[]
    goals: string[]
    updatedAt: number
    revision: number
}

/** 后端返回结构 */
interface ProfileResponse {
    userId: string
    profile: UserProfile | null
    exists: boolean
    totalProfiles: number
}

export const useProfileStore = defineStore('profile', () => {
    const profile = ref<UserProfile | null>(null)
    const loading = ref(false)
    /** 后端是否已有画像 */
    const exists = ref(false)
    /** 当前会话 ID，手动提取时需要 */
    const currentSessionId = ref<string>('')
    /** 最近一次失败的原因，用于界面提示 */
    const lastError = ref<string>('')

    const hasProfile = computed(() => profile.value !== null)

    /** 是否为空画像（没有任何可用信息） */
    const isEmpty = computed(() => {
        const p = profile.value
        if (!p) {
            return true
        }
        return (
            !p.name &&
            !p.occupation &&
            p.expertise.length === 0 &&
            p.preferences.length === 0 &&
            p.goals.length === 0
        )
    })

    /** 画像更新时间的中文文案 */
    const updatedAtLabel = computed(() => {
        if (!profile.value) {
            return ''
        }
        return new Date(profile.value.updatedAt).toLocaleString('zh-CN')
    })

    /**
     * 拉取用户画像。
     *
     * @param userId 用户标识
     * @param silent 静默模式：不切换 loading 状态。轮询时用，
     *               否则刷新按钮会一直转圈。
     * @returns 是否已经拿到「有内容」的画像
     */
    async function fetchProfile(
        userId: string = CURRENT_USER_ID,
        silent = false,
    ): Promise<boolean> {
        if (!silent) {
            loading.value = true
        }
        try {
            const res = await http.get<ProfileResponse>(
                `/profile/${encodeURIComponent(userId)}`,
            )
            profile.value = res.data.profile
            exists.value = res.data.exists
            lastError.value = ''
            return !isEmpty.value
        } catch (error) {
            // 不再静默吞掉：失败原因记下来，由面板内联展示
            lastError.value = extractErrorMessage(error)
            return false
        } finally {
            if (!silent) {
                loading.value = false
            }
        }
    }

    /**
     * 手动触发一次画像提取。
     *
     * 后端是同步接口（内部调模型），所以这里会等它返回。
     * @returns true 表示成功；失败原因见 lastError
     */
    async function extractNow(userId: string = CURRENT_USER_ID): Promise<boolean> {
        // 没有会话就没法提取：后端要从会话历史里找用户发言
        if (!currentSessionId.value) {
            lastError.value = '当前会话还没有发送过消息，请先聊一句再提取'
            return false
        }

        loading.value = true
        try {
            const res = await http.post<{ userId: string; profile: UserProfile }>(
                `/profile/${encodeURIComponent(userId)}/extract`,
                { sessionId: currentSessionId.value },
            )
            profile.value = res.data.profile
            exists.value = true
            lastError.value = ''
            return true
        } catch (error) {
            lastError.value = extractErrorMessage(error)
            return false
        } finally {
            loading.value = false
        }
    }

    /**
     * 清空画像。
     *
     * @returns true 表示成功；失败原因见 lastError
     */
    async function clearProfile(userId: string = CURRENT_USER_ID): Promise<boolean> {
        loading.value = true
        try {
            await http.delete(`/profile/${encodeURIComponent(userId)}`)
            profile.value = null
            exists.value = false
            lastError.value = ''
            return true
        } catch (error) {
            lastError.value = extractErrorMessage(error)
            return false
        } finally {
            loading.value = false
        }
    }

    /** 记录当前会话，供手动提取使用 */
    function setCurrentSession(sessionId: string): void {
        currentSessionId.value = sessionId
    }

    return {
        profile,
        loading,
        exists,
        hasProfile,
        isEmpty,
        updatedAtLabel,
        lastError,
        fetchProfile,
        extractNow,
        clearProfile,
        setCurrentSession,
    }
})
