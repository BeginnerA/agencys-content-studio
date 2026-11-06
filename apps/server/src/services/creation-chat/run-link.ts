/**
 * 轻松创作 / 对话调度来源的 run 与会话、编排链之间的关联维护。
 *
 * 背景：专业端「断点续跑」走的是通用 resume 分支，它只复制 run 与步骤，不认识对话链归属——
 * 派生 run 的 workflow_id/chain_kind 为空、会话 run_id 仍指旧 run，advanceWorkflow 因缺链归属
 * 直接返回，轻松创作一侧便再也关联不上这段执行。本模块把「归属继承 + 会话回绑 + 留痕」收成单一真源，
 * 供 resume 路由与启动对账共用，避免两处各写一套导致口径漂移。
 */
import { and, desc, eq, isNull, notInArray } from 'drizzle-orm'
import { db } from '../../db'
import { creationMessages, creationSessions, pipelineRuns, workflows, type PipelineRun } from '../../db/schema'
import type { Executor } from '../continuity/contract'
import { isCreationTemplate } from './recipe'

export type CreationSessionRow = typeof creationSessions.$inferSelect
export type ResumeLinkKind = 'resume-link' | 'resume-adopt'

const TERMINAL = ['completed', 'failed', 'cancelled'] as const

/** run 是否来自轻松创作 / 对话调度：链种标记优先，历史 run 回退模板可见性判定。 */
export function isCreationChatRun(run: Pick<PipelineRun, 'templateKey' | 'chainKind' | 'workflowId'>): boolean {
  return run.chainKind != null || run.workflowId != null || isCreationTemplate(run.templateKey)
}

/** run 是否挂编排链（有链归属才需要继承段序/链种并恢复链状态）。 */
export function isChainAttributedRun(run: Pick<PipelineRun, 'workflowId'>): boolean {
  return run.workflowId != null
}

function parseHistory(raw: string | null): Array<{ from?: number; to?: number; key?: string }> {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(v) ? (v as Array<{ from?: number; to?: number; key?: string }>) : []
  } catch {
    return []
  }
}

/**
 * 反查 run 所属创作会话：先按会话持有的 run_id 精确匹配；未命中再按链归属兜底
 * （同项目同链，取最新会话）。派生 run 尚未回绑时，第二级保证两端仍能互认。
 */
export async function findCreationSessionForRun(
  run: Pick<PipelineRun, 'id' | 'workflowId' | 'projectId'>,
  ex: Executor = db,
): Promise<CreationSessionRow | null> {
  const byRun = await ex
    .select()
    .from(creationSessions)
    .where(eq(creationSessions.runId, run.id))
    .orderBy(desc(creationSessions.id))
    .limit(1)
  if (byRun[0]) return byRun[0]
  if (run.workflowId == null) return null
  const byWorkflow = await ex
    .select()
    .from(creationSessions)
    .where(and(eq(creationSessions.workflowId, run.workflowId), eq(creationSessions.projectId, run.projectId)))
    .orderBy(desc(creationSessions.id))
    .limit(1)
  return byWorkflow[0] ?? null
}

/** 旧版遗留的孤儿派生 run：源自本 run、未带链归属、仍在进行中（认领对象）。 */
export async function findAdoptableOrphan(src: Pick<PipelineRun, 'id' | 'workflowId'>, ex: Executor = db): Promise<PipelineRun | null> {
  if (src.workflowId == null) return null
  const found = await ex
    .select()
    .from(pipelineRuns)
    .where(and(
      eq(pipelineRuns.resumedFromRunId, src.id),
      isNull(pipelineRuns.workflowId),
      notInArray(pipelineRuns.status, [...TERMINAL]),
    ))
    .orderBy(desc(pipelineRuns.id))
    .limit(1)
  return found[0] ?? null
}

/** 认领孤儿派生 run：补齐源 run 的链归属（不改状态、不新建、不拉起）。 */
export async function adoptDerivedRun(tx: Executor, run: PipelineRun, src: PipelineRun): Promise<PipelineRun> {
  const [fresh] = await tx
    .update(pipelineRuns)
    .set({ workflowId: src.workflowId, workflowSeq: src.workflowSeq, chainKind: src.chainKind, updatedAt: Date.now() })
    .where(eq(pipelineRuns.id, run.id))
    .returning()
  return fresh ?? run
}

/**
 * 会话回绑到派生 run：状态回制作中、runHistory 记一跳、落一条幂等留痕。
 * 同 (kind, from, to) 的消息只落一条，重复对账不会堆噪声。
 */
export async function rebindCreationSession(
  tx: Executor,
  session: CreationSessionRow,
  fromRunId: number | null,
  toRunId: number,
  kind: ResumeLinkKind,
): Promise<void> {
  const now = Date.now()
  const history = parseHistory(session.runHistory)
  if (fromRunId != null && !history.some((h) => h.from === fromRunId && h.to === toRunId)) {
    history.push({ from: fromRunId, to: toRunId })
  }
  await tx
    .update(creationSessions)
    .set({ status: 'started', runId: toRunId, runHistory: JSON.stringify(history), error: null, updatedAt: now })
    .where(eq(creationSessions.id, session.id))
  const payloads = await tx
    .select({ payload: creationMessages.payload })
    .from(creationMessages)
    .where(eq(creationMessages.sessionId, session.id))
  const dup = payloads.some((row) => {
    try {
      const p = JSON.parse(row.payload ?? '{}') as Record<string, unknown>
      return p['kind'] === kind && p['from'] === fromRunId && p['to'] === toRunId
    } catch {
      return false
    }
  })
  if (dup) return
  const content = kind === 'resume-adopt'
    ? '发现旧版遗留的恢复运行，已认领并重新关联回本会话；未重复建任务、未重复计费。'
    : '已在项目中从断点恢复这段制作，轻松创作会话已跟随新的运行；已成功的步骤会复用，不会重复计费。'
  await tx.insert(creationMessages).values({
    sessionId: session.id,
    role: 'system',
    content,
    payload: JSON.stringify({ kind, from: fromRunId, to: toRunId, runId: toRunId, workflowId: session.workflowId ?? null }),
    createdAt: now,
  })
}

/** 段失败会把链暂停；恢复出在途派生 run 后把 paused 链放回 active，段完成时才能继续推进。 */
export async function activatePausedWorkflow(workflowId: number | null, ex: Executor = db): Promise<void> {
  if (workflowId == null) return
  const [wf] = await ex.select({ status: workflows.status }).from(workflows).where(eq(workflows.id, workflowId)).limit(1)
  if (wf?.status !== 'paused') return
  await ex.update(workflows).set({ status: 'active', updatedAt: Date.now() }).where(eq(workflows.id, workflowId))
}

/** 源 run 的链归属快照（派生 run 落库时逐字段继承）。 */
export function attributionOf(src: PipelineRun): { workflowId: number | null; workflowSeq: number | null; chainKind: PipelineRun['chainKind'] } {
  return { workflowId: src.workflowId, workflowSeq: src.workflowSeq, chainKind: src.chainKind }
}
