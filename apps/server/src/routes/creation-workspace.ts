/**
 * 对话工作区 REST 与事件流路由：准备会话、发起/恢复/回答/取消轮次、删除记录、详情与列表、SSE 事件流。
 * 领域错误沿用统一错误响应；未分类异常记响亮日志后回 503，不把缺陷伪装成业务拒绝。
 */
import { Hono, type Context } from 'hono'
import { and, asc, eq, gt } from 'drizzle-orm'
import { ZodError } from 'zod'
import { db } from '../db'
import { creationTurnEvents } from '../db/schema'
import { CreationError } from '../services/creation-chat/contract'
import { deleteCreationSession } from '../services/creation-chat/session-delete'
import { sessionRow } from '../services/creation-chat/store'
import { CALLER_HEADER, CONFIRM_FOREIGN_QUERY } from '../services/run-delete'
import { BudgetBlockedError } from '../services/budget'
import { jsonError } from '../services/http-error'
import { createLogger } from '../logger'
import { streamTurnEventFeed } from '../services/turn-event-feed'
import { workspaceAnswerSchema, workspacePrepareSchema, workspaceTurnSchema, WORKSPACE_RUNTIME_VERSION } from '../services/creation-workspace/contract'
import { answerTurn, cancelTurn, prepareWorkspace, startTurn } from '../services/creation-workspace/turn-engine'
import { resumeTurn } from '../services/creation-workspace/resume'
import { pageWorkspaces, workspaceDetail } from '../services/creation-workspace/read'

export const workspaceRoutes = new Hono()
const log = createLogger('route:creation-workspace')
const BASE = '/creation-workspaces'

function sessionIdOf(c: Context): number {
  const value = Number(c.req.param('id'))
  if (!Number.isInteger(value) || value <= 0) throw new CreationError('bad_id', '会话编号非法', 400)
  return value
}

function turnIdOf(c: Context): number {
  const value = Number(c.req.param('turnId'))
  if (!Number.isInteger(value) || value <= 0) throw new CreationError('bad_turn', '轮次编号非法', 400)
  return value
}

async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text()
  if (text.length > 16000) throw new CreationError('too_large', '请求过长，最多 6000 字需求', 422)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new CreationError('bad_json', '请求不是有效 JSON', 400)
  }
}

function failureTrace(error: unknown): { name: string; message: string } {
  const err = error as { name?: unknown; message?: unknown } | null
  return {
    name: typeof err?.name === 'string' ? err.name : typeof error,
    message: typeof err?.message === 'string' ? err.message.slice(0, 300) : String(error).slice(0, 300),
  }
}

function route(fn: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    try {
      return await fn(c)
    } catch (error) {
      if (error instanceof CreationError) {
        return jsonError(c, error.status, error.code, error.message, { errorExtra: error.extra })
      }
      if (error instanceof ZodError) {
        return jsonError(c, 422, 'invalid_request', '请求字段不符合契约，请检查输入内容')
      }
      if (error instanceof BudgetBlockedError) {
        return jsonError(c, 409, error.code, error.message)
      }
      log.error(`未分类异常落默认 503：${c.req.method} ${c.req.path}`, failureTrace(error))
      return jsonError(c, 503, 'workspace_failed', '创作请求未完成，请刷新核对状态；不会自动重复提交')
    }
  }
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function pageQuery(c: Context): { limit: number; offset: number } {
  const limitRaw = Number(c.req.query('limit'))
  const offsetRaw = Number(c.req.query('offset'))
  return {
    limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 50) : 12,
    offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0,
  }
}

workspaceRoutes.post('/creation-workspaces', route(async (c) => {
  const input = workspacePrepareSchema.parse(await jsonBody(c))
  const out = await prepareWorkspace(input, c.req.header(CALLER_HEADER))
  return c.json(out, 201)
}))

workspaceRoutes.get('/creation-workspaces', route(async (c) => {
  const { limit, offset } = pageQuery(c)
  return c.json(await pageWorkspaces(limit, offset))
}))

// SSE 事件流：先回放 seq > after 的持久化事件，再实时推送（含瞬态叙述增量）。
workspaceRoutes.get(`${BASE}/:id/events`, async (c) => {
  const sessionId = sessionIdOf(c)
  try {
    await sessionRow(sessionId)
  } catch {
    return jsonError(c, 404, 'not_found', '创作会话不存在')
  }
  const afterRaw = Number(c.req.query('after') ?? '0')
  const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0
  return streamTurnEventFeed(c, {
    streamId: sessionId,
    after,
    match: (e) =>
      e.type === 'creation.event' && e.sessionId === sessionId
        ? { streamId: e.sessionId, turnId: e.turnId, seq: e.seq, eventType: e.eventType, payload: e.payload }
        : null,
    replay: async (cursor, limit) => {
      const rows = await db
        .select()
        .from(creationTurnEvents)
        .where(and(eq(creationTurnEvents.sessionId, sessionId), gt(creationTurnEvents.seq, cursor)))
        .orderBy(asc(creationTurnEvents.seq))
        .limit(limit)
      return rows.map((ev) => ({
        streamId: ev.sessionId,
        turnId: ev.turnId,
        seq: ev.seq,
        eventType: ev.type,
        payload: parseJson<Record<string, unknown>>(ev.payload, {}),
      }))
    },
  })
})

workspaceRoutes.get(`${BASE}/:id`, route(async (c) => c.json(await workspaceDetail(sessionIdOf(c)))))

// 删除创作记录：未立项的连同其草稿影子项目一并清除，已立项的只删对话与版本台账。
// 旧版会话（runtime_version≠2）不在本面管理，仍走旧创作会话的删除入口。
workspaceRoutes.delete(`${BASE}/:id`, route(async (c) => {
  const sessionId = sessionIdOf(c)
  const session = await sessionRow(sessionId)
  if (session.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
    throw new CreationError('legacy_session', '该会话属于旧版创作链路，不在对话工作区管理范围内', 409)
  }
  return c.json(
    await deleteCreationSession(sessionId, {
      callerHeader: c.req.header(CALLER_HEADER),
      confirmed: c.req.query(CONFIRM_FOREIGN_QUERY) === '1',
      ownership: 'gate',
    }),
  )
}))

workspaceRoutes.post(`${BASE}/:id/turns`, route(async (c) => {
  const sessionId = sessionIdOf(c)
  const input = workspaceTurnSchema.parse(await jsonBody(c))
  const started = await startTurn({ sessionId, ...input })
  return c.json({ turnId: started.turnId, duplicate: started.duplicate }, 202)
}))

workspaceRoutes.post(`${BASE}/:id/turns/:turnId/resume`, route(async (c) => {
  const resumed = await resumeTurn({ sessionId: sessionIdOf(c), turnId: turnIdOf(c) })
  return c.json({ turnId: resumed.turnId, duplicate: resumed.duplicate }, 202)
}))

workspaceRoutes.post(`${BASE}/:id/turns/:turnId/answer`, route(async (c) => {
  const sessionId = sessionIdOf(c)
  const turnId = turnIdOf(c)
  const input = workspaceAnswerSchema.parse(await jsonBody(c))
  await answerTurn({ sessionId, turnId, ...input })
  return c.json({ ok: true }, 202)
}))

workspaceRoutes.post(`${BASE}/:id/turns/:turnId/cancel`, route(async (c) => {
  const sessionId = sessionIdOf(c)
  const turnId = turnIdOf(c)
  await cancelTurn(sessionId, turnId)
  return c.json({ ok: true })
}))
