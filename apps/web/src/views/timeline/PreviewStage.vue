<script setup lang="ts">
/**
 * 多轨预览舞台：按播放头对齐当前片段，视频层（同序叠放）+ 叠加层 + 文字层 + 音频同步播放。
 * 仅在播放头落入片段区间内时渲染该层；视频/音频元素随播放头 seek 同步，
 * 音频音量按片段 volume 与淡入淡出包络实时换算（预览上限钳到 1，与成片渲染的 0–2 增益范围区分）。
 * 选中文字片段后可在画面上直接拖动摆位、拖四角柄缩放字号（写回 style.x/y 归一化中心坐标与 fontSize）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  Asset,
  EditClip,
  EditDoc,
  EditTextStyle,
  EditTrack,
} from '../../lib/types'
import type { EditorFitMode } from './timeline-presets'
import { clipDur, clipEnd } from './timeline-ops'

const props = withDefaults(
  defineProps<{
    doc: EditDoc
    width: number
    height: number
    playhead: number
    playing: boolean
    assets: Record<number, Asset>
    fit?: EditorFitMode
    selection?: { trackId: string; clipId: string } | null
    beginTextEdit?: () => void
    updateTextStyle?: (patch: Partial<EditTextStyle>) => void
    endTextEdit?: () => void
  }>(),
  { fit: 'fit', selection: null },
)

const emit = defineEmits<{
  selectText: [trackId: string, clipId: string]
  clearSelection: []
}>()

interface ActiveClip {
  track: EditTrack
  clip: EditClip
}

const frameEl = ref<HTMLDivElement | null>(null)
/** 画面盒的实际渲染宽度——字幕字号与描边按它换算，不能取舞台宽度：
 *  舞台比画面宽时（竖屏素材），按舞台算会把字放大到素材之外 */
const frameWidth = ref(320)
let resizeObs: ResizeObserver | null = null

/** 画幅比（宽 ÷ 高）：画面盒的等比适配由 CSS 用舞台高度乘这个数反算宽度，
 *  缺高度时退回 16:9 而不是留空，否则画面盒会夹成零宽 */
const arRatio = computed(() =>
  props.height > 0 ? (props.width / props.height).toFixed(4) : '1.7778',
)

const scale = computed(() =>
  props.width > 0 ? frameWidth.value / props.width : 1,
)

function isActive(clip: EditClip): boolean {
  const end = clipEnd(clip)
  return props.playhead >= clip.startSec - 1e-4 && props.playhead < end - 1e-4
}

function activeOf(kind: EditTrack['kind']): ActiveClip[] {
  const out: ActiveClip[] = []
  for (const track of props.doc.tracks) {
    if (track.kind !== kind || track.muted) continue
    for (const clip of track.clips)
      if (isActive(clip)) out.push({ track, clip })
  }
  return out
}

const videoLayers = computed(() => activeOf('video'))
const overlayLayers = computed(() => activeOf('overlay'))
const textLayers = computed(() => activeOf('text'))
const audioLayers = computed(() => activeOf('audio'))

function layerKey(layer: ActiveClip): string {
  return `${layer.track.kind}:${layer.track.id}:${layer.clip.id}`
}

function assetOf(clip: EditClip): Asset | undefined {
  return clip.assetId !== null ? props.assets[clip.assetId] : undefined
}

function assetUrl(assetId: number | null): string {
  return assetId !== null ? `/api/v1/assets/${assetId}/file` : ''
}

function isVideoClip(clip: EditClip): boolean {
  return assetOf(clip)?.kind === 'video'
}

function overlayStyle(clip: EditClip) {
  const tf = clip.transform
  if (!tf || props.width <= 0 || props.height <= 0)
    return { left: '0', top: '0', width: '100%', height: '100%', opacity: 1 }
  return {
    left: `${(tf.x / props.width) * 100}%`,
    top: `${(tf.y / props.height) * 100}%`,
    width: `${(tf.w / props.width) * 100}%`,
    height: `${(tf.h / props.height) * 100}%`,
    opacity: tf.opacity,
  }
}

function textStyle(clip: EditClip) {
  const st = clip.style ?? {}
  const basePx = st.fontSize ?? Math.max(16, Math.round(props.height * 0.05))
  const outline =
    st.outlineWidth ?? Math.max(1, Math.round(props.height * 0.0009))
  return {
    fontSize: `${Math.max(8, basePx * scale.value)}px`,
    color: st.color ?? '#ffffff',
    webkitTextStroke: `${Math.max(0.5, outline * scale.value)}px ${st.outlineColor ?? '#000000'}`,
  }
}

// ---- 文字层自由摆位 / 缩放 ----
function isSelectedText(layer: ActiveClip): boolean {
  return (
    props.selection?.trackId === layer.track.id &&
    props.selection?.clipId === layer.clip.id
  )
}

function alignYRatio(align?: EditTextStyle['align']): number {
  if (align === 'top') return 0.06
  if (align === 'center') return 0.5
  return 0.94
}

function hasFreePos(clip: EditClip): boolean {
  const st = clip.style ?? {}
  return st.x !== undefined || st.y !== undefined
}

/** 自由位置：left/top 是文字块中心的归一化百分比，由 CSS translate(-50%,-50%) 居中 */
function textPosStyle(clip: EditClip): Record<string, string> {
  const st = clip.style ?? {}
  if (st.x === undefined && st.y === undefined) return {}
  const x = st.x ?? 0.5
  const y = st.y ?? alignYRatio(st.align)
  return { left: `${x * 100}%`, top: `${y * 100}%` }
}

interface TextDragState {
  mode: 'move' | 'resize'
  startClientX: number
  startClientY: number
  startX: number
  startY: number
  startFont: number
  rect: DOMRect
  centerClientX: number
  centerClientY: number
  startDist: number
  moved: boolean
}

let textDrag: TextDragState | null = null

function roundNorm(v: number): number {
  return Math.round(v * 10000) / 10000
}

function onTextPointerDown(
  ev: PointerEvent,
  layer: ActiveClip,
  mode: 'move' | 'resize',
): void {
  if (ev.button !== 0) return
  const frame = frameEl.value
  if (!frame) return
  emit('selectText', layer.track.id, layer.clip.id)
  if (layer.track.locked) return
  const targetEl = ev.currentTarget as HTMLElement | null
  // 点角柄时事件源是柄本身，盒心仍取文字盒，否则缩放会从角上起算导致位置与字号一起跳
  const boxEl =
    (targetEl?.closest('.pv-text') as HTMLElement | null) ?? targetEl
  const rect = frame.getBoundingClientRect()
  if (!boxEl || rect.width <= 0 || rect.height <= 0) return
  const boxRect = boxEl.getBoundingClientRect()
  // 未自由摆位时按当前对齐渲染出的实际盒心折算坐标，首次拖动不跳位
  const rawX = (boxRect.left + boxRect.width / 2 - rect.left) / rect.width
  const rawY = (boxRect.top + boxRect.height / 2 - rect.top) / rect.height
  const startX = Math.max(0, Math.min(1, rawX))
  const startY = Math.max(0, Math.min(1, rawY))
  const centerClientX = rect.left + startX * rect.width
  const centerClientY = rect.top + startY * rect.height
  const st = layer.clip.style ?? {}
  textDrag = {
    mode,
    startClientX: ev.clientX,
    startClientY: ev.clientY,
    startX,
    startY,
    startFont: st.fontSize ?? Math.max(16, Math.round(props.height * 0.05)),
    rect,
    centerClientX,
    centerClientY,
    startDist: Math.max(
      6,
      Math.hypot(ev.clientX - centerClientX, ev.clientY - centerClientY),
    ),
    moved: false,
  }
  window.addEventListener('pointermove', onTextPointerMove)
  window.addEventListener('pointerup', onTextPointerUp)
  window.addEventListener('pointercancel', onTextPointerUp)
}

function onTextPointerMove(ev: PointerEvent): void {
  const st = textDrag
  if (!st) return
  const dxPx = ev.clientX - st.startClientX
  const dyPx = ev.clientY - st.startClientY
  if (!st.moved) {
    if (Math.abs(dxPx) < 2 && Math.abs(dyPx) < 2) return
    st.moved = true
    props.beginTextEdit?.()
  }
  if (st.mode === 'move') {
    const x = Math.max(0, Math.min(1, st.startX + dxPx / st.rect.width))
    const y = Math.max(0, Math.min(1, st.startY + dyPx / st.rect.height))
    props.updateTextStyle?.({ x: roundNorm(x), y: roundNorm(y) })
  } else {
    const dist = Math.hypot(
      ev.clientX - st.centerClientX,
      ev.clientY - st.centerClientY,
    )
    const k = dist / st.startDist
    const fs = Math.max(8, Math.min(500, Math.round(st.startFont * k)))
    props.updateTextStyle?.({
      fontSize: fs,
      x: roundNorm(st.startX),
      y: roundNorm(st.startY),
    })
  }
}

function onTextPointerUp(): void {
  window.removeEventListener('pointermove', onTextPointerMove)
  window.removeEventListener('pointerup', onTextPointerUp)
  window.removeEventListener('pointercancel', onTextPointerUp)
  const moved = textDrag?.moved ?? false
  textDrag = null
  if (moved) props.endTextEdit?.()
}

// ---- 媒体元素同步 ----
const videoEls = new Map<string, HTMLVideoElement>()
const audioEls = new Map<string, HTMLAudioElement>()

function setVideoEl(key: string, el: unknown): void {
  if (el) videoEls.set(key, el as HTMLVideoElement)
  else videoEls.delete(key)
}

function setAudioEl(id: string, el: unknown): void {
  if (el) audioEls.set(id, el as HTMLAudioElement)
  else audioEls.delete(id)
}

function clampToClip(clip: EditClip, el: HTMLMediaElement): number {
  const offset = Math.max(
    0,
    Math.min(clipDur(clip), props.playhead - clip.startSec),
  )
  const desired = clip.inSec + offset
  const maxT = Number.isFinite(el.duration)
    ? Math.max(0, el.duration - 0.02)
    : desired
  return Math.max(0, Math.min(desired, maxT))
}

function applyPlayback(el: HTMLMediaElement): void {
  if (props.playing) {
    if (el.paused) void el.play().catch(() => undefined)
  } else if (!el.paused) {
    el.pause()
  }
}

function syncVideo(el: HTMLVideoElement, clip: EditClip): void {
  if (el.readyState < 1) return
  const target = clampToClip(clip, el)
  if (Math.abs(el.currentTime - target) > (props.playing ? 0.35 : 0.05)) {
    try {
      el.currentTime = target
    } catch {
      /* 元数据尚未就绪时忽略，loadedmetadata 会再次同步 */
    }
  }
  applyPlayback(el)
}

/** 音频预览增益：片段音量 × 淡入/淡出包络，浏览器音量上限为 1 */
function previewGain(clip: EditClip): number {
  const dur = clipDur(clip)
  const offset = Math.max(0, Math.min(dur, props.playhead - clip.startSec))
  let gain = clip.volume ?? 1
  const fadeIn = Math.min(clip.fadeInSec ?? 0, dur)
  const fadeOut = Math.min(clip.fadeOutSec ?? 0, Math.max(0, dur - fadeIn))
  const remaining = Math.max(0, dur - offset)
  if (fadeIn > 0 && offset < fadeIn) gain *= offset / fadeIn
  if (fadeOut > 0 && remaining < fadeOut) gain *= remaining / fadeOut
  return Math.max(0, Math.min(1, gain))
}

function syncAudio(el: HTMLAudioElement, clip: EditClip): void {
  el.volume = previewGain(clip)
  if (el.readyState >= 1) {
    const target = clampToClip(clip, el)
    if (Math.abs(el.currentTime - target) > (props.playing ? 0.35 : 0.05)) {
      try {
        el.currentTime = target
      } catch {
        /* 元数据尚未就绪时忽略 */
      }
    }
  }
  applyPlayback(el)
}

function syncMedia(): void {
  const activeVideo = new Map<string, ActiveClip>()
  for (const layer of videoLayers.value) activeVideo.set(layerKey(layer), layer)
  for (const layer of overlayLayers.value)
    activeVideo.set(layerKey(layer), layer)
  for (const [key, el] of videoEls) {
    const layer = activeVideo.get(key)
    if (!layer) {
      el.pause()
      videoEls.delete(key)
      continue
    }
    if (isVideoClip(layer.clip)) syncVideo(el, layer.clip)
  }
  const activeAudio = new Map<string, EditClip>()
  for (const layer of audioLayers.value)
    activeAudio.set(layer.clip.id, layer.clip)
  for (const [id, el] of audioEls) {
    const clip = activeAudio.get(id)
    if (!clip) {
      el.pause()
      audioEls.delete(id)
      continue
    }
    syncAudio(el, clip)
  }
}

watch(
  [
    () => props.playhead,
    () => props.playing,
    videoLayers,
    overlayLayers,
    audioLayers,
  ],
  () => void nextTick(syncMedia),
  { flush: 'post' },
)

onMounted(() => {
  if (frameEl.value) {
    frameWidth.value = frameEl.value.clientWidth || 320
    resizeObs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 0) frameWidth.value = w
    })
    resizeObs.observe(frameEl.value)
  }
})
onBeforeUnmount(() => {
  resizeObs?.disconnect()
  resizeObs = null
  window.removeEventListener('pointermove', onTextPointerMove)
  window.removeEventListener('pointerup', onTextPointerUp)
  window.removeEventListener('pointercancel', onTextPointerUp)
  textDrag = null
  for (const el of videoEls.values()) el.pause()
  for (const el of audioEls.values()) el.pause()
  videoEls.clear()
  audioEls.clear()
})
</script>

<template>
  <div class="pv-stage" :class="fit === 'fill' ? 'pv-fill' : 'pv-fit'">
    <div ref="frameEl" class="pv-frame" :style="{ '--pv-ar': arRatio }">
      <div class="pv-bg" @pointerdown.self="emit('clearSelection')" />
      <template v-for="layer in videoLayers" :key="`v-${layerKey(layer)}`">
        <img
          v-if="!isVideoClip(layer.clip)"
          class="pv-main"
          :src="assetUrl(layer.clip.assetId)"
          alt="画面预览"
        />
        <video
          v-else
          :ref="(el) => setVideoEl(layerKey(layer), el)"
          class="pv-main"
          :src="assetUrl(layer.clip.assetId)"
          playsinline
          muted
          preload="auto"
          @loadedmetadata="syncMedia"
          @canplay="syncMedia"
        />
      </template>
      <div v-if="videoLayers.length === 0" class="pv-empty">
        当前播放头无画面
      </div>

      <div
        v-for="o in overlayLayers"
        :key="`o-${layerKey(o)}`"
        class="pv-layer"
        :style="overlayStyle(o.clip)"
      >
        <img
          v-if="!isVideoClip(o.clip)"
          :src="assetUrl(o.clip.assetId)"
          alt="叠加层"
        />
        <video
          v-else
          :ref="(el) => setVideoEl(layerKey(o), el)"
          :src="assetUrl(o.clip.assetId)"
          playsinline
          muted
          preload="auto"
          @loadedmetadata="syncMedia"
          @canplay="syncMedia"
        />
      </div>

      <div
        v-for="t in textLayers"
        :key="`t-${layerKey(t)}`"
        class="pv-text-wrap"
        :class="[t.clip.style?.align ?? 'bottom', { free: hasFreePos(t.clip) }]"
        :style="textPosStyle(t.clip)"
      >
        <div
          class="pv-text"
          :class="{
            selected: isSelectedText(t),
            locked: t.track.locked,
          }"
          :style="textStyle(t.clip)"
          @pointerdown.stop="onTextPointerDown($event, t, 'move')"
        >
          <span class="pv-text-inner">{{ t.clip.text }}</span>
          <template v-if="isSelectedText(t)">
            <span
              class="pv-sel-handle nw"
              title="拖动缩放字号"
              @pointerdown.stop="onTextPointerDown($event, t, 'resize')"
            />
            <span
              class="pv-sel-handle ne"
              title="拖动缩放字号"
              @pointerdown.stop="onTextPointerDown($event, t, 'resize')"
            />
            <span
              class="pv-sel-handle sw"
              title="拖动缩放字号"
              @pointerdown.stop="onTextPointerDown($event, t, 'resize')"
            />
            <span
              class="pv-sel-handle se"
              title="拖动缩放字号"
              @pointerdown.stop="onTextPointerDown($event, t, 'resize')"
            />
          </template>
        </div>
      </div>

      <audio
        v-for="a in audioLayers"
        :key="`a-${a.clip.id}`"
        :ref="(el) => setAudioEl(a.clip.id, el)"
        class="pv-audio"
        :src="assetUrl(a.clip.assetId)"
        preload="auto"
        @loadedmetadata="syncMedia"
        @canplay="syncMedia"
      />
    </div>
  </div>
</template>
