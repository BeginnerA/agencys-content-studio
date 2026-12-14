// 轻松创作的失败/挂起诊断与预算可见性类型（与 creation-chat 的详情响应同域，单独成文件以控制单文件行数）

/** 读派生诊断（服务端按当前库内事实重算，不落表、不写消息） */
export type DiagnosisState =
  'waiting' | 'stalled' | 'failed' | 'cancelled' | 'done'
export type DiagnosisCause =
  | 'waiting_review'
  | 'stalled'
  | 'config_drift'
  | 'ambiguous_submission'
  | 'gate_rejected'
  | 'delivery_missing'
  | 'provider_failed'
  | 'cancelled'
  | 'unknown'

export interface DiagnosisSuggestion {
  id:
    | 'open_review'
    | 'verify_then_resume'
    | 'accept_config_drift'
    | 'resume'
    | 'rework'
    | 'replan'
    | 'open_run'
    | 'settings'
  label: string
  detail?: string
  /** 前端只做导航/聚焦，不新增写动作 */
  action:
    | 'focus_recovery'
    | 'open_review'
    | 'open_run'
    | 'prefill_replan'
    | 'open_settings'
}

export interface RunDiagnosis {
  at: number
  state: DiagnosisState
  cause: { code: DiagnosisCause; title: string; detail: string }
  facts: string[]
  suggestions: DiagnosisSuggestion[]
  hang: {
    kind: 'waiting_review' | 'stalled'
    sinceMs: number
    thresholdMs: number
  } | null
}

/** 预算是否已配置（只读，不代写配置）：确认面据此提示未受熔断保护 */
export interface BudgetGuard {
  configured: boolean
  scopes: Array<
    'project_monthly' | 'project_total' | 'global_monthly' | 'global_total'
  >
}
