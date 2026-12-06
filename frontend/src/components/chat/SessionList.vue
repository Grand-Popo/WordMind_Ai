<script setup lang="ts">
import { ChatLineSquare, MoreFilled, Plus } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useChatStore } from '@/stores/chat'
import { listRolePresets, type RoleOption } from '@/stores/roles'

const chatStore = useChatStore()

const roles: RoleOption[] = listRolePresets()

function handleCreate(): void {
    chatStore.createSession()
}

function handleRoleChange(value: string): void {
    chatStore.setRole(value)
}

/** 删除会话 */
async function handleDelete(id: string, title: string): Promise<void> {
    try {
        await ElMessageBox.confirm(`确定删除会话「${title}」？`, '删除确认', {
            confirmButtonText: '删除',
            cancelButtonText: '取消',
            type: 'warning',
        })
        chatStore.deleteSession(id)
    } catch {
        // 用户取消，无需处理
    }
}

/** 会话「…」菜单：重命名 / 归类 / 删除 */
async function handleCommand(command: string, id: string, title: string): Promise<void> {
    if (command === 'rename') {
        try {
            const { value } = await ElMessageBox.prompt('请输入新的会话名称', '重命名会话', {
                inputValue: title,
                confirmButtonText: '保存',
                cancelButtonText: '取消',
            })
            const trimmed = value.trim()
            if (!trimmed) {
                ElMessage.warning('名称不能为空')
                return
            }
            chatStore.renameSession(id, trimmed)
        } catch {
            // 用户取消，无需处理
        }
        return
    }

    if (command === 'category') {
        try {
            const { value } = await ElMessageBox.prompt('请输入分类名称，如：技术方案、需求评审', '归类会话', {
                confirmButtonText: '确定',
                cancelButtonText: '取消',
            })
            const trimmed = value.trim()
            if (!trimmed) {
                ElMessage.warning('分类不能为空')
                return
            }
            chatStore.setSessionCategory(id, trimmed)
        } catch {
            // 用户取消，无需处理
        }
        return
    }

    await handleDelete(id, title)
}
</script>

<template>
    <div class="session-list">
        <!-- 角色选择 -->
        <el-select :model-value="chatStore.currentSession?.role ?? 'general'" class="session-list__role"
            @change="handleRoleChange">
            <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
        </el-select>

        <el-button type="primary" :icon="Plus" class="session-list__create" @click="handleCreate">
            新建会话
        </el-button>

        <el-scrollbar class="session-list__scroll">
            <el-empty v-if="chatStore.sessions.length === 0" description="暂无会话" :image-size="60" />

            <div v-for="session in chatStore.sessions" :key="session.id" class="session-list__item"
                :class="{ 'session-list__item--active': session.id === chatStore.currentId }"
                @click="chatStore.switchSession(session.id)">
                <div class="session-list__info">
                    <span class="session-list__title">{{ session.title }}</span>
                    <span class="session-list__meta">
                        <el-tag v-if="session.category" size="small" effect="plain" type="info">
                            {{ session.category }}
                        </el-tag>
                        <span class="session-list__count">{{ session.messages.length }} 条</span>
                    </span>
                </div>

                <!-- 悬停显示「…」操作菜单 -->
                <el-dropdown trigger="click"
                    @command="(command: string) => handleCommand(command, session.id, session.title)">
                    <span class="session-list__more" title="更多操作" @click.stop>
                        <el-icon>
                            <MoreFilled />
                        </el-icon>
                    </span>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item command="rename">重命名</el-dropdown-item>
                            <el-dropdown-item command="category">归类</el-dropdown-item>
                            <el-dropdown-item command="delete" divided>删除</el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
            </div>
        </el-scrollbar>

        <!-- 服务端上下文条数：确认多轮记忆真的生效 -->
        <div class="session-list__context">
            <el-icon>
                <ChatLineSquare />
            </el-icon>
            <span>服务端上下文 {{ chatStore.serverContextCount }} 条</span>
        </div>
    </div>
</template>

<style scoped>
.session-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    height: 100%;
    padding: var(--space-md);
    box-sizing: border-box;
}

.session-list__role {
    width: 100%;
}

.session-list__create {
    width: 100%;
}

.session-list__scroll {
    flex: 1;
    min-height: 0;
}

/* 底部：服务端上下文条数 */
.session-list__context {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--color-border);
    font-size: 11px;
    color: var(--color-text-muted);
}

.session-list__item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-xs);
    padding: var(--space-sm);
    margin-bottom: var(--space-xs);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.session-list__item:hover {
    background-color: var(--color-surface-hover);
}

.session-list__item--active {
    background-color: var(--color-primary-bg);
    border: 1px solid var(--color-primary-border);
}

.session-list__info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.session-list__title {
    font-size: 13px;
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.session-list__meta {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-width: 0;
}

.session-list__count {
    font-size: 11px;
    color: var(--color-text-muted);
}

/* 「…」按钮：默认隐藏，悬停会话时显示 */
.session-list__more {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    color: var(--color-text-muted);
    border-radius: var(--radius-sm);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.15s ease, background-color 0.15s ease;
}

.session-list__more:hover {
    color: var(--color-text);
    background-color: var(--color-surface-hover);
}

.session-list__item:hover .session-list__more,
.session-list__item--active .session-list__more {
    opacity: 1;
}
</style>
