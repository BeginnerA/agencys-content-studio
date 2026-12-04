/**
 * 质量闸门路由——多阶段质量核验的 REST 端点。
 *
 * 提供触发五个流水线阶段质量核验的端点
 * （outline → episode → scene → dialogue → final），查询闸门状态与
 * 关联问题，并管理阻断级问题的豁免。
 *
 * 端点：
 *   POST /runs/:id/quality-gates              — 触发全阶段核验
 *   GET  /runs/:id/quality-gates              — 查询该运行的全部闸门
 *   GET  /runs/:id/quality-gates/:stage       — 查询单个阶段的闸门 + 问题
 *   POST /quality-gates/issues/:id/exempt     — 豁免一条阻断级问题
 *   POST /quality-gates/issues/:id/unexempt   — 撤销一次豁免
 *   POST /runs/:id/consistency-eval           — 运行逐角色一致性评估（调用评分模型）
 *   GET  /runs/:id/character-consistency      — 读取已落库的一致性结果 + 汇总问题（不调 LLM）
 */
import { Hono } from 'hono'
import { and, eq, notInArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { pipelineRuns, qualityGates, qualityIssues } from '../db/schema.js'
import { runAllStages, applicableStagesOf, type GateStatus, type Stage } from '../services/stage-check.js'
import { exemptIssue, unexemptIssue } from '../services/gate-eval.js'
import { runConsistencyEval } from '../services/consistency-eval.js'
import { HttpError, h, idParam, notFound } from './helpers.js'

export const qualityGatesRoutes = new Hono()

/** 路径参数校验用的合法阶段名。 */
const VALID_STAGES: Stage[] = ['outline', 'episode', 'scene', 'dialogue', 'final']

// ─── POST /runs/:id/quality-gates —— 触发全阶段核验 ─────────────────────────

qualityGatesRoutes.post('/runs/:id/quality-gates', h(async (c) => {
  const runId = idParam(c)

  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', 'Request body is not valid JSON')
  })

  const episodeIdx = body['episodeIdx']
  if (typeof episodeIdx !== 'number' || !Number.isInteger(episodeIdx) || episodeIdx < 0) {
    throw new HttpError(400, 'bad_episode_idx', 'episodeIdx must be a non-negative integer')
  }

  // 只跑本 run 有校验对象的阶段：没有正文就不查内容，没有连续性台账就不查连续性，没有成片
  // 就不查成片核验，否则会写进一批与模板无关的假红/假绿门禁行。
  const stages = await applicableStagesOf(runId, episodeIdx)
  const gates: GateStatus[] = await runAllStages(runId, episodeIdx, stages)

  // 清掉不适用阶段的旧行：模板改版前跑过全量检查的 run 会留下这些行，其它调用方读到
  // 会把与本 run 无关的阶段当成当前结论。门禁是状态快照，重算即以本次适用阶段为准。
  await db
    .delete(qualityGates)
    .where(
      and(
        eq(qualityGates.runId, runId),
        eq(qualityGates.episodeIdx, episodeIdx),
        notInArray(qualityGates.stage, stages),
      ),
    )
  // 问题行的清理范围必须由生命周期决定，不能只按阶段名：跨重跑持久的一致性结论同样不在
  // 本次适用阶段集合里，只按阶段过滤会把它们一起删掉（只读面板变空，末段复检还会把
  // 「已评价过的低分」读成「未评价」，连人工豁免的问题对象一起消失）。
  await db
    .delete(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.lifecycle, 'measurement'),
        notInArray(qualityIssues.stage, stages),
      ),
    )

  return c.json({ gates, applicableStages: stages }, 201)
}))

// ─── GET /runs/:id/quality-gates —— 查询该运行的全部闸门 ────────────────────

qualityGatesRoutes.get('/runs/:id/quality-gates', h(async (c) => {
  const runId = idParam(c)

  const rawEpisode = c.req.query('episodeIdx')
  const episodeIdx = rawEpisode !== undefined ? parseInt(rawEpisode, 10) : 0
  if (!Number.isInteger(episodeIdx) || episodeIdx < 0) {
    throw new HttpError(400, 'bad_episode_idx', 'episodeIdx must be a non-negative integer')
  }

  const rows = await db
    .select()
    .from(qualityGates)
    .where(
      and(
        eq(qualityGates.runId, runId),
        eq(qualityGates.episodeIdx, episodeIdx),
      ),
    )

  // 阶段集合由服务端统一判定：右栏阶段条只渲染这些阶段，与「运行全部检查」实际执行的阶段一致。
  const applicableStages = await applicableStagesOf(runId, episodeIdx)

  return c.json({ gates: rows, applicableStages })
}))

// ─── GET /runs/:id/quality-gates/:stage —— 查询单个阶段的闸门 + 问题 ────────

qualityGatesRoutes.get('/runs/:id/quality-gates/:stage', h(async (c) => {
  const runId = idParam(c)
  const stage = c.req.param('stage') as Stage

  if (!VALID_STAGES.includes(stage)) {
    throw new HttpError(400, 'bad_stage', `stage must be one of: ${VALID_STAGES.join(', ')}`)
  }

  const rawEpisode = c.req.query('episodeIdx')
  const episodeIdx = rawEpisode !== undefined ? parseInt(rawEpisode, 10) : 0
  if (!Number.isInteger(episodeIdx) || episodeIdx < 0) {
    throw new HttpError(400, 'bad_episode_idx', 'episodeIdx must be a non-negative integer')
  }

  // 取闸门行
  const gateRows = await db
    .select()
    .from(qualityGates)
    .where(
      and(
        eq(qualityGates.runId, runId),
        eq(qualityGates.episodeIdx, episodeIdx),
        eq(qualityGates.stage, stage),
      ),
    )
    .limit(1)

  if (gateRows.length === 0) {
    return c.json({ error: { code: 'not_found', message: `Gate for stage '${stage}' not found` } }, 404)
  }

  // 取关联问题，并把 evidence JSON 解析出来
  const issueRows = await db
    .select()
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.stage, stage),
      ),
    )

  const issues = issueRows.map((row) => ({
    ...row,
    evidence: safeParseJson(row.evidence),
  }))

  return c.json({ gate: gateRows[0], issues })
}))

// ─── POST /quality-gates/issues/:id/exempt —— 豁免一条阻断级问题 ────────────

qualityGatesRoutes.post('/quality-gates/issues/:id/exempt', h(async (c) => {
  const rawId = c.req.param('id')
  const issueId = Number(rawId)
  if (!Number.isInteger(issueId) || issueId <= 0) {
    throw new HttpError(400, 'bad_id', `Issue id must be a positive integer, got: ${rawId}`)
  }

  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', 'Request body is not valid JSON')
  })

  const reason = body['reason']
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new HttpError(400, 'bad_reason', 'reason must be a non-empty string')
  }

  try {
    const gate = await exemptIssue(issueId, 'user', reason.trim())
    return c.json({ gate })
  } catch (err) {
    throw new HttpError(400, 'exempt_failed', (err as Error).message)
  }
}))

// ─── POST /quality-gates/issues/:id/unexempt —— 撤销一次豁免 ────────────────

qualityGatesRoutes.post('/quality-gates/issues/:id/unexempt', h(async (c) => {
  const rawId = c.req.param('id')
  const issueId = Number(rawId)
  if (!Number.isInteger(issueId) || issueId <= 0) {
    throw new HttpError(400, 'bad_id', `Issue id must be a positive integer, got: ${rawId}`)
  }

  try {
    const gate = await unexemptIssue(issueId)
    return c.json({ gate })
  } catch (err) {
    throw new HttpError(400, 'unexempt_failed', (err as Error).message)
  }
}))

// ─── POST /runs/:id/consistency-eval —— 逐角色一致性评估 ─────────────────────

qualityGatesRoutes.post('/runs/:id/consistency-eval', h(async (c) => {
  const runId = idParam(c)

  const runRows = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1)
  if (runRows.length === 0) return notFound(c, `run ${runId}`)

  const result = await runConsistencyEval(runId)
  return c.json(result)
}))

// ─── GET /runs/:id/character-consistency —— 已落库结果（不调 LLM） ───────────

qualityGatesRoutes.get('/runs/:id/character-consistency', h(async (c) => {
  const runId = idParam(c)

  const conclusionRows = await db
    .select({ targetId: qualityIssues.targetId, evidence: qualityIssues.evidence })
    .from(qualityIssues)
    .where(and(
      eq(qualityIssues.runId, runId),
      eq(qualityIssues.lifecycle, 'conclusion'),
      eq(qualityIssues.checker, 'character.consistency'),
    ))
  const rows = conclusionRows
    .map((row) => {
      const evidence = JSON.parse(row.evidence) as {
        entityId?: number
        entityName?: string
        episodeIdx?: number
        score?: number | null
        assetTotal?: number
        assetSampled?: number
        refCount?: number
        model?: string | null
        provider?: string | null
        note?: string | null
        evaluatedAt?: number
      }
      return {
        entityId: Number(row.targetId ?? evidence.entityId),
        episodeIdx: evidence.episodeIdx ?? 0,
        name: evidence.entityName ?? null,
        score: evidence.score ?? null,
        assetTotal: evidence.assetTotal ?? 0,
        assetSampled: evidence.assetSampled ?? 0,
        refCount: evidence.refCount ?? 0,
        model: evidence.model ?? null,
        provider: evidence.provider ?? null,
        note: evidence.note ?? null,
        evaluatedAt: evidence.evaluatedAt ?? 0,
      }
    })
    .sort((a, b) => a.entityId - b.entityId)

  // 一致性检查器产出的问题，按目标实体分组
  const issueRows = await db
    .select({ targetId: qualityIssues.targetId, severity: qualityIssues.severity })
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.checker, 'character.consistency'),
        eq(qualityIssues.targetType, 'entity'),
        eq(qualityIssues.lifecycle, 'measurement'),
      ),
    )
  const severitiesByEntity = new Map<string, string[]>()
  for (const i of issueRows) {
    if (i.targetId === null) continue
    const list = severitiesByEntity.get(i.targetId) ?? []
    list.push(i.severity)
    severitiesByEntity.set(i.targetId, list)
  }

  const entities = rows.map((row) => {
    const severities = severitiesByEntity.get(String(row.entityId)) ?? []
    return { ...row, issues: { count: severities.length, severities } }
  })

  return c.json({ runId, entities })
}))

// ─── 内部辅助 ────────────────────────────────────────────────────────────────

/** 安全解析 JSON 字符串，失败时原样返回入参。 */
function safeParseJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}
