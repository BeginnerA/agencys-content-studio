<script setup lang="ts">
/** 三轴数值输入：X / Y / Z 分列并带单位后缀，值变化按轴索引上抛 */
import type { Stage3dVec3 } from '../../lib/types'

defineProps<{
  values: Stage3dVec3
  label: string
  unit?: string
  step?: number
  min?: number
}>()

const emit = defineEmits<{ change: [index: number, value: number] }>()

const AXES = ['X', 'Y', 'Z'] as const

function onChange(index: number, ev: Event): void {
  const raw = Number((ev.target as HTMLInputElement).value)
  if (Number.isFinite(raw)) emit('change', index, raw)
}
</script>

<template>
  <div class="avec" role="group" :aria-label="label">
    <label v-for="(v, i) in values" :key="i" class="avec-cell">
      <span class="avec-axis" :class="`ax-${i}`" aria-hidden="true">
        {{ AXES[i] }}
      </span>
      <input
        type="number"
        :value="v"
        :step="step"
        :min="min"
        :aria-label="`${label} ${AXES[i]}`"
        @change="onChange(i, $event)"
      />
      <span v-if="unit" class="avec-unit">{{ unit }}</span>
    </label>
  </div>
</template>

<style scoped>
.avec {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.avec-cell {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  padding: 4px 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--code-bg);
  font-size: 12px;
}

.avec-axis {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
}

.ax-0 {
  color: #f87171;
}

.ax-1 {
  color: #4ade80;
}

.ax-2 {
  color: #60a5fa;
}

.avec-cell input {
  flex: 1;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.avec-cell input::-webkit-outer-spin-button,
.avec-cell input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.avec-cell input[type='number'] {
  -moz-appearance: textfield;
  appearance: textfield;
}

.avec-unit {
  flex: none;
  font-size: 10px;
  color: var(--text-3);
}
</style>
