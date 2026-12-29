<script setup lang="ts">
/**
 * 作品舞台：已成片 → 直接可播；未成片 → 当前进度（进行中 / 等待 / 失败 / 无产物）。
 * 数据全部来自 run 实态（runAssets / steps），无成片时不发假绿灯。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import VideoPlayer from '../../components/common/VideoPlayer.vue'
import { fmtCost, fmtSize, fmtTime, runStatus } from '../../lib/format'
import { fmtSpan, fmtHm } from './internals'
import type { RunDetailApi } from './use-run-detail'
import type { ExtrasApi } from './use-run-extras'

const props = defineProps<{ u: RunDetailApi; e: ExtrasApi; now: number }>()

const { run, steps } = props.u
const { runAssets, costUsage } = props.e

/** 成片优先取合成产物；多份时取最新（派生画幅不抢占） */
const finalVideo = computed(() => {
  const vids = runAssets.value.filter(
    (a) => a.purpose === 'final_video' || a.purpose === 'final_video_derived',
  )
  if (!vids.length) return null
  return [...vids].sort(
    (a, b) =>
      Number(b.purpose === 'final_video') -
        Number(a.purpose === 'final_video') || b.createdAt - a.createdAt,
  )[0]!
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
    steps.value.filter(
      (s) => s.status === 'succeeded' || s.status === 'skipped',
    ).length,
)
const total = computed(() => steps.value.length)
const pct = computed(() =>
  total.value ? Math.round((done.value / total.value) * 100) : 0,
)
const currentStep = computed(
  () =>
    steps.value.find((s) => s.status === 'running') ??
    steps.value.find((s) => s.status === 'waiting_input') ??
    null,
)
const failedStep = computed(
  () => steps.value.find((s) => s.status === 'failed') ?? null,
)
const elapsed = computed(() => {
  if (!run.value?.startedAt) return null
  const end = run.value.completedAt ?? props.now
  return end - run.value.startedAt
})
</script>

<template>
  <div class="stage">
    <!-- 已成片：站内主题化播放器，控件与音频试听条同源，浮在画面底部且移入才出现 -->
    <template v-if="finalVideo">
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
        <a class="btn sm" :href="downloadUrl">
          <Icon name="download" :size="12" /> 下载
        </a>
      </div>
    </template>

    <!-- 未成片：当前进度，不放假播放器 -->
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
            <span v-if="costUsage">
              {{ fmtCost(costUsage.totals.cost) }}
            </span>
          </div>
        </div>
      </div>
      <div class="pr-note">
        {{
          run?.status === 'completed'
            ? '本 run 已完成但未产出成片（模板可能不含合成步骤）'
            : run?.status === 'failed'
              ? '运行中断，未产出成片；失败原因见上方提示，续跑后产物会补齐'
              : '成片生成后在此直接播放；当前显示执行进度'
        }}
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 成片 + 元信息：宽度不够时元信息换行到下方，避免撑出横向滚动条 */
.stage {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 22px;
  min-height: 250px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background:
    radial-gradient(70% 60% at 50% 40%, rgb(99 102 241 / 10%), transparent 70%),
    #080c16;
}

/* 9:16 竖屏成片：高度封顶，宽度随比例，避免大屏把舞台撑爆 */
.player {
  flex: none;
  height: 300px;
  max-height: 42vh;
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
  flex: 1 1 200px;
  min-width: 0;
  max-width: 260px;
  font-size: 12px;
}

.sm-t {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
}

.sm-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.sm-line {
  font-size: 11px;
  color: var(--text-3);
}

.pending {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 620px;
}

.pr-left {
  display: flex;
  align-items: center;
  gap: 18px;
}

/* 进度环：conic-gradient + 中心遮罩，纯 CSS 无依赖 */
.pr-ring {
  --p: 0%;
  position: relative;
  width: 74px;
  height: 74px;
  flex: none;
  border-radius: 50%;
  background: conic-gradient(var(--accent) var(--p), rgb(148 163 184 / 14%) 0);
  display: grid;
  place-items: center;
}

.pr-ring::after {
  content: '';
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  background: #0b1120;
}

.pr-ring b {
  position: relative;
  z-index: 1;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.2px;
}

.pr-kv {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.pr-t {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12px;
}

.pr-cur {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 600;
  color: var(--run);
}

.pr-cur.bad {
  color: var(--bad);
}

.pr-cur.dim {
  color: var(--text-3);
  font-weight: 400;
  font-size: 12.5px;
}

.pr-meta {
  display: flex;
  gap: 14px;
  font-size: 11px;
  color: var(--text-3);
}

.pr-note {
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.7;
  border-top: 1px dashed var(--border);
  padding-top: 10px;
}

@media (max-width: 1200px) {
  .player {
    height: 240px;
  }

  .stage {
    gap: 16px;
  }
}
</style>
