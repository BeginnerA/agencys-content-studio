<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AspectDeriveModal from '../../components/run/AspectDeriveModal.vue'
import GateDialog from '../../components/run/GateDialog.vue'
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import Icon from '../../components/common/Icon.vue'
import BudgetGuardNote from '../../components/common/BudgetGuardNote.vue'
import ComplianceBlockPanel from './ComplianceBlockPanel.vue'
import ExportWizardModal from '../../components/run/ExportWizardModal.vue'
import PublishModal from '../../components/run/PublishModal.vue'
import RunFormModal from '../../components/run/RunFormModal.vue'
import RerunModal from '../../components/run/RerunModal.vue'
import {
  failedStepBadgeOf,
  fmtCost,
  fmtTime,
  runErrorText,
  runStatus,
} from '../../lib/format'
import RunAssetWall from './RunAssetWall.vue'
import RunGantt from './RunGantt.vue'
import RunInspector from './RunInspector.vue'
import RunStage from './RunStage.vue'
import RunStepCard from './RunStepCard.vue'
import { fmtSpan } from './internals'
import type { RunTabKey } from './internals'
import { useRunDetail } from './use-run-detail'
import { useRunExtras } from './use-run-extras'

const u = useRunDetail({
  loadBadges: () => e.loadBadges(),
  loadExtras: (projectId) => e.loadExtras(projectId),
  refreshExtras: () => e.refreshExtras(),
  loadTplMetas: () => e.loadTplMetas(),
})
const e = useRunExtras({
  runId: u.runId,
  detail: u.detail,
  run: u.run,
  steps: u.steps,
  err: u.err,
})
const {
  router,
  runId,
  err,
  busy,
  gateStep,
  gateMessage,
  gateText,
  gateTextName,
  gateShots,
  showLog,
  run,
  detail,
  steps,
  canCancel,
  canResume,
  canDelete,
  active,
  creationSessionId,
  gateSkipLabel,
  parallelHint,
  snapshot,
  snapshotTip,
  loadDetail,
  toggleLog,
  decide,
  cancelRun,
  resumeRun,
  deleteRun,
  previewAssets,
  previewOpen,
  previewStart,
  openAssetPreview,
  openRerun,
  rerunStep,
  rerunAllowSingle,
  rerunAllowCascade,
  notice,
  onRerunDone,
} = u
const {
  showRelay,
  relayTplKey,
  tplName,
  nextOptions,
  openRelay,
  onRelayDone,
  showExport,
  showPublish,
  runAssets,
  costUsage,
  publishCandidate,
  deriveOpen,
  onDerived,
  onExportDone,
  onPubSaved,
} = e

// ===== 视图状态：Tab / 选中步骤 / 执行中时钟 =====
const tab = ref<RunTabKey>('steps')
const selectedStepId = ref<number | null>(null)
const runErrorLabel = computed(() =>
  runErrorText(
    run.value?.error,
    (key) => steps.value.find((s) => s.stepKey === key)?.title,
  ),
)
const selectedStep = computed(
  () => steps.value.find((s) => s.id === selectedStepId.value) ?? null,
)

/** 执行中每 10s 推进一次「耗时 / 时间轴现在标」，终态后停止（不留空转定时器） */
const now = ref(Date.now())
let nowTimer: number | undefined
watch(
  active,
  (a) => {
    now.value = Date.now()
    if (a && nowTimer === undefined) {
      nowTimer = window.setInterval(() => {
        now.value = Date.now()
      }, 10000)
    } else if (!a && nowTimer !== undefined) {
      window.clearInterval(nowTimer)
      nowTimer = undefined
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (nowTimer !== undefined) window.clearInterval(nowTimer)
})

// 日志面板与 Tab 联动：只在「成本·日志」Tab 打开时拉取与轮询（showLog 同时是轮询开关）
watch(tab, (t) => {
  if (t === 'cost' && !showLog.value) toggleLog()
  else if (t !== 'cost' && showLog.value) toggleLog()
})

/** 同一步骤再点一次 → 回到概览 */
function pickStep(id: number) {
  selectedStepId.value = selectedStepId.value === id ? null : id
  if (selectedStepId.value !== null) revealBoard()
}

/**
 * 闸门折叠：进镜头工作台时把闸门压成一条，把视口整个让给工作台。
 * 闸门换步后自动恢复展开（避免用户没看到新闸门内容就点了批准）。
 */
const gateMin = ref(false)
const gateHasBoard = computed(
  () => !!gateStep.value && u.WB_ACTIONS.has(gateStep.value.actionKey),
)
watch(
  () => gateStep.value?.stepKey,
  () => {
    gateMin.value = false
  },
)

/** 闸门 → 直接打开该步的镜头工作台（省掉「右栏找行 → 点击」两步） */
function openGateBoard() {
  if (!gateStep.value) return
  selectedStepId.value = gateStep.value.id
  gateMin.value = true
  revealBoard()
}

/** 切到工作台后把左栏顶到视口（内容在闸门/时间轴下方时不用自己再找） */
function revealBoard() {
  void nextTick(() => {
    document
      .querySelector('.rd-left')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
}

/** 合规拦截详情 → 打开完整报告 / 跳到参数页调开关 */
function openComplianceReport(assetId: number) {
  void openAssetPreview([assetId], assetId)
}
function goComplianceParams() {
  tab.value = 'params'
}
function openComplianceAsset(assetId: number) {
  void openAssetPreview([assetId], assetId)
}
function goComplianceWordbook() {
  void router.push({ path: '/stats', query: { tab: 'compliance' } })
}

/**
 * 失败原因是合规拦停时，横幅不再直接甩服务端报错原文（含 on_block、asset# 这类内部字段名），
 * 换成一句结论 + 指向下方结构化清单；原文仍可在面板「查看原始报错」与步骤日志里取到。
 * 判定由面板按实证给出（这一步确实跑过且留下了合规结论），横幅与面板共用一个口径。
 */
const complianceBlocked = ref(false)
const failedStepTitle = computed(() => {
  const key = run.value?.currentStepKey
  if (!key) return ''
  return steps.value.find((s) => s.stepKey === key)?.title ?? ''
})
const failedStepIdentity = computed(() =>
  complianceBlocked.value
    ? ''
    : failedStepBadgeOf(runErrorLabel.value, failedStepTitle.value),
)

// ===== 顶栏摘要（全部来自 run 实态，无值不占位） =====
const headDuration = computed(() => {
  const r = run.value
  // 墙钟耗时：summary.durationMs 由调度器按最后一次 tick 计时，不能代表整轮运行
  const ms = r?.startedAt ? (r.completedAt ?? now.value) - r.startedAt : null
  return ms === null ? '' : fmtSpan(ms)
})
const headCost = computed(() =>
  costUsage.value ? fmtCost(costUsage.value.totals.cost) : '',
)
const waitingCount = computed(
  () => steps.value.filter((s) => s.status === 'waiting_input').length,
)
</script>

<template>
  <div class="rd" :class="{ 'has-gate': !!gateStep }">
    <div class="rd-h">
      <RouterLink
        :to="`/projects/${run?.projectId ?? ''}`"
        class="back"
        title="返回项目"
        aria-label="返回项目"
      >
        <Icon name="arrow-left" :size="14" />
      </RouterLink>

      <div class="ttl">
        <h1>
          Run #{{ runId }}
          <span v-if="run" class="badge" :class="run.status">{{
            runStatus(run.status).text
          }}</span>
          <span
            v-if="waitingCount"
            class="badge waiting_input"
            :title="`${waitingCount} 步等待人工审阅`"
            >{{ waitingCount }} 步待审阅</span
          >
          <span
            v-if="snapshot"
            class="badge skip"
            :title="snapshotTip(snapshot)"
            >快照 v{{ snapshot.rv }}</span
          >
        </h1>
        <div v-if="run" class="sub">
          <span>{{ tplName(run.templateKey) }}</span>
          <template v-if="steps.length">
            <i>|</i><span class="mono">{{ steps.length }} 步</span>
          </template>
          <template v-if="headDuration">
            <i>|</i><span class="mono">{{ headDuration }}</span>
          </template>
          <template v-if="headCost">
            <i>|</i><span class="mono">{{ headCost }}</span>
          </template>
          <template v-if="run.completedAt">
            <i>|</i><span>{{ fmtTime(run.completedAt) }} 结束</span>
          </template>
        </div>
      </div>

      <div class="acts">
        <button
          v-if="canDelete"
          class="btn danger icon"
          :disabled="busy"
          title="删除运行记录（产物素材与成本记录保留）"
          aria-label="删除运行记录"
          @click="deleteRun"
        >
          <Icon name="trash" :size="14" />
        </button>
        <button
          class="btn"
          title="在流水线画布中查看（节点状态 / 闸门 / 任务 / 产物，可就地操作）"
          @click="router.push(`/canvas?run=${runId}`)"
        >
          <Icon name="flow" :size="14" /> 画布视图
        </button>

        <span class="sep" />

        <RouterLink
          v-if="creationSessionId"
          class="btn"
          :to="`/create/${creationSessionId}`"
          :title="u.resumeLinkTitle.value"
        >
          {{ u.resumeRetired.value ? '历史会话（仅查看）' : '轻松创作会话' }}
        </RouterLink>
        <button
          v-if="canCancel"
          class="btn danger"
          :disabled="busy"
          @click="cancelRun"
        >
          取消运行
        </button>
        <button
          v-else-if="canResume"
          class="btn primary"
          :disabled="busy"
          @click="resumeRun"
        >
          <Icon name="refresh" :size="14" /> 断点续跑
        </button>
        <button
          v-else-if="canDelete"
          class="btn primary"
          :disabled="!runAssets.length"
          title="选择产物打包下载"
          @click="showExport = true"
        >
          <Icon name="download" :size="14" /> 导出发布包
        </button>
      </div>
    </div>

    <!-- 续跑 / 重出 / 返修等本页付费入口的预算态（未配置时明示不受熔断保护） -->
    <BudgetGuardNote :guard="detail?.budgetGuard" class="run-budget-note" />

    <div v-if="err" class="err-text">{{ err }}</div>
    <div v-if="notice" class="notice-box">
      <Icon name="check" :size="12" /> {{ notice }}
    </div>
    <div v-if="run?.error" class="errbar">
      <span class="eb-t"><Icon name="alert" :size="12" /> 失败原因</span>
      <span v-if="!complianceBlocked && failedStepIdentity" class="eb-step">{{
        failedStepIdentity
      }}</span>
      <span v-if="complianceBlocked" class="eb-x"
        >内容合规检查未通过，本次运行已停在这一步。命中的词语、出现次数与整改入口见下方「合规拦截详情」。</span
      >
      <span v-else class="eb-x">{{ runErrorLabel }}</span>
    </div>
    <ComplianceBlockPanel
      v-if="run"
      :run="run"
      :steps="steps"
      @blocked="complianceBlocked = $event"
      @open-report="openComplianceReport"
      @open-asset="openComplianceAsset"
      @go-params="goComplianceParams"
      @go-wordbook="goComplianceWordbook"
      @rerun="openRerun"
    />
    <div v-if="parallelHint && !gateStep" class="phint">
      <Icon name="refresh" :size="13" /> {{ parallelHint }}（引擎并发上限 2）
    </div>

    <div v-if="!run" class="empty">{{ err || '加载中…' }}</div>

    <!-- 闸门审阅（弹窗保留，触发条件不变）；包一层限高容器，矮屏不吞掉正文 -->
    <template v-if="gateStep">
      <div v-if="!gateMin" class="gatewrap">
        <GateDialog
          :step-title="gateStep.title"
          :message="gateMessage"
          :artifact-text="gateText || undefined"
          :artifact-name="gateTextName"
          :skip-label="gateSkipLabel"
          :busy="busy"
          :run-id="runId"
          :step-key="gateStep.stepKey"
          :shots="gateShots"
          @decided="decide"
        >
          <!-- 闸门直接开工作台：不必先去右栏 13 行里找出这一步 -->
          <template #head-actions>
            <button
              v-if="gateHasBoard"
              class="btn sm gateboard"
              title="打开该步镜头工作台（单张重出 / 改时长 / 换版本）"
              @click="openGateBoard"
            >
              <Icon name="sliders" :size="12" /> 镜头工作台
            </button>
          </template>
        </GateDialog>
      </div>

      <!-- 折叠态：闸门压成一条，视口整个让给工作台 -->
      <div v-else class="gatemini">
        <Icon name="alert" :size="13" class="gi" />
        <b>人工闸门 · {{ gateStep.title }}</b>
        <span class="gmdim">已收起，先在下方工作台改镜头，改完再回来审批</span>
        <button class="btn sm" @click="gateMin = false">展开审阅</button>
      </div>
    </template>

    <div v-if="run" class="rd-body">
      <!-- 左栏：概览（舞台 / 时间轴 / 产物墙）或选中步骤的完整工作台 -->
      <div class="rd-left">
        <template v-if="selectedStep">
          <div class="stepview-h">
            <button
              type="button"
              class="linkback"
              @click="selectedStepId = null"
            >
              <Icon name="arrow-left" :size="13" /> 返回概览
            </button>
            <span class="dim"
              >第 {{ selectedStep.seq + 1 }} 步 · {{ selectedStep.title }}</span
            >
          </div>
          <div class="panel stepview">
            <RunStepCard :s="selectedStep" :u="u" :e="e" />
          </div>
        </template>
        <template v-else>
          <RunStage :u="u" :e="e" :now="now" />
          <RunGantt :steps="steps" :now="now" />
          <RunAssetWall :assets="runAssets" @open="openAssetPreview" />
        </template>
      </div>

      <!-- 右栏：Inspector（KPI + 五个 Tab） -->
      <RunInspector
        :u="u"
        :e="e"
        :tab="tab"
        :selected-step-id="selectedStepId"
        :now="now"
        @update:tab="tab = $event"
        @select-step="pickStep"
        @open-relay="openRelay"
      />
    </div>

    <!-- 单 run 导出向导 / 标记发布 -->
    <ExportWizardModal
      v-if="showExport"
      :run-id="runId"
      @done="onExportDone"
      @close="showExport = false"
    />
    <!-- 成片多画幅派生（A 路径） -->
    <AspectDeriveModal
      v-if="deriveOpen"
      :run-id="runId"
      :project-id="run?.projectId ?? 0"
      :run-assets="runAssets"
      @changed="onDerived"
      @close="deriveOpen = false"
    />
    <PublishModal
      v-if="showPublish"
      :project-id="run?.projectId ?? 0"
      :run-id="runId"
      :asset-options="runAssets.map((a) => ({ id: a.id, name: a.name }))"
      :default-asset-id="publishCandidate"
      @done="onPubSaved"
      @close="showPublish = false"
    />

    <!-- 重跑弹窗（单步 / 级联到末尾；级联携预估计费明细） -->
    <RerunModal
      v-if="rerunStep"
      :run-id="runId"
      :step="rerunStep"
      :allow-single="rerunAllowSingle"
      :allow-cascade="rerunAllowCascade"
      :budget-guard="detail?.budgetGuard"
      @close="rerunStep = null"
      @done="onRerunDone"
    />

    <!-- 完成态接力：以推荐模板直达启动表单（initialTemplateKey 命中直接进表单段） -->
    <RunFormModal
      v-if="showRelay && run"
      :project-id="run.projectId"
      :initial-template-key="relayTplKey"
      @done="onRelayDone"
      @close="showRelay = false"
    />

    <!-- 产物统一预览 -->
    <AssetPreviewer
      v-if="previewOpen"
      :assets="previewAssets"
      :index="previewStart"
      @close="previewOpen = false"
    />
  </div>
</template>

<style scoped>
/*
 * 整页自然滚动（不锁 100% 高度）：
 * 笔记本可视高度只有 600~700px，锁高后「闸门 + 头部」一占，左右两栏只能各剩一条缝，
 * 舞台还会被 flex 压扁到看不见内容。改为整页滚动 + 右栏吸顶（矮屏自动不吸）。
 */
.rd {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.run-budget-note {
  margin-top: 4px;
}

.rd-h {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: none;
}

.rd-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 452px;
  gap: 16px;
  align-items: start;
}

.rd-left {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.rd-left > * {
  flex: none;
}

/* 闸门限高：极矮屏上它内部滚动，不把正文挤到屏外 */
.gatewrap {
  max-height: 72vh;
  overflow-y: auto;
  flex: none;
}

/* 闸门里的旁路入口：与审批动作用高亮色区分，不被当成第五个审批按钮 */
.gateboard {
  color: var(--accent-h);
  border-color: rgb(139 92 246 / 42%);
}

/* 折叠态闸门：一行高，工作台直接落在首屏 */
.gatemini {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
  padding: 8px 12px;
  font-size: 12.5px;
  border: 1px solid rgb(245 158 11 / 26%);
  border-radius: var(--radius);
  background: rgb(245 158 11 / 8%);
}

.gatemini .gi {
  flex: none;
  color: var(--warn);
}

.gmdim {
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gatemini .btn {
  margin-left: auto;
  flex: none;
}

/*
 * 矮屏：头部吸顶，滚到产物/步骤时仍能「返回 / 取消运行」。
 * 有闸门时不吸顶——否则闸门自己的标题栏和审批按钮会被头部盖住。
 */
@media (max-height: 820px) {
  .rd-h {
    position: sticky;
    /* 抵消 .main 上 padding（22px）：sticky 基准在内容框，留 0 时头部上方会透出滚动内容 */
    top: -22px;
    z-index: 3;
    padding-bottom: 4px;
    background: rgb(10 14 25 / 94%);
    backdrop-filter: blur(6px);
  }

  .rd.has-gate .rd-h {
    position: static;
  }
}

.rd-h .back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: 2px;
  border-radius: 8px;
  border: 1px solid var(--border);
  color: var(--text-2);
  flex: none;
}

.rd-h .back:hover {
  background: var(--hover);
  color: #fff;
}

.ttl {
  min-width: 0;
  flex: 1;
}

.ttl h1 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: 0.2px;
}

.ttl .sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
}

.ttl .sub i {
  font-style: normal;
  opacity: 0.5;
}

.acts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.btn.icon {
  padding: 5px 7px;
}

.sep {
  width: 1px;
  height: 18px;
  background: var(--border);
  margin: 0 2px;
}

.errbar {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  flex: none;
  background: var(--bad-weak);
  border: 1px solid rgb(248 113 113 / 22%);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--bad);
  word-break: break-all;
}

.eb-t {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  flex: none;
}

.eb-x {
  min-width: 0;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.6;
  opacity: 0.92;
}

.eb-step {
  flex: none;
  font-weight: 600;
}

.notice-box {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  background: var(--ok-weak);
  color: var(--ok);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
  word-break: break-all;
}

/* 并行执行提示条 */
.phint {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  font-size: 12px;
  color: var(--run);
  background: var(--run-weak);
  border: 1px solid rgb(129 140 248 / 22%);
  border-radius: 8px;
  padding: 6px 12px;
}

.stepview-h {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.linkback {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px 3px 6px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}

.linkback:hover {
  background: var(--hover);
  color: var(--text);
}

.dim {
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stepview {
  padding: 14px 16px;
}

@media (max-width: 1400px) {
  .rd-body {
    grid-template-columns: minmax(0, 1fr) 408px;
  }
}

@media (max-width: 1200px) {
  .rd-body {
    grid-template-columns: minmax(0, 1fr) 372px;
    gap: 12px;
  }
}

/* 窄屏：两栏堆叠（单列自然高度，右栏跟随页面滚） */
@media (max-width: 1100px) {
  .rd-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .acts {
    justify-content: flex-start;
  }
}
</style>
