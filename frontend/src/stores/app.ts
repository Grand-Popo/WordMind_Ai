import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

export type ThemeMode = 'light' | 'dark'

const THEME_STORAGE_KEY = 'workmind:theme'
const SIDEBAR_STORAGE_KEY = 'workmind:sidebar-collapsed'

/** 从 localStorage 读取主题，非法值一律回落 light */
function readStoredTheme(): ThemeMode {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return stored === 'dark' ? 'dark' : 'light'
}

/** 把主题写到 <html> 的 class 上，Element Plus 深色样式依赖 html.dark */
function applyThemeToDom(theme: ThemeMode): void {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.setAttribute('data-theme', theme)
}

export const useAppStore = defineStore('app', () => {
    const theme = ref<ThemeMode>(readStoredTheme())
    /** 侧边栏是否折叠为图标模式 */
    const sidebarCollapsed = ref(localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1')

    const isDark = computed(() => theme.value === 'dark')
    const themeLabel = computed(() => (isDark.value ? '深色' : '浅色'))

    function setTheme(next: ThemeMode): void {
        theme.value = next
        localStorage.setItem(THEME_STORAGE_KEY, next)
        applyThemeToDom(next)
    }

    function toggleTheme(): void {
        setTheme(isDark.value ? 'light' : 'dark')
    }

    /** 设置侧边栏折叠状态并持久化 */
    function setSidebarCollapsed(collapsed: boolean): void {
        sidebarCollapsed.value = collapsed
        localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0')
    }

    /** 折叠 / 展开侧边栏 */
    function toggleSidebar(): void {
        setSidebarCollapsed(!sidebarCollapsed.value)
    }

    /** 应用挂载前调用，避免首屏闪白 */
    function initTheme(): void {
        applyThemeToDom(theme.value)
    }

    return {
        theme,
        isDark,
        themeLabel,
        sidebarCollapsed,
        setTheme,
        toggleTheme,
        setSidebarCollapsed,
        toggleSidebar,
        initTheme,
    }
})
