<script setup lang="ts">
/**
 * 剪辑阶段成片预览：已成片用站内主题化播放器直接可播，多份成片 / 派生画幅可切换；
 * 未成片时显示当前运行进度，不放假播放器。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import VideoPlayer from '../../components/common/VideoPlayer.vue'
import { fmtSize, fmtTime, runStatus } from '../../lib/format'
import type { Run, RunAssetLite, RunStep } from '../../lib/types'

const props = defineProps<{
  runId: number
  assets: RunAssetLite[]
  run: Run | null
  steps: RunStep[]
}>()

const selectedId = ref<number | null>(null)
const now = ref(Date.now())
const timer = window.setInterval(() => {
  now.value = Date.now()
}, 1000)
onBeforeUnmount(() => window.clearInterval(timer))

const finalVideos = computed(() => {
  const vids = props.assets.filter(
    (a) => a.purpose === 'final_video' || a.purpose === 'final_video_derived',
  )
  return [...vids].sort(
    (a, b) =>
      Number(b.purpose === 'final_video') -
        Number(a.purpose === 'final_video') || b.createdAt - a.createdAt,
  )
})

const finalVideo = computed(() => {
  const list = finalVideos.value
  if (!list.length) return null
  return list.find((a) => a.id === selectedId.value) ?? list[0]!
})

watch(finalVideos, (list) => {
  if (
    selectedId.value != null &&
    !list.some((a) => a.id === selectedId.value)
  ) {
    selectedId.value = null
  }
})

const fileUrl = computed(() =>
  finalVideo.value ? `/api/v1/assets/${finalVideo.value.id}/file` : '',
)
const thumbUrl = computed(() =>
  finalVideo.value ? `/api/v1/assets/${finalVideo.value.id}/thumb?v=2` : '',
)
const downloadUrl = computed(() =>
  finalVideo.value ? `${fileUrl.value}?download=1` : '',
)
const aspect = computed(() => {
  const a = finalVideo.value
  if (!a?.width || !a?.height) return '9 / 16'
  return `${a.width} / ${a.height}`
})
const metaLine = computed(() => {
  const a = finalVideo.value
  if (!a) return ''
  return [
    a.width && a.height ? `${a.width}×${a.height}` : null,
    a.duration ? fmtSpan(a.duration * 1000) : null,
    a.fileSize ? fmtSize(a.fileSize) : null,
    a.ext ? a.ext.replace(/^\./, '').toUpperCase() : null,
  ]
    .filter(Boolean)
    .join(' · ')
})

const done = computed(
  () =>
    props.steps.filter(
      (s) => s.status === 'succeeded' || s.status === 'skipped',
    ).length,
)
const total = computed(() => props.steps.length)
const pct = computed(() =>
  total.value ? Math.round((done.value / total.value) * 100) : 0,
)
const currentStep = computed(
  () =>
    props.steps.find((s) => s.status === 'running') ??
    props.steps.find((s) => s.status === 'waiting_input') ??
    null,
)
const failedStep = computed(
  () => props.steps.find((s) => s.status === 'failed') ?? null,
)
const elapsed = computed(() => {
  if (!props.run?.startedAt) return null
  const end = props.run.completedAt ?? now.value
  return end - props.run.startedAt
})

function fmtSpan(ms: number | null): string {
  if (ms === null) return '—'
  const totalSec = Math.round(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const sec = totalSec % 60
  if (h) return `${h}h${String(m).padStart(2, '0')}m`
  if (m) return `${m}m${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}

function fmtHm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function variantLabel(a: RunAssetLite): string {
  if (a.purpose === 'final_video') return '主成片'
  const ratio = a.width && a.height ? `${a.width}:${a.height}` : '派生'
  return `派生 ${ratio}`
}
</script>

<template>
  <section class="panel ed-card">
    <div class="ed-head">
      <div class="ed-title">
        <h2><Icon name="play_circle" :size="15" /> 成片预览</h2>
        <span v-if="finalVideo" class="muted"
          >共 {{ finalVideos.length }} 份</span
        >
      </div>
      <a v-if="finalVideo" class="btn sm" :href="downloadUrl" download>
        <Icon name="download" :size="12" /> 下载成片
      </a>
    </div>

    <template v-if="finalVideo">
      <div class="stage">
        <VideoPlayer
          class="player"
          :src="fileUrl"
          :poster="thumbUrl"
          :style="{ aspectRatio: aspect }"
          :label="`播放成片 ${finalVideo.name}`"
        />
        <div class="smeta">
          <div class="sm-t"><Icon name="film" :size="13" /> 成片</div>
          <div class="sm-name" :title="finalVideo.name">
            {{ finalVideo.name }}
          </div>
          <div class="sm-line mono">{{ metaLine }}</div>
          <div class="sm-line">
            {{
              finalVideo.purpose === 'final_video_derived'
                ? '派生画幅'
                : '合成产物'
            }}
            · {{ fmtTime(finalVideo.createdAt) }}
          </div>
        </div>
      </div>

      <div
        v-if="finalVideos.length > 1"
        class="variants"
        role="group"
        aria-label="选择成片版本"
      >
        <span class="muted variants-lb">成片版本</span>
        <button
          v-for="a in finalVideos"
          :key="a.id"
          type="button"
          class="variant-chip"
          :class="{ on: a.id === finalVideo.id }"
          :aria-pressed="a.id === finalVideo.id"
          :title="a.name"
          @click="selectedId = a.id"
        >
          {{ variantLabel(a) }}
          <span class="muted">{{
            a.width && a.height ? `${a.width}×${a.height}` : ''
          }}</span>
        </button>
      </div>
    </template>

    <div v-else class="pending">
      <div class="pr-left">
        <div class="pr-ring" :style="{ '--p': `${pct}%` }">
          <b>{{ pct }}%</b>
        </div>
        <div class="pr-kv">
          <div class="pr-t">
            <span v-if="run" class="badge" :class="run.status">{{
              runStatus(run.status).text
            }}</span>
            <span class="dim">{{ done }} / {{ total }} 步完成</span>
          </div>
          <div v-if="currentStep" class="pr-cur">
            <Icon name="refresh" :size="12" /> {{ currentStep.title }}
          </div>
          <div v-else-if="failedStep" class="pr-cur bad">
            <Icon name="alert" :size="12" /> {{ failedStep.title }} 失败
          </div>
          <div v-else class="pr-cur dim">尚无执行中的步骤</div>
          <div class="pr-meta mono">
            <span v-if="elapsed !== null">已用 {{ fmtSpan(elapsed) }}</span>
            <span v-if="run?.startedAt">{{ fmtHm(run.startedAt) }} 开始</span>
          </div>
        </div>
      </div>
      <div class="pr-note">
        {{
          run?.status === 'completed'
            ? '本 run 已完成但未产出成片（模板可能不含合成步骤）'
            : run?.status === 'failed'
              ? '运行中断，未产出成片；失败原因见运行详情，续跑后产物会补齐'
              : '成片生成后在此直接播放；当前显示执行进度'
        }}
      </div>
    </div>
  </section>
</template>

<style scoped>
.ed-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
}

.ed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ed-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.ed-title h2 {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 15px;
}

.stage {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 20px;
  min-height: 240px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background:
    radial-gradient(70% 60% at 50% 40%, rgb(99 102 241 / 10%), transparent 70%),
    #080c16;
}

.player {
  flex: none;
  height: 300px;
  max-height: 46vh;
  max-width: 100%;
  border-radius: 10px;
  border: 1px solid rgb(148 163 184 / 22%);
  background: #000;
  box-shadow: 0 20px 60px -24px #000;
}

.smeta {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  flex: 1 1 180px;
  min-width: 0;
  max-width: 240px;
  font-size: 12px;
}

.sm-t {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-2);
  font-weight: 600;
}

.sm-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
  font-size: 13px;
}

.sm-line {
  color: var(--text-2);
  font-size: 11.5px;
}

.variants {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.variants-lb {
  font-size: 11.5px;
}

.variant-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.variant-chip:hover {
  background: var(--hover);
  border-color: var(--border-strong);
  color: var(--text);
}

.variant-chip.on {
  border-color: rgb(99 102 241 / 60%);
  background: var(--accent-weak);
  color: var(--text);
  font-weight: 600;
}

.pending {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  background: var(--panel-2);
}

.pr-left {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.pr-ring {
  --p: 0%;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background:
    radial-gradient(closest-side, var(--panel-2) 76%, transparent 78% 100%),
    conic-gradient(var(--accent) var(--p), rgb(148 163 184 / 16%) 0);
  flex: none;
}

.pr-ring b {
  font-size: 12px;
  color: var(--text);
}

.pr-kv {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.pr-t {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.pr-cur {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
}

.pr-cur.bad {
  color: var(--bad);
}

.pr-cur.dim,
.dim {
  color: var(--text-3);
}

.pr-meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-3);
}

.pr-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}
</style>
