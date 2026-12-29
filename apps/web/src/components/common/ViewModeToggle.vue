<script setup lang="ts">
import Icon from './Icon.vue'
import type { ViewMode } from '../../lib/view-mode'

const props = defineProps<{ modelValue: ViewMode; compact?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: ViewMode] }>()

const OPTIONS: { value: ViewMode; label: string; icon: string }[] = [
  { value: 'card', label: '卡片', icon: 'arrange' },
  { value: 'list', label: '列表', icon: 'list' },
]

function pick(v: ViewMode) {
  if (!props.modelValue || props.modelValue === v) return
  emit('update:modelValue', v)
}
</script>

<template>
  <div class="view-mode" role="group" aria-label="显示方式">
    <button
      v-for="opt in OPTIONS"
      :key="opt.value"
      type="button"
      class="vm-btn"
      :class="{ on: modelValue === opt.value, compact }"
      :aria-pressed="modelValue === opt.value"
      :aria-label="`${opt.label}显示`"
      :title="`${opt.label}显示`"
      @click="pick(opt.value)"
    >
      <Icon :name="opt.icon" :size="13" />
      <span v-if="!compact">{{ opt.label }}</span>
    </button>
  </div>
</template>

<style scoped>
.view-mode {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.vm-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    color 0.15s,
    background 0.15s;
}

.vm-btn:hover {
  color: var(--text);
  background: var(--hover);
}

.vm-btn.on {
  color: var(--accent-h);
  background: var(--accent-weak);
}

.vm-btn.compact {
  width: 30px;
  padding: 0;
  justify-content: center;
}
</style>
