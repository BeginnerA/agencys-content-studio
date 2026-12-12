<script setup lang="ts">
/**
 * 字段说明悬浮层：把静态的字段描述从表单正文收进图标提示，长说明不再逐行铺开。
 *
 * 浮层用 Teleport + fixed 定位（同 ActionMenu 的锚点实测方案）：弹窗正文是
 * `overflow-y: auto` 的滚动容器，容器内的绝对定位浮层会被裁切，只有脱离文档流才不受限。
 * 浮层本身 `pointer-events: none`，鼠标穿过不会触发移出，也不需要外部点击关闭。
 */
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import Icon from './Icon.vue'

const props = withDefaults(defineProps<{ text: string; label?: string }>(), {
  label: '字段说明',
})
const tipId = `field-help-${useId()}`
const anchor = ref<HTMLButtonElement | null>(null)
const tip = ref<HTMLDivElement | null>(null)
const open = ref(false)
const position = ref({
  left: '0px',
  top: '0px',
  visibility: 'hidden' as 'hidden' | 'visible',
})

async function show(): Promise<void> {
  if (!props.text.trim()) return
  open.value = true
  position.value.visibility = 'hidden'
  await nextTick()
  if (!open.value || !anchor.value || !tip.value) return
  const a = anchor.value.getBoundingClientRect()
  const b = tip.value.getBoundingClientRect()
  const below = a.bottom + 6
  const y =
    below + b.height > window.innerHeight - 8 ? a.top - b.height - 6 : below
  position.value = {
    left: `${Math.max(8, Math.min(a.left, window.innerWidth - b.width - 8))}px`,
    top: `${Math.max(8, Math.min(y, window.innerHeight - b.height - 8))}px`,
    visibility: 'visible',
  }
}

function hide(): void {
  open.value = false
}
/** 锚点随滚动/缩放位移，浮层不跟随重算，直接收起 */
function dismiss(): void {
  if (open.value) hide()
}
watch(() => props.text, dismiss)
onMounted(() => {
  window.addEventListener('scroll', dismiss, true)
  window.addEventListener('resize', dismiss)
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', dismiss, true)
  window.removeEventListener('resize', dismiss)
})
</script>

<template>
  <button
    ref="anchor"
    type="button"
    class="fh"
    :aria-label="label"
    :aria-describedby="open ? tipId : undefined"
    @mouseenter="show"
    @mouseleave="hide"
    @focus="show"
    @blur="hide"
    @click.stop.prevent="open ? hide() : show()"
  >
    <Icon name="info" :size="13" :stroke-width="1.8" />
  </button>
  <Teleport to="body">
    <div
      v-if="open"
      :id="tipId"
      ref="tip"
      class="fh-tip panel"
      role="tooltip"
      :style="position"
    >
      {{ text }}
    </div>
  </Teleport>
</template>

<style scoped>
.fh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: 5px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--text-3);
  cursor: help;
  vertical-align: -2px;
  transition: color 0.15s;
}

.fh:hover,
.fh:focus-visible {
  color: var(--accent-h);
}

.fh:focus-visible {
  outline: 1px solid var(--accent-h);
  outline-offset: 1px;
}

.fh-tip {
  position: fixed;
  z-index: 300;
  max-width: min(340px, calc(100vw - 16px));
  padding: 8px 10px;
  border-color: var(--border-strong);
  box-shadow: var(--shadow-lg);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
  pointer-events: none;
  white-space: normal;
}
</style>
