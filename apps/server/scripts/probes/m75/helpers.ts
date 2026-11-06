/**
 * 探针共享调用助手：全部经真实应用实例发 /api/v1 请求；读侧断言走原生 SQL。
 */
import type { Checker } from '../../probe-lib'

/** 断言体包装：抛错即记一条 FAIL（带原因），成功记一条 PASS。 */
export async function test(checker: Checker, name: string, body: () => void | Promise<void>) {
  try {
    await body()
    checker.check(true, name)
  } catch (e) {
    checker.check(false, `${name}: ${(e as Error).message}`)
  }
}

export async function getApp() {
  const { app } = await import('../../../src/app')
  return app
}

export async function api(path: string, init?: RequestInit): Promise<Response> {
  const app = await getApp()
  return app.request('/api/v1' + path, init)
}

export function jsonInit(method: string, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

export interface CallResult {
  status: number
  data: any // eslint-disable-line @typescript-eslint/no-explicit-any
  code: string | null
  message: string
  body: string
}

export async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  const res = await api(path, jsonInit(method, body))
  const text = await res.text()
  let data: any = null // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    data = JSON.parse(text)
  } catch {
    /* 非 JSON 响应保留原文 */
  }
  const code = typeof data?.error?.code === 'string' ? (data.error.code as string) : null
  const message = typeof data?.error?.message === 'string' ? (data.error.message as string) : text
  return { status: res.status, data, code, message, body: text }
}

export async function count(sql: string, args: Array<number | string> = []): Promise<number> {
  const { sqlite } = await import('../../../src/db')
  const r = await sqlite.execute({ sql, args })
  return Number((r.rows[0] as { n: number } | undefined)?.n ?? 0)
}

export async function rowsOf<T = Record<string, unknown>>(sql: string, args: Array<number | string> = []): Promise<T[]> {
  const { sqlite } = await import('../../../src/db')
  const r = await sqlite.execute({ sql, args })
  return r.rows as unknown as T[]
}
