/**
 * 对话工作区 REST 与事件流路由：准备会话、发起/恢复/回答/取消轮次、删除记录、详情与列表、SSE 事件流。
 * 领域错误沿用统一错误响应；未分类异常记响亮日志后回 503，不把缺陷伪装成业务拒绝。
 */
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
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
import { onStudioEvent } from '../services/events'
import { createLogger } from '../logger'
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
// 先订阅总线再回放，中间到达的实时事件先进缓冲，回放完按 seq 去重补发，避免丢事件。
workspaceRoutes.get(`${BASE}/:id/events`, async (c) => {
  const sessionId = sessionIdOf(c)
  try {
    await sessionRow(sessionId)
  } catch {
    return jsonError(c, 404, 'not_found', '创作会话不存在')
  }
  const afterRaw = Number(c.req.query('after') ?? '0')
  const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0
  type LiveItem = { seq: number; turnId: number; type: string; payload?: Record<string, unknown>; transient?: boolean; delta?: string }
  return streamSSE(c, async (stream) => {
    let lastSeq = after
    let replayDone = false
    let aborted = false
    // 先写一条注释帧把响应头刷给客户端，EventSource 立即进入 open 态（否则要等到首个事件或心跳）
    await stream.write(': connected\n\n').catch(() => {})
    let unsubscribe = (): void => {}
    let resolveDone: (() => void) | null = null
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const buffered: LiveItem[] = []
    const write = (item: LiveItem): void => {
      if (aborted) return
      void stream.writeSSE({ data: JSON.stringify(item) }).catch(() => {})
    }
    const finish = (): void => {
      if (aborted) return
      aborted = true
      unsubscribe()
      resolveDone?.()
    }
    unsubscribe = onStudioEvent((e) => {
      if (aborted || e.type !== 'creation.event' || e.sessionId !== sessionId) return
      if (e.eventType === 'turn_delta') {
        const delta = typeof e.payload.delta === 'string' ? e.payload.delta : ''
        if (delta) write({ transient: true, seq: 0, turnId: e.turnId, type: 'turn_delta', delta })
        return
      }
      const item: LiveItem = { seq: e.seq, turnId: e.turnId, type: e.eventType, payload: e.payload }
      if (!replayDone) {
        buffered.push(item)
        return
      }
      if (item.seq > lastSeq) {
        lastSeq = item.seq
        write(item)
      }
    })
    // 客户端断开有两条路：节点适配器取消响应流（触发 stream.onAbort）或请求信号中止；两条都收口
    stream.onAbort(finish)
    c.req.raw.signal.addEventListener('abort', finish, { once: true })
    if (c.req.raw.signal.aborted) finish()
    let replayCursor = after
    while (!aborted) {
      const replay = await db
        .select()
        .from(creationTurnEvents)
        .where(and(eq(creationTurnEvents.sessionId, sessionId), gt(creationTurnEvents.seq, replayCursor)))
        .orderBy(asc(creationTurnEvents.seq))
        .limit(1000)
      for (const ev of replay) {
        if (aborted) return
        lastSeq = Math.max(lastSeq, ev.seq)
        await stream.writeSSE({
          data: JSON.stringify({
            seq: ev.seq,
            turnId: ev.turnId,
            type: ev.type,
            payload: parseJson<Record<string, unknown>>(ev.payload, {}),
          }),
        })
      }
      if (replay.length < 1000) break
      replayCursor = lastSeq
    }
    if (aborted) return
    replayDone = true
    for (const item of buffered.splice(0)) {
      if (aborted) return
      if (item.seq > lastSeq) {
        lastSeq = item.seq
        write(item)
      }
    }
    const heartbeat = setInterval(() => {
      if (!aborted) void stream.write(': ping\n\n').catch(() => {})
    }, 15000)
    await donePromise
    clearInterval(heartbeat)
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
