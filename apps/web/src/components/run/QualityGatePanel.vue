<script setup lang="ts">
/**
 * 质量门禁面板：按本 run 适用的阶段做检查 + 问题清单 + 豁免操作。
 *
 * 阶段集合由服务端按本 run 实际产出的产物推导（有正文才查内容，有画面才查画面
 * 覆盖，有配音字幕或审片问题才查声音，合成出成片才查成片），面板只渲染这些阶段，
 * 避免对不存在的产物判出假红。
 * 「阶段适用」不等于「已有结论」：没跑过检查时该阶段没有门禁行，详情端点按契约回 404，
 * 所以点开一个没有门禁行的阶段只提示尚未检查，不去发这个注定失败的请求。
 * 点击阶段标签加载该阶段的详细问题列表，支持 blocking 问题的豁免与取消豁免。
 */
import { computed, onMounted, ref, watch } from 'vue'
import Icon from '../common/Icon.vue'
import { qualityGatesApi } from '../../lib/api/runs'
import {
  checkerLabel,
  dimensionLabel,
  evidenceSummary,
  severityLabel,
} from '../../lib/quality-gate-labels'

// ─── 属性 ────────────────────────────────────────────────────────────────────

const props = defineProps<{
  runId: number
  episodeIdx: number
  /** 是否展示集号：非按集运行的模板没有按集切分的概念 */
  showEpisode?: boolean
}>()

// ─── 类型定义 ────────────────────────────────────────────────────────────────

interface GateStatus {
  runId: number
  episodeIdx: number
  stage: string
  status: 'pending' | 'pass' | 'fail' | 'exempt'
  blockingCount: number
  warningCount: number
  exemptCount: number
  checkedAt: string | null
}

interface QualityIssue {
  id: number
  runId: number
  episodeIdx: number
  stage: string
  checker: string
  dimension: string
  severity: string
  checkType: string
  targetType: string
  targetId: string
  evidence: Record<string, unknown>
  suggestion: string
  exempted: boolean
  exemptedBy: string | null
  exemptedAt: string | null
  exemptReason: string | null
  createdAt: string
}

// ─── 阶段定义 ────────────────────────────────────────────────────────────────

interface StageDef {
  key: string
  label: string
}

/**
 * 阶段显示名取「检查对象」而非生产工序：同一套门禁要服务选题雷达、图文笔记、设定包
 * 这些不产分场的模板，工序名（大纲 / 分集 / 分场 / 台词）只对影视流水线成立。
 * 数据库存的是 key，改显示名不影响存量门禁行。
 */
const ALL_STAGES: StageDef[] = [
  { key: 'outline', label: '内容' },
  { key: 'episode', label: '连续性' },
  { key: 'scene', label: '画面' },
  { key: 'dialogue', label: '声音' },
  { key: 'final', label: '成片' },
]

/** 服务端判定的适用阶段（null = 还没拉到，先按全量渲染） */
const applicableStages = ref<string[] | null>(null)

/** 渲染用的阶段序列：按服务端下发的适用阶段裁剪，顺序仍取流水线顺序 */
const stages = computed<StageDef[]>(() => {
  const keys = applicableStages.value
  if (!keys) return ALL_STAGES
  return ALL_STAGES.filter((s) => keys.includes(s.key))
})

/** 本运行没有任何可校验对象：不出阶段条，也不该允许触发检查 */
const noStages = computed(
  () => applicableStages.value !== null && applicableStages.value.length === 0,
)

// ─── 状态 ────────────────────────────────────────────────────────────────────

const gates = ref<GateStatus[]>([])
const selectedStage = ref<string | null>(null)
const stageIssues = ref<QualityIssue[]>([])
const loading = ref(false)
const triggering = ref(false)
const loadingIssues = ref(false)
const errText = ref('')

/** 豁免弹窗：当前正在操作的问题 id */
const exemptingId = ref<number | null>(null)
const exemptReason = ref('')
const exemptSubmitting = ref(false)

// ─── 计算属性 ────────────────────────────────────────────────────────────────

/** 按阶段索引查找门禁状态 */
function gateForStage(stageKey: string): GateStatus | undefined {
  return gates.value.find((g) => g.stage === stageKey)
}

/** 当前选中阶段的门禁状态 */
const selectedGate = computed(() =>
  selectedStage.value ? gateForStage(selectedStage.value) : null,
)

/** 状态图标映射：兜底档同时覆盖「闸门待检查」与「本阶段还没有门禁行」 */
function statusIcon(status: string): string {
  switch (status) {
    case 'pass':
      return 'check'
    case 'fail':
      return 'x'
    case 'exempt':
      return 'shield'
    default:
      return 'clock'
  }
}

/** 状态颜色类名 */
function statusColor(status: string): string {
  switch (status) {
    case 'pass':
      return 'var(--ok)'
    case 'fail':
      return 'var(--bad)'
    case 'exempt':
      return 'var(--warn)'
    default:
      return 'var(--text-2)'
  }
}

/** 严重程度 badge 类名 */
function severityBadgeClass(severity: string): string {
  switch (severity) {
    case 'blocking':
      return 'failed'
    case 'warning':
      return 'queued'
    default:
      return ''
  }
}

// ─── 数据加载 ────────────────────────────────────────────────────────────────

/** 加载全部门禁状态 */
async function loadGates(): Promise<void> {
  loading.value = true
  errText.value = ''
  try {
    const res = await qualityGatesApi.getAll(props.runId, props.episodeIdx)
    gates.value = res.gates
    applicableStages.value = res.applicableStages
  } catch (err) {
    errText.value = err instanceof Error ? err.message : '加载门禁失败'
  } finally {
    loading.value = false
  }
}

/**
 * 加载指定阶段的问题列表。
 * 没有门禁行的阶段还没跑过检查，详情端点对它回 404，拒因是给接口调用方看的原文；这里早退让面板
 * 按「尚未检查」说明状态，而不是把一个契约性的 404 摊成使用者无从处理的红字。
 */
async function loadStageIssues(stage: string): Promise<void> {
  stageIssues.value = []
  if (!gateForStage(stage)) return
  loadingIssues.value = true
  try {
    const res = await qualityGatesApi.getStage(
      props.runId,
      stage,
      props.episodeIdx,
    )
    stageIssues.value = res.issues
  } catch (err) {
    errText.value = err instanceof Error ? err.message : '加载问题列表失败'
  } finally {
    loadingIssues.value = false
  }
}

/** 触发全部门禁检查 */
async function triggerAll(): Promise<void> {
  triggering.value = true
  errText.value = ''
  try {
    const res = await qualityGatesApi.triggerAll(props.runId, props.episodeIdx)
    gates.value = res.gates
    applicableStages.value = res.applicableStages
    // 如果当前已选中阶段，刷新其问题列表
    if (selectedStage.value) {
      await loadStageIssues(selectedStage.value)
    }
  } catch (err) {
    errText.value = err instanceof Error ? err.message : '触发检查失败'
  } finally {
    triggering.value = false
  }
}

/** 选择阶段标签 */
function selectStage(stageKey: string): void {
  if (selectedStage.value === stageKey) {
    selectedStage.value = null
    stageIssues.value = []
    return
  }
  selectedStage.value = stageKey
  loadStageIssues(stageKey)
}

/**
 * 进入豁免编辑态。
 * 原来写成模板内联多语句（`exemptingId = issue.id` 换行 `exemptReason = ''`）：
 * 代码格式器按「不加分号」风格拆行后，Vue 模板把它当单个表达式解析直接编译失败——
 * 类型检查不解析模板属性，这类断裂只在 vite build 才暴露，故多语句一律收进函数。
 */
function startExemptEdit(issueId: number): void {
  exemptingId.value = issueId
  exemptReason.value = ''
}

/** 退出豁免编辑态（不落库，与「取消豁免」的 unexempt 动作不同） */
function dismissExemptEdit(): void {
  exemptingId.value = null
  exemptReason.value = ''
}

/** 提交豁免 */
async function submitExempt(issueId: number): Promise<void> {
  if (!exemptReason.value.trim()) return
  exemptSubmitting.value = true
  try {
    await qualityGatesApi.exemptIssue(issueId, exemptReason.value.trim())
    exemptingId.value = null
    exemptReason.value = ''
    // 刷新当前阶段问题列表与门禁状态
    if (selectedStage.value) {
      await loadStageIssues(selectedStage.value)
    }
    await loadGates()
  } catch (err) {
    errText.value = err instanceof Error ? err.message : '豁免失败'
  } finally {
    exemptSubmitting.value = false
  }
}

/** 取消豁免 */
async function cancelExempt(issueId: number): Promise<void> {
  exemptSubmitting.value = true
  try {
    await qualityGatesApi.unexemptIssue(issueId)
    // 刷新当前阶段问题列表与门禁状态
    if (selectedStage.value) {
      await loadStageIssues(selectedStage.value)
    }
    await loadGates()
  } catch (err) {
    errText.value = err instanceof Error ? err.message : '取消豁免失败'
  } finally {
    exemptSubmitting.value = false
  }
}

// ─── 生命周期 ────────────────────────────────────────────────────────────────

onMounted(() => {
  loadGates()
})

watch(
  () => [props.runId, props.episodeIdx],
  () => {
    selectedStage.value = null
    stageIssues.value = []
    loadGates()
  },
)
</script>

<template>
  <div class="panel" style="padding: 14px 16px">
    <!-- 标题行 -->
    <div
      style="display: flex; align-items: center; gap: 8px; margin-bottom: 12px"
    >
      <Icon name="shield" :size="15" />
      <span style="font-size: 13px; font-weight: 600">质量门禁</span>
      <span v-if="showEpisode" class="chip">第 {{ episodeIdx }} 集</span>
      <span v-if="loading" class="muted" style="margin-left: auto"
        >加载中...</span
      >
      <button
        class="btn sm"
        style="margin-left: auto"
        :disabled="triggering || loading || noStages"
        @click="triggerAll"
      >
        <Icon :name="triggering ? 'refresh' : 'play'" :size="12" />
        {{ triggering ? '检查中...' : '运行全部检查' }}
      </button>
    </div>

    <!-- 错误提示 -->
    <div v-if="errText" class="err-text">{{ errText }}</div>

    <!-- 阶段时间线（横向步骤条）：节点等分宽度，窄栏不产生横向滚动 -->
    <div
      v-if="!loading && stages.length > 0"
      style="
        display: flex;
        align-items: center;
        gap: 0;
        margin-bottom: 14px;
        padding: 8px 0;
      "
    >
      <template v-for="(stage, idx) in stages" :key="stage.key">
        <!-- 阶段节点 -->
        <button
          class="stage-node"
          :class="{ active: selectedStage === stage.key }"
          @click="selectStage(stage.key)"
        >
          <!-- 状态图标 -->
          <span
            class="stage-icon"
            :style="{
              color: statusColor(gateForStage(stage.key)?.status ?? 'pending'),
            }"
          >
            <Icon
              :name="statusIcon(gateForStage(stage.key)?.status ?? 'pending')"
              :size="14"
            />
          </span>
          <span class="stage-label">{{ stage.label }}</span>
          <!-- 计数 -->
          <span v-if="gateForStage(stage.key)" class="stage-counts">
            <span
              v-if="gateForStage(stage.key)!.blockingCount > 0"
              class="count-bad"
            >
              {{ gateForStage(stage.key)!.blockingCount }}
            </span>
            <span
              v-if="gateForStage(stage.key)!.warningCount > 0"
              class="count-warn"
            >
              {{ gateForStage(stage.key)!.warningCount }}
            </span>
            <span
              v-if="gateForStage(stage.key)!.exemptCount > 0"
              class="count-exempt"
            >
              {{ gateForStage(stage.key)!.exemptCount }}
            </span>
          </span>
        </button>
        <!-- 连接线 -->
        <div
          v-if="idx < stages.length - 1"
          class="stage-connector"
          :style="{
            background:
              gateForStage(stage.key)?.status === 'pass'
                ? 'var(--ok)'
                : gateForStage(stage.key)?.status === 'fail'
                  ? 'var(--bad)'
                  : 'var(--border)',
          }"
        />
      </template>
    </div>

    <!-- 加载中占位 -->
    <div v-if="loading" class="empty" style="padding: 20px 0">
      <Icon name="refresh" :size="18" />
      <p style="margin: 8px 0 0">加载门禁状态...</p>
    </div>

    <!-- 无适用阶段占位：本运行没产出任何可校验对象，任何门禁结论都是空话 -->
    <div
      v-if="!loading && noStages && !errText"
      class="empty"
      style="padding: 20px 0"
    >
      <Icon name="shield" :size="20" />
      <p style="margin: 8px 0 0">
        本运行还没有产出可校验的内容，暂无适用的门禁阶段
      </p>
    </div>

    <!-- 无数据占位 -->
    <div
      v-if="!loading && !noStages && gates.length === 0 && !errText"
      class="empty"
      style="padding: 20px 0"
    >
      <Icon name="shield" :size="20" />
      <p style="margin: 8px 0 12px">
        尚未运行门禁检查，点击「运行全部检查」检查本模板适用的
        {{ stages.length }} 个阶段
      </p>
    </div>

    <!-- 问题列表 -->
    <div v-if="selectedStage && !loadingIssues && stageIssues.length > 0">
      <div
        style="
          font-size: 12px;
          font-weight: 500;
          color: var(--text-2);
          margin-bottom: 8px;
        "
      >
        <Icon name="alert" :size="12" />
        {{
          selectedGate?.status === 'pass'
            ? '全部通过'
            : `${stageIssues.length} 个问题`
        }}
      </div>
      <div
        style="
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 14px;
        "
      >
        <div
          v-for="issue in stageIssues"
          :key="issue.id"
          class="card"
          style="padding: 10px 12px"
        >
          <!-- 问题头部：checker + 维度 + 严重程度 -->
          <div
            style="
              display: flex;
              align-items: center;
              gap: 8px;
              margin-bottom: 6px;
              flex-wrap: wrap;
            "
          >
            <span style="font-size: 12px; font-weight: 600">{{
              checkerLabel(issue.checker)
            }}</span>
            <span class="badge" :class="severityBadgeClass(issue.severity)">
              {{ severityLabel(issue.severity) }}
            </span>
            <span class="chip" style="font-size: 10px">{{
              dimensionLabel(issue.dimension)
            }}</span>
            <!-- 已豁免标记 -->
            <span
              v-if="issue.exempted"
              class="badge"
              style="
                background: var(--warn-weak, rgb(234 179 8 / 15%));
                color: var(--warn);
              "
            >
              已豁免
            </span>
          </div>

          <!-- evidence 摘要 -->
          <div
            v-if="Object.keys(issue.evidence).length > 0"
            class="mono"
            style="
              font-size: 11px;
              color: var(--text-2);
              margin-bottom: 6px;
              word-break: break-all;
              line-height: 1.5;
            "
          >
            {{ evidenceSummary(issue.evidence) }}
          </div>

          <!-- 建议 -->
          <p
            v-if="issue.suggestion"
            style="
              font-size: 11.5px;
              color: var(--text-2);
              margin: 0 0 8px;
              line-height: 1.5;
            "
          >
            {{ issue.suggestion }}
          </p>

          <!-- 豁免原因展示 -->
          <div
            v-if="issue.exempted && issue.exemptReason"
            style="
              font-size: 11px;
              color: var(--text-2);
              padding: 6px 8px;
              background: var(--panel-2);
              border-radius: var(--radius-sm);
              margin-bottom: 8px;
            "
          >
            豁免原因：{{ issue.exemptReason }}
          </div>

          <!-- 操作按钮 -->
          <div style="display: flex; gap: 6px; align-items: center">
            <!-- 未豁免的 blocking 问题：显示豁免按钮 -->
            <template v-if="!issue.exempted && issue.severity === 'blocking'">
              <button
                v-if="exemptingId !== issue.id"
                class="btn sm"
                style="font-size: 11px; padding: 2px 8px"
                :disabled="exemptSubmitting"
                @click="startExemptEdit(issue.id)"
              >
                豁免
              </button>
              <!-- 豁免输入框 -->
              <div
                v-else
                style="display: flex; gap: 4px; align-items: center; flex: 1"
              >
                <input
                  v-model="exemptReason"
                  type="text"
                  placeholder="豁免原因..."
                  style="
                    flex: 1;
                    font-size: 11px;
                    padding: 3px 6px;
                    border: 1px solid var(--border);
                    border-radius: var(--radius-sm);
                    background: var(--panel-2);
                    color: var(--text);
                    outline: none;
                  "
                  @keydown.enter="submitExempt(issue.id)"
                />
                <button
                  class="btn sm primary"
                  style="font-size: 11px; padding: 2px 8px"
                  :disabled="exemptSubmitting || !exemptReason.trim()"
                  @click="submitExempt(issue.id)"
                >
                  确认
                </button>
                <button
                  class="btn sm"
                  style="font-size: 11px; padding: 2px 8px"
                  @click="dismissExemptEdit()"
                >
                  取消
                </button>
              </div>
            </template>
            <!-- 已豁免的问题：显示取消豁免按钮 -->
            <button
              v-if="issue.exempted"
              class="btn sm"
              style="font-size: 11px; padding: 2px 8px"
              :disabled="exemptSubmitting"
              @click="cancelExempt(issue.id)"
            >
              取消豁免
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 选中阶段已有门禁结论、但一条问题都没落下 -->
    <div
      v-if="
        selectedStage &&
        !loadingIssues &&
        stageIssues.length === 0 &&
        selectedGate
      "
      class="empty"
      style="padding: 16px 0"
    >
      <Icon name="check" :size="16" />
      <p style="margin: 6px 0 0; font-size: 12px">该阶段无问题</p>
    </div>

    <!-- 选中阶段还没有门禁结论：没跑过检查就没有问题清单可列 -->
    <div
      v-if="selectedStage && !loadingIssues && !selectedGate"
      class="empty"
      style="padding: 16px 0"
    >
      <Icon name="clock" :size="16" />
      <p style="margin: 6px 0 0; font-size: 12px">
        该阶段尚未检查，点「运行全部检查」后在这里列出问题
      </p>
    </div>

    <!-- 加载问题中 -->
    <div
      v-if="loadingIssues"
      class="muted"
      style="text-align: center; padding: 12px 0; font-size: 12px"
    >
      <Icon name="refresh" :size="12" /> 加载问题列表...
    </div>
  </div>
</template>

<style scoped>
.stage-node {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 132px;
  padding: 6px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
  font-family: inherit;
}

.stage-node:hover {
  border-color: var(--accent);
  background: var(--accent-weak, rgb(99 102 241 / 8%));
}

.stage-node.active {
  border-color: var(--accent);
  background: var(--accent-weak, rgb(99 102 241 / 12%));
}

.stage-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.stage-label {
  max-width: 100%;
  overflow: hidden;
  font-size: 11px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.stage-counts {
  display: flex;
  gap: 4px;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.count-bad {
  color: var(--bad);
}

.count-warn {
  color: var(--warn);
}

.count-exempt {
  color: var(--text-2);
}

.stage-connector {
  flex: 0 0 12px;
  width: 12px;
  height: 2px;
  border-radius: 1px;
}
</style>
