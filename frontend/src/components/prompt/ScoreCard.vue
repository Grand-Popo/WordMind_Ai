<script setup lang="ts">
import { computed } from 'vue'
import type { Score } from '@/stores/prompt'

/**
 * A/B 里一侧的结果卡：答案 + 五个维度的分数。
 * 胜出的一侧由父组件传 winner=true，加绿色描边与「胜出」标签。
 */
const props = defineProps<{
    side: 'A' | 'B'
    answer: string
    score: Score
    winner: boolean
}>()

const rows = computed(() => [
    { label: '相关性', value: props.score.relevance },
    { label: '准确性', value: props.score.accuracy },
    { label: '清晰度', value: props.score.clarity },
    { label: '简洁度', value: props.score.conciseness },
    { label: '指令遵循', value: props.score.instructionFollowing },
    { label: '综合', value: props.score.overall },
])

const average = computed(() => {
    const total =
        props.score.relevance +
        props.score.accuracy +
        props.score.clarity +
        props.score.conciseness +
        props.score.instructionFollowing +
        props.score.overall
    return (total / 6).toFixed(1)
})
</script>

<template>
    <article class="score-card" :class="{ 'score-card--winner': winner }">
        <header class="score-card__head">
            <span class="score-card__side">Prompt {{ side }}</span>
            <el-tag v-if="winner" type="success" effect="plain" size="small">🏆 胜出</el-tag>
            <span class="score-card__spacer" />
            <span class="score-card__average">综合 {{ average }}</span>
        </header>

        <div class="score-card__answer">{{ answer }}</div>

        <div class="score-card__rows">
            <div v-for="row in rows" :key="row.label" class="score-row">
                <span class="score-row__label">{{ row.label }}</span>
                <el-progress class="score-row__bar" :percentage="row.value * 20" :stroke-width="6" :show-text="false" />
                <span class="score-row__value">{{ row.value }}</span>
            </div>
        </div>
    </article>
</template>

<style scoped>
.score-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    min-width: 0;
    padding: var(--space-md);
    background-color: var(--color-surface);
    border: 1.5px solid var(--color-border);
    border-radius: var(--radius-lg);
    transition: border-color 0.15s ease, background-color 0.15s ease;
}

/* 胜出：绿色描边 + 极浅绿底（课程 6.6.3） */
.score-card--winner {
    background-color: rgba(22, 163, 74, 0.04);
    border-color: var(--color-success);
}

.score-card__head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
}

.score-card__side {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text);
}

.score-card__spacer {
    flex: 1;
}

.score-card__average {
    font-size: 12px;
    color: var(--color-text-muted);
}

.score-card__answer {
    max-height: 320px;
    padding: var(--space-sm) var(--space-md);
    overflow-y: auto;
    font-size: 13px;
    line-height: 1.7;
    color: var(--color-text);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--color-surface-hover);
    border-radius: var(--radius-md);
}

.score-card__rows {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.score-row {
    display: grid;
    grid-template-columns: 44px 1fr 24px;
    align-items: center;
    gap: var(--space-sm);
}

.score-row__label {
    font-size: 12px;
    color: var(--color-text-sub);
}

.score-row__value {
    font-size: 12px;
    color: var(--color-text-muted);
    text-align: right;
}
</style>