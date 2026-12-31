/**
 * 对话工作区运行时契约：请求体 schema、常量与轮次终态枚举。
 * 领域错误统一沿用 CreationError（状态码与中文提示随错误对象透出）。
 */
import { z } from 'zod'

/** creation_sessions.runtime_version：仅该版本会话进入工作区运行时，其余为历史只读 */
export const WORKSPACE_RUNTIME_VERSION = 2

/** 单轮允许的最大工具步数（超过即按失败收口并在对话里说明） */
export const WORKSPACE_MAX_STEPS = 30

/** 模板运行工具（run_template / wait_run）单次等待的缺省秒数与上限：工具说明与执行期共用同一对数字 */
export const WORKSPACE_WAIT_DEFAULT_SECONDS = 300
export const WORKSPACE_WAIT_MAX_SECONDS = 600

export const requestKeySchema = z.string().min(6).max(120).regex(/^[a-zA-Z0-9_-]+$/)

export const workspacePrepareSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
}).strict()

export const workspaceTurnSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
  attachmentIds: z.array(z.number().int().positive()).max(12).optional(),
}).strict()

export const workspaceAnswerSchema = z.object({
  callId: z.string().min(1).max(120),
  answer: z.string().trim().max(4000).optional(),
  approved: z.boolean().optional(),
  note: z.string().trim().max(2000).optional(),
  textOverride: z.string().max(100000).optional(),
}).strict()

/** 终端状态：已完成待交付 = 本轮成片已产出但交付收尾未完成（如成片后模型请求失败），可按中断轮次恢复续跑 */
export const TURN_STATUSES = ['queued', 'running', 'waiting_user', 'completed', 'completed_awaiting_delivery', 'failed', 'cancelled'] as const
export type TurnStatus = (typeof TURN_STATUSES)[number]

export const ACTIVE_TURN_STATUSES: readonly TurnStatus[] = ['queued', 'running', 'waiting_user']

export function isActiveTurnStatus(status: string): boolean {
  return (ACTIVE_TURN_STATUSES as readonly string[]).includes(status)
}

/** 收口状态清单：进入这些状态后本轮不再续跑，历史装配与状态写入都据此判定（两处共用同一份，口径不会分叉） */
export const SETTLED_TURN_STATUSES: readonly TurnStatus[] = ['completed', 'completed_awaiting_delivery', 'failed', 'cancelled']

export function isSettledTurnStatus(status: string): boolean {
  return (SETTLED_TURN_STATUSES as readonly string[]).includes(status)
}
