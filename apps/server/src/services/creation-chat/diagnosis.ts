/**
 * 失败/挂起的读派生诊断（零写入、零后台任务、零模型调用）。
 * 每次读取会话详情按当前库内事实重算，同一库快照必得同一结论（仅 at 不同），
 * 因此不建表、不写消息、不加锁；所有建议只映射到既有动作，诊断本身不启动任何运行。
 */
import type { PipelineRun, genTasks, pipelineSteps } from '../../db/schema'
import { isEasyChainRun } from '../../pipeline/chain'
import { TERMINAL_RUN_STATUSES } from '../run-delete'
import type { ResumeConfigDrift } from './recipe'

export type DiagnosisState = 'waiting' | 'stalled' | 'failed' | 'cancelled' | 'done'
export type DiagnosisCause =
  | 'waiting_review' | 'stalled' | 'config_drift' | 'ambiguous_submission'
  | 'gate_rejected' | 'delivery_missing' | 'provider_failed' | 'cancelled' | 'unknown'

export interface DiagnosisSuggestion {
  id: 'open_review' | 'verify_then_resume' | 'accept_config_drift' | 'resume'
  | 'rework' | 'replan' | 'open_run' | 'settings'
  label: string
  detail?: string
  /** 前端只做导航/聚焦，不新增写动作 */
  action: 'focus_recovery' | 'open_review' | 'open_run' | 'prefill_replan' | 'open_settings'
}

export interface RunDiagnosis {
  at: number
  state: DiagnosisState
  cause: { code: DiagnosisCause; title: string; detail: string }
  facts: string[]
  suggestions: DiagnosisSuggestion[]
  hang: { kind: 'waiting_review' | 'stalled'; sinceMs: number; thresholdMs: number } | null
}

type Step = typeof pipelineSteps.$inferSelect
type Task = typeof genTasks.$inferSelect

export interface StepHealthStep {
  seq: number
  stepKey: string
  actionKey: string
  status: string
  output: string | null
}

export interface AgentStepHealth {
  /** 本 run status=failed 的步骤行数（与下方 failedSteps 判定同源，不另立口径） */
  failed_step_count: number
  failed_step_keys: string[]
  /** 真实阻塞：失败步骤所在工具族没有任何成功产物（计入「需处理」与降级） */
  blocking_failed_step_count: number
  blocking_failed_step_keys: string[]
  /** 设计内择优重试：失败步骤所在工具族已有成功产物，不计「需处理」 */
  retry_recovered_step_count: number
  retry_recovered_step_keys: string[]
  /** 本 run status=skipped 的步骤枚数与去重后的步骤键（按首次出现顺序） */
  skipped_step_count: number
  skipped_step_keys: string[]
  /** 跳过原因码计数：仅记录实际出现过的原因码，不预置零值 */
  skipped_reason_counts: Record<string, number>
  degraded: boolean
  has_usable_artifact: boolean
}

export interface RunOwnedArtifact {
  id: number
  runId: number | null
  deletedAt: number | null
}

/**
 * 「可用产物」唯一口径：必须归属本 run 且未删除（交付落库与 live 投影共用同一结论）。
 * 项目级既有资产、跨 run 资产不计入；交付声明里引用既有资产只计数不冒充本轮产出。
 */
export function usableRunArtifactsOf<T extends RunOwnedArtifact>(rows: readonly T[], runId: number, allowedIds?: readonly number[]): T[] {
  const allowed = allowedIds ? new Set(allowedIds) : null
  return rows.filter((a) => a.runId === runId && a.deletedAt === null && (!allowed || allowed.has(a.id)))
}

/** 本 run 成功步骤声明的产出资产编号集合（交付可用产物与 live 投影共用）。 */
export function outputAssetIdsOfSteps(steps: readonly StepHealthStep[]): Set<number> {
  const ids = new Set<number>()
  for (const s of steps) {
    if (s.status !== 'succeeded') continue
    try {
      const data = JSON.parse(s.output ?? '{}') as { asset_ids?: unknown; asset_id?: unknown }
      const raw = Array.isArray(data.asset_ids) ? [...data.asset_ids, data.asset_id] : [data.asset_id]
      for (const n of raw) {
        if (typeof n === 'number' && Number.isInteger(n) && n > 0) ids.add(n)
      }
    } catch {
      /* 非法输出按无产物处理 */
    }
  }
  return ids
}

/** 失败步骤的唯一口径：pipeline_steps 中 status === 'failed' 的行（诊断与交付终态聚合同源）。 */
export function failedStepsOf<T extends { status: string }>(steps: readonly T[]): T[] {
  return steps.filter((s) => s.status === 'failed')
}

function outputAssetCount(raw: string | null): number {
  try {
    const data = JSON.parse(raw ?? '{}') as { asset_ids?: unknown; asset_id?: unknown }
    if (Array.isArray(data.asset_ids)) return data.asset_ids.filter((n) => typeof n === 'number' && Number.isInteger(n) && n > 0).length
    if (typeof data.asset_id === 'number' && Number.isInteger(data.asset_id) && data.asset_id > 0) return 1
  } catch {
    /* 非法输出按无产物处理 */
  }
  return 0
}

function stepFamily(step: { stepKey: string; actionKey: string }): string {
  const idx = step.stepKey.indexOf(':')
  return idx > 0 ? step.stepKey.slice(0, idx) : step.actionKey
}

function skippedReasonOf(raw: string | null): string | null {
  try {
    const data = JSON.parse(raw ?? '{}') as { skipped?: { reason?: unknown } }
    return typeof data.skipped?.reason === 'string' && data.skipped.reason ? data.skipped.reason : null
  } catch {
    return null
  }
}

interface SkippedFacts {
  skipped_step_count: number
  skipped_step_keys: string[]
  skipped_reason_counts: Record<string, number>
  delivery_step_skipped: boolean
}

/** 跳过事实的唯一回算口径（live 与历史快照共用）：交付步＝seq 最大步（空集合不判交付步） */
function skippedFactsOf(steps: readonly StepHealthStep[]): SkippedFacts {
  const skipped = steps.filter((s) => s.status === 'skipped')
  const reasonCounts: Record<string, number> = {}
  for (const s of skipped) {
    const reason = skippedReasonOf(s.output)
    if (reason) reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1
  }
  const deliveryStep = steps.length ? steps.reduce((latest, s) => (s.seq > latest.seq ? s : latest)) : null
  return {
    skipped_step_count: skipped.length,
    skipped_step_keys: [...new Set(skipped.map((s) => s.stepKey))],
    skipped_reason_counts: reasonCounts,
    delivery_step_skipped: deliveryStep?.status === 'skipped',
  }
}

function degradedOf(blockingCount: number, hasUsableArtifact: boolean, deliveryStepSkipped: boolean): boolean {
  return blockingCount > 0 || !hasUsableArtifact || deliveryStepSkipped
}

/**
 * 交付终态的步骤健康摘要（纯函数，供交付落库与历史 run 投影共用）：
 * 失败步骤按工具族是否已有成功产物分为「设计内择优重试」与「真实阻塞（需处理）」；
 * 存在阻塞失败、终态无可用产物或交付步被跳过即 degraded=true，降级事实随 summary 结构化落库。
 */
export function summarizeStepHealth(steps: readonly StepHealthStep[], hasUsableArtifact: boolean): AgentStepHealth {
  const failed = failedStepsOf(steps)
  const skipped = skippedFactsOf(steps)
  const succeededFamilies = new Set(
    steps
      .filter((s) => s.status === 'succeeded' && outputAssetCount(s.output) > 0)
      .map(stepFamily),
  )
  const blocking = failed.filter((s) => !succeededFamilies.has(stepFamily(s)))
  const retryRecovered = failed.filter((s) => succeededFamilies.has(stepFamily(s)))
  return {
    failed_step_count: failed.length,
    failed_step_keys: [...new Set(failed.map((s) => s.stepKey))],
    blocking_failed_step_count: blocking.length,
    blocking_failed_step_keys: [...new Set(blocking.map((s) => s.stepKey))],
    retry_recovered_step_count: retryRecovered.length,
    retry_recovered_step_keys: [...new Set(retryRecovered.map((s) => s.stepKey))],
    skipped_step_count: skipped.skipped_step_count,
    skipped_step_keys: skipped.skipped_step_keys,
    skipped_reason_counts: skipped.skipped_reason_counts,
    degraded: degradedOf(blocking.length, hasUsableArtifact, skipped.delivery_step_skipped),
    has_usable_artifact: hasUsableArtifact,
  }
}

function storedStepHealth(summary: string | null): AgentStepHealth | null {
  try {
    const parsed = JSON.parse(summary ?? '{}') as { step_health?: unknown }
    const stored = parsed.step_health
    if (
      stored &&
      typeof stored === 'object' &&
      !Array.isArray(stored) &&
      typeof (stored as { failed_step_count?: unknown }).failed_step_count === 'number' &&
      typeof (stored as { blocking_failed_step_count?: unknown }).blocking_failed_step_count === 'number' &&
      typeof (stored as { degraded?: unknown }).degraded === 'boolean'
    ) {
      return stored as AgentStepHealth
    }
  } catch {
    /* 非法 summary 按无快照回算 */
  }
  return null
}

/**
 * run 级步骤健康归一化（聊天投影与 run 详情读侧唯一共享入口）：
 * 仅终态参与；stored 快照与 live 回算共用「本 run 成功步骤产出且归属本 run」的可用产物口径。
 */
export function runStepHealthOf(
  run: Pick<PipelineRun, 'id' | 'status' | 'summary'>,
  steps: readonly StepHealthStep[],
  assets: readonly RunOwnedArtifact[],
): AgentStepHealth | null {
  if (!TERMINAL_RUN_STATUSES.includes(run.status)) return null
  const hasUsableArtifact = usableRunArtifactsOf(assets, run.id, [...outputAssetIdsOfSteps(steps)]).length > 0
  const skipped = skippedFactsOf(steps)
  const stored = storedStepHealth(run.summary)
  if (stored) {
    return {
      ...stored,
      skipped_step_count: skipped.skipped_step_count,
      skipped_step_keys: skipped.skipped_step_keys,
      skipped_reason_counts: skipped.skipped_reason_counts,
      has_usable_artifact: hasUsableArtifact,
      degraded: degradedOf(stored.blocking_failed_step_count, hasUsableArtifact, skipped.delivery_step_skipped),
    }
  }
  return summarizeStepHealth(steps, hasUsableArtifact)
}

/** run 详情响应体挂载归一化 step_health：非终态不落快照并剥掉陈旧快照。 */
export function withRunStepHealth(
  view: Record<string, unknown>,
  run: Pick<PipelineRun, 'id' | 'status' | 'summary'>,
  steps: readonly StepHealthStep[],
  assets: readonly RunOwnedArtifact[],
): Record<string, unknown> {
  const health = runStepHealthOf(run, steps, assets)
  const raw = view.summary
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (health) view.summary = { ...(obj ?? {}), step_health: health }
  else if (obj && 'step_health' in obj) {
    const { step_health: _dropped, ...rest } = obj
    view.summary = rest
  }
  return view
}

/** 诊断只消费投影已算出的字段，不额外读库；形态与 creationDetail 的 progress 兼容。 */
export interface DiagnosisProgress {
  status: string
  review: { title?: string; stepKey?: string } | null
  uncertainTasks: readonly unknown[]
  recovery: { configDrift: ResumeConfigDrift[] }
}

export interface DiagnosisInput {
  run: PipelineRun
  steps: Step[]
  tasks: Task[]
  progress: DiagnosisProgress
}

const MIN = 60_000
const HOUR = 60 * MIN

/** 步骤输出/模板快照的宽松 JSON 读取：非法或非对象一律回空对象（诊断只读，不抛错）。 */
function readJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch { return {} }
}

function envMinutes(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n * MIN : fallback
}

function envHours(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n * HOUR : fallback
}

/** 开关只影响展示，不影响任何执行闸；显式关闭时返回 null。 */
export function diagnosisEnabled(): boolean {
  const v = (process.env.CSTUDIO_DIAGNOSIS ?? '').trim().toLowerCase()
  return !(v === '0' || v === 'off' || v === 'false')
}

/** 某步骤输出是否被模板声明 reject:stop 的人工闸拒绝过（成果保留下来的那种终态）。 */
function gateRejected(run: PipelineRun, steps: Step[]): boolean {
  const snapshot = readJsonRecord(run.templateSnapshot)
  if (!Array.isArray(snapshot.steps)) return false
  const stopKeys = new Set(snapshot.steps.flatMap((def) => {
    if (!def || typeof def !== 'object') return []
    const entry = def as { key?: unknown; gate?: { reject?: unknown } }
    return typeof entry.key === 'string' && entry.gate?.reject === 'stop' ? [entry.key] : []
  }))
  if (!stopKeys.size) return false
  return steps.some((s) => {
    const gate = readJsonRecord(s.output)['gate']
    return stopKeys.has(s.stepKey) && !!gate && typeof gate === 'object'
      && (gate as { decision?: unknown }).decision === 'reject'
  })
}

function causeOf(code: DiagnosisCause, title: string, detail: string): RunDiagnosis['cause'] {
  return { code, title, detail }
}

/**
 * 分类按优先级取主因；facts 可并列。无失败/挂起时返回 null，不改变既有卡片流。
 * 阈值按读取时环境变量解析，非法/缺失回落默认；waiting_input 无论多久都不置败。
 */
export function diagnoseRun(input: DiagnosisInput, now = Date.now()): RunDiagnosis | null {
  if (!diagnosisEnabled()) return null
  const { run, steps, tasks, progress } = input
  const lastActivity = Math.max(run.updatedAt, ...steps.map((s) => s.updatedAt), ...tasks.map((t) => t.updatedAt))
  const idle = Math.max(0, now - lastActivity)
  const easy = isEasyChainRun(run)
  const waitingThreshold = envHours('CSTUDIO_HANG_WAITING_HOURS', 24 * HOUR)
  const queuedThreshold = envMinutes('CSTUDIO_STALL_QUEUED_MINUTES', 10 * MIN)
  const runningThreshold = envMinutes('CSTUDIO_STALL_RUNNING_MINUTES', 120 * MIN)
  const days = (ms: number) => (ms >= 2 * 24 * HOUR ? `${Math.floor(ms / (24 * HOUR))} 天` : `${Math.max(1, Math.round(ms / HOUR))} 小时`)
  const resumeSuggestion = (): DiagnosisSuggestion => easy
    ? { id: 'resume', label: '查看历史产物', detail: '轻松创作对白通道已下线，仅可查看历史产物', action: 'open_run' }
    : { id: 'open_run', label: '查看制作详情', detail: '在运行详情中处理失败步骤或重新发起', action: 'open_run' }
  const openRun = (detail?: string): DiagnosisSuggestion =>
    ({ id: 'open_run', label: '查看制作详情', ...(detail ? { detail } : {}), action: 'open_run' })
  const base = { at: now, facts: [] as string[], hang: null as RunDiagnosis['hang'] }

  // 1 人工审阅闸等待：等的是用户决策，不是失败
  if (run.status === 'waiting_input') {
    const hang = idle > waitingThreshold ? { kind: 'waiting_review' as const, sinceMs: idle, thresholdMs: waitingThreshold } : null
    const title = progress.review?.title ?? '审阅'
    const facts = [`当前停留在「${title}」审阅闸`]
    if (hang) facts.push(`等待人工审阅已 ${days(idle)}`)
    return { ...base, state: 'waiting', hang,
      cause: causeOf('waiting_review', '等待人工审阅', '本阶段产物已生成，需要你核对后决定继续或重做。'),
      facts, suggestions: [{ id: 'open_review', label: '去审阅', action: 'open_review' }] }
  }

  // 2 排队/运行停滞：只报，不代替引擎处置
  if (run.status === 'queued' || run.status === 'running') {
    const threshold = run.status === 'queued' ? queuedThreshold : runningThreshold
    if (idle > threshold) {
      return { ...base, state: 'stalled', facts: [`超过 ${Math.round(threshold / MIN)} 分钟没有新的进展`],
        hang: { kind: 'stalled', sinceMs: idle, thresholdMs: threshold },
        cause: causeOf('stalled', '长时间无进展', run.status === 'queued'
          ? '任务仍在排队，尚未开始执行；可到运行详情查看队列与日志。'
          : '运行尚未落定，可到运行详情查看当前步骤与日志。'),
        suggestions: [openRun('查看当前步骤、任务与日志')] }
    }
    return null
  }

  const settledBad = ['failed', 'cancelled'].includes(progress.status)
  if (!settledBad) return null

  // 3 easy 完成但未过交付检查
  if (run.status === 'completed' && easy) {
    return { ...base, state: 'failed', facts: ['运行已完成，但未通过基础交付检查'],
      cause: causeOf('delivery_missing', '完成但未通过交付检查', '基础交付检查未通过，成片或审阅结果尚不可用；已产出的中间成果仍保留。'),
      suggestions: [resumeSuggestion(), openRun('核对成片与交付检查结果')] }
  }

  // 4 已取消
  if (run.status === 'cancelled') {
    return { ...base, state: 'cancelled', facts: ['制作已取消，在途请求可能仍已计费'],
      cause: causeOf('cancelled', '制作已取消', '取消只停止后续提交；已提交的请求仍可能产生费用。'),
      suggestions: [resumeSuggestion()] }
  }

  // 5 人工驳回且模板声明 reject:stop：整步重投不安全，建议返修/重新规划
  if (gateRejected(run, steps)) {
    const replan: DiagnosisSuggestion = { id: 'replan', label: '按建议重新规划', detail: '复制需求重新规划，方案确认后才开始制作', action: 'prefill_replan' }
    return { ...base, state: 'failed', facts: ['人工审阅未接受本阶段产物，成果已保留'],
      cause: causeOf('gate_rejected', '人工未接受本阶段产物', easy ? '本阶段被审阅驳回；对白通道已下线，仅可查看历史产物。' : '本阶段被审阅驳回；直接整步重跑可能重复计费，建议只返修有问题的部分或重新规划。'),
      suggestions: easy ? [resumeSuggestion(), replan] : [{ id: 'rework', label: '局部返修', detail: '只重做有问题的镜头或字幕', action: 'open_run' }, replan] }
  }

  // 6 已批准配置漂移
  const drift = progress.recovery.configDrift ?? []
  if (drift.length) {
    const unavailable = drift.some((d) => d.to === null)
    return { ...base, state: 'failed',
      facts: [`${drift.length} 项已批准配置不可用或已变化`, ...(unavailable ? ['批准使用的实例已不可用'] : [])],
      cause: causeOf('config_drift', '已批准配置已变化', '批准时的实例或型号已不可用，恢复前需重新确认；同型号也可能发生价格或音色变化。'),
      suggestions: [
        { id: 'accept_config_drift', label: '接受配置变化并恢复', detail: '按当前配置重钉后原地继续，可能改变模型或费用', action: 'focus_recovery' },
        { id: 'settings', label: '检查实例与凭据', action: 'open_settings' },
      ] }
  }

  // 7 受理/完成状态不明，可能已计费
  const uncertain = progress.uncertainTasks ?? []
  if (uncertain.length) {
    return { ...base, state: 'failed', facts: [`${uncertain.length} 个请求的受理状态不明确，是否已计费尚不确定`],
      cause: causeOf('ambiguous_submission', '提交结果待核实', '有请求未拿到确定结果；为避免重复计费，需先在供应商侧核实失败再授权重投。'),
      suggestions: [{ id: 'verify_then_resume', label: '核实后恢复', detail: '在下方逐项勾选已核实失败的任务后恢复', action: 'focus_recovery' }] }
  }

  // 8 明确的失败任务或失败步骤
  const failedTasks = tasks.filter((t) => t.status === 'failed')
  const failedSteps = failedStepsOf(steps)
  if (failedTasks.length || failedSteps.length) {
    return { ...base, state: 'failed',
      facts: [...(failedTasks.length ? [`${failedTasks.length} 个生成任务失败`] : []), ...(failedSteps.length ? [`${failedSteps.length} 个步骤失败`] : [])],
      cause: causeOf('provider_failed', '制作未完成', '部分任务或步骤失败；已成功的产物会复用，恢复不会重复生成。'),
      // 非 easy 的恢复建议本身就落在运行详情，与错误详情同属一条入口，不再并列两条同 id 建议。
      suggestions: easy ? [resumeSuggestion(), openRun('查看失败任务的错误详情')] : [openRun('查看失败任务的错误详情')] }
  }

  // 9 其余失败
  return { ...base, state: 'failed', facts: [progress.review ? '仍有阶段待处理' : '运行未完成'],
    cause: causeOf('unknown', '制作未完成', '暂未定位到具体原因；可到运行详情查看步骤与日志。'),
    suggestions: [openRun()] }
}
