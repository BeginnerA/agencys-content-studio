/**
 * Agent 工具面的共享底座：工具回执的契约形状，与不含业务判定的小工具。
 * 执行层与在册实例层都从这里取回执类型，入口文件因此不必既当公共面又当内部工具库。
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { projects, type PipelineRun } from '../../db/schema'
import type { Template } from '../../pipeline/types'

export interface AgentToolResultError {
  code: string
  message: string
}

export type AgentStepAttribution = 'created' | 'not_created' | 'unknown'

export type AgentToolResult =
  | ({ ok: true } & Record<string, unknown>)
  | {
      ok: false
      error: AgentToolResultError
      /** 本次失败调用关联的步骤编号（确实创建/复用步骤时存在） */
      step_id?: number
      /** created=已建步；not_created=未进入执行体（参数/前置校验拒绝）；unknown=执行体抛错且无步骤元数据 */
      step_attribution?: AgentStepAttribution
      /** 声线意图拒绝等动作携带的判定摘要（按既有 voice_resolution 形状投影） */
      voice_resolution?: Record<string, unknown>
    }

export interface AgentRunToolCallContext {
  run: PipelineRun
  template: Template
  toolCallId: string
}

export type AgentToolCallContext = AgentRunToolCallContext

export function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function fail(code: string, message: string): AgentToolResult {
  return { ok: false, error: { code, message }, step_attribution: 'not_created' }
}

export function errorText(error: unknown): { code: string; message: string } {
  const err = error as { code?: unknown; message?: unknown }
  const code = typeof err?.code === 'string' && err.code ? err.code : 'tool_failed'
  const message = typeof err?.message === 'string' && err.message ? err.message : '工具执行失败'
  return { code, message }
}

export function positiveInts(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

export function positiveInt(value: unknown): number | null {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

export async function projectSettingsOf(projectId: number): Promise<Record<string, unknown>> {
  const rows = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  return parseJsonObject(rows[0]?.settings)
}

export function parseExtra(raw: string | null | undefined): Record<string, unknown> {
  return parseJsonObject(raw)
}
