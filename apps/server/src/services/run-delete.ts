/**
 * 批次与运行删除（记录级清理，不可恢复）——runs DELETE /routes 与 batches DELETE 两个入口共用：
 * - 仅终态 run 可删（queued/running/waiting_input 或引擎在途由路由层 409 拦截，先取消再删，与项目 purge 同口径）；
 * - 删除面：review_findings + pipeline_steps + 该 run 的 gen_tasks + 质量域四表（quality_scores / quality_gates /
 *   quality_issues / repair_runs，外键无级联须先清）+ run 行；问题单是审计台账，随 run 记录删除，不保孤儿行；
 *   外键式引用解绑——
 *   创作会话.run_id 优先回落到该项目最近一次存活 run（删派生 run 不打断会话续跑，无存活 run 才置 NULL）；
 *   回落同时将存活 run 的 input.recipe 对齐到会话批准锚点（仅端点漂移差时），否则锚点已随被删派生 run 前进会与旧 run 失配、下次续跑被拒；
 *   剧集.latest_run_id 直接置 NULL（为 null 时列表回退行状态优雅降级，且跨项目无法可靠定位「上一集 run」，宁可解绑不指错）；
 * - 保留面：assets 与 usage_records 不动——续跑链会复用源 run 已成功产物（删源 run 连坐素材会打断派生 run），
 *   成本流水是会计事实不应随记录消失；磁盘文件因此不删（素材清理走资产删除入口）；
 * - run 日志文件随记录一并删除（纯排障产物，无外部引用；事务提交后执行，失败仅告警）。
 */
import { desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { creationSessions, episodes, genTasks, pipelineRuns, pipelineSteps, reviewFindings } from '../db/schema'
import { createLogger } from '../logger'
import { HttpError } from '../routes/helpers'
import { clearQualityRowsForRuns } from './entity-references'
import { RUN_LOGS_DIR } from '../env'
import { CALLER_KEY } from './internal-run-keys'
import { join } from 'node:path'
import { rmSync } from 'node:fs'

const log = createLogger('run-delete')

/** 终态口径（与 batch.ts TERMINAL 一致）：仅终态可删 */
export const TERMINAL_RUN_STATUSES = ['completed', 'completed_awaiting_delivery', 'failed', 'cancelled']

// ===== 删除归属护栏（物理删除的默认拒绝面） =====
/**
 * 背景：无护栏时，任一调用方（如批量清理脚本）可拿产品端点直接物理删除其他调用方
 * 乃至历史真实数据。护栏语义：非本次调用方自建的数据，必须逐个显式确认后才放行；
 * 归属用「意图/许可类」标识判定——创建请求声明的调用方标识戳进既有 JSON 列的内部键，
 * 删除请求携带同一标识即视为自建免确认；不一致或任一缺失时默认拒绝。
 * 不新增列/表/迁移：`_caller` 与 run input 既有 `_params` 同为下划线内部键约定。
 * 覆盖面登记（有意现状，非遗漏）：归属戳只由 HTTP 创建端点盖——POST run/project 把请求头
 * 转写进 input/settings 的内部键；服务端自发起的内部创建路径（轻松创作确认与临时编排、
 * 创作会话毕业、工作流首段与推进建 run、画布草稿建 run、对话式立项的项目行）调用同一
 * 插入函数但输入里没有归属戳，产物在护栏下恒为「未标记」，删除需逐个确认。给内部路径
 * 补戳前须先回答「谁有权代这些创建确认」，否则等于凭空伪造归属。
 */

/** 创建期调用方标识请求头（POST run/batch/project 时声明；DELETE 时出示） */
export const CALLER_HEADER = 'X-Caller-Id'
/** JSON 内部键归属戳真源在 services/internal-run-keys（与连续性哈希排除清单同源）。 */
export { CALLER_KEY }
/** 逐个确认参数名：值必须为 "1"，仅放行本次请求路径上的那一个资源，无全局批量语义 */
export const CONFIRM_FOREIGN_QUERY = 'confirm_foreign'

/** 归一化调用方标识：可打印 ASCII、≤64 字符；非法形态按未声明处理（宽容：护栏只收紧不放行垃圾值） */
export function readCallerId(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim()
  return s && /^[\x20-\x7e]{1,64}$/.test(s) ? s : null
}

/** 从 JSON 字符串列（run.input / projects.settings）提取归属戳；解析失败/缺失/非法 → null（未标记） */
export function parseCallerStamp(json: string | null | undefined): string | null {
  if (!json) return null
  try {
    const o = JSON.parse(json) as Record<string, unknown> | null
    if (!o || typeof o !== 'object') return null
    return readCallerId(typeof o[CALLER_KEY] === 'string' ? (o[CALLER_KEY] as string) : null)
  } catch {
    return null
  }
}

/** 归属放行判定：显式逐个确认，或本次请求声明的调用方标识与创建期归属戳一致 */
export function deletionOwnershipOk(
  header: string | null | undefined,
  stamp: string | null,
  confirmed: boolean,
): boolean {
  if (confirmed) return true
  const cid = readCallerId(header)
  return !!cid && !!stamp && cid === stamp
}

/** run 物理删除被拒的可诊断文案（错误码 run_not_owned；文案自解释含放行方式） */
export function foreignRunDeleteMessage(
  runId: number,
  stamp: string | null,
  header: string | null | undefined,
): string {
  const cid = readCallerId(header)
  return (
    `删除归属未确认：Run #${runId} 的创建归属标记为「${stamp ?? '未标记（创建方未声明标识，或护栏上线前的存量数据）'}」，` +
    `本次请求声明的调用方标识为「${cid ?? '未声明'}」，两者不一致或任一缺失时默认拒绝物理删除——` +
    `护栏防止批量清理脚本误删非本次调用方自建的运行记录。` +
    `已确认要删除这一条时，请在同一请求携带逐个确认参数 ?${CONFIRM_FOREIGN_QUERY}=1 重试` +
    `（仅放行本次这一条 run，不存在一次确认批量清除其他数据的全局开关）`
  )
}

/** 批次删除被拒的可诊断文案（错误码 batch_not_owned；批次是批量物理删除面，确认参数仅放行本批次） */
export function foreignBatchDeleteMessage(
  batchId: number,
  total: number,
  unowned: number,
  header: string | null | undefined,
): string {
  const cid = readCallerId(header)
  return (
    `删除归属未确认：批次 #${batchId} 共 ${total} 条 run，其中 ${unowned} 条的创建归属标记与本次请求声明的` +
    `调用方标识「${cid ?? '未声明'}」不一致或缺失，默认拒绝批量物理删除——` +
    `护栏防止一次调用清掉非本次调用方自建的运行记录。` +
    `已确认整个批次都可删除时，请在同一请求携带逐个确认参数 ?${CONFIRM_FOREIGN_QUERY}=1 重试` +
    `（一次放行本批次全部 ${total} 条，其中归属不明 ${unowned} 条；不存在作用于其它批次的全局开关）`
  )
}

/** 项目 purge 被拒（已按安全默认仅归档）的可诊断文案（错误码 project_not_owned） */
export function foreignPurgeMessage(
  projectId: number,
  stamp: string | null,
  header: string | null | undefined,
  impact: string,
): string {
  const cid = readCallerId(header)
  return (
    `删除归属未确认：项目 #${projectId} 的创建归属标记为「${stamp ?? '未标记（创建方未声明标识，或护栏上线前的存量数据）'}」，` +
    `本次请求声明的调用方标识为「${cid ?? '未声明'}」，两者不一致或任一缺失时 ?purge=1 不放行物理删除——` +
    `已按安全默认仅归档（可恢复），项目及其${impact}仍完整保留在库。` +
    `已确认要彻底删除本项目全部数据时，请在同一请求携带 ?purge=1&${CONFIRM_FOREIGN_QUERY}=1 重试` +
    `（仅放行本次这一个项目，不得只靠全局 purge 参数就批量化清除）`
  )
}

type Executor = Pick<typeof db, 'delete' | 'update' | 'select'>

/** 批量删 run 记录（单事务）：findings → steps → tasks → 质量域四表 → run 行 → 解绑外部引用；返回各面删除计数。
 *  质量四表（quality_scores / quality_gates / quality_issues / repair_runs）外键无级联，必须先于 run 行清掉，
 *  否则评过质量/门禁/修复的 run 物理删除整笔触发外键约束失败（事务回滚，用户侧 400）。 */
export async function purgeRunRecords(
  runIds: number[],
): Promise<{ runs: number; steps: number; tasks: number; findings: number; qualityIssues: number; qualityScores: number; qualityGates: number; repairRuns: number }> {
  if (!runIds.length) return { runs: 0, steps: 0, tasks: 0, findings: 0, qualityIssues: 0, qualityScores: 0, qualityGates: 0, repairRuns: 0 }
  // 删前调度摘除由路由层调用方完成（run DELETE / batches DELETE / 项目 purge 三个入口都在调用前同步
  // detachForDeletion）：服务层不反向依赖 pipeline engine，否则 services → pipeline 会与
  // engine → actions → … → run-create → run-delete 构成循环依赖。
  let result: Awaited<ReturnType<typeof purgeRunRecords>>
  try {
    result = await db.transaction(async (tx) => {
      const cnt = async (rows: Promise<{ id: number }[]>) => (await rows).length
      const findings = await cnt(tx.delete(reviewFindings).where(inArray(reviewFindings.runId, runIds)).returning({ id: reviewFindings.id }))
      const steps = await cnt(tx.delete(pipelineSteps).where(inArray(pipelineSteps.runId, runIds)).returning({ id: pipelineSteps.id }))
      const tasks = await cnt(tx.delete(genTasks).where(inArray(genTasks.runId, runIds)).returning({ id: genTasks.id }))
      // 质量域四表按 run_id 挂本 run、外键无级联：删 run 前先清，否则评过质量数据的 run 删除触发外键约束失败。
      const quality = await clearQualityRowsForRuns(tx, runIds)
      const runs = await cnt(tx.delete(pipelineRuns).where(inArray(pipelineRuns.id, runIds)).returning({ id: pipelineRuns.id }))
      await unbindRunRefs(tx, runIds)
      return { runs, steps, tasks, findings, qualityIssues: quality.issues, qualityScores: quality.scores, qualityGates: quality.gates, repairRuns: quality.repairs }
    })
  } catch (err) {
    // 驱动层错误（libsql 的 "Failed query: <SQL> … args …"）绝不原样上抛——路由兜底会把 message 直写响应体，
    // 等于向用户外洩 SQL 与参数。事务此时已回滚、零部分写入；对外只给稳定错误码与人读文案，原始约束留给日志。
    const msg = (err as Error)?.message ?? String(err)
    if (/Failed query|SQLITE_CONSTRAINT|FOREIGN KEY/i.test(msg)) {
      log.error(`run 物理删除被数据库约束拒绝（事务已回滚，零写入）：${msg}`)
      throw new HttpError(500, 'run_delete_failed', '运行记录删除被数据库引用约束拒绝，未删除任何数据。请刷新后重试；若持续失败，该 run 存在删除面未覆盖的关联记录，需人工核查引用方。')
    }
    throw err
  }
  return result
}

/** 解绑指向已删 run 的引用（会话当前 run 回落存活 run / 剧集最近 run 置空）；必须在同一事务内（run 行已先删，此处 select 见删后态） */
export async function unbindRunRefs(executor: Executor, runIds: number[]): Promise<void> {
  const t = Date.now()
  // 会话：删的是会话当前 run（常见于续跑链末端派生 run）→ 回落到同项目最近一次存活 run，
  // 保住制作进度展示与续跑入口；项目内已无存活 run 才置 NULL（会话退纯规划态）。
  const orphans = await executor
    .select({ id: creationSessions.id, projectId: creationSessions.projectId, approvedPlan: creationSessions.approvedPlan })
    .from(creationSessions)
    .where(inArray(creationSessions.runId, runIds))
  for (const s of orphans) {
    const survivor = (await executor
      .select({ id: pipelineRuns.id, input: pipelineRuns.input })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.projectId, s.projectId))
      .orderBy(desc(pipelineRuns.id))
      .limit(1))[0]
    await executor.update(creationSessions).set({ runId: survivor?.id ?? null, updatedAt: t }).where(eq(creationSessions.id, s.id))
    // 回落目标可能是漂移前的旧 run：批准锚点已随被删的派生 run 前进（配置漂移重钉）→ 二者 recipe 失配，
    // 运行详情与画布读侧会按旧端点报漂移/未计价。把存活 run 的 input.recipe 前向对齐到批准锚点
    // （等价一次不落库的 re-pin），历史读侧口径与会话批准锚点保持一致。
    if (survivor && s.approvedPlan) await alignRunRecipeToApproval(executor, survivor.id, survivor.input, s.approvedPlan, t)
  }
  await executor.update(episodes).set({ latestRunId: null, updatedAt: t }).where(inArray(episodes.latestRunId, runIds))
}

/** 将存活 run 的 input.recipe 对齐到会话批准锚点（仅「端点漂移差」可安全整段对齐，否则会与 run.input 其余键不自洽）。 */
async function alignRunRecipeToApproval(
  executor: Executor,
  runId: number,
  inputRaw: string | null,
  approvedPlan: string,
  t: number,
): Promise<void> {
  let input: Record<string, unknown>
  try { input = JSON.parse(inputRaw ?? '') as Record<string, unknown> } catch { return }
  // 非创作 run（无 recipe 键）或已一致 → 不写
  if (typeof input.recipe !== 'string' || input.recipe === approvedPlan) return
  let a: Record<string, unknown>
  let o: Record<string, unknown>
  try {
    a = JSON.parse(approvedPlan) as Record<string, unknown>
    o = JSON.parse(input.recipe) as Record<string, unknown>
  } catch { return }
  // 仅 plan/sources/templateHash 全一致（即仅端点差）才对齐；否则保留原样（宁可留给用户核验，不盲改历史快照）
  if (JSON.stringify(a.plan) !== JSON.stringify(o.plan)
    || JSON.stringify(a.sources) !== JSON.stringify(o.sources)
    || a.templateHash !== o.templateHash) return
  await executor.update(pipelineRuns).set({ input: JSON.stringify({ ...input, recipe: approvedPlan }), updatedAt: t }).where(eq(pipelineRuns.id, runId))
}

/** run 终态守卫（路由层共用）：非终态或引擎在途 → 不可删 */
export function isRunDeletable(status: string, running: boolean): boolean {
  return TERMINAL_RUN_STATUSES.includes(status) && !running
}

/** 事后清理 run 日志文件（事务提交后调用；失败仅告警，不影响数据一致性） */
export function removeRunLogFiles(runIds: number[]): void {
  for (const id of runIds) {
    try {
      rmSync(join(RUN_LOGS_DIR, `${id}.log`), { force: true })
    } catch (err) {
      log.warn(`run ${id} 日志文件清理失败：${(err as Error).message}`)
    }
  }
}
