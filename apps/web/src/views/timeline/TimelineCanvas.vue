<script setup lang="ts">
/**
 * 时间轴画布：时间标尺 + 播放头 + 左侧轨道头 + 右侧片段块。
 * 拖拽/拉边只负责指针换算，几何约束与命令由编辑器传入的 beginClipDrag / dragClipBy / endClipDrag 执行。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type {
  Asset,
  EditClip,
  EditDoc,
  EditTrack,
  EditTrackKind,
} from '../../lib/types'
import type { DragMode } from './use-timeline-editor'
import {
  clipDur,
  clipEnd,
  docTotalSec,
  fmtRulerClock,
  fmtShortTime,
  sortedClips,
} from './timeline-ops'

const props = defineProps<{
  doc: EditDoc
  fps: number
  assets: Record<number, Asset>
  playhead: number
  playing: boolean
  pxPerSec: number
  selection: { trackId: string; clipId: string } | null
  dragging: { trackId: string; clipId: string; mode: DragMode } | null
  beginClipDrag: (trackId: string, clipId: string, mode: DragMode) => boolean
  dragClipBy: (deltaSec: number, targetTrackId?: string) => void
  endClipDrag: () => void
}>()

const emit = defineEmits<{
  select: [trackId: string, clipId: string]
  clearSelection: []
  seek: [sec: number]
  addTrack: [kind: EditTrackKind]
  removeTrack: [trackId: string]
  renameTrack: [trackId: string, name: string]
  toggleMute: [trackId: string]
  toggleLock: [trackId: string]
  fitZoom: [px: number]
}>()

const ADD_KINDS: Array<{ kind: EditTrackKind; icon: string; title: string }> = [
  { kind: 'video', icon: 'video', title: '添加视频轨' },
  { kind: 'overlay', icon: 'layers', title: '添加叠加轨' },
  { kind: 'text', icon: 'doc', title: '添加字幕轨' },
  { kind: 'audio', icon: 'music', title: '添加音频轨' },
]

const scrollEl = ref<HTMLDivElement | null>(null)
const rulerEl = ref<HTMLDivElement | null>(null)
const headsEl = ref<HTMLDivElement | null>(null)

/**
 * 轨道竖滚时同步左侧标签列的偏移。
 * 两列是同一条 flex 行的兄弟盒子，只有 .tl-scroll 带滚动条（.tl-heads 是 overflow: hidden，
 * 仍可被脚本滚），不同步就会出现「下面的轨道行看得见、轨道名看不见」。
 */
function onLanesScroll() {
  const from = scrollEl.value
  const to = headsEl.value
  if (from && to && to.scrollTop !== from.scrollTop)
    to.scrollTop = from.scrollTop
}

const totalSec = computed(() => docTotalSec(props.doc))
const spanSec = computed(() => Math.max(10, totalSec.value + 4))
const timelineWidth = computed(() =>
  Math.max(400, Math.ceil(spanSec.value * props.pxPerSec)),
)

const TICK_MAJORS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
const majorStep = computed(
  () => TICK_MAJORS.find((s) => s * props.pxPerSec >= 56) ?? 600,
)

/** 标尺刻度：主刻度落整秒（mm:ss），主步长为 1 秒时中点补一枚帧数标签（如 30fps 的 15f） */
const ticks = computed(() => {
  const step = majorStep.value
  const half = step / 2
  const out: Array<{
    sec: number
    left: number
    label: string
    major: boolean
  }> = []
  const count = Math.floor(spanSec.value / half + 1e-6)
  for (let i = 0; i <= count; i += 1) {
    const t = i * half
    const sec = Math.round(t * 1000) / 1000
    const major = i % 2 === 0
    out.push({
      sec,
      left: t * props.pxPerSec,
      label: major ? fmtRulerClock(sec) : minorTickLabel(t),
      major,
    })
  }
  return out
})

function minorTickLabel(sec: number): string {
  if (majorStep.value > 1) return ''
  const totalFrames = sec * props.fps
  const rounded = Math.round(totalFrames)
  if (Math.abs(totalFrames - rounded) < 1e-6 && rounded > 0)
    return `${rounded}f`
  return `${sec}s`
}

function clipThumb(track: EditTrack, clip: EditClip): string | null {
  if (track.kind === 'audio' || track.kind === 'text') return null
  const asset = clip.assetId !== null ? props.assets[clip.assetId] : undefined
  if (!asset) return null
  return asset.urls.thumb ?? (asset.kind === 'image' ? asset.urls.file : null)
}

function clipStyle(track: EditTrack, clip: EditClip): Record<string, string> {
  const style: Record<string, string> = {
    left: `${clip.startSec * props.pxPerSec}px`,
    width: `${Math.max(6, clipDur(clip) * props.pxPerSec)}px`,
  }
  const thumb = clipThumb(track, clip)
  if (thumb) {
    style['backgroundImage'] =
      `linear-gradient(rgb(15 23 42 / 45%), rgb(15 23 42 / 55%)), url("${thumb}")`
    style['backgroundSize'] = 'cover'
    style['backgroundPosition'] = 'center'
    style['backgroundColor'] = '#1e293b'
  }
  return style
}

/** 缩放以适应整个时间轴（按当前滚动窗宽度反算每秒像素；空文档按 10s 保底） */
function fitZoom(): void {
  const el = scrollEl.value
  if (!el) return
  const usable = Math.max(200, el.clientWidth - 16)
  const span = Math.max(totalSec.value > 0 ? totalSec.value + 0.5 : 10)
  emit('fitZoom', Math.max(10, Math.min(300, Math.floor(usable / span))))
}

defineExpose({ fitZoom })

// 播放时让播放头保持在可视区：越出右缘或左缘时按 20% 视口滚过去
watch(
  () => props.playhead,
  (sec) => {
    if (!props.playing) return
    const el = scrollEl.value
    if (!el) return
    const x = sec * props.pxPerSec
    const left = el.scrollLeft
    const right = left + el.clientWidth
    if (x < left + 16 || x > right - 40) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.2)
    }
  },
)

function clipText(track: EditTrack, clip: EditClip): string {
  if (track.kind === 'text') return clip.text?.trim() || '（空字幕）'
  const asset = clip.assetId !== null ? props.assets[clip.assetId] : undefined
  return (
    asset?.name ?? (clip.assetId !== null ? `资产 #${clip.assetId}` : clip.id)
  )
}

function isSelected(trackId: string, clipId: string): boolean {
  return (
    props.selection?.trackId === trackId && props.selection.clipId === clipId
  )
}

function isDragging(trackId: string, clipId: string): boolean {
  return props.dragging?.trackId === trackId && props.dragging.clipId === clipId
}

function kindIcon(kind: EditTrackKind): string {
  return kind === 'video'
    ? 'video'
    : kind === 'overlay'
      ? 'layers'
      : kind === 'text'
        ? 'doc'
        : 'music'
}

// ---- 片段拖拽 / 裁剪 ----
let drag: { startX: number; mode: DragMode } | null = null

function onClipPointerDown(
  ev: PointerEvent,
  track: EditTrack,
  clip: EditClip,
  mode: DragMode,
): void {
  ev.stopPropagation()
  emit('select', track.id, clip.id)
  if (track.locked || ev.button !== 0) return
  if (!props.beginClipDrag(track.id, clip.id, mode)) return
  drag = { startX: ev.clientX, mode }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
}

/** 指针纵坐标落在哪条轨道行上（与 doc.tracks 按序对齐），用于拖动跨轨 */
function trackAtClientY(clientY: number): string | undefined {
  const scroll = scrollEl.value
  if (!scroll) return undefined
  const rows = Array.from(scroll.querySelectorAll<HTMLElement>('.tl-row'))
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!.getBoundingClientRect()
    if (clientY >= r.top && clientY <= r.bottom) return props.doc.tracks[i]?.id
  }
  return undefined
}

function onWindowPointerMove(ev: PointerEvent): void {
  if (!drag) return
  const targetTrack =
    drag.mode === 'move' ? trackAtClientY(ev.clientY) : undefined
  props.dragClipBy((ev.clientX - drag.startX) / props.pxPerSec, targetTrack)
}

function onWindowPointerUp(): void {
  if (!drag) return
  drag = null
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  props.endClipDrag()
}

// ---- 标尺定位播放头 ----
function rulerSec(ev: PointerEvent): number {
  const el = rulerEl.value
  if (!el) return 0
  const rect = el.getBoundingClientRect()
  return Math.max(0, (ev.clientX - rect.left) / props.pxPerSec)
}

function onRulerDown(ev: PointerEvent): void {
  if (ev.button !== 0) return
  emit('seek', rulerSec(ev))
  window.addEventListener('pointermove', onRulerMove)
  window.addEventListener('pointerup', onRulerUp)
}

function onRulerMove(ev: PointerEvent): void {
  emit('seek', rulerSec(ev))
}

function onRulerUp(): void {
  window.removeEventListener('pointermove', onRulerMove)
  window.removeEventListener('pointerup', onRulerUp)
}

// ---- 播放头拖动（与标尺共用 seek，命中区是一条加宽的透明竖条） ----
const scrubbing = ref(false)

function onScrubUp(): void {
  scrubbing.value = false
  onRulerUp()
}

function onPlayheadDown(ev: PointerEvent): void {
  if (ev.button !== 0) return
  ev.stopPropagation()
  scrubbing.value = true
  emit('seek', rulerSec(ev))
  window.addEventListener('pointermove', onRulerMove)
  window.addEventListener('pointerup', onScrubUp)
}

function onTrackNameChange(trackId: string, ev: Event): void {
  emit('renameTrack', trackId, (ev.target as HTMLInputElement).value)
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointermove', onRulerMove)
  window.removeEventListener('pointerup', onRulerUp)
  window.removeEventListener('pointerup', onScrubUp)
})
</script>

<template>
  <div class="tl-wrap" :class="{ scrubbing }">
    <div ref="headsEl" class="tl-heads">
      <div class="tl-heads-top">
        <span class="tl-heads-title">轨道</span>
        <div class="tl-add-btns">
          <button
            v-for="k in ADD_KINDS"
            :key="k.kind"
            type="button"
            class="tl-ic-btn"
            :title="k.title"
            :aria-label="k.title"
            @click="emit('addTrack', k.kind)"
          >
            <Icon :name="k.icon" :size="13" />
          </button>
        </div>
      </div>
      <div
        v-for="t in doc.tracks"
        :key="t.id"
        class="tl-head"
        :class="{ locked: t.locked, muted: t.muted }"
      >
        <span class="tl-head-kind" :class="`kind-${t.kind}`">
          <Icon :name="kindIcon(t.kind)" :size="13" />
        </span>
        <input
          class="tl-name"
          :value="t.name"
          maxlength="80"
          aria-label="轨道名称"
          @change="onTrackNameChange(t.id, $event)"
        />
        <button
          type="button"
          class="tl-ic-btn"
          :class="{ on: t.muted }"
          :aria-pressed="t.muted"
          :title="t.muted ? '取消静音' : '静音该轨'"
          @click="emit('toggleMute', t.id)"
        >
          <Icon :name="t.muted ? 'speaker-x' : 'speaker-wave'" :size="13" />
        </button>
        <button
          type="button"
          class="tl-ic-btn"
          :class="{ on: t.locked }"
          :aria-pressed="t.locked"
          :title="t.locked ? '解锁该轨' : '锁定该轨'"
          @click="emit('toggleLock', t.id)"
        >
          <Icon :name="t.locked ? 'lock' : 'lock-open'" :size="13" />
        </button>
        <button
          v-if="t.clips.length === 0"
          type="button"
          class="tl-ic-btn"
          title="移除空轨"
          aria-label="移除空轨"
          @click="emit('removeTrack', t.id)"
        >
          <Icon name="trash" :size="12" />
        </button>
      </div>
      <div v-if="doc.tracks.length === 0" class="tl-no-track">
        还没有轨道，点上方图标或从左侧素材添加
      </div>
    </div>

    <div ref="scrollEl" class="tl-scroll" @scroll.passive="onLanesScroll">
      <div class="tl-content" :style="{ width: timelineWidth + 'px' }">
        <div ref="rulerEl" class="tl-ruler" @pointerdown="onRulerDown">
          <div
            v-for="tk in ticks"
            :key="tk.sec"
            class="tl-tick"
            :class="{ major: tk.major }"
            :style="{ left: tk.left + 'px' }"
          >
            <span class="tl-tick-bar" />
            <span v-if="tk.label" class="tl-tick-label">{{ tk.label }}</span>
          </div>
        </div>
        <div class="tl-rows">
          <div
            v-for="t in doc.tracks"
            :key="t.id"
            class="tl-row"
            :class="{ muted: t.muted, locked: t.locked }"
            @pointerdown.self="emit('clearSelection')"
          >
            <div
              v-for="c in sortedClips(t)"
              :key="c.id"
              class="tl-clip"
              :class="[
                `kind-${t.kind}`,
                {
                  selected: isSelected(t.id, c.id),
                  dragging: isDragging(t.id, c.id),
                  muted: t.muted,
                },
              ]"
              :style="clipStyle(t, c)"
              :title="`${c.id} · ${clipDur(c).toFixed(2)}s`"
              @pointerdown="onClipPointerDown($event, t, c, 'move')"
            >
              <span class="tl-clip-label">{{ clipText(t, c) }}</span>
              <span class="tl-clip-dur">{{ fmtShortTime(clipDur(c)) }}</span>
              <button
                v-if="!t.locked"
                type="button"
                class="tl-handle left"
                aria-label="拉左边缘裁剪"
                title="拉左边缘裁剪"
                @pointerdown.stop="
                  onClipPointerDown($event, t, c, 'trim-start')
                "
              />
              <button
                v-if="!t.locked"
                type="button"
                class="tl-handle right"
                aria-label="拉右边缘裁剪"
                title="拉右边缘裁剪"
                @pointerdown.stop="onClipPointerDown($event, t, c, 'trim-end')"
              />
            </div>
          </div>
        </div>
        <div
          class="tl-playhead"
          :style="{ left: playhead * pxPerSec + 'px' }"
          title="按住可拖动播放头"
          @pointerdown="onPlayheadDown"
        >
          <span class="tl-playhead-hit" />
          <span class="tl-playhead-knob" />
          <span class="tl-playhead-line" />
        </div>
      </div>
    </div>
  </div>
</template>
