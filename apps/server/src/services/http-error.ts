/**
 * 路由错误响应的唯一出口。
 *
 * 病灶：全站响应体形状是 `{ error: { code, message } }`，但拼这个形状的语句在路由层各写了一份
 * （helpers.ts、continuity.ts、creation-chat.ts、rework.ts、qc.ts、quality-gates.ts、templates.ts、
 * app.ts 兜底），于是同一次错误在不同接口里字段顺序、可选字段、状态码写法都可能漂。
 * 这里只做一件事：按既有顺序拼 body 并用给定状态码返回。
 *
 * 约束：本模块不推断状态码、不改写文案、不增删字段。要带附加字段必须由调用点显式说明放哪一层，
 * 迁移前后响应体必须逐位相同（对照断言见探针）。
 */
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export interface JsonErrorExtras {
  /** 追加在顶层 `error` 之后的字段（例如 request_id、errors）；键序即响应体键序 */
  extra?: Record<string, unknown>
  /** 追加在 `error` 对象内 `message` 之后的字段（例如 operationId、projects） */
  errorExtra?: Record<string, unknown>
}

/** 错误响应：`{ error: { code, message, ...errorExtra } }`，外加顶层 extra，状态码原样透传 */
export function jsonError(
  c: Context,
  status: number,
  code: string,
  message: string,
  extras: JsonErrorExtras = {},
): Response {
  const error: Record<string, unknown> = { code, message, ...extras.errorExtra }
  return c.json({ error, ...extras.extra }, status as ContentfulStatusCode)
}
