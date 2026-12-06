import { createRouter, createWebHistory } from 'vue-router'

declare module 'vue-router' {
    interface RouteMeta {
        title: string
    }
}

const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes: [
        {
            path: '/',
            redirect: '/chat',
        },
        {
            path: '/chat',
            name: 'chat',
            component: () => import('@/views/ChatView.vue'),
            meta: { title: '智能对话助手' },
        },
        {
            path: '/knowledge',
            name: 'knowledge',
            component: () => import('@/views/KnowledgeView.vue'),
            meta: { title: '知识库问答' },
        },
        {
            path: '/agent',
            name: 'agent',
            component: () => import('@/views/AgentView.vue'),
            meta: { title: '任务执行 Agent' },
        },
        {
            path: '/workflow',
            name: 'workflow',
            component: () => import('@/views/WorkflowView.vue'),
            meta: { title: '内容生成工作流' },
        },
        {
            path: '/erp',
            name: 'erp',
            component: () => import('@/views/ErpView.vue'),
            meta: { title: '报销与请假' },
        },
        {
            path: '/prompt',
            name: 'prompt',
            component: () => import('@/views/PromptView.vue'),
            meta: { title: 'Prompt 调试' },
        },
        {
            path: '/monitor',
            name: 'monitor',
            component: () => import('@/views/MonitorView.vue'),
            meta: { title: '用量与成本' },
        },
        {
            path: '/:pathMatch(.*)*',
            name: 'not-found',
            component: () => import('@/views/NotFoundView.vue'),
            meta: { title: '页面不存在' },
        },
    ],
})

router.afterEach((to) => {
    document.title = `${to.meta.title} · WorkMind AI`
})

export default router
