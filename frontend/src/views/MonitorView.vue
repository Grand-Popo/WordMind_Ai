<script setup lang="ts">
import { DataLine } from '@element-plus/icons-vue'
</script>

<template>
    <div class="placeholder-view">
        <el-empty description="用量与成本看板 —— 第七章实现">
            <template #image>
                <el-icon :size="60" color="#a8abb2">
                    <DataLine />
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
