<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()

function handleBack(): void {
    void router.push('/chat')
}
</script>

<template>
    <div class="placeholder-view">
        <el-result icon="warning" title="404" sub-title="页面不存在或已被移动">
            <template #extra>
                <el-button type="primary" @click="handleBack">返回对话助手</el-button>
            </template>
        </el-result>
    </div>
</template>

<style scoped>
.placeholder-view {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: var(--space-lg);
}
</style>
