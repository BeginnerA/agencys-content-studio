/**
 * 对话工作区运行时契约：请求体 schema、常量与轮次终态枚举。
 * 领域错误统一沿用 CreationError（状态码与中文提示随错误对象透出）。
 */
import { z } from 'zod'

/** creation_sessions.runtime_version：仅该版本会话进入工作区运行时，其余为历史只读 */
export const WORKSPACE_RUNTIME_VERSION = 2

/** 单轮允许的最大工具步数（超过即按失败收口并在对话里说明） */
export const WORKSPACE_MAX_STEPS = 30

export const requestKeySchema = z.string().min(6).max(120).regex(/^[a-zA-Z0-9_-]+$/)

export const workspacePrepareSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
}).strict()

export const workspaceTurnSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
  attachmentIds: z.array(z.number().int().positive()).max(12).optional(),
  stylePresetIds: z.array(z.number().int().positive()).max(6).optional(),
  characterPresetIds: z.array(z.number().int().positive()).max(4).optional(),
}).strict()

export const workspaceAnswerSchema = z.object({
  callId: z.string().min(1).max(120),
  answer: z.string().trim().max(4000).optional(),
  approved: z.boolean().optional(),
}).strict()

export const TURN_STATUSES = ['queued', 'running', 'waiting_user', 'completed', 'failed', 'cancelled'] as const
export type TurnStatus = (typeof TURN_STATUSES)[number]

export const ACTIVE_TURN_STATUSES: readonly TurnStatus[] = ['queued', 'running', 'waiting_user']

export function isActiveTurnStatus(status: string): boolean {
  return (ACTIVE_TURN_STATUSES as readonly string[]).includes(status)
}
