import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '../../db'
import { createWriteGate } from '../../db/write-gate'
import { creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps, projects, usageRecords, type CreationSession, type PipelineRun } from '../../db/schema'
import { CreationError, initialDraftSchema } from './contract'
import { isEasyChainRun } from '../../pipeline/chain'
import { jsonRecord, loadCreationProjection } from './projection'
import { diagnoseRun } from './diagnosis'
import { planningProgress } from './planning-progress'
import { storedAgentDecisionSchema } from './agent/decision-schema'
import { getRole } from './agent/roles'
import { computeSideCards } from './side-cards'
import { checkBudget, budgetGuard } from '../budget'
import { readWorkflowContinuityBlock } from '../continuity/workflow-bridge'
import type { TargetRequest } from '../continuity/contract'
import { getWorkflow, parseSegments, setWorkflowStatus } from '../workflow'
import { activatePausedWorkflow, rebindCreationSession } from './run-link'

/**
 * 创作对话写入闸：把本域的短数据库写首尾相接串行化（模型/媒体调用不进队列），数据库条件更新仍是最终仲裁。
 * 队列与重试的实现真源在 db/write-gate.ts；本实例独立于续跑认领闸——两个出网域各持自己的 tail，合并会让无关写互等。
 * 本域只串行、不开应用层重试：跨连接抢锁交给连接层 busy_timeout（见 db/index.ts 真源注释）；创作路径的失败形态多是提交点
 * cannot commit，重试只会把同一半提交状态反复重放、消不掉它，还会让有界退避的等待串行叠在整条 tail 上。串行只治同域自踩，不冒充能治锁本身。
 */
const creationGate = createWriteGate({ name: 'creation', retry: false })
export function creationWrite<T>(fn: () => Promise<T>): Promise<T> {
  return creationGate.run(fn)
}
export async function sessionRow(id: number): Promise<CreationSession> {
  const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, id))
  if (!session) throw new CreationError('not_found', '创作会话不存在', 404)
  return session
}
export async function activeProject(id: number): Promise<void> {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)))
  if (!project) throw new CreationError('project_deleted', '项目不存在或已删除，无法新增制作', 409)
}
export const parseJson = <T>(raw: string | null, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
/** 可确认态的唯一判定：方案可执行且预检通过才成立。所有写入口共用，只降不升由调用方按显式动作决定。 */
export function readyStatusFromPreflight(hasExecutable: boolean, preflight: { ready?: boolean } | null | undefined): 'ready' | 'draft' {
  return hasExecutable && preflight?.ready === true ? 'ready' : 'draft'
}

/** 零 run 交付的类别：本轮只出反推提示词包，或只回文字不投产 */
export type ZeroRunDelivery = 'reverse' | 'text_only' | 'declined_media'
/**
 * 会话状态列只描述「立项/制作走到哪一步」，反推与纯文本交付按契约回到 draft，不推进状态机。
 * 于是「这一轮到底交付了什么」只能从最新一条 assistant 回复的 payload 读——本函数是该判定的唯一出口，
 * 右侧反推成果卡与状态徽标共用同一份结论，避免两处各解一次 payload。
 */
export function zeroRunDeliveryOf(payload: { imageAnalysis?: unknown; refsAnalysis?: unknown; textDelivery?: unknown } | null): ZeroRunDelivery | null {
  const nonEmpty = (v: unknown) => Array.isArray(v) && v.length > 0
  if (nonEmpty(payload?.imageAnalysis) || nonEmpty(payload?.refsAnalysis)) return 'reverse'
  return payload?.textDelivery === 'text_only' || payload?.textDelivery === 'declined_media' ? payload.textDelivery : null
}
type AssistantPayloadShape = { imageAnalysis?: unknown; refsAnalysis?: unknown; textDelivery?: unknown }

/**
 * 诊断挂载点：详情读取时按同一份已加载事实重算（零额外查询、零写入）。
 * 列表只取 status、不计算诊断，避免列表页承担诊断开销。
 */
async function runProjection(session: CreationSession, run: PipelineRun, withDiagnosis = true) {
  const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run.id)).orderBy(asc(pipelineSteps.seq))
  const tasks = await db.select().from(genTasks).where(eq(genTasks.runId, run.id))
  const projection = await loadCreationProjection(session, run, steps, tasks)
  if (withDiagnosis)
    projection.progress.diagnosis = diagnoseRun({
      run,
      steps,
      tasks,
      progress: projection.progress,
    })
  return projection
}

export async function creationDetail(id: number) {
  const session = await sessionRow(id)
  const [project] = await db.select().from(projects).where(eq(projects.id, session.projectId))
  const messages = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, id)).orderBy(asc(creationMessages.id))
  const [run] = session.runId ? await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, session.runId)) : []
  const projection = run && run.projectId === session.projectId ? await runProjection(session, run) : null
  const usages = await db.select().from(usageRecords).where(eq(usageRecords.projectId, session.projectId))
  const planning = usages.filter((u) => u.kind === 'llm' && parseJson<Record<string, unknown>>(u.meta, {}).sessionId === id)
  const initial = messages.map((m) => initialDraftSchema.safeParse(jsonRecord(m.payload))).find((p) => p.success)
  // Agent 决策旁注：宽容解析 decision 列（历史 easy 行只读、不作为可执行态）；仅 route 形态暴露调度语义
  const decisionParsed = storedAgentDecisionSchema.safeParse(parseJson<unknown>(session.decision, null))
  const decision = decisionParsed.success ? decisionParsed.data : null
  const decisionMode = decision && decision.mode !== 'easy' ? decision.mode : null
  const preflightParsed = parseJson<{
    ready?: boolean
    issues?: Array<{ message?: unknown }>
  } | null>(session.preflight, null)
  const preflightReady = preflightParsed?.ready === true
  const hasExecutable = decision !== null && decision.mode !== 'easy'
  const confirmable = session.status === 'ready' && preflightReady && hasExecutable
  const preflightReason = Array.isArray(preflightParsed?.issues)
    ? preflightParsed.issues
        .map((issue) => (typeof issue?.message === 'string' ? issue.message.trim() : ''))
        .filter(Boolean)
        .join('；') || null
    : null
  const runStatus = projection?.progress?.status ?? null
  // 历史历史轻松创作run 只读标记：前端据此隐藏写控件；真源与工作台同用 isEasyChainRun（run 行唯一事实）
  const easyChain = !!run && run.projectId === session.projectId && isEasyChainRun(run)
  // 纯反推交付判定：最新一条 assistant 消息携非空 imageAnalysis 或 refsAnalysis（是否抬为右侧成果卡由 computeSideCards 统一按状态门控）
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  const lastAssistantPayload = parseJson<AssistantPayloadShape & { kind?: string; questions?: unknown } | null>(lastAssistant?.payload ?? null, null)
  const zeroRunKind = zeroRunDeliveryOf(lastAssistantPayload)
  const hasReverseDeliverable = zeroRunKind === 'reverse'
  // 待你补充态：最新一条 assistant 为 clarify 且携追问（右侧下一步卡据此取代固定 guide）
  const awaitingClarify = lastAssistantPayload?.kind === 'clarify' && Array.isArray(lastAssistantPayload?.questions) && (lastAssistantPayload!.questions as unknown[]).length > 0
  // chain 段间待续跑投影：纯读派生——active 正常等待（既有口径逐字不变）或 paused 且明确 continuity input
  // 阻塞 → 出批准卡（不回写会话态）；budget/failure 一律不伪装待承接。
  let chainAwaiting = false
  let chainContinuityBlock: {
    code: string
    target: Extract<TargetRequest, { kind: 'workflow' }>
  } | null = null
  if (session.workflowId && decisionMode === 'chain' && session.status === 'started') {
    const wf = await getWorkflow(session.workflowId)
    const wfRuns = wf
      ? await db
          .select({
            seq: pipelineRuns.workflowSeq,
            status: pipelineRuns.status,
          })
          .from(pipelineRuns)
          .where(eq(pipelineRuns.workflowId, session.workflowId))
      : []
    if (wf && wf.status === 'active') {
      const total = parseSegments(wf.segments).length
      const startedSeqs = new Set(wfRuns.map((r) => r.seq ?? 0))
      const doneSeqs = wfRuns.filter((r) => r.status === 'completed').map((r) => r.seq ?? 0)
      const maxDone = doneSeqs.length ? Math.max(...doneSeqs) : -1
      chainAwaiting = maxDone >= 0 && maxDone + 1 < total && !startedSeqs.has(maxDone + 1)
    } else if (wf && wf.status === 'paused') {
      // 链曾因输入/预算阻塞过 → paused；仅当「最新落定段已完成 + 未熔断 + 只读定位确有 continuity 阻塞」
      // 才视为等待批准。段失败/取消（不自动重试语义）与预算熔断都不得伪装成「待你批准续跑」。
      const settled = [...wfRuns].filter((r) => ['completed', 'failed', 'cancelled'].includes(r.status)).sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))[0]
      if (settled && settled.status === 'completed' && !(await checkBudget({ projectId: session.projectId }))) {
        const block = await readWorkflowContinuityBlock(session.projectId, session.workflowId, db)
        if (block) {
          chainAwaiting = true
          chainContinuityBlock = block
        }
      }
    }
  }
  const sideCards = computeSideCards({
    status: session.status,
    agentMode: session.agentMode === 1,
    decisionMode,
    hasPlan: false,
    confirmable,
    reason: preflightReason,
    workflowId: session.workflowId ?? null,
    chainAwaiting,
    hasRun: !!run,
    runStatus,
    hasReview: !!projection?.progress?.review,
    hasResult: !!projection?.result,
    hasArtifacts: !!projection && (projection.artifacts.documents.length > 0 || projection.artifacts.shots.length > 0),
    hasReverseDeliverable,
    awaitingClarify,
  })
  return {
    session: {
      id,
      projectId: session.projectId,
      status: session.status,
      plan: parseJson(session.plan, null),
      planRevision: session.planRevision,
      planHash: session.planHash,
      preflight: parseJson(session.preflight, null),
      hasExecutable,
      confirmable,
      // 零 run 交付标记：状态列说「立项走到哪」，本列说「本轮交付了什么」。起了 run 就以 run 真实态为准，此处归 null。
      zeroRunDelivery: session.runId ? null : zeroRunKind,
      runId: session.runId,
      runHistory: parseJson(session.runHistory, []),
      error: session.error,
      // Agent 化旁注：agentMode 标记新会话；decision 为归一后权威决策（含 roleKey/team/rationale/各模式执行体），legacy 无 decision 时为 null
      agentMode: session.agentMode === 1,
      decision,
      // route 确认闸真源：decisionHash 参与确认（语义同 planHash，改动即作废旧确认）；easy/legacy 为 null
      decisionHash: session.decisionHash ?? null,
      workflowId: session.workflowId ?? null,
      // chain 段间待批投影：awaiting = active 正常等待或 paused 且明确 continuity input 阻塞；
      // continuityBlock 仅 paused 阻塞时携带（code + 待批目标签名），active 等待/熔断/失败恒为 null
      chainAwaiting,
      chainContinuityBlock,
      // 规划在途进度（内存旁信道）：阶段 + 已进行秒数；非 planning 态恒为 null，不残留旧进度
      planning: session.status === 'planning' ? planningProgress(id) : null,
      initialDraft:
        initial?.success && initial.data.deferPlanning
          ? {
              content: initial.data.content,
              requestKey: initial.data.requestKey,
            }
          : null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      projectDeleted: !project || project.deletedAt !== null,
      // 立项预览：未转正项目以 draft 影子态存在（不进项目列表），确认时才写入完整信息并转正
      project: project
        ? {
            id: project.id,
            name: project.name,
            genre: project.genre,
            templateKey: project.templateKey,
            tags: parseJson<string[]>(project.tags, []),
            brief: project.brief ?? '',
            status: project.status,
            isDraft: project.status === 'draft' && project.deletedAt === null,
          }
        : null,
    },
    // 角色署名：助手消息带 agentRole（注册表 key）+ roleName（中文名）；无角色的历史消息两者皆 null，前端回落「策划助手」
    messages: messages
      .filter((m) => jsonRecord(m.payload).kind !== 'initial_draft')
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        payload: parseJson(m.payload, null),
        requestKey: m.requestKey,
        agentRole: m.agentRole ?? null,
        roleName: m.agentRole ? (getRole(m.agentRole)?.name ?? null) : null,
        createdAt: m.createdAt,
      })),
    planningUsage: {
      cost: planning.reduce((n, u) => n + (u.cost ?? 0), 0),
      unpriced: planning.filter((u) => u.cost === null).length,
    },
    progress: projection?.progress ?? null,
    artifacts: projection?.artifacts ?? { shots: [], documents: [] },
    result: projection?.result ?? null,
    easyChain,
    // 服务端权威卡片流：前端组件注册表按序渲染，显隐裁决权在后端
    sideCards,
    // 预算是否已配置（只读）：确认面据此提示「未受预算熔断保护」，不代写任何配置
    budgetGuard: await budgetGuard(session.projectId),
  }
}

/** 列表与总数共用的存活项目连接条件：两处各写一遍迟早漂移成「共 N」和实际条数对不上 */
const aliveProjectJoin = and(eq(projects.id, creationSessions.projectId), isNull(projects.deletedAt))

/** 界面分页入参：两者都缺省时沿用旧的默认窗口，行为与不带参数的调用逐字一致 */
export interface CreationListPage {
  limit?: number
  offset?: number
}

/**
 * 未删除项目下的创作会话总数。
 * 只在窗口读一行都没拿到、且 offset>0（跳到了区间外，无从带出总数）时兜底；正常路径不用它。
 */
async function countCreationSessions(): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(creationSessions)
    .innerJoin(projects, aliveProjectJoin)
  return Number(row?.n ?? 0)
}

/**
 * 本页行 + 「共多少条」，两者来自同一条语句的同一个读快照。
 * 总数用窗口函数取：count(*) over () 在 LIMIT 之前算完全量，所以它统计的是过滤后的全部行，
 * 而返回的行数受 LIMIT/OFFSET 约束。分成「先 count 再 select」两条查询时，夹在两次读之间的
 * 删除会让总数比本页条数多一，界面据此亮出的「还有更早的」就永远清不掉。
 */
export async function pageCreationSessions(page?: CreationListPage) {
  const rows = await db
    .select({
      session: creationSessions,
      name: projects.name,
      run: pipelineRuns,
      totalRows: sql<number>`count(*) over ()`,
    })
    .from(creationSessions)
    .innerJoin(projects, aliveProjectJoin)
    // 会话 status 是控制态（started 后不回写）；带出 run 真实状态供列表派生「已完成/失败/取消」显示
    .leftJoin(pipelineRuns, eq(pipelineRuns.id, creationSessions.runId))
    .orderBy(desc(creationSessions.updatedAt))
    .limit(page?.limit ?? 100)
    .offset(page?.offset ?? 0)
  // 零 run 交付标记：只对「未起 run 且还没进制作」的行回查最新一轮 assistant 回复；其余行的真相在 run 态，不必读消息
  const deliveryIds = rows.filter(({ session }) => !session.runId && (session.status === 'draft' || session.status === 'ready')).map(({ session }) => session.id)
  const zeroRunBySession = new Map<number, ZeroRunDelivery>()
  if (deliveryIds.length) {
    const latest = await db
      .select({ sessionId: creationMessages.sessionId, maxId: sql<number>`max(${creationMessages.id})` })
      .from(creationMessages)
      .where(and(inArray(creationMessages.sessionId, deliveryIds), eq(creationMessages.role, 'assistant')))
      .groupBy(creationMessages.sessionId)
    const maxIds = latest.map((l) => Number(l.maxId))
    if (maxIds.length) {
      const msgs = await db
        .select({ sessionId: creationMessages.sessionId, payload: creationMessages.payload })
        .from(creationMessages)
        .where(inArray(creationMessages.id, maxIds))
      for (const m of msgs) {
        const kind = zeroRunDeliveryOf(parseJson<AssistantPayloadShape | null>(m.payload, null))
        if (kind) zeroRunBySession.set(m.sessionId, kind)
      }
    }
  }
  const items = await Promise.all(
    rows.map(async ({ session, name, run }) => ({
      id: session.id,
      projectId: session.projectId,
      name,
      status: session.status,
      runId: session.runId,
      // 与详情同源判定（zeroRunDeliveryOf）：列表徽标据此把「已出提示词包」和「还没开始」分开
      zeroRunDelivery: zeroRunBySession.get(session.id) ?? null,
      updatedAt: session.updatedAt,
      runStatus: run?.projectId !== session.projectId ? null : run.status === 'completed' ? (await runProjection(session, run, false)).progress.status : run.status,
      // 「待确认」须真的可确认：status=ready 但预检未过（缺配置/超预算）或历史 easy 行时置 false
      confirmable: session.status === 'ready' && parseJson<{ ready?: boolean } | null>(session.preflight, null)?.ready === true && (() => {
        const parsed = storedAgentDecisionSchema.safeParse(parseJson<unknown>(session.decision, null))
        return parsed.success && parsed.data.mode !== 'easy'
      })(),
      hasExecutable: (() => {
        const parsed = storedAgentDecisionSchema.safeParse(parseJson<unknown>(session.decision, null))
        return parsed.success && parsed.data.mode !== 'easy'
      })(),
    })),
  )
  // 窗口值逐行带回同一个数，读第一行即可；一行都没拿到时 offset=0 就是确实没有，跳到区间外才回查全量
  const windowed = rows[0]?.totalRows
  const total = windowed === undefined ? ((page?.offset ?? 0) > 0 ? await countCreationSessions() : 0) : Number(windowed)
  return { items, total }
}

/** 只取本页行——既有调用方沿用数组契约，总数交给界面用 pageCreationSessions 同批读 */
export async function listCreationSessions(page?: CreationListPage) {
  return (await pageCreationSessions(page)).items
}

export async function notifyCreationSettled(runId: number): Promise<void> {
  await creationWrite(() => db.update(creationSessions).set({ updatedAt: Date.now() }).where(eq(creationSessions.runId, runId)))
  await notifyChainSegmentAwaiting(runId)
}

/**
 * chain 段间「待续跑批准」留痕：编排 run 落定（completed）且属 autoAdvance=0 对话链、仍有后续段时，
 * 向所属创作会话追加一条「第 n 段已完成·待批准」助手消息（幂等：同 workflow+seq 只落一条）。
 * 纯 creation-chat 层旁路，不改编排器核心（advanceWorkflow 对 autoAdvance=0 仅发段完成事件、保持 active）。
 */
async function notifyChainSegmentAwaiting(runId: number): Promise<void> {
  const [run] = await db
    .select({
      workflowId: pipelineRuns.workflowId,
      status: pipelineRuns.status,
      seq: pipelineRuns.workflowSeq,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1)
  if (!run || run.workflowId == null || run.status !== 'completed') return
  const [session] = await db.select().from(creationSessions).where(eq(creationSessions.workflowId, run.workflowId)).limit(1)
  if (!session || session.status !== 'started') return
  const wf = await getWorkflow(run.workflowId)
  if (!wf || wf.autoAdvance === 1) return // 自动级联链段间不停等批准
  const total = parseSegments(wf.segments).length
  const seq = run.seq ?? 0
  if (seq + 1 >= total) return // 末段落定：无后续段可批准
  const dup = (await db.select({ payload: creationMessages.payload }).from(creationMessages).where(eq(creationMessages.sessionId, session.id))).some((m) => {
    const p = parseJson<Record<string, unknown>>(m.payload, {})
    return p['kind'] === 'chain-await' && p['workflowId'] === run.workflowId && p['seq'] === seq
  })
  if (dup) return
  const decision = storedAgentDecisionSchema.safeParse(parseJson<unknown>(session.decision, null))
  const agentRole = decision.success && decision.data.mode === 'chain' ? decision.data.roleKey : null
  await db.insert(creationMessages).values({
    sessionId: session.id,
    role: 'assistant',
    agentRole,
    content: `第 ${seq + 1} 段已完成（共 ${total} 段）。请在右侧核对成果后批准继续下一段（段间不自动级联计费）。`,
    payload: JSON.stringify({
      kind: 'chain-await',
      workflowId: run.workflowId,
      seq,
      nextSeq: seq + 1,
      totalSegments: total,
    }),
    createdAt: Date.now(),
  })
}

/**
 * 启动时对账控制态；从不重新发起规划、建 run 或拉起媒体执行（零计费、零网络）。
 * planning → draft：规划被打断，原语义逐字不变。
 * starting → 依持久关联核对（CodeReview #8 的兜底面）：route chain 现已把「建链 + 建首段 queued run +
 * 绑会话 workflowId/runId」压进同一事务，正常不会再漏出 starting；这里覆盖旧版遗留与任何未预期残留，
 * 并且只核对、不重跑：
 *   ① 关联里有 run → 认领（started + runId + 对话留痕）：已提交的立项不该被重启推翻，更不该二次建链二次计费；
 *   ② 关联里无 run → 仍为 draft 的链从未起段，作废它（免得与再确认新建的链并存），会话回 ready 由用户显式再确认；
 *   ③ 无任何可核关联（旧版崩溃残留）→ 同样解锁（starting 会永久拒规划/绑素材/删除），
 *      但 error 明示「可能已计费，请核验」——不替用户假定安全。
 */
export async function reconcileCreationSessions(): Promise<void> {
  await creationWrite(() =>
    db
      .update(creationSessions)
      .set({
        status: 'draft',
        runId: null,
        error: '规划被服务重启中断，可能已计费。请核验后发送新消息重试',
        preflight: null,
        updatedAt: Date.now(),
      })
      .where(eq(creationSessions.status, 'planning')),
  )
  const stuck = await db.select().from(creationSessions).where(eq(creationSessions.status, 'starting'))
  for (const s of stuck) {
    // 关联核对顺序：会话自带 runId 优先；否则取该链 seq 最小的段落 run（首段认领即恢复「制作中」真相）
    let adoptedRunId: number | null = s.runId == null ? null : ((await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.id, s.runId)).limit(1))[0]?.id ?? null)
    if (adoptedRunId == null && s.workflowId != null) {
      adoptedRunId = (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.workflowId, s.workflowId)).orderBy(asc(pipelineRuns.workflowSeq), asc(pipelineRuns.id)).limit(1))[0]?.id ?? null
    }
    if (adoptedRunId != null) {
      const [owned] = await creationWrite(() =>
        db
          .update(creationSessions)
          .set({
            status: 'started',
            runId: adoptedRunId,
            error: null,
            updatedAt: Date.now(),
          })
          .where(and(eq(creationSessions.id, s.id), eq(creationSessions.status, 'starting')))
          .returning(),
      )
      if (!owned) continue // 已被别的路径落定（并发窗口）：不重复留痕
      await db.insert(creationMessages).values({
        sessionId: s.id,
        role: 'system',
        content: '服务重启打断了启动动作：已按编排链关联认领既有运行，未重复建任务、未重复计费。',
        payload: JSON.stringify({
          kind: 'reconcile',
          adoptedRunId,
          workflowId: s.workflowId,
        }),
        createdAt: Date.now(),
      })
      continue
    }
    const draftChain = s.workflowId != null ? await getWorkflow(s.workflowId) : null
    const cancelledDraft = !!draftChain && draftChain.status === 'draft'
    if (cancelledDraft) await setWorkflowStatus(s.workflowId!, 'cancelled')
    const error = cancelledDraft ? '服务重启打断了启动动作，该编排链尚未起任何段落，已作废未启动的草稿链。请重新确认启动。' : '服务重启打断了启动动作，且无可核对的执行关联（可能已计费）。请先核验运行/编排链列表，再重新确认启动。'
    const [released] = await creationWrite(() =>
      db
        .update(creationSessions)
        .set({
          status: (() => {
            const parsed = storedAgentDecisionSchema.safeParse(parseJson<unknown>(s.decision, null))
            return parsed.success && parsed.data.mode !== 'easy' ? 'ready' : 'draft'
          })(),
          error,
          updatedAt: Date.now(),
        })
        .where(and(eq(creationSessions.id, s.id), eq(creationSessions.status, 'starting')))
        .returning(),
    )
    if (!released) continue
    await db.insert(creationMessages).values({
      sessionId: s.id,
      role: 'system',
      content: error,
      payload: JSON.stringify({
        kind: 'reconcile',
        workflowId: s.workflowId ?? null,
        cancelledDraft,
      }),
      createdAt: Date.now(),
    })
  }
  // 旧版通用续跑遗留的孤儿派生 run：按 resumed_from_run_id 回填链归属（只补齐，不新建、不拉起、零计费）。
  const orphans = await db
    .select()
    .from(pipelineRuns)
    .where(and(isNotNull(pipelineRuns.resumedFromRunId), isNull(pipelineRuns.workflowId)))
  for (const orphan of orphans) {
    const [source] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, orphan.resumedFromRunId!)).limit(1)
    if (!source || source.workflowId == null) continue
    await db
      .update(pipelineRuns)
      .set({
        workflowId: source.workflowId,
        workflowSeq: source.workflowSeq,
        chainKind: source.chainKind,
        updatedAt: Date.now(),
      })
      .where(and(eq(pipelineRuns.id, orphan.id), isNull(pipelineRuns.workflowId)))
  }
  // 制作中会话仍指向已终态 run、而链内还有未回绑的派生 run → 认领它并恢复被段失败暂停的链。
  // 只认领派生 run（resumed_from_run_id 非空）：正常推进创建的下一段 run 由批准续跑路径自己回写。
  const started = await db
    .select()
    .from(creationSessions)
    .where(and(eq(creationSessions.status, 'started'), isNotNull(creationSessions.workflowId)))
  for (const s of started) {
    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.workflowId, s.workflowId!))
    const current = s.runId == null ? null : (runs.find((r) => r.id === s.runId) ?? null)
    if (current && !['completed', 'failed', 'cancelled'].includes(current.status)) continue
    const candidate = runs.filter((r) => r.resumedFromRunId != null && !['completed', 'failed', 'cancelled'].includes(r.status)).sort((a, b) => b.id - a.id)[0]
    if (!candidate) continue
    await rebindCreationSession(db, s, s.runId ?? candidate.resumedFromRunId ?? candidate.id, candidate.id, 'resume-adopt')
    await activatePausedWorkflow(s.workflowId)
  }
}
