import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { creationMessages, creationSessions, pipelineRuns, projects, type CreationSession, type PipelineRun } from '../../db/schema'
import { CreationError } from './contract'
import { creationWrite } from './store'
import type { AgentLoopSummary } from './agent-loop'

/** 仅 agent 会话追加的直接执行提示：不等待确认，直接产出并交付；legacy 提示词不注入这一条 */
export const DIRECT_EXECUTION_SYSTEM_MESSAGE =
  '【直接执行模式】本会话为直接执行模式：你可以直接调用工具完成制作并产出真实资产，无需等待用户确认方案。任务完成时不再调用工具，直接输出 JSON 对象：{"delivery":{"asset_ids":[最终产物资产编号...],"summary":"中文交付说明"}}。asset_ids 只能填本轮工具真实返回过的资产编号，不得编造。'

export interface AgentPlanningDeliveryInput {
  sessionId: number
  claimed: CreationSession
  run: PipelineRun
  delivery: { asset_ids: number[]; summary: string }
  runSummary: AgentLoopSummary
}

/** 规划轮交付跳过确认：run 完成、会话挂 run 并置 started、草稿项目转 active、插 kind:'run' 助手消息 */
export async function persistAgentDelivery(input: AgentPlanningDeliveryInput): Promise<void> {
  await creationWrite(() =>
    db.transaction(async (tx) => {
      const now = Date.now()
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, input.claimed.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，制作结果未采纳', 409)
      await tx
        .update(pipelineRuns)
        .set({ status: 'completed', summary: JSON.stringify(input.runSummary), error: null, completedAt: now, updatedAt: now })
        .where(eq(pipelineRuns.id, input.run.id))
      const updated = await tx
        .update(creationSessions)
        .set({ status: 'started', runId: input.run.id, error: null, preflight: null, updatedAt: now })
        .where(and(eq(creationSessions.id, input.sessionId), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, input.claimed.planRevision)))
        .returning()
      if (!updated.length) throw new CreationError('conflict', '会话版本已变化，交付结果未采纳', 409)
      await tx.update(projects).set({ status: 'active', updatedAt: now }).where(eq(projects.id, project.id))
      const fallback = `已完成制作并交付产物：${input.delivery.asset_ids.map((id) => `#${id}`).join('、')}。`
      await tx.insert(creationMessages).values({
        sessionId: input.sessionId,
        role: 'assistant',
        content: input.delivery.summary.trim() || fallback,
        payload: JSON.stringify({
          kind: 'run',
          runId: input.run.id,
          delivery: { asset_ids: input.delivery.asset_ids, summary: input.delivery.summary },
          termination: 'delivered',
        }),
        createdAt: now,
      })
    }),
  )
}

export interface AgentPlanningFailureInput {
  sessionId: number
  claimed: CreationSession
  run: PipelineRun | null
  runSummary: AgentLoopSummary | null
  termination: string
  error: string
}

/** 规划轮非交付终止：失败 run 留痕、会话回 draft 带可见原因、插失败说明消息；不静默成功 */
export async function persistAgentLoopFailure(input: AgentPlanningFailureInput): Promise<void> {
  await creationWrite(() =>
    db.transaction(async (tx) => {
      const now = Date.now()
      if (input.run && input.runSummary) {
        await tx
          .update(pipelineRuns)
          .set({ status: 'failed', summary: JSON.stringify(input.runSummary), error: input.error, completedAt: now, updatedAt: now })
          .where(eq(pipelineRuns.id, input.run.id))
      }
      await tx
        .update(creationSessions)
        .set({ status: 'draft', error: input.error, preflight: null, planHash: null, runId: null, updatedAt: now })
        .where(and(eq(creationSessions.id, input.sessionId), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, input.claimed.planRevision)))
      await tx.insert(creationMessages).values({
        sessionId: input.sessionId,
        role: 'assistant',
        content: `制作未完成：${input.error}。可调整要求后重新发送。`,
        payload: JSON.stringify({ kind: 'failure', termination: input.termination, runId: input.run?.id ?? null, error: input.error }),
        createdAt: now,
      })
    }),
  )
}
