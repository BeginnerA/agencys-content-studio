<script setup lang="ts">
/**
 * 多轨预览舞台：按播放头对齐当前片段，视频层（同序叠放）+ 叠加层 + 文字层 + 音频同步播放。
 * 仅在播放头落入片段区间内时渲染该层；视频/音频元素随播放头 seek 同步，
 * 音频音量按片段 volume 与淡入淡出包络实时换算（预览上限钳到 1，与成片渲染的 0–2 增益范围区分）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Asset, EditClip, EditDoc, EditTrack } from '../../lib/types'
import { clipDur, clipEnd } from './timeline-ops'

const props = defineProps<{
  doc: EditDoc
  width: number
  height: number
  playhead: number
  playing: boolean
  assets: Record<number, Asset>
}>()

interface ActiveClip {
  track: EditTrack
  clip: EditClip
}

const stageEl = ref<HTMLDivElement | null>(null)
const stageWidth = ref(320)
let resizeObs: ResizeObserver | null = null

const scale = computed(() =>
  props.width > 0 ? stageWidth.value / props.width : 1,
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
  if (stageEl.value) {
    stageWidth.value = stageEl.value.clientWidth || 320
    resizeObs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 0) stageWidth.value = w
    })
    resizeObs.observe(stageEl.value)
  }
})
onBeforeUnmount(() => {
  resizeObs?.disconnect()
  resizeObs = null
  for (const el of videoEls.values()) el.pause()
  for (const el of audioEls.values()) el.pause()
  videoEls.clear()
  audioEls.clear()
})
</script>

<template>
  <div ref="stageEl" class="pv-stage">
    <div class="pv-frame" :style="{ aspectRatio: `${width} / ${height}` }">
      <div class="pv-bg" />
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
        class="pv-text"
        :class="t.clip.style?.align ?? 'bottom'"
        :style="textStyle(t.clip)"
      >
        {{ t.clip.text }}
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
