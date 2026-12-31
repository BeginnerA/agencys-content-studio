<script setup lang="ts">
/**
 * 属性面板的颜色行：色块（点开站内取色器）+ 可直敲的十六进制输入框 + 可选重置按钮。
 * 传了 resetValue 才显示重置按钮，值已等于重置目标时按钮禁用。
 */
import { ref, watch } from 'vue'
import ColorField from '../../components/common/ColorField.vue'
import Icon from '../../components/common/Icon.vue'

const props = defineProps<{
  label: string
  modelValue: string
  resetValue?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const HEX_RE = /^#?([0-9a-f]{6})$/i

const hexText = ref(props.modelValue)

watch(
  () => props.modelValue,
  (value) => {
    hexText.value = value
  },
)

function parseHex(raw: string): string | null {
  const m = HEX_RE.exec(raw.trim())
  return m ? `#${m[1]!.toLowerCase()}` : null
}

function onPick(value: string): void {
  emit('update:modelValue', value)
}

function onHexInput(ev: Event): void {
  hexText.value = (ev.target as HTMLInputElement).value
  const next = parseHex(hexText.value)
  if (next && next !== props.modelValue) emit('update:modelValue', next)
}

function onHexCommit(): void {
  const next = parseHex(hexText.value)
  if (!next) {
    hexText.value = props.modelValue
    return
  }
  hexText.value = next
  if (next !== props.modelValue) emit('update:modelValue', next)
}

function reset(): void {
  if (!props.resetValue || props.modelValue === props.resetValue) return
  emit('update:modelValue', props.resetValue)
}
</script>

<template>
  <div class="crow">
    <span class="crow-label">{{ label }}</span>
    <div class="crow-ctl">
      <ColorField
        class="crow-swatch"
        :model-value="modelValue"
        swatch
        :aria-label="label"
        @update:model-value="onPick"
      />
      <input
        class="crow-hex"
        type="text"
        spellcheck="false"
        autocomplete="off"
        maxlength="7"
        :value="hexText"
        :aria-label="`${label}色值`"
        @input="onHexInput"
        @change="onHexCommit"
        @keydown.enter.prevent="onHexCommit"
      />
      <button
        v-if="resetValue !== undefined"
        type="button"
        class="crow-reset"
        title="重置颜色"
        aria-label="重置颜色"
        :disabled="modelValue === resetValue"
        @click="reset"
      >
        <Icon name="undo" :size="12" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.crow {
  display: flex;
  align-items: center;
  gap: 8px;
}

.crow-label {
  flex: none;
  width: 56px;
  font-size: 11.5px;
  color: var(--text-2);
}

.crow-ctl {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.crow-swatch {
  flex: none;
  width: 34px;
}

.crow-swatch :deep(.u-color-trigger.is-swatch) {
  min-height: 26px;
  padding: 2px;
  border-color: var(--border);
  border-radius: 6px;
  background: var(--code-bg);
}

.crow-hex {
  flex: 1;
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--code-bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
}

.crow-reset {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.crow-reset:hover:not(:disabled) {
  color: var(--text);
  background: var(--hover);
}

.crow-reset:disabled {
  opacity: 0.35;
  cursor: default;
}
</style>
