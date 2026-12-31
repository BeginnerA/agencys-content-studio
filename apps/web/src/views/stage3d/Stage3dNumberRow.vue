<script setup lang="ts">
/** 属性面板的数值行：标签 + 带单位的整行数字输入（视野 / 画面倾斜 / 灯光角度与强度共用） */
import { ref, watch } from 'vue'

const props = defineProps<{
  label: string
  modelValue: number
  min?: number
  max?: number
  step?: number
  unit?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const inputValue = ref(String(props.modelValue))

watch(
  () => props.modelValue,
  (v) => {
    inputValue.value = String(v)
  },
)

function onChange(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const raw = Number(input.value)
  if (!Number.isFinite(raw)) {
    inputValue.value = String(props.modelValue)
    return
  }
  inputValue.value = String(raw)
  if (raw !== props.modelValue) emit('update:modelValue', raw)
}
</script>

<template>
  <label class="nrow">
    <span class="nrow-label">{{ label }}</span>
    <span class="nrow-box">
      <input
        type="number"
        :value="inputValue"
        :min="min"
        :max="max"
        :step="step"
        :aria-label="label"
        @change="onChange"
      />
      <span v-if="unit" class="nrow-unit">{{ unit }}</span>
    </span>
  </label>
</template>

<style scoped>
.nrow {
  display: flex;
  align-items: center;
  gap: 8px;
}

.nrow-label {
  flex: none;
  width: 56px;
  font-size: 11.5px;
  color: var(--text-2);
}

.nrow-box {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--code-bg);
}

.nrow-box input {
  flex: 1;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-family: var(--mono);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.nrow-box input::-webkit-outer-spin-button,
.nrow-box input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.nrow-box input[type='number'] {
  -moz-appearance: textfield;
  appearance: textfield;
}

.nrow-unit {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
}
</style>
