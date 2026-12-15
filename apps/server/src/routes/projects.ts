import { Hono } from 'hono'
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { db } from '../db'
import {
  assets,
  batches,
  canvasEdges,
  canvasNodes,
  canvases,
  characters,
  contentContinuityRecords,
  contentVersions,
  creationMessages,
  creationSessions,
  execInputs,
  execSnapshots,
  genTasks,
  memories,
  pipelineRuns,
  pipelineSteps,
  projects,
  publications,
  reviewFindings,
  usageRecords,
} from '../db/schema'
import { RUN_LOGS_DIR } from '../env'
import { createLogger } from '../logger'
import { engine } from '../pipeline/engine'
import { loadTemplate } from '../pipeline/loader'
import { ContinuityError } from '../services/continuity/contract'
import { assertContinuityPurgeAllowed } from '../services/continuity/lifecycle'
import { clearLayeringRowsForProject, clearQualityRowsForRuns } from '../services/entity-references'
import { mergeUiOwnedSettings, validateProjectSettings } from '../services/project-settings'
import { budgetGuard } from '../services/budget'
import { CALLER_HEADER, CALLER_KEY, deletionOwnershipOk, foreignPurgeMessage, parseCallerStamp, readCallerId } from '../services/run-delete'
import { resolveNextSteps } from '../services/next-steps'
import { OneLinerError, parseOneLiner, type OneLinerClarify } from '../services/one-liner'
import { LlmNotConfiguredError } from '../services/llm'
import { projectAbsDir } from '../services/storage'
import { HttpError, h, idParam, notFound } from './helpers'
import { parseJsonColumn } from '../services/json-column'

const log = createLogger('projects')

export const projectsRoutes = new Hono()

// GET /projects —— 项目列表（?status= 过滤；含最近 run 与资产计数）
projectsRoutes.get('/projects', h(async (c) => {
  // 只开放 active|archived：轻松创作未立项的 draft 影子项目一律不出列表（其余值归 active）
  const status = c.req.query('status') === 'archived' ? 'archived' : 'active'
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.status, status), isNull(projects.deletedAt)))
    .orderBy(desc(projects.updatedAt))
  const ids = rows.map((r) => r.id)
  if (ids.length === 0) return c.json({ items: [] })

  const runs = await db
    .select({ id: pipelineRuns.id, projectId: pipelineRuns.projectId, status: pipelineRuns.status, templateKey: pipelineRuns.templateKey, createdAt: pipelineRuns.createdAt, updatedAt: pipelineRuns.updatedAt })
    .from(pipelineRuns)
    .where(inArray(pipelineRuns.projectId, ids))
    .orderBy(desc(pipelineRuns.updatedAt))
  const runsByProject = new Map<number, typeof runs[number][]>()
  for (const r of runs) {
    const list = runsByProject.get(r.projectId) ?? []
    if (list.length < 5) list.push(r)
    runsByProject.set(r.projectId, list)
  }
  const counts = await db
    .select({ projectId: assets.projectId, cnt: count() })
    .from(assets)
    .where(and(inArray(assets.projectId, ids), isNull(assets.deletedAt)))
    .groupBy(assets.projectId)
  const countByProject = new Map(counts.map((r) => [r.projectId, r.cnt]))
  return c.json({
    items: rows.map((p) => ({
      id: p.id,
      name: p.name,
      genre: p.genre,
      brief: p.brief,
      templateKey: p.templateKey,
      status: p.status,
      coverAssetId: p.coverAssetId,
      tags: parseJsonColumn(p.tags, []),
      assetCount: countByProject.get(p.id) ?? 0,
      recentRuns: (runsByProject.get(p.id) ?? []).map((r) => ({
        id: r.id,
        status: r.status,
        templateKey: r.templateKey,
        updatedAt: r.updatedAt,
      })),
      updatedAt: p.updatedAt,
    })),
  })
}))

// POST /projects —— 新建项目
projectsRoutes.post('/projects', h(async (c) => {
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const name = body['name']
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'bad_name', 'name 必填')
  const templateKey = typeof body['template_key'] === 'string' ? body['template_key'] : 'mengbao-episode'
  try {
    loadTemplate(templateKey)
  } catch (err) {
    throw new HttpError(400, 'bad_template', `模板不可用：${(err as Error).message}`)
  }
  const genre = typeof body['genre'] === 'string' ? body['genre'] : 'drama_short'
  // settings 写时闸门（已登记字段白名单校验，未登记字段放行）
  if (body['settings'] !== undefined && body['settings'] !== null) {
    const errs = validateProjectSettings(body['settings'])
    if (errs.length > 0) throw new HttpError(400, 'bad_settings', errs.join('；'))
  }
  const settings = (() => {
    // 归属戳：声明了 X-Caller-Id 的创建请求把标识写进 settings 内部键 `_caller`（JSON 列内键，非 schema 字段），
    // purge 护栏据此认定「本次调用方自建」；未声明 → 不写（项目按归属不明受护栏保护）
    const obj = mergeUiOwnedSettings(undefined, body['settings'] && typeof body['settings'] === 'object' ? (body['settings'] as Record<string, unknown>) : {})
    const cid = readCallerId(c.req.header(CALLER_HEADER))
    if (cid) obj[CALLER_KEY] = cid
    return JSON.stringify(obj)
  })()
  const tags = Array.isArray(body['tags']) ? JSON.stringify(body['tags'].filter((t: unknown) => typeof t === 'string')) : '[]'
  const t = Date.now()
  const row = await db
    .insert(projects)
    .values({
      name: name.trim(),
      genre,
      brief: typeof body['brief'] === 'string' ? body['brief'] : null,
      templateKey,
      settings,
      tags,
      createdAt: t,
      updatedAt: t,
    })
    .returning()
  const p = row[0]!
  return c.json({ project: { id: p.id, name: p.name, genre: p.genre, templateKey: p.templateKey, brief: p.brief } }, 201)
}))

// GET /projects/:id —— 详情（含 settings 解析 + 资产计数 + 最近 5 runs）
projectsRoutes.get('/projects/:id', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(projects).where(and(eq(projects.id, id), isNull(projects.deletedAt))).limit(1)
  const p = rows[0]
  if (!p) return notFound(c, `项目 ${id}`)
  const runs = await db
    .select()
    .from(pipelineRuns)
    .where(eq(pipelineRuns.projectId, id))
    .orderBy(desc(pipelineRuns.createdAt))
    .limit(5)
  // 资产计数（前端资产区懒加载时 Tab 角标/KPI 仍能显示真实总数）
  const assetCount = Number(
    (await db.select({ n: count() }).from(assets).where(and(eq(assets.projectId, id), isNull(assets.deletedAt))))[0]?.n ?? 0,
  )
  return c.json({
    // 只读预算态：批量创建等确认面据此提示是否受熔断保护（不改变 checkBudget 判定）
    budgetGuard: await budgetGuard(id),
    project: {
      ...p,
      assetCount,
      settings: parseJsonColumn(p.settings, {}),
      tags: parseJsonColumn(p.tags, []),
      recentRuns: runs.map((r) => ({
        id: r.id,
        status: r.status,
        templateKey: r.templateKey,
        currentStepKey: r.currentStepKey,
        error: r.error,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    },
  })
}))

// PATCH /projects/:id —— 局部更新（name/brief/settings/tags/status/template_key/cover_asset_id）
projectsRoutes.patch('/projects/:id', h(async (c) => {
  const id = idParam(c)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const patch: Record<string, unknown> = { updatedAt: Date.now() }
  if (body['name'] !== undefined) {
    if (typeof body['name'] !== 'string' || !body['name'].trim()) throw new HttpError(400, 'bad_name', 'name 非法')
    patch['name'] = body['name'].trim()
  }
  if (body['brief'] !== undefined) patch['brief'] = typeof body['brief'] === 'string' ? body['brief'] : null
  if (body['genre'] !== undefined) {
    if (typeof body['genre'] !== 'string' || !body['genre'].trim()) throw new HttpError(400, 'bad_genre', 'genre 需为非空字符串')
    patch['genre'] = body['genre'].trim()
  }
  if (body['status'] !== undefined) {
    if (!['active', 'archived'].includes(body['status'] as string)) throw new HttpError(400, 'bad_status', 'status 需为 active|archived')
    patch['status'] = body['status']
  }
  if (body['template_key'] !== undefined) {
    if (typeof body['template_key'] !== 'string') throw new HttpError(400, 'bad_template', 'template_key 非法')
    try { loadTemplate(body['template_key']) } catch (err) { throw new HttpError(400, 'bad_template', `模板不可用：${(err as Error).message}`) }
    patch['templateKey'] = body['template_key']
  }
  if (body['settings'] !== undefined && typeof body['settings'] === 'object') {
    // settings 写时闸门（与 POST 同口径，已登记字段白名单 + 未登记字段放行）
    const errs = validateProjectSettings(body['settings'])
    if (errs.length > 0) throw new HttpError(400, 'bad_settings', errs.join('；'))
    // 归属戳 `_caller` 是服务端盖章键，客户端只被允许原样回传（读项目 → 改其它设置 → 写回的往返）：
    // 漏传或显式清除都回落旧戳（编辑一次设置不该让删除护栏对该项目退化为「未标记」），
    // 与旧戳不同的取值一律按旧戳处理（伪造戳就能自助放行 purge）。原本无戳的项目不接受客户端凭空盖章。
    const [current] = await db.select({ settings: projects.settings }).from(projects).where(and(eq(projects.id, id), isNull(projects.deletedAt)))
    const oldCaller = parseCallerStamp(current?.settings)
    // 内部开关按登记表合并（未出现=保留旧值、显式 null=清除），避免带过期缓存的回写把界面另一处刚设好的开关静默冲掉
    const next = mergeUiOwnedSettings(parseJsonColumn(current?.settings, {}), body['settings'] as Record<string, unknown>)
    const newCaller = readCallerId(typeof next[CALLER_KEY] === 'string' ? (next[CALLER_KEY] as string) : null)
    if (newCaller !== oldCaller) {
      if (oldCaller) next[CALLER_KEY] = oldCaller
      else delete next[CALLER_KEY]
    }
    patch['settings'] = JSON.stringify(next)
  }
  if (body['tags'] !== undefined && Array.isArray(body['tags'])) patch['tags'] = JSON.stringify(body['tags'])
  if (body['cover_asset_id'] !== undefined) patch['coverAssetId'] = body['cover_asset_id'] === null ? null : Number(body['cover_asset_id'])
  const rows = await db.update(projects).set(patch).where(and(eq(projects.id, id), isNull(projects.deletedAt))).returning()
  if (!rows[0]) return notFound(c, `项目 ${id}`)
  return c.json({ project: rows[0] })
}))

// GET /projects/:id/next-steps —— 规则引擎下一步建议（零 LLM、零计费，纯提示不自动执行）
projectsRoutes.get('/projects/:id/next-steps', h(async (c) => {
  const id = idParam(c)
  const items = await resolveNextSteps(id)
  return c.json({ items })
}))

// POST /projects/:id/one-liner —— 「一句话任务」解析：自然语言 → 结构化 run 输入候选
// 零执行：不建 run、不碰媒体端点；至多一次文本模型补全（用量入账），LLM 未配置按既有口径 400。
// 200 → OneLinerResult（业务态在 outcome：ready/clarify/no_match/manual/failed）；请求不合法 400；项目不存在 404。
// 启动仍由前端拿 parsed.input 走 POST /projects/:id/runs 既有咽喉与既有闸（本端点无任何旁路）。
projectsRoutes.post('/projects/:id/one-liner', h(async (c) => {
  const id = idParam(c)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const text = body['text']
  if (typeof text !== 'string') throw new HttpError(400, 'bad_text', 'text 需为字符串')
  const clarify = body['clarify']
  if (clarify !== undefined && clarify !== null && (typeof clarify !== 'object' || Array.isArray(clarify))) {
    throw new HttpError(400, 'bad_clarify', 'clarify 需为对象（{template_key?, answers?}）')
  }
  const answers = (clarify as Record<string, unknown> | null | undefined)?.answers
  if (answers !== undefined && answers !== null && (typeof answers !== 'object' || Array.isArray(answers))) {
    throw new HttpError(400, 'bad_clarify', 'clarify.answers 需为对象')
  }
  try {
    return c.json(await parseOneLiner({ projectId: id, text, clarify: (clarify as OneLinerClarify | undefined) ?? undefined }))
  } catch (err) {
    if (err instanceof OneLinerError) throw new HttpError(err.code === 'project_not_found' ? 404 : 400, err.code, err.message)
    if (err instanceof LlmNotConfiguredError) throw new HttpError(400, 'llm_unavailable', err.message)
    throw err
  }
}))

// DELETE /projects/:id —— 默认归档（逻辑删 status=archived，可恢复）；?purge=1 彻底删除（事务清库 + 删除磁盘文件，不可恢复）
projectsRoutes.delete('/projects/:id', h(async (c) => {
  const id = idParam(c)
  const exists = await db
    .select({ id: projects.id, settings: projects.settings })
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)))
    .limit(1)
  if (!exists[0]) return notFound(c, `项目 ${id}`)

  if (c.req.query('purge') !== '1') {
    await db.update(projects).set({ status: 'archived', updatedAt: Date.now() }).where(eq(projects.id, id))
    return c.json({ ok: true, mode: 'archived' })
  }

  // purge 归属护栏（先于一切物理删除）：非自建项目未逐个确认 → 只做与默认路径相同的可恢复归档，
  // 底层 17 张表数据与磁盘文件零改动，并以 409 报出保留面供诊断
  const purgeHeader = c.req.header(CALLER_HEADER)
  const purgeStamp = parseCallerStamp(exists[0].settings)
  if (!deletionOwnershipOk(purgeHeader, purgeStamp, c.req.query('confirm_foreign') === '1')) {
    await db.update(projects).set({ status: 'archived', updatedAt: Date.now() }).where(eq(projects.id, id))
    const [nRuns] = await db.select({ n: count() }).from(pipelineRuns).where(eq(pipelineRuns.projectId, id))
    const [nAssets] = await db.select({ n: count() }).from(assets).where(eq(assets.projectId, id))
    const [nPubs] = await db.select({ n: count() }).from(publications).where(eq(publications.projectId, id))
    throw new HttpError(
      409,
      'project_not_owned',
      foreignPurgeMessage(
        id,
        purgeStamp,
        purgeHeader,
        `${nRuns?.n ?? 0} 条运行、${nAssets?.n ?? 0} 个资产、${nPubs?.n ?? 0} 条发布记录`,
      ),
    )
  }

  // 活跃 run 拦截：运行中的引擎仍会向该项目写数据，先取消再删
  const activeRuns = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, id), inArray(pipelineRuns.status, ['queued', 'running', 'waiting_input'])))
  if (activeRuns.length > 0) {
    throw new HttpError(409, 'has_active_runs', `项目还有 ${activeRuns.length} 个未完成运行，请先取消全部运行后再删除`)
  }
  // 连续性台账在途（提取 / 派发）拦截：事务外先快速拒绝，事务内再查一次才是最终仲裁。
  await purgeGate(db, id)

  const runIds = (
    await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, id))
  ).map((r) => r.id)
  // 删前调度摘除（与 purgeRunRecords 同一引擎单点方法）：上方活跃拦截只挡非终态行，
  // 「取消→删除」窗口内仍在收敛的执行链不在其列，不摘除会在项目级删除后对已删记录补写刷屏。
  engine.detachForDeletion(runIds)
  // 创作画布归属画布 id（先清边/节点再清画布）
  const canvasIds = (
    await db.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, id))
  ).map((r) => r.id)
  // 无外键约束：事务内按依赖顺序清理（steps → runs → 其余按 project_id → projects 最后）
  const purged = await db.transaction(async (tx) => {
    const cnt = async (rows: Promise<{ id: number }[]>) => (await rows).length
    const active = await tx.select({ id: pipelineRuns.id }).from(pipelineRuns).where(and(eq(pipelineRuns.projectId, id), inArray(pipelineRuns.status, ['queued', 'running', 'waiting_input'])))
    if (active.length) throw new HttpError(409, 'has_active_runs', '项目刚启动了制作，请先取消后再删除')
    // 事务内复核台账：事务外的预检可能已被并发提取/派发穿透，这里的查询才是最终仲裁。
    await purgeGate(tx, id)
    // 分层登记与一致性结果两张新表的外键无级联：删 characters/assets/runs 前先清掉引用它们的登记行，
    // 否则项目下任一实体登记过分层图、或任一 run 评过一致性，本次删除就会触发外键约束失败。整批父行同事务消失，无需回跑派生同步。
    await clearLayeringRowsForProject(tx, id)
    // 质量域四表对 run 的外键均无级联（与 run 删除入口同属无级联清理面）：删 run 行前按事务内最新归属清干净并计入返回计数，
    // 否则项目下任一 run 有质量评分/门禁/修复记录即整笔 purge 失败。
    const qRunIds = (await tx.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, id))).map((r) => r.id)
    const quality = await clearQualityRowsForRuns(tx, qRunIds)
    const sessions = tx.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.projectId, id))
    return {
      creationMessages: await cnt(tx.delete(creationMessages).where(inArray(creationMessages.sessionId, sessions)).returning({ id: creationMessages.id })),
      creationSessions: await cnt(tx.delete(creationSessions).where(eq(creationSessions.projectId, id)).returning({ id: creationSessions.id })),
      // 登记必须先于资产/版本/追溯清理：台账行引用 documentAssetId / documentVersionId，先删登记避免清理保护失效。
      continuityRecords: await cnt(tx.delete(contentContinuityRecords).where(eq(contentContinuityRecords.projectId, id)).returning({ id: contentContinuityRecords.id })),
      steps: runIds.length
        ? await cnt(tx.delete(pipelineSteps).where(inArray(pipelineSteps.runId, runIds)).returning({ id: pipelineSteps.id }))
        : 0,
      findings: await cnt(tx.delete(reviewFindings).where(eq(reviewFindings.projectId, id)).returning({ id: reviewFindings.id })),
      runs: await cnt(tx.delete(pipelineRuns).where(eq(pipelineRuns.projectId, id)).returning({ id: pipelineRuns.id })),
      qualityIssues: quality.issues,
      qualityScores: quality.scores,
      qualityGates: quality.gates,
      repairRuns: quality.repairs,
      tasks: await cnt(tx.delete(genTasks).where(eq(genTasks.projectId, id)).returning({ id: genTasks.id })),
      assets: await cnt(tx.delete(assets).where(eq(assets.projectId, id)).returning({ id: assets.id })),
      batches: await cnt(tx.delete(batches).where(eq(batches.projectId, id)).returning({ id: batches.id })),
      usage: await cnt(tx.delete(usageRecords).where(eq(usageRecords.projectId, id)).returning({ id: usageRecords.id })),
      publications: await cnt(tx.delete(publications).where(eq(publications.projectId, id)).returning({ id: publications.id })),
      memories: await cnt(tx.delete(memories).where(eq(memories.projectId, id)).returning({ id: memories.id })),
      characters: await cnt(tx.delete(characters).where(eq(characters.projectId, id)).returning({ id: characters.id })),
      canvasEdges: canvasIds.length
        ? await cnt(tx.delete(canvasEdges).where(inArray(canvasEdges.canvasId, canvasIds)).returning({ id: canvasEdges.id }))
        : 0,
      canvasNodes: canvasIds.length
        ? await cnt(tx.delete(canvasNodes).where(inArray(canvasNodes.canvasId, canvasIds)).returning({ id: canvasNodes.id }))
        : 0,
      canvases: await cnt(tx.delete(canvases).where(eq(canvases.projectId, id)).returning({ id: canvases.id })),
      // 追溯三表级联删（无外键，按依赖序：exec_inputs → exec_snapshots → content_versions）
      execInputs: await cnt(tx.delete(execInputs).where(eq(execInputs.projectId, id)).returning({ id: execInputs.id })),
      execSnapshots: await cnt(tx.delete(execSnapshots).where(eq(execSnapshots.projectId, id)).returning({ id: execSnapshots.id })),
      contentVersions: await cnt(tx.delete(contentVersions).where(eq(contentVersions.projectId, id)).returning({ id: contentVersions.id })),
      projects: await cnt(tx.delete(projects).where(eq(projects.id, id)).returning({ id: projects.id })),
    }
  })

  // 磁盘清理在事务提交后执行（素材/产物/导出目录 + run 日志）；残留为孤儿文件，失败仅告警不影响数据一致性
  try {
    rmSync(projectAbsDir(id), { recursive: true, force: true })
    for (const rid of runIds) rmSync(join(RUN_LOGS_DIR, `${rid}.log`), { force: true })
  } catch (err) {
    log.warn(`项目 ${id} 磁盘文件清理失败：${(err as Error).message}`)
  }
  log.info('项目已彻底删除', { id, purged })
  return c.json({ ok: true, mode: 'purged', purged })
}))


/**
 * 连续性 purge 守卫的错误面统一：ContinuityError（409 continuity_in_flight / 400）保真转成
 * HttpError，交给路由既有 fail() 信封；其余异常原样上抛。传入 db 或事务 tx 均可，
 * 事务内调用时抛错即回滚整个删除。
 */
async function purgeGate(ex: Parameters<typeof assertContinuityPurgeAllowed>[0], projectId: number): Promise<void> {
  try {
    await assertContinuityPurgeAllowed(ex, projectId)
  } catch (err) {
    if (err instanceof ContinuityError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
}
