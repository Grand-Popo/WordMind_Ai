<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  Moon,
  Sunny,
  ChatDotRound,
  Document,
  Cpu,
  Promotion,
  Wallet,
  MagicStick,
  DataLine,
  Expand,
  Fold,
} from '@element-plus/icons-vue'
import { useAppStore } from '@/stores/app'

const appStore = useAppStore()
const route = useRoute()

const themeIcon = computed(() => (appStore.isDark ? Sunny : Moon))

/** 七大模块导航（技术文档第 1 节） */
const menus = [
  { path: '/chat', label: '智能对话助手', icon: ChatDotRound },
  { path: '/knowledge', label: '知识库问答', icon: Document },
  { path: '/agent', label: '任务执行 Agent', icon: Cpu },
  { path: '/workflow', label: '内容生成工作流', icon: Promotion },
  { path: '/erp', label: '报销与请假', icon: Wallet },
  { path: '/prompt', label: 'Prompt 调试', icon: MagicStick },
  { path: '/monitor', label: '用量与成本', icon: DataLine },
]

const activeMenu = computed(() => route.path)

function handleToggleTheme(): void {
  appStore.toggleTheme()
  ElMessage.success(`已切换为${appStore.themeLabel}主题`)
}

function handleToggleSidebar(): void {
  appStore.toggleSidebar()
}
</script>

<template>
  <el-container class="app-container">
    <el-header class="app-header">
      <div class="app-header__brand">
        <span class="app-header__logo">W</span>
        <span class="app-header__title">WorkMind AI</span>
        <el-tag size="small" type="info" effect="plain">原型模式</el-tag>
      </div>

      <div class="app-header__actions">
        <el-button circle :icon="themeIcon" :title="`切换为${appStore.isDark ? '浅色' : '深色'}主题`"
          @click="handleToggleTheme" />
      </div>
    </el-header>

    <el-container class="app-body">
      <!-- 侧边栏：鼠标移到右边界出现折叠按钮，折叠后只显示图标 -->
      <el-aside :width="appStore.sidebarCollapsed ? '64px' : '220px'" class="app-aside"
        :class="{ 'app-aside--collapsed': appStore.sidebarCollapsed }">
        <el-menu :default-active="activeMenu" :collapse="appStore.sidebarCollapsed" :collapse-transition="false"
          router class="app-menu">
          <el-menu-item v-for="menu in menus" :key="menu.path" :index="menu.path">
            <el-icon>
              <component :is="menu.icon" />
            </el-icon>
            <template #title>{{ menu.label }}</template>
          </el-menu-item>
        </el-menu>

        <el-button class="app-aside__toggle" circle size="small" :icon="appStore.sidebarCollapsed ? Expand : Fold"
          :title="appStore.sidebarCollapsed ? '展开菜单' : '收起菜单'" @click="handleToggleSidebar" />
      </el-aside>

      <el-main class="app-main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.app-container {
  height: 100%;
}

.app-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--space-lg);
  background-color: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.app-header__brand {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.app-header__logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  font-weight: 500;
  color: var(--color-text-inverse);
  background-color: var(--color-primary);
  border-radius: var(--radius-md);
}

.app-header__title {
  font-size: 15px;
  font-weight: 500;
}

.app-header__actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.app-body {
  flex: 1;
  min-height: 0;
}

.app-aside {
  position: relative;
  background-color: var(--color-surface);
  border-right: 1px solid var(--color-border);
  overflow-x: hidden;
  overflow-y: auto;
  transition: width 0.2s ease;
}

.app-menu {
  border-right: none;
}

/* 选中项需要明显的背景色 */
.app-menu :deep(.el-menu-item.is-active) {
  color: var(--color-primary);
  font-weight: 500;
  background-color: var(--color-primary-bg);
}

.app-menu :deep(.el-menu-item.is-active::before) {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background-color: var(--color-primary);
}

/* 折叠按钮贴在侧边栏右边界，鼠标移入才显示 */
.app-aside__toggle {
  position: absolute;
  top: 50%;
  right: -12px;
  z-index: 10;
  transform: translateY(-50%);
  opacity: 0;
  transition: opacity 0.15s ease;
}

.app-aside:hover .app-aside__toggle {
  opacity: 1;
}

/* 折叠状态下按钮常驻，否则无法展开 */
.app-aside--collapsed .app-aside__toggle {
  opacity: 1;
}

.app-main {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background-color: var(--color-bg);
}
</style>
