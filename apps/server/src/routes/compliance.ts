import { Hono } from 'hono'
import { rulesView } from '../services/compliance'
import { suggestRules } from '../services/compliance-suggest'
import { ComplianceRulesError, addRules, deleteRule, listRules, resetToBuiltin, updateRule } from '../services/compliance-rules'
import { HttpError, h } from './helpers'

// 合规词库接口面：只读聚合（rulesView）+ 明细列表 + 增删改 + 补充建议与采纳。
// 词库真源是 workspace/compliance/words.txt；文件缺失时读侧回落内置基准地板（不 500、不返空）。
// 改/删按磁盘行号定位，请求必须带该行当前的 (类别, 词) 作为 expect——行号会因手改文件而漂移，
// 与磁盘不符一律 409 拒绝而不是按位置硬写。
export const complianceRoutes = new Hono()

/** 词库编辑层错误 → 带状态码的 HttpError；其余异常交给 h() 兜底 */
async function rw<T>(fn: () => T): Promise<T> {
  try {
    return fn()
  } catch (err) {
    if (err instanceof ComplianceRulesError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
}

async function jsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const raw = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'bad_body', '请求体需为 JSON 对象')
  return raw as Record<string, unknown>
}

/** 路径行号 → 0-based 磁盘行号 */
function lineNoParam(c: { req: { param: (name: string) => string | undefined } }): number {
  const raw = c.req.param('lineNo')
  const n = Number(raw)
  if (raw === undefined || raw === '' || !Number.isInteger(n) || n < 0) throw new HttpError(400, 'bad_line', `行号参数非法: ${raw}`)
  return n
}

complianceRoutes.get('/compliance/rules', h(async (c) => c.json(rulesView())))

// GET /compliance/rules/list?q=&category=&level= —— 规则明细（带磁盘行号供改删定位）+ 分面计数
complianceRoutes.get(
  '/compliance/rules/list',
  h(async (c) =>
    c.json(
      listRules({
        q: c.req.query('q'),
        category: c.req.query('category'),
        level: c.req.query('level'),
      }),
    ),
  ),
)

// GET /compliance/suggest?project_id= —— 从既有复审结论聚合候选新词（缺省 project_id → 全域）
complianceRoutes.get('/compliance/suggest', h(async (c) => {
  const pid = c.req.query('project_id')
  const items = await suggestRules(pid ? Number(pid) : null)
  return c.json({ items })
}))

// POST /compliance/rules —— 新增规则（建议采纳与界面手工录入共用）：去重计入 skipped，非法级别/配额判 400
complianceRoutes.post('/compliance/rules', h(async (c) => {
  const body = await jsonBody(c)
  const rules = body['rules']
  if (!Array.isArray(rules) || rules.length === 0) throw new HttpError(400, 'bad_rules', 'rules 需为非空数组')
  return c.json(await rw(() => addRules(rules as Array<{ category: unknown; word: unknown; level: unknown; maxCount?: unknown }>)))
}))

// POST /compliance/rules/reset-builtin —— 用代码内置基准地板重建词库文件（词库被删空/改乱时的收口出口）
complianceRoutes.post('/compliance/rules/reset-builtin', h(async (c) => c.json(await rw(() => resetToBuiltin()))))

// PUT /compliance/rules/:lineNo —— 改那一行（类别/词/级别/允许次数），其余行逐字不动
complianceRoutes.put('/compliance/rules/:lineNo', h(async (c) => {
  const lineNo = lineNoParam(c)
  const body = await jsonBody(c)
  return c.json(
    await rw(() =>
      updateRule(lineNo, { category: body['category'], word: body['word'], level: body['level'], maxCount: body['maxCount'] }, body['expect'] as { category: unknown; word: unknown }),
    ),
  )
}))

// DELETE /compliance/rules/:lineNo —— 删那一行（分组注释头保留）
complianceRoutes.delete('/compliance/rules/:lineNo', h(async (c) => {
  const lineNo = lineNoParam(c)
  const body = await c.req.json().catch(() => ({}))
  const expect = (body && typeof body === 'object' ? (body as Record<string, unknown>)['expect'] : undefined) as { category: unknown; word: unknown } | undefined
  return c.json(await rw(() => deleteRule(lineNo, expect)))
}))
