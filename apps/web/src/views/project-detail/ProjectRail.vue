<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ExportWizardModal from '../../components/run/ExportWizardModal.vue'
import NextStepsBar from '../../components/project/NextStepsBar.vue'
import { exportApi } from '../../lib/api'
import { COST_KIND_TEXT, fmtCost, fmtDur, fmtSize } from '../../lib/format'
import type { Asset } from '../../lib/types'
import type { ProjectDetailApi } from './use-project-detail'

const props = defineProps<{ s: ProjectDetailApi }>()
const {
  project,
  projectId,
  showRunForm,
  finalVideo,
  projectCost,
  projectCostErr,
  loadProjectCost,
} = props.s

const brokenFinalThumb = ref(false)
const showExport = ref(false)
const exportRunId = ref<number | null>(null)

const finalMeta = computed(() => {
  const v = finalVideo.value
  if (!v) return ''
  const parts: string[] = []
  if (v.duration) parts.push(fmtDur(v.duration))
  if (v.fileSize) parts.push(fmtSize(v.fileSize))
  if (v.ext) parts.push(v.ext.toUpperCase())
  return parts.join(' · ')
})

function finalDisplayName(v: Asset): string {
  const ext = v.ext || 'mp4'
  return project.value ? `${project.value.name}.${ext}` : v.name
}

function openExport(): void {
  const v = finalVideo.value
  if (!v) return
  if (v.runId) {
    exportRunId.value = v.runId
    showExport.value = true
  } else {
    window.open(exportApi.fileUrl(v.id, true), '_blank', 'noopener')
  }
}

/** 总费用：与分项同一份 usage 读数，不另算口径 */
const costTotal = computed(() => projectCost.value?.totals.cost ?? 0)

/** 费用分项：只列有金额或有未计价记录的类别，按金额降序；占比按总费用折算 */
const costRows = computed(() => {
  const total = costTotal.value
  return (projectCost.value?.items ?? [])
    .filter((it) => it.cost > 0 || it.unpriced > 0)
    .map((it) => ({
      key: it.key,
      label: COST_KIND_TEXT[it.key] ?? it.key,
      cost: it.cost,
      share: total > 0 ? (it.cost / total) * 100 : 0,
    }))
    .sort((a, b) => b.cost - a.cost)
})

/** 占比文案：≥10% 取整、≥0.1% 一位小数、更小的非零占比标 <0.1% */
function shareText(share: number): string {
  if (share >= 10) return `${Math.round(share)}%`
  if (share >= 0.1) return `${share.toFixed(1)}%`
  return share > 0 ? '<0.1%' : '0%'
}
</script>

<template>
  <aside class="rail">
    <!-- 最近成片 -->
    <section class="panel rail-card final-card">
      <div class="card-head">
        <span class="card-title">最近成片</span>
      </div>

      <template v-if="finalVideo">
        <div class="final-body">
          <a
            class="final-thumb"
            :href="finalVideo.urls.file"
            target="_blank"
            rel="noopener"
            :title="`播放成片 ${finalVideo.name}`"
          >
            <img
              v-if="!brokenFinalThumb && finalVideo.urls.thumb"
              :src="finalVideo.urls.thumb"
              :alt="finalVideo.name"
              @error="brokenFinalThumb = true"
            />
            <span v-else class="final-ph"
              ><Icon name="video" :size="26"
            /></span>
            <span class="final-play"><Icon name="play" :size="16" /></span>
          </a>
          <div class="final-info">
            <div class="final-name" :title="finalVideo.name">
              {{ finalDisplayName(finalVideo) }}
            </div>
            <div class="final-meta">{{ finalMeta }}</div>
            <button
              class="btn primary final-go"
              type="button"
              @click="openExport"
            >
              <Icon name="download" :size="14" /> 导出发布包
            </button>
          </div>
        </div>
      </template>

      <div v-else class="rail-empty">
        <Icon name="video" :size="20" />
        <span>还没有成片</span>
        <button class="btn sm" type="button" @click="showRunForm = true">
          <Icon name="bolt" :size="12" /> 启动流水线
        </button>
      </div>
    </section>

    <!-- 下一步建议（规则引擎；无可建议项时自隐藏） -->
    <NextStepsBar :project-id="projectId" />

    <!-- 项目费用：全部运行累计（stats usage 按 kind 聚合） -->
    <section class="panel rail-card cost-card">
      <div class="card-head">
        <span class="card-title">项目费用</span>
        <span v-if="projectCost" class="cost-cap">全部运行累计</span>
      </div>

      <div v-if="!projectCost && projectCostErr" class="rail-empty">
        <Icon name="alert" :size="20" />
        <span :title="projectCostErr">费用读取失败</span>
        <button class="btn sm" type="button" @click="loadProjectCost()">
          <Icon name="refresh" :size="12" /> 重试
        </button>
      </div>
      <div v-else-if="!projectCost" class="rail-empty">
        <Icon name="dollar" :size="20" />
        <span>加载中…</span>
      </div>
      <template v-else>
        <div class="cost-total">
          <span class="cost-total-label">总费用</span>
          <span class="cost-total-val mono">{{ fmtCost(costTotal) }}</span>
        </div>

        <template v-if="costRows.length">
          <div v-if="costTotal > 0" class="cost-bar" aria-hidden="true">
            <span
              v-for="r in costRows"
              :key="r.key"
              class="cost-seg"
              :class="`k-${r.key}`"
              :style="{ flexGrow: r.cost }"
            />
          </div>
          <ul class="cost-rows">
            <li v-for="r in costRows" :key="r.key" class="cost-row">
              <span class="cost-dot" :class="`k-${r.key}`" aria-hidden="true" />
              <span class="cost-name">{{ r.label }}</span>
              <span class="cost-share">{{ shareText(r.share) }}</span>
              <span class="cost-val mono">{{ fmtCost(r.cost) }}</span>
            </li>
          </ul>
        </template>

        <div v-else class="rail-empty">
          <Icon name="dollar" :size="20" />
          <span>尚未产生费用</span>
        </div>

        <p v-if="projectCost.totals.unpriced" class="cost-note">
          另有 {{ projectCost.totals.unpriced }} 条用量未计价，未计入总费用
        </p>
      </template>
    </section>

    <ExportWizardModal
      v-if="showExport && exportRunId"
      :run-id="exportRunId"
      @done="showExport = false"
      @close="showExport = false"
    />
  </aside>
</template>

<style scoped>
.rail {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.rail-card {
  margin: 0 0 14px;
  padding: 14px 16px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.card-title {
  font-size: 15px;
  font-weight: 700;
}

/* ---------- 最近成片 ---------- */
/* 卡片钳高，封面同步按屏高收：这张卡唯一的生长项就是封面（高 = 宽 × 3/4），
   只钳卡片会把封面从下沿裁掉，钳住封面的宽才让整张卡跟着矮。
   两个系数是配套的：30dvh 的卡高扣掉内边距与卡头约 63px 后，与 26dvh 宽折算出的
   封面高（× 3/4）在视口 600 上下交错，再矮就由卡高兜底、超出部分内滚而不是裁切 */
.final-card {
  max-height: min(30dvh, 240px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.final-body {
  display: flex;
  gap: 12px;
  align-items: center;
}

/* 封面按栏宽伸缩：窄栏占四成，宽栏由上限收住，不让卡片被封面高度顶起来。
   上限取 min(210px, 26dvh)：卡片钳的是高，封面只能钳宽（比例 4/3 换算出高），
   视口矮到 26dvh 以下时封面随屏缩，而不是把卡片内容挤到卡高之外去滚 */
.final-thumb {
  position: relative;
  flex: 0 0 42%;
  min-width: 132px;
  max-width: min(210px, 26dvh);
  aspect-ratio: 4 / 3;
  border-radius: 10px;
  overflow: hidden;
  background: var(--img-ph);
  display: block;
}

.final-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.final-ph {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: var(--text-3);
  background: linear-gradient(135deg, var(--img-ph), var(--code-bg));
}

.final-play {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: rgb(10 14 25 / 68%);
  border: 1px solid rgb(255 255 255 / 24%);
  color: #fff;
  padding-left: 2px;
}

.final-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding-top: 2px;
}

.final-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.final-meta {
  margin-top: 4px;
  color: var(--text-3);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

/* 按钮跟着信息列走，不再横跨整张卡片；上限收住宽栏下的按钮尺度 */
.final-go {
  width: 100%;
  max-width: 300px;
  justify-content: center;
  margin-top: 12px;
  padding: 8px 14px;
  border-radius: 10px;
  font-weight: 600;
}

/* ---------- 项目费用 ---------- */
.cost-cap {
  color: var(--text-3);
  font-size: 11.5px;
}

.cost-total {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cost-total-label {
  color: var(--text-3);
  font-size: 11.5px;
}

.cost-total-val {
  font-size: 24px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.2px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.cost-bar {
  display: flex;
  gap: 2px;
  height: 6px;
  margin: 12px 0 10px;
}

.cost-seg {
  flex-basis: 0;
  min-width: 3px;
  border-radius: 999px;
  background: var(--text-3);
}

/* 钳的是分项行区而不是整张卡：卡头、总费用与占比条在上面不参与滚动，未计价提示跟在
   行区之后也不进窗口，能把卡片顶起来的只有行数。行高实测 19、间距 7，用量类别现有 6 类
   （满打满算约 149），168 留一档余量，实测 4 类读数只有 96 不出滚动条；
   后续加类别时由这里收住，右栏不被顶出首屏。24dvh 让矮屏按比例收，
   视口高 700 以下才换它当家，400 高的屏幕仍能完整放下 4 类 */
.cost-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: min(24dvh, 168px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.cost-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.cost-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-3);
}

.cost-name {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
}

.cost-share {
  flex: none;
  color: var(--text-3);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.cost-val {
  flex: none;
  min-width: 62px;
  text-align: right;
  color: var(--text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.cost-note {
  margin: 10px 0 0;
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.5;
}

.k-llm {
  background: var(--run);
}

.k-image {
  background: #38bdf8;
}

.k-video {
  background: #a78bfa;
}

.k-tts {
  background: #fbbf24;
}

.k-asr {
  background: #2dd4bf;
}

.k-music {
  background: #f472b6;
}

.rail-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 0 6px;
  color: var(--text-3);
  font-size: 12.5px;
}
</style>
