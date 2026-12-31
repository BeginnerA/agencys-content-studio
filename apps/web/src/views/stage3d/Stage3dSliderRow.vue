<script setup lang="ts">
/** 属性面板的滑杆行：标签 + 站内滑杆 + 右侧读数（带单位） */
import RangeField from '../../components/common/RangeField.vue'

const props = withDefaults(
  defineProps<{
    label: string
    modelValue: number
    min: number
    max: number
    step?: number
    unit?: string
  }>(),
  { step: 1, unit: '' },
)

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

function display(): string {
  const v = Number(props.modelValue)
  if (!Number.isFinite(v)) return '0'
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100)
}

function onInput(value: number): void {
  emit('update:modelValue', value)
}
</script>

<template>
  <div class="srow">
    <span class="srow-label">{{ label }}</span>
    <RangeField
      class="srow-range"
      :model-value="modelValue"
      :min="min"
      :max="max"
      :step="step"
      :aria-label="label"
      @update:model-value="onInput"
    />
    <span class="srow-value">
      {{ display() }}
      <span v-if="unit" class="srow-unit">{{ unit }}</span>
    </span>
  </div>
</template>

<style scoped>
.srow {
  display: flex;
  align-items: center;
  gap: 8px;
}

.srow-label {
  flex: none;
  width: 74px;
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
}

.srow-range {
  flex: 1;
  min-width: 0;
}

.srow-value {
  flex: none;
  min-width: 34px;
  text-align: right;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.srow-unit {
  font-size: 10.5px;
  color: var(--text-3);
}
</style>
