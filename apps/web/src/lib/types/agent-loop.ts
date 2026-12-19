import type { AgentStepHealth, Run } from './base'

// ===== 自主 Agent 循环（一句目标描述即由模型在循环内自行选工具并交付终态产物） =====
export interface AgentLoopStartBody {
  projectId: number
  goal: string
  /** 留空不下发该键：默认步数上限由服务端常量决定 */
  maxSteps?: number
}

export interface AgentLoopSummary {
  termination: 'delivered' | 'max_steps' | 'budget_blocked' | 'model_error'
  goal: string
  max_steps: number
  steps: number
  rounds: number
  model_calls: number
  delivery: { asset_ids: number[]; summary: string } | null
  tool_events: Array<Record<string, unknown>>
  budget_block: { code: string; message: string; where: string } | null
  error: string | null
  step_health?: AgentStepHealth
}

/** POST /api/v1/agent-loops 返回体（201）：新建的 run 视图与本次循环摘要 */
export interface AgentLoopStartResult {
  run: Run
  summary: AgentLoopSummary
}
