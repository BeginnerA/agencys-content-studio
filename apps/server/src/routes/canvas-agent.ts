/**
 * 画布创作 Agent 路由：详情（轮次与事件回放）、发起轮次、取消轮次与 SSE 事件流。
 * 领域错误按统一 JSON 响应；未分类异常记响亮日志后回 503，不把缺陷伪装成业务拒绝。
 */
import { Hono, type Context } from 'hono'
import { and, asc, eq, gt } from 'drizzle-orm'
import { ZodError } from 'zod'
import { db } from '../db'
import { canvasAgentEvents } from '../db/schema'
import { findCanvas } from '../services/creation/canvas'
import { BudgetBlockedError } from '../services/budget'
import { createLogger } from '../logger'
import { jsonError } from '../services/http-error'
import { CanvasAgentError, canvasAgentConfirmSchema, canvasAgentTurnSchema } from '../services/canvas-agent/contract'
import {
  cancelCanvasAgentTurn,
  confirmCanvasAgentTurn,
  startCanvasAgentTurn,
} from '../services/canvas-agent/turn-engine'
import { canvasAgentDetail } from '../services/canvas-agent/read'
import { streamTurnEventFeed } from '../services/turn-event-feed'

export const canvasAgentRoutes = new Hono()
const log = createLogger('route:canvas-agent')
const BASE = '/canvases'

function canvasIdOf(c: Context): number {
  const value = Number(c.req.param('id'))
  if (!Number.isInteger(value) || value <= 0) throw new CanvasAgentError('bad_id', '画布编号非法', 400)
  return value
}

function turnIdOf(c: Context): number {
  const value = Number(c.req.param('turnId'))
  if (!Number.isInteger(value) || value <= 0) throw new CanvasAgentError('bad_turn', '轮次编号非法', 400)
  return value
}

async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text()
  if (text.length > 16000) throw new CanvasAgentError('too_large', '请求过长，最多 6000 字需求', 422)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new CanvasAgentError('bad_json', '请求不是有效 JSON', 400)
  }
}

function failureTrace(error: unknown): { name: string; message: string } {
  const err = error as { name?: unknown; message?: unknown } | null
  return {
    name: typeof err?.name === 'string' ? err.name : typeof error,
    message: typeof err?.message === 'string' ? err.message.slice(0, 300) : String(error).slice(0, 300),
  }
}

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

function route(fn: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    try {
      return await fn(c)
    } catch (error) {
      if (error instanceof CanvasAgentError) {
        return jsonError(c, error.status, error.code, error.message)
      }
      if (error instanceof ZodError) {
        return jsonError(c, 422, 'invalid_request', '请求字段不符合契约，请检查输入内容')
      }
      if (error instanceof BudgetBlockedError) {
        return jsonError(c, 409, error.code, error.message)
      }
      log.error(`未分类异常落默认 503：${c.req.method} ${c.req.path}`, failureTrace(error))
      return jsonError(c, 503, 'canvas_agent_failed', '画布助手请求未完成，请刷新核对状态；不会自动重复提交')
    }
  }
}

// GET /canvases/:id/agent —— 对话读模型：画布、最近轮次（含事件回放）、活动轮次与最大序号
canvasAgentRoutes.get(`${BASE}/:id/agent`, route(async (c) => c.json(await canvasAgentDetail(canvasIdOf(c)))))

// POST /canvases/:id/agent/turns —— 发起一轮 { content, requestKey }（幂等）→ 202 { turnId, duplicate }
canvasAgentRoutes.post(`${BASE}/:id/agent/turns`, route(async (c) => {
  const canvasId = canvasIdOf(c)
  const input = canvasAgentTurnSchema.parse(await jsonBody(c))
  const started = await startCanvasAgentTurn({ canvasId, ...input })
  return c.json({ turnId: started.turnId, duplicate: started.duplicate }, 202)
}))

// POST /canvases/:id/agent/turns/:turnId/cancel —— 取消进行中的轮次
canvasAgentRoutes.post(`${BASE}/:id/agent/turns/:turnId/cancel`, route(async (c) => {
  await cancelCanvasAgentTurn(canvasIdOf(c), turnIdOf(c))
  return c.json({ ok: true })
}))

// POST /canvases/:id/agent/turns/:turnId/confirm —— 确认或拒绝等待确认的执行请求 { callId, approved }
canvasAgentRoutes.post(`${BASE}/:id/agent/turns/:turnId/confirm`, route(async (c) => {
  const input = canvasAgentConfirmSchema.parse(await jsonBody(c))
  return c.json(await confirmCanvasAgentTurn(canvasIdOf(c), turnIdOf(c), input))
}))

// GET /canvases/:id/agent/events?after=seq —— SSE 事件流：先回放持久化事件，再实时推送
canvasAgentRoutes.get(`${BASE}/:id/agent/events`, route(async (c) => {
  const canvasId = canvasIdOf(c)
  const canvas = await findCanvas(canvasId)
  if (!canvas) return jsonError(c, 404, 'not_found', '画布不存在或已删除')
  const afterRaw = Number(c.req.query('after') ?? '0')
  const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0
  return streamTurnEventFeed(c, {
    streamId: canvasId,
    after,
    match: (e) =>
      e.type === 'canvas.agent' && e.canvasId === canvasId
        ? { streamId: e.canvasId, turnId: e.turnId, seq: e.seq, eventType: e.eventType, payload: e.payload }
        : null,
    replay: async (cursor, limit) => {
      const rows = await db
        .select()
        .from(canvasAgentEvents)
        .where(and(eq(canvasAgentEvents.canvasId, canvasId), gt(canvasAgentEvents.seq, cursor)))
        .orderBy(asc(canvasAgentEvents.seq))
        .limit(limit)
      return rows.map((ev) => ({
        streamId: ev.canvasId,
        turnId: ev.turnId,
        seq: ev.seq,
        eventType: ev.type,
        payload: parsePayload(ev.payload),
      }))
    },
  })
}))
