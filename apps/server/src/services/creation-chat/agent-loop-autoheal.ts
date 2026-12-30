/**
 * 自主循环 run 的自愈再入执行器：与 createAgentLoopRun 共用同一个循环装配点，
 * 复用同一 run 行与 runId，把上一轮失败事实带进上下文后继续由模型改道完成；
 * 规划轮来源的 run 交付成功时走幂等落账，不重复绑定会话或重复转项目状态。
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineRuns, type PipelineRun } from '../../db/schema'
import { AUTO_HEAL_LOG_KEY, trimAutoHealLog } from '../internal-run-keys'
import { resumeClaimWrite } from '../run-resume'
import { emitStudioEvent } from '../events'
import {
  AGENT_LOOP_DEFAULT_MAX_STEPS,
  executeAgentLoopAssembly,
  findFinalVideoAssetOfRuns,
  normalizeAgentLoopMaxSteps,
  type AgentLoopSummary,
  type AgentLoopTermination,
} from './agent-loop'
import { persistAgentLoopReentryDelivery } from './planning-agent-delivery'

function parseObject(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function isTermination(value: unknown): value is AgentLoopTermination {
  return value === 'delivered' || value === 'max_steps' || value === 'budget_blocked' || value === 'model_error'
}

function finiteNumber(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export async function runAgentLoopAutoReentry(claimed: PipelineRun): Promise<{ run: PipelineRun; summary: AgentLoopSummary }> {
  const input = parseObject(claimed.input)
  const goal = typeof input['goal'] === 'string' ? input['goal'].trim() : ''
  if (!goal) throw new Error('自主循环记录缺少目标描述，自愈不代为发起')
  const oldSummary = parseObject(claimed.summary)
  const entries = Array.isArray(input[AUTO_HEAL_LOG_KEY])
    ? (input[AUTO_HEAL_LOG_KEY] as unknown[]).filter(
        (item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item),
      )
    : []
  const lastDispatch = [...entries].reverse().find((entry) => entry['decision'] === 'dispatch')
  const entryError = typeof lastDispatch?.['previousError'] === 'string' ? lastDispatch['previousError'] : ''
  const summaryError = typeof oldSummary['error'] === 'string' ? oldSummary['error'] : ''
  const previousError = entryError || summaryError || claimed.error || null
  const termination = isTermination(oldSummary['termination']) ? oldSummary['termination'] : 'model_error'
  const steps = Math.max(0, Math.floor(finiteNumber(oldSummary['steps']) ?? 0))
  const rawMax = finiteNumber(input['max_steps'])
  const summaryMax = finiteNumber(oldSummary['max_steps'])
  const maxSteps = normalizeAgentLoopMaxSteps(rawMax !== null ? rawMax : summaryMax !== null ? summaryMax : AGENT_LOOP_DEFAULT_MAX_STEPS)
  const result = await executeAgentLoopAssembly({
    projectId: claimed.projectId,
    goal,
    maxSteps,
    existingRun: claimed,
    previousFailure: { termination, error: previousError, steps, maxSteps },
    notifyOnSettle: false,
  })
  if (result.summary.termination === 'delivered' && result.summary.delivery) {
    const sessionId = typeof input['session_id'] === 'number' && Number.isInteger(input['session_id']) && input['session_id'] > 0 ? input['session_id'] : null
    if (sessionId !== null) {
      await persistAgentLoopReentryDelivery({
        sessionId,
        run: result.run,
        delivery: result.summary.delivery,
        runSummary: result.summary,
      })
    }
  }
  return result
}

/** 再入执行器异常时的回滚：把预标的 dispatch 换成停止留痕，并放掉仍停在 running 的 run。 */
export async function revertAgentLoopReentry(claimed: PipelineRun, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err)
  const claimedInput = parseObject(claimed.input)
  const claimedEntries = Array.isArray(claimedInput[AUTO_HEAL_LOG_KEY])
    ? (claimedInput[AUTO_HEAL_LOG_KEY] as Array<Record<string, unknown>>)
    : []
  const marked = [...claimedEntries].reverse().find((entry) => entry && entry['decision'] === 'dispatch')
  const markedFailedAt = typeof marked?.['failedAt'] === 'number' ? marked['failedAt'] : undefined
  if (markedFailedAt === undefined) return
  const written = { changed: false, projectId: 0 }
  await resumeClaimWrite(() =>
    db.transaction(async (tx) => {
      const [run] = await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, claimed.id)).limit(1)
      if (!run) return
      const input = parseObject(run.input)
      const entries = Array.isArray(input[AUTO_HEAL_LOG_KEY])
        ? (input[AUTO_HEAL_LOG_KEY] as Array<Record<string, unknown>>)
        : []
      const last = entries[entries.length - 1] as { decision?: unknown; failedAt?: unknown; previousError?: unknown } | undefined
      if (last?.decision !== 'dispatch' || last.failedAt !== markedFailedAt) return
      const now = Date.now()
      const detail = message.trim().length > 300 ? `${message.trim().slice(0, 300)}…` : message.trim() || '自主循环再入失败'
      const stop = {
        at: now,
        actor: 'auto_heal',
        decision: 'stop',
        reason: 'retry_blocked',
        detail,
        attempt: 0,
        failedAt: markedFailedAt,
        previousError: typeof last.previousError === 'string' ? last.previousError : run.error,
      }
      const [finalVideo] =
        run.status === 'running'
          ? await tx
              .select({ id: assets.id })
              .from(assets)
              .where(and(inArray(assets.runId, [run.id]), eq(assets.purpose, 'final_video'), isNull(assets.deletedAt)))
              .limit(1)
          : []
      await tx
        .update(pipelineRuns)
        .set({
          input: JSON.stringify({
            ...input,
            // 裁剪走内部键真源的唯一落点：本处只把尾部 dispatch 换成本次停止留痕，
            // 更早那些已占用重投额度的留痕不得被窗口丢掉，否则「至多自动重投一次」的闸会从这条路重现。
            [AUTO_HEAL_LOG_KEY]: trimAutoHealLog([...entries.slice(0, -1), stop]),
          }),
          ...(run.status === 'running'
            ? {
                status: finalVideo ? 'completed_awaiting_delivery' : 'failed',
                error: `自愈再入失败：${message}`,
                completedAt: now,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(pipelineRuns.id, run.id))
      written.changed = true
      written.projectId = run.projectId
    }),
  )
  if (written.changed) {
    emitStudioEvent({
      type: 'autoheal.updated',
      runId: claimed.id,
      projectId: written.projectId,
      decision: 'stop',
      reason: 'retry_blocked',
    })
  }
}
