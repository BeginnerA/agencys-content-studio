<script lang="ts">
export type SelectValue = string | number | null

export interface SelectOption<T extends SelectValue = SelectValue> {
  value: T
  label: string
  icon?: string
  detail?: string
  disabled?: boolean
}

export interface SelectGroup<T extends SelectValue = SelectValue> {
  key?: string
  label: string
  icon?: string
  items: SelectOption<T>[]
}
</script>

<script setup lang="ts" generic="T extends SelectValue">
// 全站统一下拉选择：原生 select 的弹层由系统绘制，外观与页面暗色台面脱节，
// 这里改为自绘 listbox——支持选项图标/副说明/禁用、分类分组、键盘导航与键入定位。
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useAttrs,
  useId,
  watch,
} from 'vue'
import Icon from './Icon.vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue?: T
    options?: SelectOption<T>[]
    groups?: SelectGroup<T>[]
    placeholder?: string
    disabled?: boolean
  }>(),
  {
    options: () => [],
    groups: () => [],
    placeholder: '',
    disabled: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: T]
  change: [value: T]
}>()

const attrs = useAttrs()
const menuId = `select-${useId()}`
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const open = ref(false)
const activePos = ref(-1)
const position = ref({
  left: '0px',
  top: '0px',
  minWidth: '0px',
  visibility: 'hidden' as 'hidden' | 'visible',
})

const triggerAttrs = computed(() => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (key !== 'class' && key !== 'style') out[key] = value
  }
  return out
})

function sameValue(a: unknown, b: unknown): boolean {
  return a === b
}

const flat = computed(() => {
  const source: SelectGroup<T>[] = props.groups.length
    ? props.groups
    : [{ key: '__all__', label: '', items: props.options }]
  const all: Array<SelectOption<T> & { pos: number }> = []
  let hasIcon = false
  const view = source.map((group, gi) => {
    const items = group.items.map((option) => {
      const item = { ...option, pos: all.length }
      all.push(item)
      if (option.icon) hasIcon = true
      return item
    })
    return {
      key: group.key ?? `g-${gi}`,
      label: group.label,
      icon: group.icon,
      items,
    }
  })
  return { view, all, hasIcon }
})

const selected = computed(() =>
  flat.value.all.find((option) => sameValue(option.value, props.modelValue)),
)
const enabledPositions = computed(() =>
  flat.value.all
    .filter((option) => !option.disabled)
    .map((option) => option.pos),
)

let typeBuffer = ''
let typeTimer: ReturnType<typeof setTimeout> | null = null

function scrollActive(): void {
  void nextTick(() => {
    if (activePos.value < 0) return
    menu.value
      ?.querySelector<HTMLElement>(`[data-pos="${activePos.value}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  })
}

async function show(direction: 1 | -1 | 0 = 0): Promise<void> {
  if (props.disabled || open.value) return
  open.value = true
  const rect = trigger.value?.getBoundingClientRect()
  const minWidth = Math.max(rect?.width ?? 0, 120)
  position.value = {
    left: rect ? `${rect.left}px` : '0px',
    top: rect ? `${rect.bottom + 6}px` : '0px',
    minWidth: `${minWidth}px`,
    visibility: 'hidden',
  }
  const enabled = enabledPositions.value
  const selPos = selected.value?.pos ?? -1
  if (enabled.includes(selPos)) activePos.value = selPos
  else if (direction < 0) activePos.value = enabled.at(-1) ?? -1
  else activePos.value = enabled[0] ?? -1
  await nextTick()
  if (!open.value || !menu.value || !trigger.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const box = menu.value.getBoundingClientRect()
  const gap = 6
  const below = anchor.bottom + gap
  const above = anchor.top - box.height - gap
  const y =
    below + box.height > window.innerHeight - 8 && above >= 8 ? above : below
  const x = Math.max(
    8,
    Math.min(anchor.left, window.innerWidth - box.width - 8),
  )
  position.value = {
    left: `${x}px`,
    top: `${Math.max(8, Math.min(y, window.innerHeight - box.height - 8))}px`,
    minWidth: `${Math.max(anchor.width, 120)}px`,
    visibility: 'visible',
  }
  await nextTick()
  scrollActive()
}

function close(restoreFocus = false): void {
  if (!open.value) return
  open.value = false
  activePos.value = -1
  if (restoreFocus) trigger.value?.focus()
}

function toggle(): void {
  if (open.value) close(true)
  else void show(0)
}

function pick(option: SelectOption<T> & { pos: number }): void {
  if (option.disabled) return
  const changed = !sameValue(option.value, props.modelValue)
  if (changed) {
    emit('update:modelValue', option.value)
    emit('change', option.value)
  }
  close(true)
}

function moveActive(delta: 1 | -1): void {
  const enabled = enabledPositions.value
  if (!enabled.length) {
    activePos.value = -1
    return
  }
  const index = enabled.indexOf(activePos.value)
  if (index < 0)
    activePos.value =
      (delta > 0 ? enabled[0] : enabled[enabled.length - 1]) ?? -1
  else
    activePos.value =
      enabled[(index + delta + enabled.length) % enabled.length] ?? -1
  scrollActive()
}

function edgeActive(last: boolean): void {
  const enabled = enabledPositions.value
  activePos.value = enabled.length
    ? (enabled[last ? enabled.length - 1 : 0] ?? -1)
    : -1
  scrollActive()
}

function typeahead(ch: string): void {
  if (typeTimer) clearTimeout(typeTimer)
  typeBuffer += ch
  typeTimer = setTimeout(() => {
    typeBuffer = ''
    typeTimer = null
  }, 600)
  const enabled = flat.value.all.filter((option) => !option.disabled)
  const start = enabled.findIndex((option) => option.pos === activePos.value)
  const ordered =
    start >= 0
      ? [...enabled.slice(start + 1), ...enabled.slice(0, start + 1)]
      : enabled
  const hit = ordered.find((option) =>
    option.label.toLowerCase().startsWith(typeBuffer),
  )
  if (!hit) return
  if (!open.value) {
    void show(0).then(() => {
      activePos.value = hit.pos
      scrollActive()
    })
  } else {
    activePos.value = hit.pos
    scrollActive()
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (props.disabled || event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    if (!open.value) void show(event.key === 'ArrowDown' ? 1 : -1)
    else moveActive(event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key === 'Home' || event.key === 'End') {
    if (!open.value) return
    event.preventDefault()
    event.stopPropagation()
    edgeActive(event.key === 'End')
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    if (!open.value) {
      void show(0)
      return
    }
    const option = flat.value.all.find((o) => o.pos === activePos.value)
    if (option && !option.disabled) pick(option)
    else close(true)
    return
  }
  if (event.key === 'Escape') {
    if (!open.value) return
    event.preventDefault()
    event.stopPropagation()
    close(true)
    return
  }
  if (event.key === 'Tab') {
    if (open.value) close()
    return
  }
  if (
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    typeahead(event.key.toLowerCase())
  }
}

function onOutside(event: Event): void {
  const target = event.target
  if (!open.value || !(target instanceof Node)) return
  if (root.value?.contains(target) || menu.value?.contains(target)) return
  close()
}

function onScroll(event: Event): void {
  if (!(event.target instanceof Node) || !menu.value?.contains(event.target))
    close()
}

function onResize(): void {
  close()
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close()
  },
)

watch(flat, () => {
  if (!open.value) return
  if (!enabledPositions.value.includes(activePos.value))
    activePos.value = enabledPositions.value[0] ?? -1
})

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('click', onOutside, true)
  document.addEventListener('focusin', onOutside)
  window.addEventListener('resize', onResize)
  window.addEventListener('scroll', onScroll, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('click', onOutside, true)
  document.removeEventListener('focusin', onOutside)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('scroll', onScroll, true)
  if (typeTimer) clearTimeout(typeTimer)
})
</script>

<template>
  <div
    ref="root"
    class="u-select"
    :class="[{ 'is-open': open, 'is-disabled': disabled }, attrs.class]"
    :style="attrs.style"
  >
    <button
      ref="trigger"
      type="button"
      class="u-select-trigger"
      :disabled="disabled"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? menuId : undefined"
      :aria-activedescendant="
        open && activePos >= 0 ? `${menuId}-opt-${activePos}` : undefined
      "
      v-bind="triggerAttrs"
      @click="toggle"
      @keydown="onKeydown"
    >
      <Icon
        v-if="selected?.icon"
        :name="selected.icon"
        :size="15"
        class="u-select-lead"
      />
      <span class="u-select-value" :class="{ 'is-placeholder': !selected }">
        {{ selected ? selected.label : placeholder }}
      </span>
      <Icon name="chevron-down" :size="13" class="u-select-caret" />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        :id="menuId"
        ref="menu"
        class="u-select-menu"
        role="listbox"
        :aria-label="
          typeof attrs['aria-label'] === 'string'
            ? attrs['aria-label']
            : undefined
        "
        :style="position"
        @pointerdown.stop
        @dblclick.stop
      >
        <div v-if="!flat.all.length" class="u-select-empty">暂无选项</div>
        <template v-for="group in flat.view" :key="group.key">
          <div
            v-if="group.label"
            class="u-select-group-label"
            role="presentation"
          >
            <Icon v-if="group.icon" :name="group.icon" :size="13" />
            <span>{{ group.label }}</span>
          </div>
          <div
            :role="group.label ? 'group' : undefined"
            :aria-label="group.label || undefined"
          >
            <button
              v-for="option in group.items"
              :id="`${menuId}-opt-${option.pos}`"
              :key="option.pos"
              type="button"
              role="option"
              tabindex="-1"
              class="u-select-option"
              :class="{
                'is-active': option.pos === activePos,
                'is-selected': sameValue(option.value, modelValue),
                'has-icon': flat.hasIcon,
              }"
              :disabled="option.disabled"
              :aria-selected="sameValue(option.value, modelValue)"
              :title="option.label"
              :data-pos="option.pos"
              @mouseenter="!option.disabled && (activePos = option.pos)"
              @click="pick(option)"
            >
              <span v-if="flat.hasIcon" class="u-select-option-ic">
                <Icon v-if="option.icon" :name="option.icon" :size="15" />
              </span>
              <span class="u-select-option-label">{{ option.label }}</span>
              <span v-if="option.detail" class="u-select-option-detail">
                {{ option.detail }}
              </span>
              <Icon
                v-if="sameValue(option.value, modelValue)"
                name="check"
                :size="13"
                :stroke-width="2.2"
                class="u-select-check"
              />
            </button>
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.u-select {
  display: inline-flex;
  width: 100%;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
  vertical-align: middle;
}

.u-select-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  min-height: 34px;
  padding: 7px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--code-bg);
  color: inherit;
  font: inherit;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s,
    box-shadow 0.15s,
    background 0.15s;
}

.u-select-trigger:hover {
  border-color: rgb(99 102 241 / 45%);
}

.u-select-trigger:focus-visible,
.u-select.is-open .u-select-trigger {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(99 102 241 / 26%);
}

.u-select.is-disabled .u-select-trigger {
  opacity: 0.55;
  cursor: not-allowed;
}

.u-select-lead {
  flex: none;
  color: var(--text-2);
}

.u-select-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.u-select-value.is-placeholder {
  color: var(--text-3);
}

.u-select-caret {
  flex: none;
  color: var(--text-3);
  transition:
    transform 0.16s ease-out,
    color 0.16s ease-out;
}

.u-select.is-open .u-select-caret {
  transform: rotate(180deg);
  color: var(--accent-h);
}

.u-select-menu {
  position: fixed;
  z-index: 130;
  max-width: calc(100vw - 16px);
  max-height: min(280px, calc(100dvh - 16px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-2);
  box-shadow: var(--shadow-lg);
  animation: u-select-in 0.12s ease-out;
}

@keyframes u-select-in {
  from {
    opacity: 0;
  }
}

.u-select-empty {
  padding: 8px 9px;
  font-size: 12px;
  color: var(--text-3);
}

.u-select-group-label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px 4px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.u-select-option {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 32px;
  padding: 6px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}

.u-select-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.u-select-option.is-active:not(:disabled) {
  background: var(--raised);
}

.u-select-option.is-selected {
  background: var(--accent-weak);
  color: var(--text);
}

.u-select-option:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.u-select-option-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  flex: none;
  color: var(--text-2);
}

.u-select-option.is-selected .u-select-option-ic {
  color: var(--accent-h);
}

.u-select-option-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.u-select-option-detail {
  flex: none;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--text-3);
}

.u-select-check {
  flex: none;
  color: var(--accent-h);
}

@media (pointer: coarse) {
  .u-select-trigger,
  .u-select-option {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .u-select-trigger,
  .u-select-caret,
  .u-select-option {
    transition: none;
  }

  .u-select-menu {
    animation: none;
  }
}
</style>
