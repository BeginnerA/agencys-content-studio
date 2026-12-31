/**
 * 画布创作 Agent 读模型：画布、轮次与事件回放拼成面板一次渲染所需的稳定结构。
 * 纯读、无副作用；轮次按新的在后取最近 30 条，事件按画布级 seq 升序回放。
 */
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { canvasAgentEvents, canvasAgentTurns } from '../../db/schema'
import { findCanvas } from '../creation/canvas'
import { CanvasAgentError, isActiveCanvasAgentTurnStatus } from './contract'

export interface CanvasAgentEventView {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface CanvasAgentTurnView {
  id: number
  requestKey: string
  userContent: string
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  events: CanvasAgentEventView[]
}

/** 历史回放窗口：面板只需最近若干轮，更早轮次仍留在库里并由快照体现其画布改动 */
const MAX_TURNS = 30

function parsePayload(raw: string | null): Record<string, unknown> {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export async function canvasAgentDetail(canvasId: number): Promise<Record<string, unknown>> {
  const canvas = await findCanvas(canvasId)
  if (!canvas) throw new CanvasAgentError('not_found', '画布不存在或已删除', 404)
  const recent = await db
    .select()
    .from(canvasAgentTurns)
    .where(eq(canvasAgentTurns.canvasId, canvasId))
    .orderBy(desc(canvasAgentTurns.id))
    .limit(MAX_TURNS)
  const ordered = [...recent].reverse()
  const turnIds = ordered.map((t) => t.id)
  const eventRows = turnIds.length
    ? await db
        .select()
        .from(canvasAgentEvents)
        .where(inArray(canvasAgentEvents.turnId, turnIds))
        .orderBy(asc(canvasAgentEvents.seq))
    : []
  const eventsByTurn = new Map<number, CanvasAgentEventView[]>()
  for (const row of eventRows) {
    const list = eventsByTurn.get(row.turnId) ?? []
    list.push({
      seq: row.seq,
      type: row.type,
      payload: parsePayload(row.payload),
      createdAt: row.createdAt,
    })
    eventsByTurn.set(row.turnId, list)
  }
  // maxSeq 取全画布最大序号（不是仅本页轮次）：实时流从它之后续接，避免漏事件
  const [latestEvent] = await db
    .select({ seq: canvasAgentEvents.seq })
    .from(canvasAgentEvents)
    .where(eq(canvasAgentEvents.canvasId, canvasId))
    .orderBy(desc(canvasAgentEvents.seq))
    .limit(1)
  const active = ordered.find((t) => isActiveCanvasAgentTurnStatus(t.status))
  const turns: CanvasAgentTurnView[] = ordered.map((turn) => ({
    id: turn.id,
    requestKey: turn.requestKey,
    userContent: turn.userContent,
    status: turn.status,
    summary: turn.summary,
    error: turn.error,
    createdAt: turn.createdAt,
    startedAt: turn.startedAt,
    completedAt: turn.completedAt,
    events: eventsByTurn.get(turn.id) ?? [],
  }))
  return {
    canvas: { id: canvas.id, projectId: canvas.projectId, name: canvas.name },
    activeTurnId: active?.id ?? null,
    maxSeq: latestEvent?.seq ?? 0,
    turns,
  }
}
