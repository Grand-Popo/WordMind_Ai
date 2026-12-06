<script setup lang="ts">
import { Cpu } from '@element-plus/icons-vue'
</script>

<template>
    <div class="placeholder-view">
        <el-empty description="任务执行 Agent —— 第三章实现">
            <template #image>
                <el-icon :size="60" color="#a8abb2">
                    <Cpu />
                </el-icon>
            </template>
        </el-empty>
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
