import { rmSync } from 'node:fs'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { db } from '../../db'
import {
  creationMessages,
  creationSessions,
  creationTurnEvents,
  creationTurns,
  creationVersions,
  pipelineRuns,
  projects,
} from '../../db/schema'
import { createLogger } from '../../logger'
import { projectAbsDir } from '../storage'
import { deleteTemplate } from '../../pipeline/loader'
import { ContinuityError } from '../continuity/contract'
import { assertContinuityPurgeAllowed } from '../continuity/lifecycle'
import { purgeProjectOwnedRows } from '../project-purge-scope'
import { CreationError } from './contract'
import { agentDecisionSchema } from './agent/decision-schema'
import { creationWrite, sessionRow } from './store'
import { CONFIRM_FOREIGN_QUERY, deletionOwnershipOk, parseCallerStamp, readCallerId } from '../run-delete'
import { isActiveTurnStatus, WORKSPACE_RUNTIME_VERSION } from '../creation-workspace/contract'

const log = createLogger('creation-chat')

/** 仍在产出、不能把唯一进度入口删掉的运行状态 */
const BLOCKING_RUN_STATUSES = ['queued', 'running', 'waiting_input']

/**
 * 影子项目判据（删除分支与归属闸门共用一份）：项目仍是 draft 且本项目下没有任何 run。
 * draft 项目在项目列表 / 统计 / 搜索里一律不可见，只删会话会把这种行永远留在库里。
 */
export function isDraftShadowProject(status: string | null | undefined, runCount: number): boolean {
  return status === 'draft' && runCount === 0
}

/** 宽容解析决策 JSON（非法/空 → null，交 safeParse 判定；不让清理因解析报错而中断） */
function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null
  try { return JSON.parse(raw) as unknown } catch { return null }
}

/**
 * 删除轻松创作 / 对话工作区会话（清理"聊了一半放弃"的记录，顺带回收其影子项目）。
 *
 * 两种结局，绝不静默多删：
 *  - 未立项（项目仍是 draft 影子态，且无 run）→ 会话 + 影子项目一并清除。
 *    每条会话单独建行（1:1），影子项目除本会话外无人引用，
 *    留着就是用户反馈的"库里积了一堆看不见的行"（draft 项目在任何列表里都不出现）。
 *  - 已立项 / 项目已删 / 影子项目竟有 run → 只删会话及其对话内容，项目与其产物原样保留，
 *    删除范围与原因如实回传（mode + reason），由前端转告。项目要删请走项目页。
 *
 * 在途保护：planning/starting 控制态、工作区未收口的轮次（排队 / 制作中 / 等你回答）、
 * 以及会话名下仍在跑的 run 一律拒绝——挂起的循环会在已删的轮次上继续写事件行。
 * 连续性台账保护：影子项目删除同事务复查在途提取/派发并拒绝，已立项会话则原样不动台账。
 * 影子项目的产物清理面与项目彻底删除完全同源（purgeProjectOwnedRows），不在这里另列一份表名。
 */
export interface DeleteCreationResult {
  ok: true
  mode: 'draft_purged' | 'session_only'
  projectId: number | null
  /** mode=session_only 时说明项目为何保留 */
  reason: string
  purged: Record<string, number>
}

export interface DeleteCreationOptions {
  /** 删除请求声明的调用方标识；与创建期戳一致或显式确认才允许连带清除影子项目 */
  callerHeader?: string | null
  /** 显式逐个确认（?confirm_foreign=1），仅放行本次这一个影子项目 */
  confirmed?: boolean
  /**
   * 归属不明且项目是可清影子时的处置：
   *  - 'degrade'（旧创作入口口径）：照常只删会话，把归属原因写进 reason 回传。
   *  - 'gate'（工作区口径）：在写事务开启前抛 409 project_not_owned，拒绝路径零写入，
   *    由调用方弹一道逐个确认后带 confirm_foreign 重试——先删会话再让人确认已无路可退。
   */
  ownership?: 'degrade' | 'gate'
}

/** 影子项目归属不明被闸门拦下的可诊断文案（错误码 project_not_owned；点明"无来源标记"这一确认原因） */
function foreignShadowMessage(
  projectId: number,
  stamp: string | null,
  header: string | null | undefined,
): string {
  const cid = readCallerId(header)
  return (
    `删除归属未确认：这条创作记录的临时项目 #${projectId} 的创建归属标记为「${stamp ?? '未标记（创建方未声明标识，或护栏上线前的存量数据）'}」，` +
    `本次请求声明的调用方标识为「${cid ?? '未声明'}」，两者不一致或任一缺失时默认不执行删除——` +
    `只删会话会把这种草稿项目永久留在库里（草稿项目不出现在项目列表），整批清又可能误伤他人数据。` +
    `已确认这条记录连同其临时项目都不要了时，请在同一请求携带 ?${CONFIRM_FOREIGN_QUERY}=1 重试` +
    `（仅放行本次这一个项目，不存在一次确认批量清除其他记录的全局开关）`
  )
}

/** 会话名下可能还在产出的 run 编号：旧链路挂在会话行，工作区挂在轮次行 */
async function sessionRunIds(s: { id: number; runId: number | null; runtimeVersion: number }): Promise<number[]> {
  const ids = s.runId ? [s.runId] : []
  if (s.runtimeVersion === WORKSPACE_RUNTIME_VERSION) {
    const rows = await db
      .select({ runId: creationTurns.runId })
      .from(creationTurns)
      .where(and(eq(creationTurns.sessionId, s.id), isNotNull(creationTurns.runId)))
    for (const row of rows) if (row.runId) ids.push(row.runId)
  }
  return [...new Set(ids)]
}

export async function deleteCreationSession(id: number, opts: DeleteCreationOptions = {}): Promise<DeleteCreationResult> {
  const s = await sessionRow(id)
  if (s.status === 'planning' || s.status === 'starting')
    throw new CreationError('session_busy', '会话正在规划或启动中，请等它结束（或先取消）后再删除', 409)
  if (s.runtimeVersion === WORKSPACE_RUNTIME_VERSION && s.activeTurnId) {
    const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, s.activeTurnId)).limit(1)
    if (turn && isActiveTurnStatus(turn.status)) {
      throw new CreationError(
        'turn_active',
        turn.status === 'waiting_user'
          ? '这一轮还在等你回答或确认，请先处理或取消这一轮后再删除记录'
          : '这一轮还在制作中，请先取消这一轮后再删除记录',
        409,
      )
    }
  }
  const runIds = await sessionRunIds(s)
  if (runIds.length) {
    const [active] = await db
      .select({ id: pipelineRuns.id })
      .from(pipelineRuns)
      .where(and(inArray(pipelineRuns.id, runIds), inArray(pipelineRuns.status, BLOCKING_RUN_STATUSES)))
    if (active) throw new CreationError('run_active', '该会话的制作仍在进行，请先取消运行后再删除会话', 409)
  }

  if (opts.ownership === 'gate') {
    // 闸门读在写事务之外：命中即抛，事务根本不开，拒绝路径不留半删状态
    const [project] = await db
      .select({ id: projects.id, status: projects.status, settings: projects.settings })
      .from(projects)
      .where(eq(projects.id, s.projectId))
    if (project) {
      const runs = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id))
      const stamp = parseCallerStamp(project.settings)
      if (isDraftShadowProject(project.status, runs.length) && !deletionOwnershipOk(opts.callerHeader, stamp, opts.confirmed === true)) {
        throw new CreationError('project_not_owned', foreignShadowMessage(project.id, stamp, opts.callerHeader), 409)
      }
    }
  }

  const result = await creationWrite(() =>
    db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(eq(projects.id, s.projectId))
      // 影子项目可一并清除的判据：draft 态 + 本项目下没有任何 run（有 run 说明真的立项过）
      const runs = project
        ? await tx.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id))
        : []
      const draftShadow = isDraftShadowProject(project?.status, runs.length)
      const stamp = project ? parseCallerStamp(project.settings) : null
      const owned = deletionOwnershipOk(opts.callerHeader, stamp, opts.confirmed === true)
      const purgeProject = draftShadow && owned
      const cnt = async (rows: Promise<{ id: number }[]>): Promise<number> => (await rows).length

      if (purgeProject) {
        // 影子项目清理与项目彻底删除共用同一条防线：任何在途台账（extracting / dispatching）
        // 都拒绝本次删除，且守卫与删除同事务——抛错即整体回滚，会话/项目/台账行原样保留。
        try {
          await assertContinuityPurgeAllowed(tx, project!.id)
        } catch (err) {
          if (err instanceof ContinuityError) {
            throw new CreationError('continuity_in_flight', '该项目有正在提取/派发的连续性操作，请等操作落定后再删除', 409)
          }
          throw err
        }
        // 覆盖面、删除顺序与逐表计数与项目彻底删除共用一份声明：services/project-purge-scope.ts。
        // 草稿期也能建实体与排产计划，影子项目整批清时不能把这些行留在库里。
        const purged = await purgeProjectOwnedRows(tx, project!.id)
        return { mode: 'draft_purged' as const, projectId: project!.id, reason: '', purged }
      }

      const purged = {
        // 工作区运行时的轮次 / 事件流 / 版本三张表按会话归属，会话删掉后这些行在任何界面都读不到，
        // 留就是无主行（旧版会话在这三张表里没有行，计数为 0）。
        turnEvents: await cnt(tx.delete(creationTurnEvents).where(eq(creationTurnEvents.sessionId, id)).returning({ id: creationTurnEvents.id })),
        turns: await cnt(tx.delete(creationTurns).where(eq(creationTurns.sessionId, id)).returning({ id: creationTurns.id })),
        versions: await cnt(tx.delete(creationVersions).where(eq(creationVersions.sessionId, id)).returning({ id: creationVersions.id })),
        messages: await cnt(tx.delete(creationMessages).where(eq(creationMessages.sessionId, id)).returning({ id: creationMessages.id })),
        sessions: await cnt(tx.delete(creationSessions).where(eq(creationSessions.id, id)).returning({ id: creationSessions.id })),
      }
      const reason = !project
        ? '项目记录已不存在，仅清除会话。'
        : runs.length > 0
          ? '项目已立项并产生制作记录，会话记录已删除；项目与其产物请从项目页处理。'
          : draftShadow
            ? `删除归属未确认：影子项目 #${project.id} 的创建归属标记为「${stamp ?? '未标记（创建方未声明标识，或护栏上线前的存量数据）'}」，本次请求声明的调用方标识为「${readCallerId(opts.callerHeader) ?? '未声明'}」，两者不一致或任一缺失时默认不连带删除项目——已仅清除会话记录，项目及其全部信息与产物仍完整保留在库。已确认要一并清除该影子项目时，请在同一请求携带 ?${CONFIRM_FOREIGN_QUERY}=1 重试（仅放行本次这一个项目）。`
            : '项目已立项（确认过方案），保留其全部信息与产物；如需删除请前往项目页。'
      return { mode: 'session_only' as const, projectId: project?.id ?? null, reason, purged }
    }),
  )

  // 磁盘清理在事务提交后执行（影子项目的参考素材目录）；失败仅告警，不影响数据一致性
  if (result.mode === 'draft_purged' && result.projectId) {
    try {
      rmSync(projectAbsDir(result.projectId), { recursive: true, force: true })
    } catch (err) {
      log.warn(`影子项目 ${result.projectId} 磁盘目录清理失败：${(err as Error).message}`)
    }
  }
  // synth 临时模板回收：仿制 key（agent-s{本会话id}- 前缀，天然会话隔离）随会话删除，不污染模板目录/专业选择器
  if (s.decision) {
    const d = agentDecisionSchema.safeParse(parseJsonSafe(s.decision))
    if (d.success && d.data.mode === 'synth' && d.data.synth) {
      try {
        deleteTemplate(d.data.synth.templateKey)
        log.info(`synth 临时模板已回收：${d.data.synth.templateKey}`)
      } catch { /* 未落盘（从未确认）或已删 → 忽略 */ }
    }
  }
  log.info('轻松创作会话已删除', { sessionId: id, mode: result.mode, projectId: result.projectId, purged: result.purged })
  return { ok: true, mode: result.mode, projectId: result.projectId, reason: result.reason, purged: result.purged }
}
