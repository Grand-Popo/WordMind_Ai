<script setup lang="ts">
import { Wallet } from '@element-plus/icons-vue'
</script>

<template>
    <div class="placeholder-view">
        <el-empty description="报销与请假 —— 第五章实现">
            <template #image>
                <el-icon :size="60" color="#a8abb2">
                    <Wallet />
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
