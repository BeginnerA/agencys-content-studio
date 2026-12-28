<script setup lang="ts">
import { computed } from 'vue'
import Select from '../../components/common/Select.vue'

const props = defineProps<{
  label: string
  options: string[]
  modelValue: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const selectOptions = computed(() =>
  props.options.map((o) => ({ value: o, label: o })),
)
</script>

<template>
  <div class="pselect">
    <span class="ps-label">{{ props.label }}</span>
    <Select
      class="ps-select"
      :model-value="props.modelValue"
      :options="selectOptions"
      :aria-label="`${props.label}：${props.modelValue}`"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>

<style scoped>
.pselect {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.ps-label {
  color: var(--text-3);
}

.ps-select {
  width: auto;
  min-width: 0;
  color: var(--text);
}

.ps-select :deep(.u-select-trigger) {
  height: 28px;
  min-height: 28px;
  padding: 0 9px;
  gap: 5px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--panel-2);
  color: var(--text);
  font-size: 12.5px;
  transition:
    border-color 0.16s ease-out,
    background 0.16s ease-out;
}

.ps-select :deep(.u-select-trigger:hover),
.ps-select.is-open :deep(.u-select-trigger) {
  border-color: color-mix(in srgb, var(--accent-h) 60%, transparent);
  background: var(--raised);
}

.ps-select :deep(.u-select-caret) {
  color: var(--text-3);
}

.ps-select.is-open :deep(.u-select-caret) {
  color: var(--accent-h);
}

.ps-select :deep(.u-select-value) {
  font-weight: 500;
}

@media (prefers-reduced-motion: reduce) {
  .ps-select :deep(.u-select-trigger) {
    transition: none;
  }
}
</style>
