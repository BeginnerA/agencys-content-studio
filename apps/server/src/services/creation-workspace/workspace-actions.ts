/**
 * 对话工作区专用工具执行体：交付建版本（present_result）、版本查询（list_versions / get_version）
 * 与共享小工具（当前版本解析、资产编号收集）。落库统一走 creationWrite 串行化闸。
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import {
  assets,
  creationSessions,
  creationVersions,
  projects,
  type Asset,
  type CreationSession,
  type CreationTurn,
  type CreationVersion,
} from '../../db/schema'
import { creationWrite, sessionRow } from '../creation-chat/store'
import type { AgentToolResult } from '../creation-chat/agent-tools'
import { readTextAsset } from '../storage'
import { appendWorkspaceEvent } from './events'
import type { ProposalTarget } from './workspace-tools'

const PLAN_SHOTS_ASSET_NAME = 'agent-plan-shots.json'

/** 交付相关状态切片：loop 状态与专用工具执行体共用这一份字段 */
export interface ActionResultState {
  knownAssetIds: number[]
  runId: number | null
  presented: boolean
  presentedSummary?: string
  /** 用户已批准的改动（跨挂起续跑保留，交付时合并进版本 manifest 的镜头清单） */
  approvedChanges?: ProposalTarget[]
}

/** 把用户批准的改动应用到镜头清单（纯函数，不改原数组）：lines 拆行、duration 转数字，其余写回文本 */
export function applyApprovedChanges(
  shots: Array<Record<string, unknown>>,
  changes: readonly ProposalTarget[],
): Array<Record<string, unknown>> {
  if (!changes.length) return shots
  const byShot = new Map<string, ProposalTarget[]>()
  for (const change of changes) {
    const list = byShot.get(change.shot_id) ?? []
    list.push(change)
    byShot.set(change.shot_id, list)
  }
  return shots.map((shot) => {
    const list = byShot.get(String(shot.id ?? ''))
    if (!list) return shot
    const next: Record<string, unknown> = { ...shot }
    for (const change of list) {
      const to = change.to.trim()
      if (change.field === 'duration') {
        const seconds = Number(to)
        next.duration = Number.isFinite(seconds) && seconds > 0 ? seconds : to
      } else if (change.field === 'lines') {
        next.lines = to.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      } else {
        next[change.field] = to
      }
    }
    return next
  })
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}


export async function currentVersionOf(session: CreationSession): Promise<CreationVersion | null> {
  if (session.currentVersionId) {
    const [row] = await db.select().from(creationVersions).where(eq(creationVersions.id, session.currentVersionId)).limit(1)
    if (row) return row
  }
  const [latest] = await db
    .select()
    .from(creationVersions)
    .where(eq(creationVersions.sessionId, session.id))
    .orderBy(desc(creationVersions.versionNo))
    .limit(1)
  return latest ?? null
}


export function assetIdsFromResult(result: Record<string, unknown>): number[] {
  const ids: number[] = []
  const add = (value: unknown) => {
    const n = Number(value)
    if (Number.isInteger(n) && n > 0) ids.push(n)
  }
  if (Array.isArray(result.asset_ids)) result.asset_ids.forEach(add)
  if (Array.isArray(result.assets)) {
    for (const row of result.assets) {
      if (row && typeof row === 'object') add((row as { id?: unknown }).id)
    }
  }
  // 模板运行回执把产物按步骤分组（steps[*].asset_ids）：顶层没汇总到时也要能取到
  if (Array.isArray(result.steps)) {
    for (const step of result.steps) {
      if (step && typeof step === 'object' && Array.isArray((step as { asset_ids?: unknown }).asset_ids)) {
        for (const id of (step as { asset_ids: unknown[] }).asset_ids) add(id)
      }
    }
  }
  add(result.asset_id)
  return [...new Set(ids)]
}


export function versionView(version: CreationVersion): Record<string, unknown> {
  return {
    id: version.id,
    versionNo: version.versionNo,
    summary: version.summary,
    changeNote: version.changeNote,
    parentVersionId: version.parentVersionId,
    runId: version.runId,
    assetIds: parseJson<number[]>(version.assetIds, []),
    manifest: parseJson<Record<string, unknown>>(version.manifest, {}),
    createdAt: version.createdAt,
  }
}


export function fail(code: string, message: string): AgentToolResult {
  return { ok: false, error: { code, message }, step_attribution: 'not_created' }
}


export async function loadPlanShots(projectId: number): Promise<Array<Record<string, unknown>>> {
  try {
    const [row] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.projectId, projectId), eq(assets.name, PLAN_SHOTS_ASSET_NAME), isNull(assets.deletedAt)))
      .orderBy(desc(assets.id))
      .limit(1)
    if (!row) return []
    const content = await readTextAsset(row.id)
    const parsed = JSON.parse(content) as { shots?: unknown }
    if (!Array.isArray(parsed?.shots)) return []
    return parsed.shots
      .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
      .slice(0, 40)
  } catch {
    return []
  }
}


export async function presentResultAction(
  turn: CreationTurn,
  session0: CreationSession,
  state: ActionResultState,
  args: Record<string, unknown>,
): Promise<AgentToolResult> {
  const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
  if (!summary) return fail('bad_arguments', 'summary 必须是非空字符串')
  const rawIds = Array.isArray(args.asset_ids) ? args.asset_ids : []
  const ids = rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
  if (!ids.length) return fail('bad_arguments', 'asset_ids 至少需要一个本轮产出的资产编号')
  const changeNoteRaw = typeof args.change_note === 'string' ? args.change_note.trim() : ''
  const changeNote = changeNoteRaw || null
  const session = await sessionRow(session0.id)
  // 断点重放幂等：同一轮的内置 run 已产出版本（崩在落状态前会重放同一 present_result），复放原版本不重复建
  if (state.runId) {
    const [replayed] = await db
      .select()
      .from(creationVersions)
      .where(and(eq(creationVersions.sessionId, session.id), eq(creationVersions.runId, state.runId)))
      .orderBy(desc(creationVersions.versionNo))
      .limit(1)
    if (replayed) {
      state.presented = true
      state.presentedSummary = replayed.summary ?? summary
      return {
        ok: true,
        version_id: replayed.id,
        version_no: replayed.versionNo,
        message: `已交付为版本 v${replayed.versionNo}，本轮可以收尾。`,
        idempotent_replay: true,
      }
    }
  }
  const current = await currentVersionOf(session)
  const allowed = new Set<number>([
    ...state.knownAssetIds,
    ...(current ? parseJson<number[]>(current.assetIds, []) : []),
  ])
  const unknown = ids.filter((id) => !allowed.has(id))
  if (unknown.length) {
    return fail(
      'invalid_delivery',
      `资产编号 ${unknown.map((id) => `#${id}`).join('、')} 不在本轮工具回执返回过、也不在当前版本已有的编号里，不能作为交付产物；若它是本项目早先产出的产物，先调用 list_project_assets 取回编号再交付`,
    )
  }
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, session.projectId), isNull(assets.deletedAt), inArray(assets.id, ids)))
  const byId = new Map(rows.map((row) => [row.id, row]))
  const missing = ids.filter((id) => !byId.has(id))
  if (missing.length) {
    return fail('invalid_delivery', `资产编号 ${missing.map((id) => `#${id}`).join('、')} 不属于本项目或已删除`)
  }
  const ordered = ids.map((id) => byId.get(id)!) as Asset[]
  const primary = ordered.find((a) => a.kind === 'video') ?? ordered.find((a) => a.kind === 'image') ?? ordered[0]!
  const shots = applyApprovedChanges(await loadPlanShots(session.projectId), state.approvedChanges ?? [])
  const manifest = {
    primary_asset_id: primary.id,
    assets: ordered.map((a) => ({ id: a.id, kind: a.kind, name: a.name, purpose: a.purpose })),
    shots,
    run_id: state.runId,
    ...(primary.runId && primary.runId !== state.runId ? { template_run_id: primary.runId } : {}),
    summary,
    change_note: changeNote ?? undefined,
  }
  const version = await creationWrite(() =>
    db.transaction(async (tx) => {
      const [latest] = await tx
        .select({ versionNo: creationVersions.versionNo })
        .from(creationVersions)
        .where(eq(creationVersions.sessionId, session.id))
        .orderBy(desc(creationVersions.versionNo))
        .limit(1)
      const [s] = await tx.select().from(creationSessions).where(eq(creationSessions.id, session.id)).limit(1)
      const now = Date.now()
      const [inserted] = await tx
        .insert(creationVersions)
        .values({
          sessionId: session.id,
          projectId: session.projectId,
          versionNo: (latest?.versionNo ?? 0) + 1,
          runId: state.runId,
          parentVersionId: s?.currentVersionId ?? null,
          title: summary.slice(0, 80),
          summary,
          changeNote,
          manifest: JSON.stringify(manifest),
          assetIds: JSON.stringify(ids),
          createdAt: now,
        })
        .returning()
      await tx.update(creationSessions).set({ currentVersionId: inserted!.id, updatedAt: now }).where(eq(creationSessions.id, session.id))
      await tx
        .update(projects)
        .set({ status: 'active', updatedAt: now })
        .where(and(eq(projects.id, session.projectId), eq(projects.status, 'draft')))
      return inserted!
    }),
  )
  state.presented = true
  state.presentedSummary = summary
  await appendWorkspaceEvent(turn.id, session.id, 'version_created', { version: versionView(version) })
  return {
    ok: true,
    version_id: version.id,
    version_no: version.versionNo,
    message: `已交付为版本 v${version.versionNo}，本轮可以收尾。`,
  }
}

export async function listVersionsAction(sessionId: number): Promise<AgentToolResult> {
  const rows = await db
    .select()
    .from(creationVersions)
    .where(eq(creationVersions.sessionId, sessionId))
    .orderBy(asc(creationVersions.versionNo))
  return {
    ok: true,
    versions: rows.map((row) => ({
      version_no: row.versionNo,
      summary: row.summary,
      change_note: row.changeNote,
      created_at: row.createdAt,
    })),
  }
}

export async function getVersionAction(session: CreationSession, args: Record<string, unknown>): Promise<AgentToolResult> {
  const versionNo = typeof args.version_no === 'number' && Number.isInteger(args.version_no) && args.version_no > 0 ? args.version_no : null
  let version: CreationVersion | null = null
  if (versionNo !== null) {
    const [row] = await db
      .select()
      .from(creationVersions)
      .where(and(eq(creationVersions.sessionId, session.id), eq(creationVersions.versionNo, versionNo)))
      .limit(1)
    version = row ?? null
  } else {
    version = await currentVersionOf(await sessionRow(session.id))
  }
  if (!version) return fail('version_not_found', versionNo !== null ? `没有找到版本 v${versionNo}` : '当前还没有已交付的版本')
  return {
    ok: true,
    version_no: version.versionNo,
    summary: version.summary,
    change_note: version.changeNote,
    manifest: parseJson<Record<string, unknown>>(version.manifest, {}),
  }
}

