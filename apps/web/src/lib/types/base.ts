// ===== 与后端 routes 响应对齐的领域类型（camelCase）=====
import type { BudgetGuard } from './creation-diagnosis'

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'completed'
  | 'completed_awaiting_delivery'
  | 'failed'
  | 'cancelled'
export type StepStatus =
  | 'pending'
  | 'running'
  | 'waiting_input'
  | 'succeeded'
  | 'skipped'
  | 'failed'
  | 'cancelled'
export type TaskStatus =
  'pending' | 'processing' | 'succeeded' | 'failed' | 'cancelled'

export interface RecentRun {
  id: number
  status: RunStatus
  templateKey: string
  updatedAt: number
  /** 最新运行的步骤总数/已完成数/失败数（服务端按 pipeline_steps 实际状态聚合） */
  stepTotal?: number
  stepDone?: number
  stepFailed?: number
}

export interface ProjectListSummary {
  active: number
  archived: number
  waiting: number
  runsThisMonth: number
  films: number
}

export interface ProjectListResult {
  items: Project[]
  summary?: ProjectListSummary
}

export interface Project {
  id: number
  name: string
  genre: string
  brief: string
  templateKey: string | null
  status: string
  coverAssetId: number | null
  tags: string[]
  assetCount: number
  recentRuns: RecentRun[]
  updatedAt: number
}

export interface ProjectDetail extends Project {
  settings: Record<string, unknown>
  /** 按 kind 聚合的资产计数（未删除；详情接口直出，不受列表加载上限影响） */
  assetKinds?: Record<string, number>
}

export interface StepProgress {
  total: number
  done: number
  succeeded: number
  failed: number
  skipped: number
  cancelled: number
}

export interface AgentStepHealth {
  failed_step_count: number
  failed_step_keys: string[]
  blocking_failed_step_count: number
  blocking_failed_step_keys: string[]
  retry_recovered_step_count: number
  retry_recovered_step_keys: string[]
  /** 历史快照可能缺以下跳过字段（旧 summary 未落 skipped 维度），读取侧按缺省态处理 */
  skipped_step_count?: number
  skipped_step_keys?: string[]
  skipped_reason_counts?: Record<string, number>
  degraded: boolean
  has_usable_artifact: boolean
}

export interface Run {
  id: number
  projectId: number
  templateKey: string
  templateVersion?: number
  batchId: number | null
  batchSeq: number | null
  /** 断点续跑派生自哪个源 run（NULL = 非续跑派生）；前端据此把同一创作的续跑链折叠为一条 */
  resumedFromRunId: number | null
  status: RunStatus
  currentStepKey: string | null
  input: Record<string, unknown>
  summary: {
    stepCount?: number
    durationMs?: number
    step_health?: AgentStepHealth
  } | null
  error: string | null
  startedAt: number | null
  completedAt: number | null
  createdAt: number
  updatedAt: number
  /** 步骤进度聚合（运行列表接口附带；未派生时为 null/缺省） */
  stepProgress?: StepProgress | null
}

export interface RunStep {
  id: number
  seq: number
  stepKey: string
  actionKey: string
  title: string
  status: StepStatus
  attempts: number
  input: Record<string, unknown> | null
  output: Record<string, unknown> | null
  error: string | null
  startedAt: number | null
  completedAt: number | null
}

/** 已批准配置与当前可用配置的差异；to=null 表示当前无可用配置。 */
export interface ResumeConfigDrift {
  service: string
  from: string
  to: string | null
  /** 型号之外的连带变化（如语音音色换新或跨族不兼容），供确认文案展示。 */
  detail?: string
}

/** 服务端续跑预检（GET /runs/:id → continuityResume）：与 POST /runs/:id/resume 同一决策函数。 */
export type ContinuityResumePreflight =
  | { kind: 'off' }
  | { kind: 'inherit' }
  | { kind: 'rerun'; unknownUseId: number | null }
  | { kind: 'blocked'; code: string }

/** 断点续跑可核验重投任务（与 GET /runs/:id 的 resumeTasks 契约一致）。 */
export interface ResumeTaskItem {
  id: number
  kind: string
  label: string
  status: string
  attempts: number
  has_task_id: boolean
  has_result_asset: boolean
  resubmittable: boolean
  /** 中断前已受理：续跑只查询取回产物，不进重投名单（旧服务端缺字段时回退 undefined） */
  poll_only?: boolean
  error: string | null
}

/**
 * 服务端级联返修目标（GET /runs/:id 的 cascadeTargets.targets 元素，与画布 runActions.cascadeTargets 同一形状）。
 * 字段名与服务端读模型逐字同形；显隐判据与拒绝码文案都在 lib/step-repair-gates.ts 单点消费，页面不自己推范围。
 */
export interface CascadeTarget {
  stepKey: string
  allowed: boolean
  /** 拒绝码，allowed 为 true 时恒为 'ok'；九枚码的中文说明见 CASCADE_REASON_TEXTS */
  reason: string
  /** 该目标的级联闭包（含自身）；模板依赖图解析不出时为空数组 */
  chainKeys: string[]
  /** 该目标在模板图里是否真有下游（末步 false；前端对末步有意更严，不开级联入口） */
  hasDownstream: boolean
  title: string
}

/** 级联返修目标视图：chainRetired 命中时 targets 仍全量下发（每条 reason 为 easy_retired），前端按标记整体隐藏 */
export interface CascadeTargetsView {
  chainRetired: boolean
  targets: CascadeTarget[]
}

export interface RunDetail {
  run: Run
  steps: RunStep[]
  /** 归属轻松创作会话 id（非创作 run 为 null；旧服务端缺字段时回退 undefined） */
  creationSessionId?: number | null
  /** 轻松创作批准链 run：续跑能力已随该链退场（判定真源在服务端链身份，与画布 runActions 同源） */
  resumeRetired?: boolean
  /** 级联返修目标集（服务端与写闸同一份判定下发；缺失即按不可级联处理，见 lib/step-repair-gates.ts） */
  cascadeTargets?: CascadeTargetsView
  /** 轻松创作 run 因存在「受理状态不明」任务而无法就地续跑（需回会话核验） */
  resumeNeedsVerification?: boolean
  /** 受理状态不明的任务 id 清单（供核验引导） */
  ambiguousTaskIds?: number[]
  /** 已批准端点漂移清单（改模型/改价/删实例）；非空 → 续跑需 accept_config_drift 确认改用当前配置 */
  resumeConfigDrift?: ResumeConfigDrift[]
  /** 剩余工作里的未计价项（只算会被重跑的任务）；非空 → 续跑需 accept_unpriced 显式接受 */
  resumeUnpriced?: string[]
  /** 续跑承接目标预检（仅 failed/cancelled 返回）；前端据此决定是否先冻 resume 包 */
  continuityResume?: ContinuityResumePreflight
  /** 续跑落点：same_run = 在原运行内继续；derived = 仅认领历史孤儿时新建派生运行；null = 当前不可续跑 */
  resumeMode?: 'same_run' | 'derived' | null
  /** 非成功任务清单（含是否可核验重投）；确认面据此把 resubmittable 项并入重投名单 */
  resumeTasks?: ResumeTaskItem[]
  /** 只读预算态：续跑/重出/返修等本页付费入口据此提示是否受熔断保护 */
  budgetGuard?: BudgetGuard
}

/** Gate 文本产物版本链条目（GET /runs/:id/steps/:key/revisions） */
export interface RevisionItem {
  assetId: number
  name: string
  createdAt: number
  /** 是否步骤当前产物（step.output.asset_ids[0]） */
  current: boolean
}

/** 参数热调变更项（PATCH /runs/:id/params 的 applied；同构于 run.input._params_log.changes） */
export interface ParamChange {
  group: string
  key: string
  from: unknown
  to: unknown
}

export interface AssetUrls {
  file: string
  thumb: string | null
}

export interface Asset {
  id: number
  projectId: number
  /** 所属运行 id（非运行产物为 null/缺省；用于成片导出入口定位 run） */
  runId?: number | null
  stepId: number | null
  taskId: number | null
  kind: string
  purpose: string
  name: string
  mime: string
  ext: string
  fileSize: number
  width: number | null
  height: number | null
  duration: number | null
  prompt: string | null
  params: Record<string, unknown> | null
  tags: string[]
  isFavorite: number
  createdAt: number
  updatedAt: number
  /** 软删时间戳（非空 = 在回收站；?trash=1 列表附带） */
  deletedAt?: number | null
  urls: AssetUrls
  /** 可编辑文本资产的当前内容版本号（详情接口附带；供乐观锁与前端缓存串 ?v=） */
  contentRevision?: number
}

/** 网址资产（kind=link）的出处信息：联网检索来源由服务端 link-asset 写入 params.link，无本地文件 */
export interface AssetLinkInfo {
  url: string
  host: string
  title: string | null
  at: number
}

export interface TaskResultAsset {
  id: number
  name: string
  kind: string
  purpose: string
  fileUrl: string
}

export interface GenTask {
  id: number
  projectId: number
  runId: number
  stepId: number
  kind: string
  provider: string
  model: string | null
  taskId: string | null
  /** 受理状态不明（已提交无任务号/产物）：轻松创作 run 据此隐显「重试」 */
  ambiguous: boolean
  status: TaskStatus
  attempts: number
  errorMsg: string | null
  prompt: string
  params: Record<string, unknown> | null
  resultAsset: TaskResultAsset | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

/** 通用错误响应 {error:{code,message}} */
export interface ApiErrorBody {
  /**
   * code/message 之外，服务端可按需附带机器可读字段（见服务端 http-error 的 errorExtra 通道），
   * 例如 422 的可回读会话 id、409 的冲突项目清单。前端按字段取用，不从中文文案里反解。
   */
  error: { code: string; message: string } & Record<string, unknown>
}
