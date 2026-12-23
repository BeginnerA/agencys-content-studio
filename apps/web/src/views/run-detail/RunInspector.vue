<script setup lang="ts">
/**
 * 右栏 Inspector：KPI 摘要 + 五个 Tab 收纳全部既有面板（面板内部实现零改动）。
 * 面板按「首次访问才挂载」延迟渲染，切回时不重建（保留加载结果与操作态）。
 */
import { computed, reactive, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import TaskPanel from '../../components/run/TaskPanel.vue'
import RunQcPanel from '../../components/run/qc/RunQcPanel.vue'
import RunFindingsPanel from '../../components/run/findings/RunFindingsPanel.vue'
import RunDeliveryCertPanel from '../../components/run/cert/RunDeliveryCertPanel.vue'
import QualityScorePanel from '../../components/run/QualityScorePanel.vue'
import RepairPanel from '../../components/run/RepairPanel.vue'
import QualityGatePanel from '../../components/run/QualityGatePanel.vue'
import CharacterConsistencyPanel from '../../components/run/CharacterConsistencyPanel.vue'
import RunCostPanel from './RunCostPanel.vue'
import RunExportsPanel from './RunExportsPanel.vue'
import RunLogPanel from './RunLogPanel.vue'
import RunParamsPanel from './RunParamsPanel.vue'
import RunPubsPanel from './RunPubsPanel.vue'
import RunStepRow from './RunStepRow.vue'
import { planQualityCards } from './quality-plan'
import { fmtCost, skipReasonText, stepHealthLabel } from '../../lib/format'
import { fmtSpan } from './internals'
import type { RunTabKey } from './internals'
import type { RunDetailApi } from './use-run-detail'
import type { ExtrasApi } from './use-run-extras'

const props = defineProps<{
  u: RunDetailApi
  e: ExtrasApi
  tab: RunTabKey
  selectedStepId: number | null
  now: number
}>()
const emit = defineEmits<{
  'update:tab': [key: RunTabKey]
  'select-step': [id: number]
  'open-relay': [key: string]
}>()

const {
  run,
  steps,
  tpl,
  hasTasks,
  active,
  resumeRetired,
  loadDetail,
  err,
  canCascadeStep,
  cascadeStepNotice,
} = props.u
const { costUsage, exportsList, publications, nextOptions, showPubsPanel } =
  props.e

const total = computed(() => steps.value.length)
const done = computed(
  () =>
    steps.value.filter(
      (s) => s.status === 'succeeded' || s.status === 'skipped',
    ).length,
)
const stepHealth = computed(() => run.value?.summary?.step_health ?? null)
const degradedLabel = computed(() => stepHealthLabel(stepHealth.value))
const skipHealth = computed(() => {
  const h = stepHealth.value
  if (!h) return null
  if (typeof h.skipped_step_count !== 'number')
    return { text: '跳过情况未评估', title: '' }
  if (h.skipped_step_count === 0) return { text: '无跳过', title: '' }
  const counts = h.skipped_reason_counts ?? {}
  const parts = Object.entries(counts).map(
    ([code, n]) => `${skipReasonText(code)} ${n} 步`,
  )
  return {
    text: `跳过 ${h.skipped_step_count} 步${parts.length ? ` · ${parts.join('、')}` : ''}`,
    title: `跳过原因码：${Object.keys(counts).join('、')}`,
  }
})
const actionableFailed = computed(
  () => stepHealth.value?.blocking_failed_step_count ?? 0,
)
const waiting = computed(
  () => steps.value.filter((s) => s.status === 'waiting_input').length,
)
/** 需处理 = 服务端归一化的阻塞失败步 + 待审阅步（设计内择优重试不计） */
const needs = computed(() => actionableFailed.value + waiting.value)
const shipCount = computed(
  () => exportsList.value.length + publications.value.length,
)

const cost = computed(() => costUsage.value?.totals.cost ?? null)
// 墙钟耗时：summary.durationMs 由调度器按最后一次 tick 计时，不能代表整轮运行
const durationMs = computed(() => {
  const r = run.value
  if (!r?.startedAt) return null
  return (r.completedAt ?? props.now) - r.startedAt
})

interface TabDef {
  key: RunTabKey
  label: string
  n?: number
  alert?: boolean
}

const tabs = computed<TabDef[]>(() => [
  { key: 'steps', label: '步骤', n: total.value },
  {
    key: 'qc',
    label: '质量',
    n: actionableFailed.value,
    alert: actionableFailed.value > 0,
  },
  { key: 'ship', label: '交付', n: shipCount.value },
  { key: 'cost', label: '成本·日志' },
  { key: 'params', label: '参数' },
])

/** 首次访问才挂载；此后切回保留实例（不重拉数据、不丢编辑态） */
const seen = reactive<Record<RunTabKey, boolean>>({
  steps: true,
  qc: false,
  ship: false,
  cost: false,
  params: false,
})
watch(
  () => props.tab,
  (t) => {
    seen[t] = true
  },
)

function pick(t: RunTabKey): void {
  emit('update:tab', t)
}

/**
 * 质量卡片的显隐依据：本 run 已产出（succeeded / waiting_input）的步骤动作。
 * 步骤未落库时回落到模板定义的 action（那时还算不上产出，规划器会按全部步骤放行）；
 * 两者都没到手才 null —— 那时全量放行，不在加载间隙藏卡。
 */
const qualityPlan = computed(() =>
  planQualityCards(
    steps.value.length
      ? steps.value.map((s) => ({ action: s.actionKey, status: s.status }))
      : (tpl.value?.steps.map((s) => ({ action: s.action })) ?? null),
  ),
)

/** 被模板裁剪掉的卡片名（给一行脚注，免得用户以为卡片丢了） */
const hiddenCardLabels = computed(() =>
  qualityPlan.value.hidden.map((c) => c.label).join(' · '),
)

/**
 * 选中步骤「为什么不能级联返修」的一行说明。判据与文案都住在 lib/step-repair-gates.ts：
 * 范围规则由服务端逐目标下发（可级联与否、不可级联的原因码），前端只翻成人话、不再自己推一遍，
 * 于是末步、级联范围外的失败步、上游未就绪、依赖图解析不出这几种拒绝都各有可见中文，
 * 而不是留下一个点下去才被服务端打回的入口。只在「这步本来可能是返修起点」（成功 / 失败）时占位：
 * 还没跑到的步骤解释不能级联，是噪音不是信息。
 */
const cascadeNote = computed(() => {
  const s = steps.value.find((x) => x.id === props.selectedStepId)
  if (!s) return ''
  if (s.status !== 'succeeded' && s.status !== 'failed') return ''
  return canCascadeStep(s) ? '' : cascadeStepNotice(s)
})
</script>

<template>
  <aside class="insp">
    <div v-if="degradedLabel || skipHealth" class="degraded-bar" role="status">
      <span v-if="degradedLabel" class="badge partial_failed">{{
        degradedLabel
      }}</span>
      <span
        v-if="skipHealth"
        class="skip-health"
        :title="skipHealth.title || undefined"
        >{{ skipHealth.text }}</span
      >
    </div>
    <div class="kpis">
      <div class="kpi">
        <b>{{ done }}/{{ total }}</b
        ><span>步骤</span>
      </div>
      <div class="kpi">
        <b>{{ fmtSpan(durationMs) }}</b
        ><span>耗时</span>
      </div>
      <div class="kpi">
        <b>{{ fmtCost(cost) }}</b
        ><span>成本</span>
      </div>
      <div class="kpi">
        <b :class="{ need: needs > 0 }">{{ needs }}</b
        ><span>需处理</span>
      </div>
    </div>

    <div class="itabs" role="tablist" aria-label="运行详情分区">
      <button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        role="tab"
        class="it"
        :class="{ on: tab === t.key }"
        :aria-selected="tab === t.key"
        @click="pick(t.key)"
      >
        {{ t.label }}
        <em v-if="t.n" class="mono" :class="{ alert: t.alert }">{{ t.n }}</em>
      </button>
    </div>

    <!-- 步骤：行清单（点开在左栏展开该步工作台） -->
    <div v-show="tab === 'steps'" class="pane">
      <details v-if="hasTasks" class="taskbox">
        <summary>
          <Icon name="bolt" :size="12" /> 镜头级生成任务
          <span class="dim">重试 / 失败定位</span>
        </summary>
        <TaskPanel
          :run-id="run?.id ?? 0"
          :active="active"
          :retry-retired="resumeRetired"
          @changed="loadDetail()"
          @err="err = $event"
        />
      </details>

      <div v-if="steps.length" class="rows">
        <RunStepRow
          v-for="(s, i) in steps"
          :key="s.id"
          :s="s"
          :now="now"
          :prev="i > 0 ? (steps[i - 1]?.status ?? null) : null"
          :selected="selectedStepId === s.id"
          @select="emit('select-step', s.id)"
        />
      </div>
      <div v-else class="empty">该 run 尚无步骤记录</div>

      <!-- 选中步骤不可级联的原因（服务端逐目标下发的拒绝码翻成中文；可级联时不占位） -->
      <div v-if="cascadeNote" class="cascade-note" role="status">
        <Icon name="alert" :size="12" />
        <span>{{ cascadeNote }}</span>
      </div>

      <div v-if="steps.length" class="hint">
        竖线自上而下＝执行顺序（绿已走过 / 靛执行中 / 黄待人审 /
        红失败断点）。<br />
        点任一步骤 → 左栏展开该步工作台（产物 / 重跑 / 返修 / 快照）；<br />
        黄色行是待审阅的，点行尾「审阅」直达。
      </div>
    </div>

    <!-- 质量：按执行模板裁剪的卡片序列（核验 / 五阶段门禁 / 审片问题 / 修复 / 一致性 / 评分） -->
    <div v-show="tab === 'qc'" class="pane">
      <div v-if="seen.qc" class="stack">
        <template v-for="card in qualityPlan.cards" :key="card.key">
          <RunQcPanel v-if="card.key === 'qc'" :run-id="run?.id ?? 0" />
          <QualityGatePanel
            v-else-if="card.key === 'gate'"
            :run-id="run?.id ?? 0"
            :episode-idx="run?.batchSeq ?? 0"
            :show-episode="run?.batchSeq != null"
          />
          <RunFindingsPanel
            v-else-if="card.key === 'findings'"
            :run-id="run?.id ?? 0"
            :project-id="run?.projectId ?? 0"
            :refresh-token="run?.updatedAt ?? 0"
          />
          <RepairPanel
            v-else-if="card.key === 'repair'"
            :run-id="run?.id ?? 0"
            :episode-idx="run?.batchSeq ?? 0"
            :show-episode="run?.batchSeq != null"
          />
          <CharacterConsistencyPanel
            v-else-if="card.key === 'consistency'"
            :run-id="run?.id ?? 0"
          />
          <QualityScorePanel
            v-else-if="card.key === 'score'"
            :run-id="run?.id ?? 0"
            :episode-idx="run?.batchSeq ?? 0"
            :show-episode="run?.batchSeq != null"
          />
        </template>
        <p v-if="hiddenCardLabels" class="plan-note">
          按执行模板裁剪：本运行不含对应产物，已隐藏 {{ hiddenCardLabels }}
        </p>
      </div>
    </div>

    <!-- 交付：下一步建议 / 交付包认证 / 导出包 / 发布记录 -->
    <div v-show="tab === 'ship'" class="pane">
      <div v-if="seen.ship" class="stack">
        <div v-if="nextOptions.length" class="nextbar panel">
          <span class="nb-t"
            ><Icon name="sparkles" :size="13" /> 下一步建议</span
          >
          <button
            v-for="t in nextOptions"
            :key="t.key"
            type="button"
            class="nb-chip"
            @click="emit('open-relay', t.key)"
          >
            去「{{ t.name }}」<Icon
              name="chevron-right"
              :size="11"
              :stroke-width="2.2"
            />
          </button>
        </div>
        <RunDeliveryCertPanel :run-id="run?.id ?? 0" />
        <RunExportsPanel :e="e" />
        <RunPubsPanel v-if="showPubsPanel" :e="e" />
      </div>
    </div>

    <!-- 成本·日志 -->
    <div v-show="tab === 'cost'" class="pane">
      <div v-if="seen.cost" class="stack">
        <RunCostPanel :e="e" />
        <RunLogPanel :u="u" />
      </div>
    </div>

    <!-- 参数热调 -->
    <div v-show="tab === 'params'" class="pane">
      <div v-if="seen.params && run" class="stack">
        <RunParamsPanel
          :run="run"
          :action-keys="steps.map((s) => s.actionKey)"
          @changed="loadDetail()"
        />
      </div>
    </div>
  </aside>
</template>

<style scoped>
.insp {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  /* 左栏整页滚动时右栏常驻：吸顶并限定最大高度，面板区内部滚动（44 = 主区上下 padding） */
  position: sticky;
  top: 0;
  max-height: calc(100vh - 44px);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: rgb(12 18 31 / 70%);
  overflow: hidden;
}

/* 视口不够高 / 单栏堆叠时不吸顶：否则右栏只剩一扇小窗，内部滚动和整页滚动打架 */
@media (max-height: 820px), (max-width: 1100px) {
  .insp {
    position: static;
    max-height: none;
  }
}

.degraded-bar {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  padding: 9px 11px 0;
}

.skip-health {
  font-size: 11.5px;
  color: var(--text-2);
}

.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-bottom: 1px solid var(--border);
  flex: none;
}

.kpi {
  padding: 9px 11px;
  border-right: 1px solid var(--border);
  min-width: 0;
}

.kpi:last-child {
  border-right: none;
}

.kpi b {
  display: block;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi b.need {
  color: var(--warn);
}

.kpi span {
  font-size: 10.5px;
  color: var(--text-3);
}

.itabs {
  display: flex;
  flex: none;
  gap: 2px;
  padding: 8px 10px 0;
  border-bottom: 1px solid var(--border);
  background: rgb(19 28 49 / 60%);
  /* 只横向滚：overflow-x 非 visible 时 overflow-y 会被抬成 auto，
     子项哪怕只多出 1px 也会冒出一条竖向滚动条 */
  overflow-x: auto;
  overflow-y: hidden;
}

.it {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-radius: 9px 9px 0 0;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-2);
  background: transparent;
  border: 1px solid transparent;
  border-bottom: none;
  white-space: nowrap;
  cursor: pointer;
}

.it em {
  font-style: normal;
  font-size: 10px;
  font-family: var(--mono);
  background: var(--chip-bg);
  color: var(--text-2);
  border-radius: 5px;
  padding: 0 4px;
}

.it em.alert {
  background: var(--bad-weak);
  color: var(--bad);
}

.it.on {
  background: var(--panel);
  color: var(--text);
  border-color: var(--border);
  font-weight: 600;
}

.pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 22px;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rows {
  display: flex;
  flex-direction: column;
}

.hint {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed var(--border);
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.7;
}

.cascade-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--text-2);
  line-height: 1.6;
}

.plan-note {
  margin: 0;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
}

.taskbox {
  margin-bottom: 10px;
}

.taskbox summary {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  cursor: pointer;
  padding: 2px 0 6px;
}

.taskbox summary .dim {
  font-weight: 400;
  font-size: 11px;
}

/* 完成态接力条（原顶部 nextbar 的样式随视图一起搬入 Tab） */
.nextbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
}

.nb-t {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
}

.nb-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid rgb(99 102 241 / 26%);
  background: var(--accent-weak);
  color: var(--accent);
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 12.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.nb-chip:hover {
  border-color: rgb(99 102 241 / 45%);
  background: rgb(99 102 241 / 24%);
}

@media (max-width: 1200px) {
  .kpi {
    padding: 8px 8px;
  }

  .kpi b {
    font-size: 14px;
  }

  .it {
    padding: 7px 9px;
    font-size: 12px;
  }
}
</style>
