/**
 * 路由错误出口探针——内联错误响应改走单一出口后，状态码与响应体必须逐位不变
 *   cd apps/server && npx tsx scripts/probe-http-error.ts [--section=shapes|http|copy]
 *
 * shapes 节：把每个改写点「旧的 c.json 字面量」原样抄进本文件，与新出口的调用挂在同一个
 *   临时 Hono 实例上，对同一请求分别取响应，逐字节比对状态码 + Content-Type + 响应体文本。
 *   这一节本身就是「改动前响应快照」的形式化版本：只要新出口少写/多写一个键或调换键序就会红。
 * http 节：真实端点经生产 app 取响应，钉住状态码、error 对象键序、code 与文案。
 *   设 ACS_ERRDUMP=<文件路径> 可把本节全部快照转储为 JSON，供改动前后逐字节 diff。
 * copy 节：静态扫路由层写死的报错文案，要求每一条都含汉字——界面把 error.message 原样摊给
 *   使用者，英文文案等于把机读键混进给人看的话里。口径边界：只判路由层写死的字面量，
 *   服务层抛出后被透传的文本由 m73 探针族按真实响应体逐条判。
 *
 * 隔离策略：isolatedEnv('http-error') 一次性临时库；http 节的破坏性用例（表删除）排在最后，
 * 只影响该节自身。退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('http-error')

const SECTIONS = ['shapes', 'http', 'copy'] as const

type Extras = { extra?: Record<string, unknown>; errorExtra?: Record<string, unknown> }

interface ShapeCase {
  /** 改写点定位（文件:行号），仅用于输出对齐 */
  id: string
  status: number
  code: string
  message: string
  extras?: Extras
  /** 改动前源码里的字面量写法（逐字抄录） */
  legacy: (c: Context) => Response
}

const CASES: ShapeCase[] = [
  {
    id: 'helpers:29',
    status: 400,
    code: 'bad_id',
    message: '路径参数 id 非法: 0',
    legacy: (c) => {
      const err = { status: 400, code: 'bad_id', message: '路径参数 id 非法: 0' }
      return c.json({ error: { code: err.code, message: err.message } }, err.status as ContentfulStatusCode)
    },
  },
  {
    id: 'helpers:33',
    status: 400,
    code: 'bad_request',
    message: 'no such table: usage_records',
    legacy: (c) => c.json({ error: { code: 'bad_request', message: 'no such table: usage_records' } }, 400),
  },
  {
    id: 'helpers:38',
    status: 404,
    code: 'not_found',
    message: 'run 不存在',
    legacy: (c) => c.json({ error: { code: 'not_found', message: `${'run'} 不存在` } }, 404),
  },
  {
    id: 'continuity:92',
    status: 409,
    code: 'version_conflict',
    message: '台账版本已变化',
    legacy: (c) => {
      const err = { status: 409, code: 'version_conflict', message: '台账版本已变化' }
      return c.json({ error: { code: err.code, message: err.message } }, err.status as ContentfulStatusCode)
    },
  },
  {
    id: 'continuity:95a',
    status: 404,
    code: 'entry_not_found',
    message: '条目不存在',
    extras: { errorExtra: undefined },
    legacy: (c) => {
      const e = { status: 404, code: 'entry_not_found', message: '条目不存在' } as {
        status: number
        code: string
        message: string
        operationId?: string
      }
      return c.json(
        {
          error: { code: e.code, message: e.message, ...(e.operationId === undefined ? {} : { operationId: e.operationId }) },
        },
        e.status as ContentfulStatusCode,
      )
    },
  },
  {
    id: 'continuity:95b',
    status: 409,
    code: 'operation_in_progress',
    message: '同一操作正在处理',
    extras: { errorExtra: { operationId: 'op-7' } },
    legacy: (c) => {
      const e = { status: 409, code: 'operation_in_progress', message: '同一操作正在处理', operationId: 'op-7' }
      return c.json(
        {
          error: { code: e.code, message: e.message, ...(e.operationId === undefined ? {} : { operationId: e.operationId }) },
        },
        e.status as ContentfulStatusCode,
      )
    },
  },
  {
    id: 'continuity:100',
    status: 409,
    code: 'budget_blocked',
    message: '项目预算已达上限',
    legacy: (c) => {
      const e = { code: 'budget_blocked', message: '项目预算已达上限' }
      return c.json({ error: { code: e.code, message: e.message } }, 409)
    },
  },
  {
    id: 'continuity:103',
    status: 400,
    code: 'bad_request',
    message: '请求处理失败',
    legacy: (c) => c.json({ error: { code: 'bad_request', message: '请求处理失败' } }, 400),
  },
  {
    id: 'creation-chat:35',
    status: 400,
    code: 'bad_json',
    message: '请求不是有效 JSON',
    legacy: (c) => {
      const error = { status: 400, code: 'bad_json', message: '请求不是有效 JSON' }
      return c.json({ error: { code: error.code, message: error.message } }, error.status as ContentfulStatusCode)
    },
  },
  {
    id: 'creation-chat:38a',
    status: 500,
    code: 'continuity_failed',
    message: '台账写入未确认',
    legacy: (c) => {
      const error = { status: 500, code: 'continuity_failed', message: '台账写入未确认' } as {
        status: number
        code: string
        message: string
        operationId?: string
      }
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.operationId !== undefined ? { operationId: error.operationId } : {}),
          },
        },
        error.status as ContentfulStatusCode,
      )
    },
  },
  {
    id: 'creation-chat:38b',
    status: 413,
    code: 'context_too_large',
    message: '台账上下文超限',
    extras: { errorExtra: { operationId: 'op-12' } },
    legacy: (c) => {
      const error = { status: 413, code: 'context_too_large', message: '台账上下文超限', operationId: 'op-12' }
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.operationId !== undefined ? { operationId: error.operationId } : {}),
          },
        },
        error.status as ContentfulStatusCode,
      )
    },
  },
  {
    id: 'creation-chat:41',
    status: 422,
    code: 'invalid_request',
    message: '请求字段不符合契约，请刷新并检查输入长度',
    legacy: (c) =>
      c.json({ error: { code: 'invalid_request', message: '请求字段不符合契约，请刷新并检查输入长度' } }, 422),
  },
  {
    id: 'creation-chat:42',
    status: 503,
    code: 'creation_failed',
    message: '创作请求未完成，请刷新核对状态；不会自动重复提交',
    legacy: (c) =>
      c.json(
        { error: { code: 'creation_failed', message: '创作请求未完成，请刷新核对状态；不会自动重复提交' } },
        503,
      ),
  },
  {
    id: 'qc:27',
    status: 404,
    code: 'no_final_video',
    message: '该运行尚无成片可核验',
    legacy: (c) => {
      const res = { code: 'no_final_video', message: '该运行尚无成片可核验' }
      return c.json({ error: { code: res.code, message: res.message } }, 404)
    },
  },
  {
    id: 'quality-gates:129',
    status: 404,
    code: 'not_found',
    message: `阶段「compose」尚未出结论：该阶段还没跑过门禁检查`,
    legacy: (c) =>
      c.json({ error: { code: 'not_found', message: `阶段「${'compose'}」尚未出结论：该阶段还没跑过门禁检查` } }, 404),
  },
  {
    id: 'rework:66',
    status: 409,
    code: 'idempotency_conflict',
    message: '同幂等键的请求已存在且载荷不同',
    extras: { extra: { request_id: 'rw-1' } },
    legacy: (c) => {
      const res = { code: 'idempotency_conflict', message: '同幂等键的请求已存在且载荷不同', requestId: 'rw-1' }
      return c.json({ error: { code: res.code, message: res.message }, request_id: res.requestId }, 409)
    },
  },
  {
    id: 'rework:71a',
    status: 400,
    code: 'schema_invalid',
    message: '字幕载荷校验未通过',
    extras: { extra: { request_id: 'rw-2', errors: [{ path: 'changes[0].text', message: '超长' }] } },
    legacy: (c) => {
      const res = {
        code: 'schema_invalid',
        message: '字幕载荷校验未通过',
        requestId: 'rw-2',
        errors: [{ path: 'changes[0].text', message: '超长' }],
      } as { code: string; message: string; requestId?: string; errors?: unknown }
      const status = res.requestId ? 400 : 409
      return c.json(
        { error: { code: res.code, message: res.message }, request_id: res.requestId, ...(res.errors ? { errors: res.errors } : {}) },
        status as 400 | 409,
      )
    },
  },
  {
    id: 'rework:71b',
    status: 409,
    code: 'no_compose_step',
    message: '运行内未找到合成步骤「compose」',
    extras: { extra: { request_id: null } },
    legacy: (c) => {
      const res = { code: 'no_compose_step', message: '运行内未找到合成步骤「compose」', requestId: null } as {
        code: string
        message: string
        requestId?: string | null
        errors?: unknown
      }
      const status = res.requestId ? 400 : 409
      return c.json(
        { error: { code: res.code, message: res.message }, request_id: res.requestId, ...(res.errors ? { errors: res.errors } : {}) },
        status as 400 | 409,
      )
    },
  },
  {
    id: 'rework:101',
    status: 409,
    code: 'idempotency_conflict',
    message: '同幂等键的请求已存在且载荷不同',
    extras: { extra: { request_id: 'rw-3' } },
    legacy: (c) => {
      const res = { code: 'idempotency_conflict', message: '同幂等键的请求已存在且载荷不同', requestId: 'rw-3' }
      return c.json({ error: { code: res.code, message: res.message }, request_id: res.requestId }, 409)
    },
  },
  {
    id: 'rework:105',
    status: 409,
    code: 'capability_stale',
    message: '返修能力判定已过期',
    extras: { extra: { request_id: null, errors: ['compose 步骤缺少产物'] } },
    legacy: (c) => {
      const res = {
        code: 'capability_stale',
        message: '返修能力判定已过期',
        requestId: null,
        errors: ['compose 步骤缺少产物'],
      } as { code: string; message: string; requestId?: string | null; errors?: unknown }
      const status = res.requestId ? 400 : 409
      return c.json(
        { error: { code: res.code, message: res.message }, request_id: res.requestId, ...(res.errors ? { errors: res.errors } : {}) },
        status as 400 | 409,
      )
    },
  },
  {
    id: 'rework:129',
    status: 409,
    code: 'idempotency_conflict',
    message: '该解析请求已领用，不会重复计费',
    extras: { extra: { request_id: 'ps-1' } },
    legacy: (c) => {
      const res = { message: '该解析请求已领用，不会重复计费', parseRequestId: 'ps-1' }
      return c.json({ error: { code: 'idempotency_conflict', message: res.message }, request_id: res.parseRequestId }, 409)
    },
  },
  {
    id: 'rework:179',
    status: 404,
    code: 'not_found',
    message: '返修请求不存在',
    legacy: (c) => {
      const res = { code: 'not_found', message: '返修请求不存在' }
      const reworkStatus = (code: string): number => (code === 'not_found' ? 404 : 409)
      return c.json({ error: { code: res.code, message: res.message } }, reworkStatus(res.code) as 404)
    },
  },
  {
    id: 'rework:207',
    status: 503,
    code: 'ledger_unavailable',
    message: '返修台账暂不可用',
    legacy: (c) => {
      const res = { code: 'ledger_unavailable', message: '返修台账暂不可用' }
      const reworkStatus = (code: string): number => (code === 'not_found' ? 404 : 503)
      return c.json({ error: { code: res.code, message: res.message } }, reworkStatus(res.code) as 404)
    },
  },
  {
    id: 'templates:153',
    status: 409,
    code: 'template_in_use',
    message: '模板「甲」被 2 个项目引用，无法删除：A、B',
    extras: { errorExtra: { projects: ['A', 'B'] } },
    legacy: (c) => {
      const refs = ['A', 'B']
      return c.json(
        {
          error: {
            code: 'template_in_use',
            message: `模板「甲」被 ${refs.length} 个项目引用，无法删除：${refs.map((r) => r).join('、')}`,
            projects: refs.map((r) => r),
          },
        },
        409,
      )
    },
  },
  {
    id: 'app:109',
    status: 404,
    code: 'not_found',
    message: '/api/v1/zzz 不存在',
    legacy: (c) => c.json({ error: { code: 'not_found', message: `${'/api/v1/zzz'} 不存在` } }, 404),
  },
  {
    id: 'app:124',
    status: 404,
    code: 'not_found',
    message: '/api/v1/nope 不存在',
    legacy: (c) => c.json({ error: { code: 'not_found', message: `${'/api/v1/nope'} 不存在` } }, 404),
  },
  {
    id: 'app:129',
    status: 500,
    code: 'internal',
    message: 'boom',
    legacy: (c) => c.json({ error: { code: 'internal', message: 'boom' } }, 500),
  },
]

/** 旧写法与新出口必须产出同一份响应（状态码 + Content-Type + 体逐字节） */
async function runShapesSection(checker: Checker): Promise<void> {
  const { jsonError } = await import('../src/services/http-error')
  const check = checker.check
  const scratch = new Hono()
  for (const cs of CASES) {
    scratch.get(`/o/${cs.id}`, cs.legacy)
    scratch.get(`/n/${cs.id}`, (c) => jsonError(c, cs.status, cs.code, cs.message, cs.extras))
  }
  check(CASES.length >= 24, `改写点对照表覆盖全部内联出口（表内 ${CASES.length} 条）`)
  const mismatched: string[] = []
  for (const cs of CASES) {
    const a = await scratch.request(`/o/${cs.id}`)
    const b = await scratch.request(`/n/${cs.id}`)
    const at = await a.text()
    const bt = await b.text()
    const same =
      a.status === b.status &&
      at === bt &&
      a.headers.get('content-type') === b.headers.get('content-type')
    if (!same) {
      mismatched.push(`${cs.id}: 旧 ${a.status} ${at} | 新 ${b.status} ${bt}`)
    }
  }
  check(mismatched.length === 0, `新旧出口逐字节一致（不一致 ${mismatched.length} 条：${mismatched.slice(0, 3).join(' ;; ')}）`)

  // 键序与「未定义键被丢弃」这两条最容易被顺手改写，单独钉一次
  const keysApp = new Hono()
  keysApp.get('/k', (c) => jsonError(c, 409, 'idempotency_conflict', 'm', { extra: { request_id: undefined, keep: 1 } }))
  keysApp.get('/e', (c) => jsonError(c, 400, 'bad_id', 'm', { errorExtra: { operationId: 'op-1' } }))
  const kt = await (await keysApp.request('/k')).text()
  const eo = await (await keysApp.request('/e')).text()
  check(
    kt === '{"error":{"code":"idempotency_conflict","message":"m"},"keep":1}',
    `error 在前且未定义键不落地（实得 ${kt}）`,
  )
  check(
    eo === '{"error":{"code":"bad_id","message":"m","operationId":"op-1"}}',
    `error 内键序 code→message→附加键（实得 ${eo}）`,
  )
}

/**
 * copy 节 —— 路由层写死的报错文案必须含汉字（机读键留在 code 字段）
 *
 * 要拦的改坏：界面把响应里的 error.message 原样显示给使用者，路由层随手写一句英文，
 * 使用者就看到一句没人负责翻译的话。这类文案一次改坏可以只红一个端点，所以判据落在
 * 「所有写死的文案位」上，而不是逐端点补行为断言。
 */
const CJK_RANGES: Array<[number, number]> = [
  [0x3000, 0x303f], // 中日韩标点（「」（）等）
  [0x3400, 0x9fff], // 通用汉字区（含扩展 A）
  [0xff00, 0xffef], // 全角形
]

function hasCjk(text: string): boolean {
  return [...text].some((ch) => {
    const cp = ch.codePointAt(0) ?? 0
    return CJK_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)
  })
}

/**
 * 从开括号之后按顶层逗号切分实参：嵌套括号与字符串内部的分隔符都不算分隔点。
 * 解析不到闭合括号时返回 null，让调用方把这一处记成「扫描面没吃下」而不是静默跳过。
 */
function topLevelArgs(src: string, openAt: number): string[] | null {
  const args: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (let i = openAt; i < src.length; i++) {
    const ch = src[i]!
    if (quote) {
      cur += ch
      if (ch === '\\') {
        cur += src[++i] ?? ''
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1
      cur += ch
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) {
        if (cur.trim()) args.push(cur.trim())
        return args
      }
      depth -= 1
      cur += ch
      continue
    }
    if (ch === ',' && depth === 0) {
      args.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  return null
}

/** 取实参里的字面量文本；变量透传（不是字面量）返回 null，不参与文案判定 */
function literalText(arg: string | undefined): string | null {
  if (!arg) return null
  const t = arg.trim()
  const q = t[0]
  if (q !== '"' && q !== "'" && q !== '`') return null
  if (t.length < 2 || t[t.length - 1] !== q) return null
  return t.slice(1, -1)
}

function lineOf(src: string, at: number): number {
  return src.slice(0, at).split('\n').length
}

async function runCopySection(checker: Checker): Promise<void> {
  const check = checker.check
  const srcRoot = join(REPO_ROOT, 'apps', 'server', 'src')
  const routeDir = join(srcRoot, 'routes')
  const files = readdirSync(routeDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ rel: `src/routes/${f}`, src: readFileSync(join(routeDir, f), 'utf8') }))
  files.push({ rel: 'src/app.ts', src: readFileSync(join(srcRoot, 'app.ts'), 'utf8') })

  const offenders: string[] = []
  const unparsable: string[] = []
  let literals = 0

  for (const { rel, src } of files) {
    for (const m of src.matchAll(/\bnew\s+HttpError\s*\(|\bjsonError\s*\(/g)) {
      const at = m.index ?? 0
      const args = topLevelArgs(src, at + m[0].length)
      if (!args) {
        unparsable.push(`${rel}:${lineOf(src, at)}`)
        continue
      }
      // 两个出口的文案位不同：HttpError(status, code, message) / jsonError(c, status, code, message, extras)
      const msg = literalText(args[m[0].startsWith('jsonError') ? 3 : 2])
      if (msg === null) continue
      literals += 1
      if (!hasCjk(msg) && /[A-Za-z]{3,}/.test(msg)) {
        offenders.push(`${rel}:${lineOf(src, at)} ${JSON.stringify(msg.slice(0, 48))}`)
      }
    }
  }

  check(
    unparsable.length === 0,
    `每一处报错调用都能按括号配对解析（未解析 ${unparsable.length} 处：${unparsable.slice(0, 3).join(' , ') || '无'}）`,
  )
  check(
    literals >= 300,
    `扫描面吃到足够多的文案位（文件 ${files.length} 份 / 写死文案 ${literals} 处；跌破 300 说明调用形态或目录被改动，判定会静默落空）`,
  )
  check(
    offenders.length === 0,
    `路由层写死的报错文案要含汉字，英文机读键留在 code 字段（违规 ${offenders.length} 处：${offenders.slice(0, 5).join(' | ') || '无'}）`,
  )
}

interface HttpShot {
  label: string
  method: string
  path: string
  body?: unknown
  status: number
  errorKeys: string[]
  code: string
  message: string
  topKeys: string[]
}

/** 生产 app 上的真实错误响应快照（改动前后各跑一次，转储必须一致） */
async function runHttpStatusSection(checker: Checker): Promise<void> {
  const check = checker.check
  const { app } = await import('../src/app')
  const { initDb, db } = await import('../src/db')
  await initDb()
  // app.onError 是本仓唯一的 500 出口；此处只在本探针进程内挂一条必然抛错的路由，
  // 必须在首次请求前注册（Hono 的匹配器一旦构建就不再接受新路由），且避开 /api/v1 前缀挂载。
  // 静态托管存在时会注册 app.get('*') 兜底，GET 永远命中它；用 POST 才能把异常交给 onError。
  const boomPath = '/probe-boom'
  app.post(boomPath, () => {
    throw new Error('probe boom')
  })

  const shots: HttpShot[] = []
  const record = async (label: string, method: string, path: string, res: Response, body?: unknown): Promise<HttpShot> => {
    const text = await res.text()
    let data: Record<string, any> = {} // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    } catch {
      /* 非 JSON 响应按空对象记录，键序断言会随之变红 */
    }
    const err = (data.error ?? {}) as Record<string, unknown>
    const shot: HttpShot = {
      label,
      method,
      path,
      body,
      status: res.status,
      errorKeys: Array.isArray(data.error) ? [] : Object.keys(err),
      code: typeof err.code === 'string' ? err.code : '',
      message: typeof err.message === 'string' ? err.message : '',
      topKeys: Object.keys(data),
    }
    shots.push(shot)
    return shot
  }
  const grab = async (label: string, method: string, path: string, body?: unknown): Promise<HttpShot> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = typeof body === 'string' ? body : JSON.stringify(body)
    }
    return record(label, method, path, await app.request('/api/v1' + path, init), body)
  }
  const grabRaw = async (label: string, method: string, path: string): Promise<HttpShot> =>
    record(label, method, path, await app.request(path, { method }))

  // 400 档
  const badId = await grab('400-idParam', 'GET', '/projects/0')
  check(badId.status === 400 && badId.code === 'bad_id', `路径参数非法给出 400 bad_id（实得 ${badId.status}/${badId.code}）`)
  check(badId.errorKeys.join(',') === 'code,message', `400 响应 error 键序不变（实得 ${badId.errorKeys.join(',')}）`)
  const badJson = await grab('400-bad-json', 'POST', '/creation-sessions', '{')
  check(badJson.status === 400, `对话会话非 JSON 体给出 400（实得 ${badJson.status}/${badJson.code}）`)
  check(
    badJson.message.length > 0 && badJson.errorKeys.join(',') === 'code,message',
    `非 JSON 体文案与键序不变（实得 ${JSON.stringify(badJson.message)}）`,
  )
  const badStage = await grab('400-bad-stage', 'GET', '/runs/1/quality-gates/not_a_stage')
  check(badStage.status === 400 && badStage.code === 'bad_stage', `非法阶段名给出 400 bad_stage（实得 ${badStage.status}/${badStage.code}）`)

  // 404 档
  const noRun = await grab('404-not-found-helper', 'GET', '/runs/999999')
  check(noRun.status === 404 && noRun.code === 'not_found', `运行不存在给出 404（实得 ${noRun.status}/${noRun.code}）`)
  const gate = await grab('404-gate-row', 'GET', '/runs/1/quality-gates/dialogue')
  check(
    gate.status === 404 && gate.code === 'not_found' && gate.message.startsWith('阶段「dialogue」'),
    `闸门行缺失的 404 文案原样（实得 ${gate.status}/${gate.code}/${JSON.stringify(gate.message)}）`,
  )
  const qc = await grab('404-qc-blocked', 'GET', '/runs/999999/qc')
  check(qc.status === 404 && qc.errorKeys.join(',') === 'code,message', `质检阻断仍是 404 且只有两键（实得 ${qc.status}/${qc.errorKeys.join(',')}）`)
  const apply = await grab('404-rework-apply', 'POST', '/runs/999999/rework/rw-missing/apply', { preview_hash: 'h' })
  check(
    apply.status === 404 && apply.topKeys.join(',') === 'error',
    `返修确认拒绝的 404 体只有 error（实得 ${apply.status}/${apply.topKeys.join(',')}）`,
  )
  const unmatched = await grab('404-unmatched', 'GET', '/definitely-not-a-route')
  check(
    unmatched.status === 404 && unmatched.message === '/api/v1/definitely-not-a-route 不存在',
    `未注册路径的兜底 404 文案含完整路径（实得 ${JSON.stringify(unmatched.message)}）`,
  )

  // 409 档（内置模板保护走 helpers 的 HttpError 出口）
  const tpl = await grab('409-builtin-template', 'PUT', '/templates/probe-none', { yaml: 'x' })
  check(
    tpl.status === 404 || tpl.status === 409,
    `模板写入按存在性/内置保护给 404 或 409（实得 ${tpl.status}/${tpl.code}）`,
  )
  // 阻断分支需要一个真实存在的运行才能走到（否则先落「运行不存在」的 404）；夹具行只作前置状态。
  const { projects, pipelineRuns } = await import('../src/db/schema')
  const t0 = Date.now()
  const seedPid = (
    await db
      .insert(projects)
      .values({
        name: '错误出口探针项目',
        genre: 'other',
        templateKey: 'probe-http-error',
        settings: '{}',
        tags: '[]',
        createdAt: t0,
        updatedAt: t0,
      })
      .returning()
  )[0]!.id
  const seedRun = (
    await db
      .insert(pipelineRuns)
      .values({
        projectId: seedPid,
        templateKey: 'probe-http-error',
        chainKind: 'route',
        status: 'completed',
        input: '{}',
        createdAt: t0,
        updatedAt: t0,
        completedAt: t0,
      })
      .returning()
  )[0]!.id
  const preview = await grab('409-rework-preview', 'POST', `/runs/${seedRun}/rework/preview`, {
    request_key: 'probe-http-error-k1',
  })
  check(
    preview.status === 409 && preview.code === 'no_compose_step',
    `返修预览能力阻断给 409 no_compose_step（实得 ${preview.status}/${preview.code}）`,
  )
  check(
    preview.errorKeys.join(',') === 'code,message' && preview.topKeys.join(',') === 'error,request_id',
    `阻断体键序与空 request_id 照旧落地（实得 ${preview.topKeys.join('|')}/${preview.errorKeys.join('|')}）`,
  )
  const dupKey = await grab('409-rework-preview-again', 'POST', `/runs/${seedRun}/rework/preview`, {
    request_key: 'probe-http-error-k1',
  })
  check(
    dupKey.status === preview.status && dupKey.code === preview.code && dupKey.message === preview.message,
    `同幂等键重复请求结果逐字稳定（实得 ${dupKey.status}/${dupKey.code}）`,
  )

  // 500 档：走真实中间件链命中 app.onError
  const boom = await grabRaw('500-on-error', 'POST', boomPath)
  check(boom.status === 500 && boom.code === 'internal', `未捕获异常给 500 internal（实得 ${boom.status}/${boom.code}）`)
  check(boom.message === 'probe boom', `500 响应透传原始异常文案（实得 ${JSON.stringify(boom.message)}）`)

  // 最后一击：删掉成本表 → 未识别异常经 helpers 的 fail() 落 400 bad_request（不泄露 500）
  const { sql } = await import('drizzle-orm')
  await db.run(sql`DROP TABLE usage_records`)
  const broken = await grab('400-unknown-error', 'GET', '/stats/overview')
  check(
    broken.status === 400 && broken.code === 'bad_request' && broken.message.length > 0,
    `未识别异常仍归 400 bad_request 且带原始文案（实得 ${broken.status}/${broken.code}）`,
  )

  check(shots.length >= 13, `真实端点快照条数达标（${shots.length} 条）`)
  const dump = process.env.ACS_ERRDUMP
  if (dump) {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(dump, JSON.stringify(shots, null, 2), 'utf8')
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-http-error')
  const checker: Checker = makeChecker(log)
  const runners: Record<string, () => Promise<void>> = {
    shapes: () => runShapesSection(checker),
    http: () => runHttpStatusSection(checker),
    copy: () => runCopySection(checker),
  }
  await runSections({ log, title: 'Http-Error', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
