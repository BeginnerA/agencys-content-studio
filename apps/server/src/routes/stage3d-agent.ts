/**
 * 导演台 Agent 路由：详情（轮次与事件回放）、发起轮次、取消轮次与 SSE 事件流。
 * 领域错误按统一 JSON 响应；未分类异常记响亮日志后回 503，不把缺陷伪装成业务拒绝。
 */
import { Hono, type Context } from 'hono'
import { and, asc, eq, gt } from 'drizzle-orm'
import { ZodError } from 'zod'
import { db } from '../db'
import { stage3dAgentEvents } from '../db/schema'
import { getStage } from '../services/stage3d'
import { BudgetBlockedError } from '../services/budget'
import { createLogger } from '../logger'
import { jsonError } from '../services/http-error'
import { Stage3dAgentError, stage3dAgentTurnSchema } from '../services/stage3d-agent/contract'
import { cancelStage3dAgentTurn, startStage3dAgentTurn } from '../services/stage3d-agent/turn-engine'
import { stage3dAgentDetail } from '../services/stage3d-agent/read'
import { streamTurnEventFeed } from '../services/turn-event-feed'

export const stage3dAgentRoutes = new Hono()
const log = createLogger('route:stage3d-agent')
const BASE = '/stage3d-scenes'

function stageIdOf(c: Context): number {
  const value = Number(c.req.param('sid'))
  if (!Number.isInteger(value) || value <= 0) throw new Stage3dAgentError('bad_id', '舞台编号非法', 400)
  return value
}

function turnIdOf(c: Context): number {
  const value = Number(c.req.param('turnId'))
  if (!Number.isInteger(value) || value <= 0) throw new Stage3dAgentError('bad_turn', '轮次编号非法', 400)
  return value
}

async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text()
  if (text.length > 16000) throw new Stage3dAgentError('too_large', '请求过长，最多 6000 字需求', 422)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Stage3dAgentError('bad_json', '请求不是有效 JSON', 400)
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function route(fn: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    try {
      return await fn(c)
    } catch (error) {
      if (error instanceof Stage3dAgentError) {
        return jsonError(c, error.status, error.code, error.message)
      }
      if (error instanceof ZodError) {
        return jsonError(c, 422, 'invalid_request', '请求字段不符合契约，请检查输入内容')
      }
      if (error instanceof BudgetBlockedError) {
        return jsonError(c, 409, error.code, error.message)
      }
      log.error(`未分类异常落默认 503：${c.req.method} ${c.req.path}`, failureTrace(error))
      return jsonError(c, 503, 'stage3d_agent_failed', '导演台助手请求未完成，请刷新核对状态；不会自动重复提交')
    }
  }
}

// GET /stage3d-scenes/:sid/agent —— 对话读模型：舞台、最近轮次（含事件回放）、活动轮次与最大序号
stage3dAgentRoutes.get(`${BASE}/:sid/agent`, route(async (c) => c.json(await stage3dAgentDetail(stageIdOf(c)))))

// POST /stage3d-scenes/:sid/agent/turns —— 发起一轮 { content, requestKey }（幂等）→ 202 { turnId, duplicate }
stage3dAgentRoutes.post(
  `${BASE}/:sid/agent/turns`,
  route(async (c) => {
    const stageId = stageIdOf(c)
    const input = stage3dAgentTurnSchema.parse(await jsonBody(c))
    const started = await startStage3dAgentTurn({ stageId, ...input })
    return c.json({ turnId: started.turnId, duplicate: started.duplicate }, 202)
  }),
)

// POST /stage3d-scenes/:sid/agent/turns/:turnId/cancel —— 取消进行中的轮次
stage3dAgentRoutes.post(
  `${BASE}/:sid/agent/turns/:turnId/cancel`,
  route(async (c) => {
    await cancelStage3dAgentTurn(stageIdOf(c), turnIdOf(c))
    return c.json({ ok: true })
  }),
)

// GET /stage3d-scenes/:sid/agent/events?after=seq —— SSE 事件流：先回放持久化事件，再实时推送
stage3dAgentRoutes.get(
  `${BASE}/:sid/agent/events`,
  route(async (c) => {
    const stageId = stageIdOf(c)
    const stage = await getStage(stageId)
    if (!stage) return jsonError(c, 404, 'not_found', '舞台不存在或已删除')
    const afterRaw = Number(c.req.query('after') ?? '0')
    const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0
    return streamTurnEventFeed(c, {
      streamId: stageId,
      after,
      match: (e) =>
        e.type === 'stage3d.agent' && e.stageId === stageId
          ? { streamId: e.stageId, turnId: e.turnId, seq: e.seq, eventType: e.eventType, payload: e.payload }
          : null,
      replay: async (cursor, limit) => {
        const rows = await db
          .select()
          .from(stage3dAgentEvents)
          .where(and(eq(stage3dAgentEvents.stageId, stageId), gt(stage3dAgentEvents.seq, cursor)))
          .orderBy(asc(stage3dAgentEvents.seq))
          .limit(limit)
        return rows.map((ev) => ({
          streamId: ev.stageId,
          turnId: ev.turnId,
          seq: ev.seq,
          eventType: ev.type,
          payload: parsePayload(ev.payload),
        }))
      },
    })
  }),
)
