<script setup lang="ts">
/**
 * 多轨预览舞台：按播放头对齐当前片段，底层视频 + 叠加层 + 文字层叠渲染。
 * 仅在播放头落入片段区间内时渲染该层；视频元素随播放头 seek 同步。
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
    if (track.kind !== kind) continue
    for (const clip of track.clips)
      if (isActive(clip)) out.push({ track, clip })
  }
  return out
}

const videoLayers = computed(() => activeOf('video'))
const overlayLayers = computed(() => activeOf('overlay'))
const textLayers = computed(() =>
  activeOf('text').filter((x) => !x.track.muted),
)
const activeVideo = computed<ActiveClip | null>(() =>
  videoLayers.value.length
    ? videoLayers.value[videoLayers.value.length - 1]!
    : null,
)
const visibleOverlays = computed(() =>
  overlayLayers.value.filter((x) => !x.track.muted),
)
const visibleVideo = computed(() =>
  activeVideo.value && !activeVideo.value.track.muted
    ? activeVideo.value
    : null,
)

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

// ---- 视频元素同步 ----
const mainVideoEl = ref<HTMLVideoElement | null>(null)
const overlayVideoEls = new Map<string, HTMLVideoElement>()

function setOverlayVideo(id: string, el: unknown): void {
  if (el) overlayVideoEls.set(id, el as HTMLVideoElement)
  else overlayVideoEls.delete(id)
}

function syncOne(
  el: HTMLVideoElement | null | undefined,
  clip: EditClip | undefined,
): void {
  if (!el || !clip) return
  if (el.readyState < 1) return
  const offset = Math.max(
    0,
    Math.min(clipDur(clip), props.playhead - clip.startSec),
  )
  const desired = clip.inSec + offset
  const maxT = Number.isFinite(el.duration)
    ? Math.max(0, el.duration - 0.02)
    : desired
  const target = Math.max(0, Math.min(desired, maxT))
  if (Math.abs(el.currentTime - target) > (props.playing ? 0.35 : 0.05)) {
    try {
      el.currentTime = target
    } catch {
      /* 元数据尚未就绪时忽略，loadedmetadata 会再次同步 */
    }
  }
  if (props.playing) {
    if (el.paused) void el.play().catch(() => undefined)
  } else if (!el.paused) {
    el.pause()
  }
}

function syncMedia(): void {
  syncOne(mainVideoEl.value, visibleVideo.value?.clip)
  for (const o of visibleOverlays.value) {
    if (isVideoClip(o.clip)) syncOne(overlayVideoEls.get(o.clip.id), o.clip)
  }
}

watch(
  [() => props.playhead, () => props.playing, visibleVideo, visibleOverlays],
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
  mainVideoEl.value?.pause()
  for (const el of overlayVideoEls.values()) el.pause()
  overlayVideoEls.clear()
})
</script>

<template>
  <div ref="stageEl" class="pv-stage">
    <div class="pv-frame" :style="{ aspectRatio: `${width} / ${height}` }">
      <div class="pv-bg" />
      <template v-if="visibleVideo">
        <img
          v-if="!isVideoClip(visibleVideo.clip)"
          :key="`img-${visibleVideo.clip.id}`"
          class="pv-main"
          :src="assetUrl(visibleVideo.clip.assetId)"
          alt="画面预览"
        />
        <video
          v-else
          :key="`vid-${visibleVideo.clip.id}`"
          ref="mainVideoEl"
          class="pv-main"
          :src="assetUrl(visibleVideo.clip.assetId)"
          playsinline
          muted
          preload="auto"
          @loadedmetadata="syncMedia"
          @canplay="syncMedia"
        />
      </template>
      <div v-else class="pv-empty">当前播放头无画面</div>

      <div
        v-for="o in visibleOverlays"
        :key="o.clip.id"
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
          :ref="(el) => setOverlayVideo(o.clip.id, el)"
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
        :key="t.clip.id"
        class="pv-text"
        :class="t.clip.style?.align ?? 'bottom'"
        :style="textStyle(t.clip)"
      >
        {{ t.clip.text }}
      </div>
    </div>
  </div>
</template>
