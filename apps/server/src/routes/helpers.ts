import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { WorkbenchError } from '../services/shot'
import { BudgetBlockedError } from '../services/budget'
import { jsonError } from '../services/http-error'

/** 路径 :id 参数解析（非法/缺 → 400 或 404） */
export function idParam(c: Context, name = 'id'): number {
  const raw = c.req.param(name)
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'bad_id', `路径参数 ${name} 非法: ${raw}`)
  return id
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export function ok<T extends Record<string, unknown>>(c: Context, data: T, status: ContentfulStatusCode = 200): Response {
  return c.json(data, status)
}

export function fail(c: Context, err: unknown): Response {
  if (err instanceof HttpError) {
    return jsonError(c, err.status, err.code, err.message)
  }
  // 预算熔断拒绝单点映射（与批量启动/连续性入口既有 409 口径同源）：稳定 budget_* 码 + 人读文案，不落 500
  if (err instanceof BudgetBlockedError) {
    return jsonError(c, 409, err.code, err.message)
  }
  // 模板/引擎领域错误（引用解析、模板非法、缺配置等）统一 400 语义
  return jsonError(c, 400, 'bad_request', (err as Error).message)
}

/** 读取文件尾部行（最多 tail 行；大文件仅读尾部 512KB，截断处丢弃残行） */
export function readTailLines(file: string, tail: number): string[] {
  const MAX_BYTES = 512 * 1024
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - MAX_BYTES)
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    let text = buf.toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      if (nl >= 0) text = text.slice(nl + 1)
    }
    return text.split(/\r?\n/).filter(Boolean).slice(-tail)
  } finally {
    closeSync(fd)
  }
}

/** 404 资源（校验行存在性用） */
export function notFound(c: Context, what: string): Response {
  return jsonError(c, 404, 'not_found', `${what} 不存在`)
}
/** 路由包装：领域错误 → fail() JSON；避免落入 onError 500 */
export function h(fn: (c: Context) => Promise<Response> | Response) {
  return async (c: Context): Promise<Response> => {
    try {
      return await fn(c)
    } catch (err) {
      return fail(c, err)
    }
  }
}

/** 工作台领域错误 → HttpError（状态码透传）；其余原样抛出走 fail() 兜底 */
export async function wb<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof WorkbenchError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
}