/**
 * 导演台 Agent 读模型：舞台、轮次与事件回放拼成面板一次渲染所需的稳定结构。
 * 纯读、无副作用；轮次按新的在后取最近 30 条，事件按舞台级 seq 升序回放。
 */
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { stage3dAgentEvents, stage3dAgentTurns } from '../../db/schema'
import { getStage } from '../stage3d'
import { Stage3dAgentError } from './contract'

export interface Stage3dAgentEventView {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface Stage3dAgentTurnView {
  id: number
  requestKey: string
  userContent: string
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  events: Stage3dAgentEventView[]
}

/** 历史回放窗口：面板只需最近若干轮，更早轮次仍留在库里并由舞台文档体现其改动 */
const MAX_TURNS = 30

function parsePayload(raw: string | null): Record<string, unknown> {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export async function stage3dAgentDetail(stageId: number): Promise<Record<string, unknown>> {
  const stage = await getStage(stageId)
  if (!stage) throw new Stage3dAgentError('not_found', '舞台不存在或已删除', 404)
  const recent = await db
    .select()
    .from(stage3dAgentTurns)
    .where(eq(stage3dAgentTurns.stageId, stageId))
    .orderBy(desc(stage3dAgentTurns.id))
    .limit(MAX_TURNS)
  const ordered = [...recent].reverse()
  const turnIds = ordered.map((t) => t.id)
  const eventRows = turnIds.length
    ? await db
        .select()
        .from(stage3dAgentEvents)
        .where(inArray(stage3dAgentEvents.turnId, turnIds))
        .orderBy(asc(stage3dAgentEvents.seq))
    : []
  const eventsByTurn = new Map<number, Stage3dAgentEventView[]>()
  for (const row of eventRows) {
    const list = eventsByTurn.get(row.turnId) ?? []
    list.push({ seq: row.seq, type: row.type, payload: parsePayload(row.payload), createdAt: row.createdAt })
    eventsByTurn.set(row.turnId, list)
  }
  // maxSeq 取全舞台最大序号（不是仅本页轮次）：实时流从它之后续接，避免漏事件
  const [latestEvent] = await db
    .select({ seq: stage3dAgentEvents.seq })
    .from(stage3dAgentEvents)
    .where(eq(stage3dAgentEvents.stageId, stageId))
    .orderBy(desc(stage3dAgentEvents.seq))
    .limit(1)
  const active = ordered.find((t) => t.status === 'queued' || t.status === 'running')
  const turns: Stage3dAgentTurnView[] = ordered.map((turn) => ({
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
    stage: { id: stage.id, projectId: stage.projectId, name: stage.name },
    activeTurnId: active?.id ?? null,
    maxSeq: latestEvent?.seq ?? 0,
    turns,
  }
}
