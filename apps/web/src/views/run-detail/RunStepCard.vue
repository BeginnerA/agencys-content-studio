<script setup lang="ts">
import { computed } from 'vue'
import {
  nodeClass,
  skipInfo,
  assetIds,
  inputPretty,
  outputPretty,
  iconOf,
} from './internals'
import NovelBoard from '../../components/NovelBoard.vue'
import Icon from '../../components/common/Icon.vue'
import StepArtifacts from './StepArtifacts.vue'
import { fmtTime, stepStatus } from '../../lib/format'
import type { RunDetailApi } from './use-run-detail'
import type { ExtrasApi } from './use-run-extras'
import type { RunStep } from '../../lib/types'
const props = defineProps<{ s: RunStep; u: RunDetailApi; e: ExtrasApi }>()
const {
  runId,
  busy,
  run,
  episodeId,
  WB_ACTIONS,
  canRerunStep,
  canCascadeStep,
  openRerun,
} = props.u
const { badges } = props.e

const projectId = computed(() => run.value?.projectId ?? 0)
const stageQuery = computed(() =>
  episodeId.value != null ? { episode: String(episodeId.value) } : {},
)
const storyboardLink = computed(() => ({
  path: `/projects/${projectId.value}/storyboard`,
  query: stageQuery.value,
}))
const editLink = computed(() => ({
  path: `/projects/${projectId.value}/edit`,
  query: stageQuery.value,
}))
</script>

<template>
  <div class="st" :class="[nodeClass(s), { dim: s.status === 'pending' }]">
    <div class="rail">
      <div class="dot"><Icon :name="iconOf(s.actionKey)" :size="14" /></div>
      <div class="line" />
    </div>
    <div class="card">
      <div class="head">
        <span class="tt" :title="s.actionKey">{{ s.title }}</span>
        <span
          class="badge"
          :class="s.status === 'waiting_input' ? 'waiting_input' : s.status"
        >
          {{ stepStatus(s.status).text }}
        </span>
        <span
          v-if="skipInfo(s)"
          class="badge skip"
          :class="{ ghost: !skipInfo(s)?.userSkip }"
        >
          {{ skipInfo(s)?.text }}
        </span>
        <span v-if="badges[s.id]" class="badge mem">{{ badges[s.id] }}</span>
      </div>
      <div v-if="skipInfo(s)?.userSkip" class="skipnote muted">
        免审放行：产物已保留，下游正常执行
      </div>
      <div v-if="s.error" class="serr mono">{{ s.error }}</div>
      <div class="meta muted">
        第 {{ s.seq + 1 }} 步 · 尝试 {{ s.attempts }}
        <template v-if="s.startedAt"> · {{ fmtTime(s.startedAt) }}</template>
        <template v-if="s.completedAt">
          → {{ fmtTime(s.completedAt) }}</template
        >
      </div>

      <!-- 分镜阶段快捷入口：编辑在分镜阶段页，运行详情不维护第二套分镜实现 -->
      <div
        v-if="WB_ACTIONS.has(s.actionKey) && projectId > 0"
        class="stage-entry"
      >
        <span class="muted">镜头时长 / 版本 / 分镜编辑在分镜阶段页</span>
        <RouterLink class="btn sm" :to="storyboardLink">
          <Icon name="pencil" :size="12" /> 前往分镜阶段
        </RouterLink>
      </div>

      <!-- 小说改编看板（text_split 步骤卡内嵌，只读） -->
      <NovelBoard
        v-if="s.actionKey === 'text_split'"
        :run-id="runId"
        :step="s"
      />

      <!-- 合成步骤快捷入口：合成设置 / 重新合成 / 字幕 / 导出在剪辑阶段页 -->
      <div
        v-if="s.actionKey === 'ffmpeg_merge' && projectId > 0"
        class="stage-entry"
      >
        <span class="muted">合成、字幕与剪辑工程导出在剪辑阶段页</span>
        <RouterLink class="btn sm" :to="editLink">
          <Icon name="film" :size="12" /> 前往剪辑阶段
        </RouterLink>
      </div>

      <!-- 重跑（单步或级联任一可用即展示；弹窗内再细分范围，真实门禁以服务端为准） -->
      <div v-if="canRerunStep(s) || canCascadeStep(s)" class="rerun-ops">
        <button
          class="btn sm"
          :disabled="busy"
          title="重跑该步骤：可仅本步（复用/全量）或级联到末尾（下游按新产物依次重做）"
          @click="openRerun(s)"
        >
          <Icon name="refresh" :size="12" /> 重跑…
        </button>
      </div>

      <details v-if="s.output && assetIds(s).length" class="prods" open>
        <summary>产物（{{ assetIds(s).length }} 项）</summary>
        <div class="prods-scroll">
          <StepArtifacts :asset-ids="assetIds(s)" />
        </div>
      </details>
      <details class="raw">
        <summary>输入 / 输出快照</summary>
        <pre>{{ inputPretty(s) }}</pre>
        <pre v-if="s.output">{{ outputPretty(s) }}</pre>
      </details>
    </div>
  </div>
</template>

<style scoped>
/* 步骤卡自带时间线布局（原先由父级 RunTimeline 提供，现已收归组件自身） */
.st {
  display: flex;
  gap: 12px;
}

.rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 28px;
  flex: none;
}

.dot {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgb(148 163 184 / 13%);
  color: var(--text-3);
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  z-index: 1;
  border: 1px solid rgb(148 163 184 / 14%);
}

.line {
  width: 2px;
  flex: 1;
  min-height: 12px;
  background: var(--border);
}

.st:last-child .line {
  display: none;
}

.st.ok .dot {
  background: var(--ok-weak);
  color: var(--ok);
  border-color: rgb(34 197 94 / 25%);
}

/* skipped：中性灰，虚线标记「无产物经过」 */
.st.skip .dot {
  background: rgb(148 163 184 / 7%);
  color: var(--text-3);
  border-color: rgb(148 163 184 / 18%);
  border-style: dashed;
}

.st.running .dot {
  background: var(--run-weak);
  color: var(--run);
  border-color: rgb(129 140 248 / 30%);
  animation: pulse 1.2s infinite;
}

.st.failed .dot {
  background: var(--bad-weak);
  color: var(--bad);
  border-color: rgb(248 113 113 / 26%);
}

.st.gate .dot {
  background: var(--warn-weak);
  color: var(--warn);
  border-color: rgb(245 158 11 / 28%);
  box-shadow: 0 0 0 4px rgb(245 158 11 / 10%);
}

.st.cancel .dot {
  background: rgb(148 163 184 / 9%);
  color: var(--text-3);
  border-color: rgb(148 163 184 / 16%);
}

.dim {
  opacity: 0.55;
}

@keyframes pulse {
  50% {
    opacity: 0.5;
  }
}

.skipnote {
  font-size: 11.5px;
  margin-top: 6px;
}

.skipnote {
  font-size: 11.5px;
  margin-top: 6px;
}

.card {
  flex: 1;
  padding: 10px 4px 14px;
  min-width: 0;
}

.head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tt {
  font-weight: 600;
  font-size: 14px;
}

.serr {
  margin-top: 8px;
  background: var(--bad-weak);
  color: var(--bad);
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  white-space: pre-wrap;
  word-break: break-all;
}

.meta {
  font-size: 11.5px;
  margin-top: 4px;
}

.prods {
  margin-top: 6px;
  font-size: 12.5px;
}

.prods summary,
.raw summary {
  cursor: pointer;
  color: var(--accent);
  font-size: 12px;
}

.raw {
  margin-top: 5px;
}

.raw pre {
  background: var(--code-bg);
  color: #b9c7dc;
  font-size: 11px;
  border-radius: 8px;
  border: 1px solid var(--border);
  padding: 8px 10px;
  max-height: 320px;
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  word-break: break-all;
  margin: 4px 0 0;
}

/*
 * 单步结果限高内滚：产物清单与输入/输出快照各自滚动到底，
 * 不在整页文档流里把下方内容推出口（overscroll-behavior 防滚到边界后接着推整页）。
 */
.prods-scroll {
  max-height: 56vh;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 6px;
}

/* 记忆/角色徽标：品牌靛蓝，与状态徽标区分 */
.badge.mem {
  background: var(--accent-weak);
  color: var(--accent);
  border-color: rgb(99 102 241 / 26%);
}

/* 阶段页快捷入口：说明 + 跳转按钮 */
.stage-entry {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
}

.stage-entry a {
  text-decoration: none;
}

/* 单步重跑按钮行 + 成功 notice */
.rerun-ops {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
</style>
