<script setup lang="ts">
/**
 * 集级参数热调面板：
 * - 生效值：run.input._params（run 覆盖 > 项目设置 > 模板默认；仅未执行步骤读取新值）
 * - 编辑：白名单字段（image/video/audio/llm）+ 合规检查开关 → PATCH /runs/:id/params → 刷新 run
 *   中文标签、「改了会怎样」与控件选型在 lib/run-params-ui 单点声明；字段集与服务端白名单的
 *   逐键对齐由探针判定，界面不得给出会被 400 的字段
 * - 清除覆盖：把原本已填的字段清空 → 该键提交 null，服务端删键，回落到项目设置 / AI 配置默认实例
 * - 候选取数：通道与型号来自 /api-providers 的在用实例，画质档、时长域与声线来自模板 prefill；
 *   取不到即退回手填（不阻断热调，最终由服务端同一判据裁决），不把「读不到」说成「没有」
 * - 合规检查三态：跟随品牌设置（清除覆盖）/ 启用 / 关闭（本 run 跳过词库扫描与拦截）
 * - 留痕：run.input._params_log 倒序（时间 + 组.字段: from → to，字段名上屏用中文标签）
 * - queued/running/waiting_input 可编辑；failed 可调后重跑；completed/cancelled 只读
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { configApi, runApi, templateApi } from '../../lib/api'
import { autoHealDecisionLabel, readAutoHealLog } from '../../lib/auto-heal'
import { fmtTime } from '../../lib/format'
import {
  PARAM_GROUPS_UI,
  fieldLabelOf,
  fieldsOf as fieldsOfUi,
  hasAdvancedFields,
  paramFieldLabel,
  visibleGroupsOf,
  type ParamFieldUi,
  type ParamGroupUi,
} from '../../lib/run-params-ui'
import type {
  ApiProvider,
  ParamChange,
  Run,
  VideoOverride,
  VoiceOverride,
} from '../../lib/types'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import RunParamField from './RunParamField.vue'
import { useParamFieldCtx } from './use-param-field-ctx'

const props = defineProps<{ run: Run; actionKeys?: string[] }>()
const emit = defineEmits<{ changed: [] }>()

interface ParamLogEntry {
  at: number
  changes: ParamChange[]
  source: string
}

const canEdit = computed(() =>
  ['queued', 'running', 'waiting_input', 'failed'].includes(props.run.status),
)

/** 通道候选取自 AI 配置的在用实例；型号候选再按已选通道收窄。取数失败时控件退回手填而不是谎报「没有」 */
const providers = ref<ApiProvider[]>([])
const videoCaps = ref<VideoOverride | null>(null)
const voiceInfo = ref<VoiceOverride | null>(null)
const refsLoading = ref(false)
const refsFailed = ref(false)

async function loadRefs(): Promise<void> {
  if (!canEdit.value) return
  refsLoading.value = true
  refsFailed.value = false
  const [pv, pf] = await Promise.all([
    configApi.providers().catch(() => null),
    templateApi
      .prefill(props.run.projectId, props.run.templateKey)
      .catch(() => null),
  ])
  providers.value = pv?.items ?? []
  videoCaps.value = pf?.overrides?.video ?? null
  voiceInfo.value = pf?.overrides?.voice ?? null
  refsFailed.value = !pv && !pf
  refsLoading.value = false
}

const actionKeys = computed(() => props.actionKeys ?? [])
const shownGroups = computed<ParamGroupUi[]>(() => {
  const visible = visibleGroupsOf(actionKeys.value) as string[]
  return PARAM_GROUPS_UI.filter((g) => visible.includes(g.key))
})
/** 提交面覆盖主面与「高级」区：折叠只是收纳，收起的字段若已填仍要参与对账 */
function groupFields(g: ParamGroupUi): ParamFieldUi[] {
  return [
    ...fieldsOfUi(g, actionKeys.value, 'basic'),
    ...fieldsOfUi(g, actionKeys.value, 'advanced'),
  ]
}
function advFields(g: ParamGroupUi): ParamFieldUi[] {
  return fieldsOfUi(g, actionKeys.value, 'advanced')
}

const curParams = computed<Record<string, Record<string, unknown>>>(() => {
  const raw = props.run.input?._params
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as Record<string, Record<string, unknown>>
})

const paramLog = computed<ParamLogEntry[]>(() => {
  const raw = props.run.input?._params_log
  if (!Array.isArray(raw)) return []
  return [...(raw as ParamLogEntry[])].reverse()
})

/** 失败自愈决策（倒序，最近一次在最上） */
const autoHealLog = computed(() =>
  readAutoHealLog(props.run.input).slice().reverse(),
)

const fk = (g: string, f: string): string => `${g}.${f}`

/** 某组生效键值（模板专用；规避动态索引在 noUncheckedIndexedAccess 下的 undefined 收窄） */
function curEntries(g: string): Array<{ k: string; v: unknown }> {
  const grp = curParams.value[g]
  return grp ? Object.entries(grp).map(([k, v]) => ({ k, v })) : []
}

/** 编辑表单（字符串承载；把原本有值的字段清空 = 提交 null 取消该覆盖；数字字段提交前转 Number） */
const form = reactive<Record<string, string>>({})
/** 打开面板时的覆盖快照：只有「原本有值、现在被清空」的字段才发 null，未碰过的空字段不发 */
const baseline = reactive<Record<string, string>>({})

/** 合规检查开关只对含 compliance_check 步骤的 run 有意义 */
const showCompliance = computed(() =>
  actionKeys.value.includes('compliance_check'),
)
/** 当前 run 的合规检查覆盖（null = 未覆盖，跟随品牌设置） */
const complianceOverride = computed<boolean | null>(() => {
  const v = curParams.value.compliance?.['enabled']
  return typeof v === 'boolean' ? v : null
})
const COMPLIANCE_OPTIONS = [
  { v: '', t: '跟随品牌设置' },
  { v: 'true', t: '启用（词库扫描与拦截）' },
  { v: 'false', t: '关闭（跳过扫描与拦截）' },
] as const
const COMPLIANCE_SELECT_OPTIONS = COMPLIANCE_OPTIONS.map((o) => ({
  value: o.v,
  label: o.t,
}))
const complianceSel = ref<'' | 'true' | 'false'>('')

/**
 * 生效值只列「真覆盖了的」组：四组各写一行「未覆盖」是把同样的话重复四遍，
 * 读者要的是「这一集改了哪些」，一个都没改就说没有。
 */
const curRows = computed<
  Array<{ key: string; label: string; items: Array<{ k: string; t: string }> }>
>(() => {
  const rows: Array<{
    key: string
    label: string
    items: Array<{ k: string; t: string }>
  }> = []
  for (const g of shownGroups.value) {
    const entries = curEntries(g.key)
    if (!entries.length) continue
    rows.push({
      key: g.key,
      label: g.label,
      items: entries.map((e) => ({
        k: e.k,
        t: `${fieldLabelOf(g.key, e.k)}: ${fmtVal(e.v)}`,
      })),
    })
  }
  if (showCompliance.value && complianceOverride.value !== null) {
    rows.push({
      key: 'compliance',
      label: '合规',
      items: [
        {
          k: 'enabled',
          t: `词库扫描与拦截: ${complianceOverride.value ? '启用' : '关闭'}`,
        },
      ],
    })
  }
  return rows
})

function fillForm(): void {
  for (const g of PARAM_GROUPS_UI) {
    for (const f of g.fields) {
      const v = curParams.value[g.key]?.[f.key]
      const s = v === undefined || v === null ? '' : String(v)
      form[fk(g.key, f.key)] = s
      baseline[fk(g.key, f.key)] = s
    }
  }
  complianceSel.value =
    complianceOverride.value === null
      ? ''
      : (String(complianceOverride.value) as '' | 'true' | 'false')
}
onMounted(() => {
  fillForm()
  void loadRefs()
})
// run 切换时重填并重取候选（运行中 socket 刷新不覆盖正在编辑的内容）
watch(
  () => props.run.id,
  () => {
    fillForm()
    void loadRefs()
  },
)

const saving = ref(false)
const hint = ref('')
const errMsg = ref('')
let hintTimer: number | undefined

/** 控件上下文（能给哪些候选、留空跟随谁、此刻为什么改不了）装配在 use-param-field-ctx，面板只交出候选与表单值 */
const ctxOf = useParamFieldCtx({
  providers,
  videoCaps,
  voiceInfo,
  refsLoading,
  refsFailed,
  draftOf: (g, f) => form[fk(g, f)] ?? '',
})

function buildParams(): Record<string, Record<string, unknown>> | null {
  const out: Record<string, Record<string, unknown>> = {}
  for (const g of shownGroups.value) {
    for (const f of groupFields(g)) {
      const raw = (form[fk(g.key, f.key)] ?? '').trim()
      if (!raw) {
        // 原本有覆盖、现在被清空 → 提交 null 取消该键（服务端删键并留痕 from → null）
        if (baseline[fk(g.key, f.key)]) (out[g.key] ??= {})[f.key] = null
        continue
      }
      if (f.numeric) {
        const n = Number(raw)
        if (!Number.isFinite(n)) {
          errMsg.value = `${g.label}·${f.label} 需为数字`
          return null
        }
        ;(out[g.key] ??= {})[f.key] = n
      } else {
        ;(out[g.key] ??= {})[f.key] = raw
      }
    }
  }
  if (showCompliance.value) {
    const cur = complianceOverride.value
    if (complianceSel.value === 'true')
      (out['compliance'] ??= {})['enabled'] = true
    else if (complianceSel.value === 'false')
      (out['compliance'] ??= {})['enabled'] = false
    // 选「跟随品牌设置」且已有覆盖 → 传 null 清除该键（无覆盖时无需提交）
    else if (cur !== null) (out['compliance'] ??= {})['enabled'] = null
  }
  return out
}

async function save(): Promise<void> {
  if (saving.value) return
  errMsg.value = ''
  hint.value = ''
  const params = buildParams()
  if (!params) return
  if (Object.keys(params).length === 0) {
    hint.value = '未填写任何参数'
    return
  }
  saving.value = true
  try {
    const res = await runApi.updateParams(props.run.id, params)
    // 以服务端回执为准同步快照：已清除的键不再重复发 null，改过的值成为新基线
    for (const ch of res.applied) {
      const id = fk(ch.group, ch.key)
      const v = ch.to === null ? '' : String(ch.to)
      form[id] = v
      baseline[id] = v
    }
    const n = res.applied.length
    hint.value =
      n === 0
        ? '无变化（未产生留痕）'
        : props.run.status === 'failed'
          ? `已保存 ${n} 项（重跑后生效）`
          : `已生效 ${n} 项（后续未执行步骤读取新值）`
    emit('changed')
  } catch (e) {
    errMsg.value = e instanceof Error && e.message ? e.message : '提交失败'
  } finally {
    saving.value = false
    if (hintTimer) window.clearTimeout(hintTimer)
    hintTimer = window.setTimeout(() => {
      hint.value = ''
    }, 4000)
  }
}

/** 留痕值上屏：null 是「已清除覆盖」而不是字符串空值；合规开关按后果说启用/关闭 */
function fmtVal(v: unknown): string {
  if (v === null) return '已清除'
  if (v === undefined) return '—'
  if (typeof v === 'boolean') return v ? '启用' : '关闭'
  return String(v)
}
/** 留痕行的字段名：白名单内给中文标签，历史脏键原样带出不改写审计数据 */
function changeLabel(c: ParamChange): string {
  if (c.group === 'compliance') return '合规检查.开关'
  return paramFieldLabel(c.group, c.key)
}

onBeforeUnmount(() => {
  if (hintTimer) window.clearTimeout(hintTimer)
})
</script>

<template>
  <div class="panel pp-card">
    <div class="pp-head">
      <h3><Icon name="sliders" :size="13" /> 参数热调</h3>
      <span class="pp-sub">本集覆盖 &gt; 项目设置 &gt; 模板默认</span>
    </div>

    <!-- 生效值（只列改过的；一个都没改就一行说清） -->
    <div class="pp-cur">
      <div v-for="r in curRows" :key="r.key" class="pp-row">
        <span class="pp-gt">{{ r.label }}</span>
        <span v-for="e in r.items" :key="e.k" class="pp-kv">{{ e.t }}</span>
      </div>
      <span v-if="!curRows.length" class="pp-none"
        >本集未覆盖任何参数（跟随项目设置与默认通道）</span
      >
    </div>

    <!-- 编辑（终态只读） -->
    <template v-if="canEdit">
      <div v-for="g in shownGroups" :key="g.key" class="pp-grp">
        <div class="pp-gl">
          {{ g.label }}
          <span class="pp-blurp">{{ g.blurb }}</span>
        </div>
        <div class="pp-fields">
          <RunParamField
            v-for="f in fieldsOfUi(g, actionKeys, 'basic')"
            :key="f.key"
            :field="f"
            :ctx="ctxOf(g, f)"
            :model-value="form[fk(g.key, f.key)] ?? ''"
            @update:model-value="form[fk(g.key, f.key)] = String($event)"
          />
        </div>
        <details v-if="hasAdvancedFields(g, actionKeys)" class="pp-adv">
          <summary>高级 · 换服务商 / 型号</summary>
          <div class="pp-fields">
            <RunParamField
              v-for="f in advFields(g)"
              :key="f.key"
              :field="f"
              :ctx="ctxOf(g, f)"
              :model-value="form[fk(g.key, f.key)] ?? ''"
              @update:model-value="form[fk(g.key, f.key)] = String($event)"
            />
          </div>
        </details>
      </div>

      <div v-if="showCompliance" class="pp-grp">
        <div class="pp-gl">
          合规检查
          <span class="pp-blurp">成片文案是否过词库扫描与拦截</span>
        </div>
        <div class="pp-fields">
          <div class="pf">
            <Select
              v-model="complianceSel"
              :options="COMPLIANCE_SELECT_OPTIONS"
              aria-label="合规检查开关"
            />
            <p class="pf-n">关闭后本集跳过词库扫描与拦截，后续步骤照常执行</p>
          </div>
        </div>
      </div>

      <div class="pp-actions">
        <button
          class="btn primary"
          type="button"
          :disabled="saving"
          @click="save"
        >
          {{ saving ? '提交中…' : '应用热调' }}
        </button>
        <span v-if="errMsg" class="pp-hint err">{{ errMsg }}</span>
        <span v-else-if="hint" class="pp-hint ok">{{ hint }}</span>
      </div>
    </template>
    <div v-else class="pp-ro">
      run 已完成或取消，参数不可再调（历史留痕见下）
    </div>

    <!-- 失败自愈留痕（项目开关开启且发生过判定时出现） -->
    <div v-if="autoHealLog.length" class="pp-log">
      <div class="pp-gl">
        失败自愈留痕
        <span class="pp-blurp"
          >步骤报错后平台的处置判定（改参/重试/跳过/停止）</span
        >
      </div>
      <div v-for="(it, i) in autoHealLog" :key="i" class="pp-logrow">
        <span class="pp-lt mono">{{ fmtTime(it.at) }}</span>
        <span class="pp-lc">
          <span class="pp-heal">{{ autoHealDecisionLabel(it.decision) }}</span>
          <span class="pp-chg">{{ it.detail }}</span>
        </span>
      </div>
    </div>

    <!-- 留痕时间线 -->
    <div v-if="paramLog.length" class="pp-log">
      <div class="pp-gl">
        热调留痕
        <span class="pp-blurp">每次提交实际改动的项与前后值</span>
      </div>
      <div v-for="(it, i) in paramLog" :key="i" class="pp-logrow">
        <span class="pp-lt mono">{{ fmtTime(it.at) }}</span>
        <span class="pp-lc">
          <span v-for="(c, j) in it.changes" :key="j" class="pp-chg"
            >{{ changeLabel(c) }}: {{ fmtVal(c.from) }} →
            {{ fmtVal(c.to) }}</span
          >
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pp-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pp-head h3 {
  margin: 0 0 3px;
  font-size: 13.5px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
}

.pp-sub {
  margin-left: 8px;
  font-size: 11px;
  color: var(--text-3);
}

.pp-cur {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.pp-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.pp-gt {
  font-size: 12px;
  color: var(--text-3);
  width: 34px;
  flex: none;
}

.pp-kv {
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 1px 7px;
}

.pp-none {
  font-size: 11.5px;
  color: var(--text-3);
}

.pp-grp {
  border-top: 1px dashed var(--border);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.pp-gl {
  font-size: 11.5px;
  color: var(--text-3);
}

.pp-blurp {
  margin-left: 6px;
  font-size: 11px;
  color: var(--text-3);
  opacity: 0.85;
}

.pp-fields {
  display: grid;
  /* 单列：侧栏宽约 380px，两列会把每行说明挤成参差的碎块，字段高也参差不齐 */
  grid-template-columns: 1fr;
  gap: 11px;
}

.pp-adv {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px 10px;
  background: var(--panel-2);
}

.pp-adv summary {
  cursor: pointer;
  font-size: 11.5px;
  color: var(--text-3);
  list-style: none;
}

.pp-adv summary::-webkit-details-marker {
  display: none;
}

.pp-adv summary::before {
  content: '▸ ';
}

.pp-adv[open] summary::before {
  content: '▾ ';
}

.pp-adv .pp-fields {
  margin-top: 8px;
}

.pf {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pf .u-select {
  font-size: 12px;
  color: var(--text);
  min-width: 0;
}

.pf :deep(.u-select-trigger) {
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 12px;
  color: var(--text);
}

.pf :deep(.u-select-trigger:focus-visible),
.pf .u-select.is-open :deep(.u-select-trigger) {
  border-color: var(--accent);
  box-shadow: none;
}

.pf-n {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-3);
}

.pp-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pp-hint {
  font-size: 11.5px;
  color: var(--text-3);
}

.pp-hint.err {
  color: var(--bad);
}

.pp-hint.ok {
  color: var(--ok);
}

.pp-ro {
  font-size: 12px;
  color: var(--text-3);
}

.pp-log {
  border-top: 1px dashed var(--border);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pp-logrow {
  display: flex;
  gap: 9px;
  font-size: 11.5px;
  align-items: baseline;
}

.pp-lt {
  color: var(--text-3);
  flex: none;
}

.pp-lc {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pp-chg {
  color: var(--text-2);
}

.pp-heal {
  font-size: 11.5px;
  color: var(--text);
  font-weight: 600;
}
</style>
