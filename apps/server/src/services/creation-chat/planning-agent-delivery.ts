import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../../db'
import { assets, creationMessages, creationSessions, pipelineRuns, pipelineSteps, projects, type CreationSession, type PipelineRun } from '../../db/schema'
import { CreationError } from './contract'
import { creationWrite } from './store'
import type { AgentLoopSummary } from './agent-loop'
import { outputAssetIdsOfSteps, summarizeStepHealth, usableRunArtifactsOf, type AgentStepHealth } from './diagnosis'

/** 仅 agent 会话追加的直接执行提示：不等待确认，直接产出并交付；legacy 提示词不注入这一条 */
export const DIRECT_EXECUTION_SYSTEM_MESSAGE =
  '【直接执行模式】本会话为直接执行模式：你可以直接调用工具完成制作并产出真实资产，无需等待用户确认方案。任务完成时不再调用工具，直接输出 JSON 对象：{"delivery":{"asset_ids":[最终产物资产编号...],"summary":"中文交付说明"}}。asset_ids 只能填本轮工具真实返回过的资产编号，不得编造。'

/**
 * 规划轮创建 run 后立即把 session.runId 盖戳：下一次读面（creationDetail）即可投影该 run 的步骤态；
 * 仅规划中会话可绑定（失败/重置路径统一清 runId，不留悬空指向）。
 */
export async function bindPlanningSessionRun(sessionId: number, runId: number): Promise<void> {
  await creationWrite(() =>
    db
      .update(creationSessions)
      .set({ runId, updatedAt: Date.now() })
      .where(and(eq(creationSessions.id, sessionId), eq(creationSessions.status, 'planning'), or(isNull(creationSessions.runId), eq(creationSessions.runId, runId)))),
  )
}

export interface AgentPlanningDeliveryInput {
  sessionId: number
  claimed: CreationSession
  run: PipelineRun
  delivery: { asset_ids: number[]; summary: string }
  runSummary: AgentLoopSummary
}

type DeliveryTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * 交付终态聚合本 run 步骤态：模板链 completed 以全部步骤 succeeded/skipped 为准；
 * agent 链交付把 failed 步骤按工具族是否已有成功产物分为设计内择优重试与真实阻塞，
 * 结构化写入 summary.step_health（blocking 为需处理、degraded 不可静默；失败判定与诊断同源）。
 */
async function stepHealthOf(tx: DeliveryTx, runId: number, projectId: number, deliveredAssetIds: number[]): Promise<{ health: AgentStepHealth; usableCount: number; referencedCount: number }> {
  const steps = await tx
    .select({ seq: pipelineSteps.seq, stepKey: pipelineSteps.stepKey, actionKey: pipelineSteps.actionKey, status: pipelineSteps.status, output: pipelineSteps.output })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, runId))
    .orderBy(asc(pipelineSteps.seq))
  const deliveredRows =
    deliveredAssetIds.length > 0
      ? await tx
          .select({ id: assets.id, runId: assets.runId, deletedAt: assets.deletedAt })
          .from(assets)
          .where(and(eq(assets.projectId, projectId), isNull(assets.deletedAt), inArray(assets.id, deliveredAssetIds)))
      : []
  // 只有本 run 成功步骤声明的产出资产计入可用产物；既有/跨 run 资产仅作为「引用既有」单独计数。
  const owned = usableRunArtifactsOf(deliveredRows, runId, [...outputAssetIdsOfSteps(steps)])
  return {
    health: summarizeStepHealth(steps, owned.length > 0),
    usableCount: owned.length,
    referencedCount: deliveredRows.filter((a) => a.runId !== runId).length,
  }
}

/** 直执模式无用户确认：把选择/模式归给用户的措辞属无据陈述，命中即整句剔除。 */
const DELIVERY_UNSUPPORTED_ATTRIBUTION_RE = /(?:按|按照|依照|依|根据|遵照|遵从)(?:你|您)(?:的)?(?:选|选择|选定|要求|确认|指定|偏好|设定|决定|意见|指示|方案|模式)|(?:你|您)(?:已|自己)?(?:选择|选定|选了|选好|确认|指定|要求|决定)(?:了|过|的)?|(?:为|帮|给)(?:你|您)(?:采用|选用|使用|选择|挑选|设置|定制|制定)(?:了)?[^。！？!?]{0,16}|(?:为|帮|给)(?:你|您)按[^。！？!?]{0,16}(?:模式|方案|风格)|(?:为|帮|给)(?:你|您)(?:选|挑|定|设置|采用)(?:了)?[^。！？!?]{0,12}(?:模式|方案|风格)|(?:as|per) you(?:r)? (?:request|choice|selection|confirmation)|you (?:chose|selected|confirmed|requested)/i

/**
 * 交付叙述的唯一过滤点（与 groundedDeliveryText 相邻，其它层不再二次打补丁）：
 * 按句保留模型原文；命中无据用户归属的整句剔除，其余句子原样保留（不整段丢弃）。
 */
export function supportedDeliveryNarration(summary: string | null | undefined): string {
  const text = (summary ?? '').trim()
  if (!text) return ''
  return text
    .split(/(?<=[。！？!?])/)
    .flatMap((line) => line.split(String.fromCharCode(10)))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !DELIVERY_UNSUPPORTED_ATTRIBUTION_RE.test(sentence))
    .join('')
}

/**
 * 交付消息正文单一真源：保留经单点过滤后的模型叙述（有声音、不编造归属），
 * 末尾恒接与 summary.step_health 同源的可核验事实行（run 号 / 可用产物数 / failed·blocking·retry_recovered / 降级）。
 * 消息正文与 payload.delivery.summary 同用这一份，界面不再另拼一套。
 */
export function groundedDeliveryText(input: { runId: number; assetIds: number[]; usableCount: number; referencedCount?: number; health: AgentStepHealth; summary?: string }): string {
  const ids = input.assetIds.length ? input.assetIds.map((id) => `#${id}`).join('、') : '无'
  const narration = supportedDeliveryNarration(input.summary)
  const facts = `运行 #${input.runId} 本轮产出可用产物 ${input.usableCount} 个（引用既有资产 ${input.referencedCount ?? 0} 个；提交资产 ${ids}）；步骤失败 ${input.health.failed_step_count} 步（阻塞 ${input.health.blocking_failed_step_count} 步、设计内重试补产 ${input.health.retry_recovered_step_count} 步），${input.health.degraded ? '已降级' : '未降级'}。`
  if (!narration) return facts
  return `${narration}${/[。！？!?]$/.test(narration) ? '' : '。'}${facts}`
}

/** 规划轮交付跳过确认：run 完成、会话挂 run 并置 started、草稿项目转 active、插 kind:'run' 助手消息 */
export async function persistAgentDelivery(input: AgentPlanningDeliveryInput): Promise<void> {
  await creationWrite(() =>
    db.transaction(async (tx) => {
      const now = Date.now()
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, input.claimed.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，制作结果未采纳', 409)
      const facts = await stepHealthOf(tx, input.run.id, input.claimed.projectId, input.delivery.asset_ids)
      const summary = { ...input.runSummary, step_health: facts.health }
      await tx
        .update(pipelineRuns)
        .set({ status: 'completed', summary: JSON.stringify(summary), error: null, completedAt: now, updatedAt: now })
        .where(eq(pipelineRuns.id, input.run.id))
      const updated = await tx
        .update(creationSessions)
        .set({ status: 'started', runId: input.run.id, error: null, preflight: null, updatedAt: now })
        .where(and(eq(creationSessions.id, input.sessionId), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, input.claimed.planRevision)))
        .returning()
      if (!updated.length) throw new CreationError('conflict', '会话版本已变化，交付结果未采纳', 409)
      await tx.update(projects).set({ status: 'active', updatedAt: now }).where(eq(projects.id, project.id))
      const text = groundedDeliveryText({ runId: input.run.id, assetIds: input.delivery.asset_ids, usableCount: facts.usableCount, referencedCount: facts.referencedCount, health: facts.health, summary: input.delivery.summary })
      await tx.insert(creationMessages).values({
        sessionId: input.sessionId,
        role: 'assistant',
        content: text,
        payload: JSON.stringify({
          kind: 'run',
          runId: input.run.id,
          delivery: { asset_ids: input.delivery.asset_ids, summary: text },
          termination: 'delivered',
        }),
        createdAt: now,
      })
    }),
  )
}

export interface AgentReentryDeliveryInput {
  sessionId: number
  run: PipelineRun
  delivery: { asset_ids: number[]; summary: string }
  runSummary: AgentLoopSummary
}

function payloadRunId(payload: unknown): number | null {
  if (typeof payload !== 'string' || !payload.trim()) return null
  try {
    const parsed = JSON.parse(payload) as { kind?: unknown; runId?: unknown }
    return parsed && parsed.kind === 'run' && typeof parsed.runId === 'number' ? parsed.runId : null
  } catch {
    return null
  }
}

/**
 * 自愈再入成功的规划轮落账：与首次交付同一形状（session runId 绑定、status、项目转 active、kind:run 消息），
 * 以既有会话/消息事实判重，重复落地不重复绑定、不重复转项目状态、不重复插消息。
 */
export async function persistAgentLoopReentryDelivery(input: AgentReentryDeliveryInput): Promise<void> {
  await creationWrite(() =>
    db.transaction(async (tx) => {
      const now = Date.now()
      const [session] = await tx
        .select()
        .from(creationSessions)
        .where(eq(creationSessions.id, input.sessionId))
        .limit(1)
      if (!session) throw new CreationError('bad_session', '创作会话不存在，制作结果未采纳', 404)
      if (session.projectId !== input.run.projectId) throw new CreationError('conflict', '会话与运行归属不一致，交付结果未采纳', 409)
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, input.run.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，制作结果未采纳', 409)
      const messages = await tx
        .select({ payload: creationMessages.payload })
        .from(creationMessages)
        .where(eq(creationMessages.sessionId, input.sessionId))
      const hasRunMessage = messages.some((row) => payloadRunId(row.payload) === input.run.id)
      const alreadyBound = session.status === 'started' && session.runId === input.run.id
      if (alreadyBound && hasRunMessage) return
      const facts = await stepHealthOf(tx, input.run.id, session.projectId, input.delivery.asset_ids)
      const summary = { ...input.runSummary, step_health: facts.health }
      await tx
        .update(pipelineRuns)
        .set({ status: 'completed', summary: JSON.stringify(summary), error: null, completedAt: now, updatedAt: now })
        .where(eq(pipelineRuns.id, input.run.id))
      if (!alreadyBound) {
        const updated = await tx
          .update(creationSessions)
          .set({ status: 'started', runId: input.run.id, error: null, preflight: null, updatedAt: now })
          .where(
            and(
              eq(creationSessions.id, input.sessionId),
              or(isNull(creationSessions.runId), eq(creationSessions.runId, input.run.id)),
            ),
          )
          .returning()
        if (!updated.length) throw new CreationError('conflict', '会话已绑定其他运行，交付结果未采纳', 409)
      }
      if (project.status !== 'active') {
        await tx.update(projects).set({ status: 'active', updatedAt: now }).where(eq(projects.id, project.id))
      }
      if (!hasRunMessage) {
        const text = groundedDeliveryText({ runId: input.run.id, assetIds: input.delivery.asset_ids, usableCount: facts.usableCount, referencedCount: facts.referencedCount, health: facts.health, summary: input.delivery.summary })
        await tx.insert(creationMessages).values({
          sessionId: input.sessionId,
          role: 'assistant',
          content: text,
          payload: JSON.stringify({
            kind: 'run',
            runId: input.run.id,
            delivery: { asset_ids: input.delivery.asset_ids, summary: text },
            termination: 'delivered',
          }),
          createdAt: now,
        })
      }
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
      // 已知设计取舍：此处 UPDATE 不校验影响行数；现网进入 planning 的写路径不会并发改 planRevision。
      // 日后若放开任何 planning 态写 planRevision 的入口，必须同批为这里补影响行数校验。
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
