<script lang="ts">
/** 出厂色板：明度压在深色面板上读得出，色相取品牌台面（紫→靛）再补黑白灰与暖色 */
const PRESETS = [
  '#ffffff',
  '#9aa8c0',
  '#000000',
  '#f87171',
  '#fbbf24',
  '#4ade80',
  '#38bdf8',
  '#818cf8',
  '#8b5cf6',
  '#f472b6',
]

const HEX_RE = /^#?([0-9a-f]{6})$/i
/** 读不懂的入值落中性灰：出参永远是 #rrggbb，宿主的 schema 校验不会被空串或 rgb() 绊倒 */
const FALLBACK = '#808080'

function normalize(value: string): string {
  const m = HEX_RE.exec((value ?? '').trim())
  return m ? `#${m[1]!.toLowerCase()}` : FALLBACK
}
</script>

<script setup lang="ts">
/**
 * 站内取色器：替掉原生的 color 输入框。原生那颗的弹层由系统绘制，落在暗色台面上就是一块
 * 亮斑，字号与配色全脱离令牌体系，也带不进站内的无障碍标签。
 *
 * 两条上抛通道，宿主按「要不要实时预览」挑一条：
 *   - `update:modelValue`：拖拽过程中持续给。v-model 宿主（3D 台面）拿它做实时变色，
 *     那边历史栈自带去抖，多几枚不占撤销位。
 *   - `change`：一次取色收尾时给一枚（指针抬起 / 色值框回车或失焦 / 点色板），同值不重发。
 *     时间轴那侧的历史是「每次 mutate 存一份整篇 JSON 快照」，必须走这条，别用 v-model
 *     把撤销栈灌满。
 *
 * 面板里的控件全是自绘形态（色块、饱和·明度区、色相轨），没挂原生 range/number，
 * 宿主复用这个组件不会往控件探针台账里添行。
 *
 * 键盘通路：色值框是完整可达的那条（直接敲 #rrggbb 即可）；色相轨按 role="slider" 给方向键；
 * 饱和·明度区用方向键微调、Shift 加大步长。
 *
 * 取色即生效：抬起指针、敲完色值、点色板都会收尾一枚 change，关面板只补发没收尾的那一枚，
 * 所以这里没有"取消"那格——拖完再 Esc 不会把颜色退回打开前，退回走宿主的撤销。
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useAttrs,
  watch,
} from 'vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue?: string
    /** 色块档：整枚控件就是那块颜色，给挤在同一行的宿主（灯光行）用 */
    swatch?: boolean
    disabled?: boolean
  }>(),
  { modelValue: '', swatch: false, disabled: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const attrs = useAttrs()
const rootEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLButtonElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)

const open = ref(false)
const position = ref({
  left: '0px',
  top: '0px',
  visibility: 'hidden' as 'hidden' | 'visible',
})

/** 面板内的当前色：以宿主值起步，拖拽期间归自己持有，宿主回写时（非拖拽中）跟上 */
const draft = ref(normalize(props.modelValue))
/** 饱和·明度是面板内的操作态：色相轨与取色区各改其中一格，另一两格保持不动 */
const hsv = ref(toHsv(draft.value))
const hexText = ref(draft.value)

const triggerAttrs = computed(() => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (key !== 'class' && key !== 'style') out[key] = value
  }
  return out
})

/**
 * 可访问名走 `aria-label` 属性（跟 Select 同一套）：宿主传了就直接落到触发按钮上，
 * 没传时按钮由包住它的 `<label>` 文字命名，不额外兜底以免盖掉具体字段名。
 */
const hostLabel = computed(() => {
  const raw = attrs['aria-label']
  return typeof raw === 'string' && raw.trim() ? raw.trim() : ''
})

/** 面板名：弹层挂在 body 上，落不到宿主 `<label>` 的关联范围里，所以自带给名 */
const panelName = computed(() => hostLabel.value || '选择颜色')

interface Rgb {
  r: number
  g: number
  b: number
}

function hexToRgb(hex: string): Rgb {
  const h = normalize(hex)
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  }
}

function rgbToHex({ r, g, b }: Rgb): string {
  const part = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

function toHsv(hex: string): { h: number; s: number; v: number } {
  const { r, g, b } = hexToRgb(hex)
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

function hsvToHex(h: number, s: number, v: number): string {
  const sector = (((h % 360) + 360) % 360) / 60
  const f = sector - Math.floor(sector)
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  const legs: Array<[number, number, number]> = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ]
  const [r, g, b] = legs[Math.floor(sector) % 6]!
  return rgbToHex({ r: r * 255, g: g * 255, b: b * 255 })
}

const svBackground = computed(() => `hsl(${Math.round(hsv.value.h)} 100% 50%)`)
const knobStyle = computed(() => ({
  left: `${(hsv.value.s * 100).toFixed(1)}%`,
  top: `${((1 - hsv.value.v) * 100).toFixed(1)}%`,
}))
const hueStyle = computed(() => ({
  left: `${(((hsv.value.h % 360) / 359) * 100).toFixed(2)}%`,
}))
const hueValue = computed(() => Math.round(hsv.value.h) % 360)
const chipStyle = computed(() => ({ background: draft.value }))

watch(
  () => props.modelValue,
  (value) => {
    const next = normalize(value)
    if (next === draft.value) return
    draft.value = next
    // 宿主换色（撤销、切片段、点色板）连色相一起跟上，否则轨上还停着旧色
    hsv.value = toHsv(next)
  },
)

/** 色值框由代码回写时同步，用户正在敲的那串不被打断 */
watch(draft, (value) => {
  if (value !== normalize(hexText.value)) hexText.value = value
})

/** 拖拽中的每次变化都即时上抛给 v-model 宿主；收尾的 change 归 commit 单点发 */
function setHsv(patch: Partial<{ h: number; s: number; v: number }>): void {
  const cur = hsv.value
  const h = patch.h ?? cur.h
  const s = patch.s ?? cur.s
  const v = patch.v ?? cur.v
  hsv.value = { h, s, v }
  const next = hsvToHex(h, s, v)
  if (next === draft.value) return
  draft.value = next
  emit('update:modelValue', next)
}

// ---------- 收尾记账 ----------
let committed = draft.value

/**
 * 同值不重发：宿主每次 change 都要落一份撤销快照或一次重算，空转一次就是白占一格历史。
 * 指针抬起、色值框收尾、点色板、关面板四条路都汇到这里，所以一次取色最多一枚 change。
 */
function commit(): void {
  flushDeferred()
  if (draft.value === committed) return
  committed = draft.value
  emit('change', draft.value)
}

/**
 * 键盘微调的收尾去抖：按住方向键几秒能敲出几十次，逐次落账会把时间轴那份上限 100 格的撤销栈
 * 冲到看不见前面的操作，所以连打算一格，停顿后再记账（关面板与卸载都会立刻冲账，不吞改动）。
 */
let deferred: ReturnType<typeof setTimeout> | null = null

function commitSoon(): void {
  if (deferred !== null) clearTimeout(deferred)
  deferred = setTimeout(() => {
    deferred = null
    commit()
  }, 500)
}

function flushDeferred(): void {
  if (deferred === null) return
  clearTimeout(deferred)
  deferred = null
}

// ---------- 指针拖拽（取色区与色相轨共用） ----------
type Area = 'sv' | 'hue'
let area: Area | null = null

function track(e: PointerEvent, kind: Area, el: HTMLElement): void {
  const box = el.getBoundingClientRect()
  if (!box.width || !box.height) return
  const x = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width))
  if (kind === 'hue') {
    setHsv({ h: x * 359 })
    return
  }
  const y = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height))
  setHsv({ s: x, v: 1 - y })
}

function onDown(e: PointerEvent, kind: Area): void {
  if (props.disabled) return
  const el = e.currentTarget as HTMLElement
  area = kind
  el.setPointerCapture(e.pointerId)
  track(e, kind, el)
  e.preventDefault()
}

function onMove(e: PointerEvent): void {
  if (!area) return
  track(e, area, e.currentTarget as HTMLElement)
}

function onUp(e: PointerEvent): void {
  if (!area) return
  const el = e.currentTarget as HTMLElement
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
  area = null
  commit()
}

// ---------- 键盘 ----------
function onAreaKey(e: KeyboardEvent, kind: Area): void {
  const cur = hsv.value
  const step = e.shiftKey ? 10 : 1
  const pct = (n: number) => Math.max(0, Math.min(1, n / 100))
  if (kind === 'hue') {
    if (e.key === 'ArrowLeft') setHsv({ h: wrap(cur.h - step) })
    else if (e.key === 'ArrowRight') setHsv({ h: wrap(cur.h + step) })
    else if (e.key === 'Home') setHsv({ h: 0 })
    else if (e.key === 'End') setHsv({ h: 359 })
    else return
  } else {
    if (e.key === 'ArrowLeft') setHsv({ s: pct(cur.s * 100 - step) })
    else if (e.key === 'ArrowRight') setHsv({ s: pct(cur.s * 100 + step) })
    else if (e.key === 'ArrowUp') setHsv({ v: pct(cur.v * 100 + step) })
    else if (e.key === 'ArrowDown') setHsv({ v: pct(cur.v * 100 - step) })
    else return
  }
  e.preventDefault()
  e.stopPropagation()
  commitSoon()
}

const wrap = (h: number): number => ((h % 360) + 360) % 360

// ---------- 色值框 ----------
/** 从外部给定的 hex 起算（色值框、色板共用）：色相轨与取色区读数一起跟上 */
function applyHex(next: string): void {
  if (next === draft.value) return
  draft.value = next
  hsv.value = toHsv(next)
  emit('update:modelValue', next)
}

function onHexInput(): void {
  const raw = hexText.value.trim()
  if (!HEX_RE.test(raw)) return
  applyHex(normalize(raw))
}

function onHexCommit(): void {
  const valid =
    HEX_RE.test(hexText.value.trim()) &&
    normalize(hexText.value) === draft.value
  // 没敲对（或敲了别的口径的串）就把框收回当前色，别让一个坏串当既成事实留在界面上
  hexText.value = draft.value
  if (valid) commit()
}

function pickPreset(hex: string): void {
  applyHex(hex)
  commit()
}

// ---------- 开合 ----------
async function show(): Promise<void> {
  if (props.disabled || open.value) return
  committed = draft.value
  open.value = true
  const rect = triggerEl.value?.getBoundingClientRect()
  position.value = {
    left: rect ? `${rect.left}px` : '0px',
    top: rect ? `${rect.bottom + 6}px` : '0px',
    visibility: 'hidden',
  }
  await nextTick()
  if (!open.value || !panelEl.value || !triggerEl.value) return
  const anchor = triggerEl.value.getBoundingClientRect()
  const box = panelEl.value.getBoundingClientRect()
  const gap = 6
  const below = anchor.bottom + gap
  const above = anchor.top - box.height - gap
  const y =
    below + box.height > window.innerHeight - 8 && above >= 8 ? above : below
  position.value = {
    left: `${Math.max(8, Math.min(anchor.left, window.innerWidth - box.width - 8))}px`,
    top: `${Math.max(8, Math.min(y, window.innerHeight - box.height - 8))}px`,
    visibility: 'visible',
  }
}

function close(restoreFocus = false): void {
  if (!open.value) return
  open.value = false
  area = null
  // 离开面板的每种方式都落在你刚才看到的那格颜色上：撤销/切片段那类宿主回写走 watch，
  // 这里不该把草稿倒退回打开前的值，否则点完外面颜色就"没改"了
  commit()
  if (restoreFocus) triggerEl.value?.focus()
}

function toggle(): void {
  if (open.value) close(true)
  else void show()
}

function onPanelKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  // 面板嵌在弹窗里时 Esc 只收这一层，不连带关掉宿主弹窗
  e.preventDefault()
  e.stopPropagation()
  close(true)
}

function onOutside(e: Event): void {
  const target = e.target
  if (!open.value || !(target instanceof Node)) return
  if (rootEl.value?.contains(target) || panelEl.value?.contains(target)) return
  close()
}

function onScroll(e: Event): void {
  if (!(e.target instanceof Node) || !panelEl.value?.contains(e.target)) close()
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close()
  },
)

const onWindowResize = (): void => close()

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('click', onOutside, true)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('scroll', onScroll, true)
})

onBeforeUnmount(() => {
  // 只撤表不冲账：宿主正在拆面板，此刻补发一枚 change 会把写法打进它正在关的那份文档
  flushDeferred()
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('click', onOutside, true)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('scroll', onScroll, true)
})
</script>

<template>
  <div ref="rootEl" class="u-color" :class="attrs.class" :style="attrs.style">
    <button
      ref="triggerEl"
      type="button"
      class="u-color-trigger"
      :class="{ 'is-swatch': swatch, 'is-open': open }"
      :disabled="disabled"
      :title="swatch ? panelName : undefined"
      aria-haspopup="dialog"
      :aria-expanded="open"
      v-bind="triggerAttrs"
      @click="toggle"
    >
      <span class="u-color-chip" :style="chipStyle" aria-hidden="true" />
      <span v-if="!swatch" class="u-color-text">{{ draft }}</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="panelEl"
        class="u-color-panel"
        role="dialog"
        :aria-label="panelName"
        :style="position"
        @pointerdown.stop
        @keydown="onPanelKey"
      >
        <div
          class="u-color-sv"
          :style="{ backgroundColor: svBackground }"
          role="group"
          tabindex="0"
          aria-label="饱和度与明度（方向键微调，Shift 加大步长）"
          @pointerdown="onDown($event, 'sv')"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
          @keydown="onAreaKey($event, 'sv')"
        >
          <span class="u-color-knob" :style="knobStyle" aria-hidden="true" />
        </div>

        <div
          class="u-color-hue"
          role="slider"
          tabindex="0"
          aria-label="色相"
          :aria-valuemin="0"
          :aria-valuemax="359"
          :aria-valuenow="hueValue"
          :aria-valuetext="`${hueValue} 度`"
          @pointerdown="onDown($event, 'hue')"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
          @keydown="onAreaKey($event, 'hue')"
        >
          <span class="u-color-knob" :style="hueStyle" aria-hidden="true" />
        </div>

        <div class="u-color-foot">
          <label class="u-color-hex">
            <span class="u-color-hex-label">色值</span>
            <input
              v-model="hexText"
              type="text"
              spellcheck="false"
              autocomplete="off"
              maxlength="7"
              aria-label="色值（#rrggbb）"
              @input="onHexInput"
              @change="onHexCommit"
              @keydown.enter.prevent="onHexCommit"
            />
          </label>
          <span class="u-color-preview" :style="chipStyle" aria-hidden="true" />
        </div>

        <div class="u-color-presets" role="group" aria-label="常用色">
          <button
            v-for="p in PRESETS"
            :key="p"
            type="button"
            class="u-color-preset"
            :class="{ 'is-current': p === draft }"
            :style="{ background: p }"
            :title="p"
            :aria-label="`取色 ${p}`"
            @click="pickPreset(p)"
          />
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.u-color {
  display: inline-flex;
  width: 100%;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
  vertical-align: middle;
}

/* ---------- 触发器：色块 + 色值，承接口与下拉、日期同款（卯槽深） ---------- */
.u-color-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  min-height: 30px;
  padding: 3px 8px;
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
    box-shadow 0.15s;
}

.u-color-trigger:hover {
  border-color: rgb(99 102 241 / 45%);
}

.u-color-trigger:focus-visible,
.u-color-trigger.is-open {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(99 102 241 / 26%);
}

.u-color-trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* 色块档：整枚按钮就是那块颜色，只留描边把边界撑出来 */
.u-color-trigger.is-swatch {
  gap: 0;
  padding: 2px;
}

.u-color-trigger.is-swatch .u-color-chip {
  width: 100%;
  min-height: 22px;
  border-radius: 5px;
}

.u-color-chip {
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 18%);
}

.u-color-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 0.02em;
}

/* ---------- 弹层：固定定位挂在 body，宿主面板的 overflow 裁不到它 ---------- */
.u-color-panel {
  position: fixed;
  z-index: 130;
  width: 218px;
  max-width: calc(100vw - 16px);
  padding: 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--panel-2);
  box-shadow: var(--shadow-lg);
  animation: u-color-in 0.12s ease-out;
}

@keyframes u-color-in {
  from {
    opacity: 0;
  }
}

/* ---------- 饱和·明度区：底色是纯饱和色，两层渐变叠出白→色→黑 ---------- */
.u-color-sv {
  position: relative;
  height: 118px;
  border-radius: 8px;
  outline: none;
  cursor: crosshair;
  touch-action: none;
  background-image:
    linear-gradient(90deg, #fff, rgb(255 255 255 / 0%)),
    linear-gradient(180deg, rgb(0 0 0 / 0%), #000);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 12%);
}

.u-color-sv:focus-visible {
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 12%),
    0 0 0 2px var(--accent);
}

/* ---------- 色相轨 ---------- */
.u-color-hue {
  position: relative;
  height: 12px;
  margin-top: 10px;
  border-radius: 999px;
  outline: none;
  cursor: pointer;
  touch-action: none;
  background-image: linear-gradient(
    90deg,
    #f00 0%,
    #ff0 17%,
    #0f0 33%,
    #0ff 50%,
    #00f 67%,
    #f0f 83%,
    #f00 100%
  );
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 12%);
}

.u-color-hue:focus-visible {
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 12%),
    0 0 0 2px var(--accent);
}

.u-color-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 14px;
  height: 14px;
  transform: translate(-50%, -50%);
  border: 2px solid #fff;
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 55%);
  pointer-events: none;
}

.u-color-sv .u-color-knob {
  border-radius: 3px;
}

/* ---------- 色值 + 当前色 ---------- */
.u-color-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}

.u-color-hex {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.u-color-hex-label {
  flex: none;
  font-size: 11.5px;
  color: var(--text-3);
}

.u-color-hex input {
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--code-bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
  text-transform: lowercase;
}

.u-color-preview {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 22%);
}

/* ---------- 常用色 ---------- */
.u-color-presets {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 5px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--border);
}

.u-color-preset {
  width: 100%;
  aspect-ratio: 1;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 18%);
  transition: transform 0.12s;
}

.u-color-preset:hover {
  transform: scale(1.08);
}

.u-color-preset.is-current {
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 18%),
    0 0 0 2px var(--accent);
}

@media (pointer: coarse) {
  .u-color-trigger {
    min-height: 44px;
  }

  .u-color-preset {
    min-height: 28px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .u-color-trigger,
  .u-color-preset {
    transition: none;
  }

  .u-color-preset:hover {
    transform: none;
  }

  .u-color-panel {
    animation: none;
  }
}
</style>
