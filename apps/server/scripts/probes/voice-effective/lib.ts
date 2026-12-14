/**
 * voice-effective 分节共用件：JSON 请求助手（返回 status + 尽力解析的 body）。
 * 真实入口面断言（http/batch/chain）全部经 app.request 走完整路由，不直插 DB。
 */
export const makeJreq =
  (app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response }) =>
  async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request(path, init)
    let json: any = null
    try {
      json = await res.json()
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, body: json }
  }
