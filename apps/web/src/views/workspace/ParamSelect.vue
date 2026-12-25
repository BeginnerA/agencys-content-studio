<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'

const props = defineProps<{
  label: string
  options: string[]
  modelValue: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const open = ref(false)
const root = ref<HTMLElement | null>(null)

function toggle(): void {
  open.value = !open.value
}

function pick(value: string): void {
  emit('update:modelValue', value)
  open.value = false
}

function onDocDown(e: MouseEvent): void {
  if (!open.value) return
  if (root.value && e.target instanceof Node && !root.value.contains(e.target))
    open.value = false
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') open.value = false
}

onMounted(() => {
  document.addEventListener('mousedown', onDocDown)
  document.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocDown)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div ref="root" class="pselect">
    <button
      class="ps-btn"
      :class="{ on: open }"
      type="button"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="`${props.label}：${props.modelValue}`"
      @click="toggle"
    >
      <span class="ps-label">{{ props.label }}</span>
      <span class="ps-chip">
        <span class="ps-val">{{ props.modelValue }}</span>
        <Icon name="chevron-down" :size="12" />
      </span>
    </button>
    <ul v-if="open" class="ps-menu" role="listbox" :aria-label="props.label">
      <li v-for="opt in props.options" :key="opt">
        <button
          class="ps-opt"
          :class="{ sel: opt === props.modelValue }"
          type="button"
          role="option"
          :aria-selected="opt === props.modelValue"
          @click="pick(opt)"
        >
          <span>{{ opt }}</span>
          <Icon v-if="opt === props.modelValue" name="check" :size="12" />
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.pselect {
  position: relative;
  display: inline-flex;
}

.ps-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: color 0.16s ease-out;
}

.ps-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--panel-2);
  transition:
    border-color 0.16s ease-out,
    background 0.16s ease-out;
}

.ps-btn:hover .ps-chip,
.ps-btn.on .ps-chip {
  border-color: color-mix(in srgb, var(--accent-h) 60%, transparent);
  background: var(--raised);
}

.ps-btn :deep(.ic) {
  color: var(--text-3);
  transition: transform 0.16s ease-out;
}

.ps-btn.on :deep(.ic) {
  transform: rotate(180deg);
  color: var(--accent-h);
}

.ps-label {
  color: var(--text-3);
}

.ps-val {
  color: var(--text);
  font-weight: 500;
}

.ps-menu {
  position: absolute;
  z-index: 40;
  top: calc(100% + 6px);
  left: 0;
  min-width: 132px;
  margin: 0;
  padding: 4px;
  list-style: none;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--panel-2);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ps-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 6px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 0.16s ease-out,
    color 0.16s ease-out;
}

.ps-opt:hover {
  background: var(--hover);
  color: var(--text);
}

.ps-opt.sel {
  background: var(--accent-weak);
  color: var(--text);
}

.ps-opt :deep(.ic) {
  color: var(--accent-h);
}

@media (prefers-reduced-motion: reduce) {
  .ps-btn,
  .ps-chip,
  .ps-btn :deep(.ic),
  .ps-opt {
    transition: none;
  }
}
</style>
