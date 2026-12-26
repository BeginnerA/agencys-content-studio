/**
 * 工作区读模型：把会话、轮次（含事件回放）、版本拼成前端一次渲染所需的稳定结构。
 * 纯读、无副作用；旧链路会话（runtime_version≠2）只回身份信息，由前端分流到历史只读视图。
 */
import { and, asc, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, creationTurnEvents, creationTurns, creationVersions, projects } from '../../db/schema'
import { budgetGuard, type BudgetGuard } from '../budget'
import { CreationError } from '../creation-chat/contract'
import { WORKSPACE_RUNTIME_VERSION } from './contract'
import { WORKSPACE_TOOL_TITLES, workspaceToolTitle } from './workspace-tools'

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export interface WorkspaceEventView {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface WorkspacePendingView {
  kind: 'ask' | 'approval' | 'gate'
  callId: string
  question?: string
  options?: string[]
  allow_free_text?: boolean
  reason?: string
  targets?: Array<{ shot_id: string; field: string; from: string; to: string }>
  notes?: string[]
  /** 模板审阅闸（kind=gate）：待审阅的运行、步骤标题/提示语与可预览的产物资产编号 */
  runId?: number
  stepKey?: string
  title?: string
  message?: string
  previewAssetIds?: number[]
  note?: string
}

export interface WorkspaceTurnView {
  id: number
  requestKey: string
  userContent: string
  attachments: number[]
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  pending: WorkspacePendingView | null
  events: WorkspaceEventView[]
}

export interface WorkspaceVersionView {
  id: number
  versionNo: number
  parentVersionId: number | null
  runId: number | null
  title: string | null
  summary: string | null
  changeNote: string | null
  assetIds: number[]
  manifest: Record<string, unknown>
  createdAt: number
}

export interface WorkspaceDetailView {
  runtimeVersion: number
  session: {
    id: number
    projectId: number
    status: string
    activeTurnId: number | null
    currentVersionId: number | null
    createdAt: number
    updatedAt: number
  }
  project: { id: number; name: string; brief: string | null; status: string } | null
  turns: WorkspaceTurnView[]
  versions: WorkspaceVersionView[]
  currentVersionId: number | null
  /** 只读预算态：批准卡据此提示「未受预算熔断保护」，本层不代写任何配置 */
  budgetGuard: BudgetGuard
}

function normalizeEventPayload(
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (type !== 'tool_started' && type !== 'tool_finished') return payload
  const name = typeof payload.name === 'string' ? payload.name : ''
  if (!name || !WORKSPACE_TOOL_TITLES[name]) return payload
  const title = workspaceToolTitle(name)
  return payload.title === title ? payload : { ...payload, title }
}

export async function workspaceDetail(sessionId: number): Promise<Record<string, unknown>> {
  const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId)).limit(1)
  if (!session) throw new CreationError('not_found', '创作会话不存在', 404)
  if (session.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
    return { runtimeVersion: session.runtimeVersion, session: { id: session.id } }
  }
  const [project] = await db
    .select({ id: projects.id, name: projects.name, brief: projects.brief, status: projects.status })
    .from(projects)
    .where(eq(projects.id, session.projectId))
    .limit(1)
  const turns = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sessionId)).orderBy(asc(creationTurns.id))
  const events = await db
    .select()
    .from(creationTurnEvents)
    .where(eq(creationTurnEvents.sessionId, sessionId))
    .orderBy(asc(creationTurnEvents.seq))
  const versions = await db
    .select()
    .from(creationVersions)
    .where(eq(creationVersions.sessionId, sessionId))
    .orderBy(asc(creationVersions.versionNo))
  const eventsByTurn = new Map<number, WorkspaceEventView[]>()
  for (const ev of events) {
    const list = eventsByTurn.get(ev.turnId) ?? []
    list.push({ seq: ev.seq, type: ev.type, payload: normalizeEventPayload(ev.type, parseJson<Record<string, unknown>>(ev.payload, {})), createdAt: ev.createdAt })
    eventsByTurn.set(ev.turnId, list)
  }
  const versionViews: WorkspaceVersionView[] = versions.map((v) => ({
    id: v.id,
    versionNo: v.versionNo,
    parentVersionId: v.parentVersionId,
    runId: v.runId,
    title: v.title,
    summary: v.summary,
    changeNote: v.changeNote,
    assetIds: parseJson<number[]>(v.assetIds, []),
    manifest: parseJson<Record<string, unknown>>(v.manifest, {}),
    createdAt: v.createdAt,
  }))
  const detail: WorkspaceDetailView = {
    runtimeVersion: session.runtimeVersion,
    session: {
      id: session.id,
      projectId: session.projectId,
      status: session.status,
      activeTurnId: session.activeTurnId,
      currentVersionId: session.currentVersionId,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    },
    project: project ?? null,
    turns: turns.map((t) => ({
      id: t.id,
      requestKey: t.requestKey,
      userContent: t.userContent,
      attachments: parseJson<number[]>(t.attachments, []),
      status: t.status,
      summary: t.summary,
      error: t.error,
      createdAt: t.createdAt,
      startedAt: t.startedAt,
      completedAt: t.completedAt,
      pending: t.pendingKind
        ? ({
            kind: t.pendingKind,
            ...parseJson<Record<string, unknown>>(t.pendingPayload, {}),
          } as WorkspacePendingView)
        : null,
      events: eventsByTurn.get(t.id) ?? [],
    })),
    versions: versionViews,
    budgetGuard: await budgetGuard(session.projectId),
    currentVersionId: session.currentVersionId ?? (versionViews.length ? versionViews[versionViews.length - 1]!.id : null),
  }
  return detail as unknown as Record<string, unknown>
}

export interface WorkspaceListItem {
  id: number
  projectId: number
  title: string
  brief: string | null
  status: string
  versionCount: number
  /** 最新版本的主产物资产编号（首页卡片封面缩略图）；无版本为 null */
  coverAssetId: number | null
  createdAt: number
  updatedAt: number
}

export async function pageWorkspaces(limit: number, offset: number): Promise<{ items: WorkspaceListItem[]; total: number }> {
  const where = and(eq(creationSessions.runtimeVersion, WORKSPACE_RUNTIME_VERSION), isNull(projects.deletedAt))
  const rows = await db
    .select({
      id: creationSessions.id,
      projectId: creationSessions.projectId,
      status: creationSessions.status,
      createdAt: creationSessions.createdAt,
      updatedAt: creationSessions.updatedAt,
      title: projects.name,
      brief: projects.brief,
    })
    .from(creationSessions)
    .innerJoin(projects, eq(projects.id, creationSessions.projectId))
    .where(where)
    .orderBy(desc(creationSessions.updatedAt))
    .limit(limit)
    .offset(offset)
  const [totalRow] = await db
    .select({ n: count() })
    .from(creationSessions)
    .innerJoin(projects, eq(projects.id, creationSessions.projectId))
    .where(where)
  const ids = rows.map((row) => row.id)
  const counts = new Map<number, number>()
  const covers = new Map<number, number>()
  if (ids.length) {
    const grouped = await db
      .select({ sessionId: creationVersions.sessionId, n: count() })
      .from(creationVersions)
      .where(inArray(creationVersions.sessionId, ids))
      .groupBy(creationVersions.sessionId)
    for (const row of grouped) counts.set(row.sessionId, Number(row.n ?? 0))
    // 最新版本的主产物作为封面；按版本号倒序取每会话首条
    const versionRows = await db
      .select({ sessionId: creationVersions.sessionId, manifest: creationVersions.manifest })
      .from(creationVersions)
      .where(inArray(creationVersions.sessionId, ids))
      .orderBy(desc(creationVersions.versionNo))
    for (const row of versionRows) {
      if (covers.has(row.sessionId)) continue
      const manifest = parseJson<{ primary_asset_id?: unknown }>(row.manifest, {})
      const primary = Number(manifest.primary_asset_id ?? 0)
      covers.set(row.sessionId, Number.isInteger(primary) && primary > 0 ? primary : 0)
    }
  }
  return {
    items: rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      brief: row.brief,
      status: row.status,
      versionCount: counts.get(row.id) ?? 0,
      coverAssetId: covers.get(row.id) ? covers.get(row.id)! : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    total: Number(totalRow?.n ?? 0),
  }
}
