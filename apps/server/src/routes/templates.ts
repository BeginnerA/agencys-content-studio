import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema'
import {
  avoidTemplateKeyConflict,
  deleteTemplate,
  listTemplates,
  loadTemplate,
  saveTemplate,
  templateFileOf,
  validateTemplateText,
} from '../pipeline/loader'
import {
  applyTemplateEdits,
  serializeTemplate,
  TemplateEditError,
  type TemplateEditsResult,
} from '../pipeline/template-edit'
import type { Template } from '../pipeline/types'
import { parsePrefillDraft, PrefillError, resolveRunPrefill } from '../services/run-prefill'
import { recommendTemplates, refreshTemplateVectors } from '../services/template-recommend'
import { isCreationTemplate } from '../services/creation-chat/recipe'
import { isRetiredEasyTemplate } from '../services/creation-chat/retired-easy-templates'
import { isBuiltinTemplate, templateOrigin, type TemplateOrigin } from '../pipeline/builtin-assets'
import { HttpError, h } from './helpers'
import { jsonError } from '../services/http-error'

export const templatesRoutes = new Hono()

/** 退场轻松创作模板：列表不再暴露，按 key 反查/编辑/新建统一 410 中文提示。 */
function assertNotRetiredEasy(key: string): void {
  if (isRetiredEasyTemplate(key)) throw new HttpError(410, 'easy_retired', '轻松创作模板已下线，仅可查看历史产物')
}

// GET /templates —— 模板清单（扫描 workspace/templates；promptsDirty=引用体检提示）
// 列表不暴露已退场的轻松创作模板（easy-*）；每项依 isCreationTemplate 真源打 conversationOnly 标记，
// 由各「选择器」消费方自行过滤（启动/批量/建项目/画布/排程），展示方忽略该标记即可。
// ?origin=builtin|custom|conversation 按来源过滤；缺省与未知值一律视为全量（与项目列表 status 的白名单归一语义一致），
// total 恒为过滤前条数，供列表头显示「当前档 / 全部」。
const ORIGIN_FILTERS: readonly TemplateOrigin[] = ['builtin', 'custom', 'conversation']

templatesRoutes.get('/templates', (c) => {
  const rawOrigin = c.req.query('origin')
  const originFilter: TemplateOrigin | 'all' = (ORIGIN_FILTERS as readonly string[]).includes(rawOrigin ?? '')
    ? (rawOrigin as TemplateOrigin)
    : 'all'
  const all = listTemplates().filter((t) => !isRetiredEasyTemplate(t.key)).map((t) => ({
    ...t,
    conversationOnly: isCreationTemplate(t.key),
    builtin: isBuiltinTemplate(t.key),
    origin: templateOrigin(t.key),
  }))
  const items = originFilter === 'all' ? all : all.filter((t) => t.origin === originFilter)
  return c.json({ items, total: all.length })
})

// GET /templates/recommend?text=&top=3 —— 自然语言→模板推荐（embedding 零成本，失败回落关键词）
// 预于 /templates/:key 注册，同方法下 Hono 静态优先，不依赖路由树实现细节。
templatesRoutes.get('/templates/recommend', h(async (c) => {
  const text = c.req.query('text') ?? ''
  if (!text.trim()) throw new HttpError(400, 'bad_text', 'text 需为非空字符串')
  const topRaw = Number(c.req.query('top'))
  const top = Number.isInteger(topRaw) && topRaw >= 1 && topRaw <= 10 ? topRaw : 3
  return c.json(await recommendTemplates(text, top))
}))

// GET /templates/:key —— 完整模板 + 原文 YAML（编辑器消费）
templatesRoutes.get('/templates/:key', h((c) => {
  const key = c.req.param('key') ?? ''
  assertNotRetiredEasy(key)
  try {
    const template = loadTemplate(key)
    const file = templateFileOf(key)
    const yaml = file ? readFileSync(file, 'utf8') : ''
    return c.json({ template, yaml })
  } catch (err) {
    throw new HttpError(404, 'template_not_found', (err as Error).message)
  }
}))

// GET /templates/:key/prefill?project_id=N[&draft=JSON] —— 运行入参预填候选（历史 run/brief 预填 + 视频覆盖合法档位）
// draft 为当前表单草稿（标量入料），只影响声线块的人设试算；非法形态宽容忽略
// 只读、零网络、零计费；200 → PrefillResult；project_id 非法 400；模板/项目缺失 404
templatesRoutes.get('/templates/:key/prefill', h(async (c) => {
  const key = c.req.param('key') ?? ''
  const pidRaw = c.req.query('project_id')
  const pid = Number(pidRaw)
  if (!pidRaw || !Number.isInteger(pid) || pid <= 0) {
    throw new HttpError(400, 'bad_project', 'project_id 需为正整数')
  }
  const draft = parsePrefillDraft(c.req.query('draft'))
  try {
    return c.json(await resolveRunPrefill(pid, key, draft))
  } catch (err) {
    if (err instanceof PrefillError) throw new HttpError(404, err.code, err.message)
    throw err
  }
}))

// POST /templates/validate —— 纯校验不落盘 {yaml, key?} → {ok, errors, warnings}
templatesRoutes.post('/templates/validate', h(async (c) => {
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const yaml = body['yaml']
  if (typeof yaml !== 'string' || !yaml.trim()) throw new HttpError(400, 'bad_yaml', 'yaml 需为非空字符串')
  const key = typeof body['key'] === 'string' && body['key'] ? body['key'] : undefined
  return c.json(validateTemplateText(yaml, key))
}))

// POST /templates —— 新建 {key, yaml}（同名已存在 → 409；更新走 PUT）
templatesRoutes.post('/templates', h(async (c) => {
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const key = body['key']
  const yaml = body['yaml']
  if (typeof key !== 'string' || !/^[\w-]+$/.test(key)) {
    throw new HttpError(400, 'bad_key', 'key 需匹配 [A-Za-z0-9_-]+')
  }
  assertNotRetiredEasy(key)
  if (typeof yaml !== 'string' || !yaml.trim()) throw new HttpError(400, 'bad_yaml', 'yaml 需为非空字符串')
  if (templateFileOf(key)) {
    throw new HttpError(409, 'template_exists', `模板「${key}」已存在，请改用其他 key`)
  }
  const res = validateTemplateText(yaml, key)
  if (!res.ok || !res.template) throw new HttpError(400, 'template_invalid', res.errors.join('；'))
  const template = saveTemplate(key, yaml)
  // 模板新建 → fire-and-forget refresh embedding 向量（不阻塞响应；失败已内部兑底）
  void refreshTemplateVectors()
  return c.json({ ok: true, template, warnings: res.warnings }, 201)
}))

// PUT /templates/:key —— 覆盖更新（key 不可改；校验通过才 rename 覆盖）
templatesRoutes.put('/templates/:key', h(async (c) => {
  const key = c.req.param('key') ?? ''
  assertNotRetiredEasy(key)
  if (!templateFileOf(key)) throw new HttpError(404, 'template_not_found', `模板「${key}」不存在`)
  if (isBuiltinTemplate(key)) throw new HttpError(409, 'template_builtin', `模板「${key}」是系统内置模板，不可修改；如需定制请用「另存为副本」创建自定义模板`)
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const yaml = body['yaml']
  if (typeof yaml !== 'string' || !yaml.trim()) throw new HttpError(400, 'bad_yaml', 'yaml 需为非空字符串')
  const res = validateTemplateText(yaml, key)
  if (!res.ok || !res.template) throw new HttpError(400, 'template_invalid', res.errors.join('；'))
  const template = saveTemplate(key, yaml)
  // 模板更新 → fire-and-forget refresh embedding 向量
  void refreshTemplateVectors()
  return c.json({ ok: true, template, warnings: res.warnings })
}))

// DELETE /templates/:key —— 删除文件 + invalidate；被项目引用 → 409 列出项目名
templatesRoutes.delete('/templates/:key', h(async (c) => {
  const key = c.req.param('key') ?? ''
  assertNotRetiredEasy(key)
  if (!templateFileOf(key)) throw new HttpError(404, 'template_not_found', `模板「${key}」不存在`)
  if (isBuiltinTemplate(key)) throw new HttpError(409, 'template_builtin', `模板「${key}」是系统内置模板，不可删除`)
  const refs = await db
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.templateKey, key), isNull(projects.deletedAt)))
  if (refs.length > 0) {
    return jsonError(c, 409, 'template_in_use', `模板「${key}」被 ${refs.length} 个项目引用，无法删除：${refs.map((r) => r.name).join('、')}`, {
      errorExtra: { projects: refs.map((r) => r.name) },
    })
  }
  deleteTemplate(key)
  // 模板删除 → fire-and-forget refresh embedding 向量
  void refreshTemplateVectors()
  return c.json({ ok: true })
}))

/** edits 应用（TemplateEditError → 400 bad_edits；其余原样上抛） */
function applyEditsOr400(tpl: Template, edits: unknown): TemplateEditsResult {
  try {
    return applyTemplateEdits(tpl, edits)
  } catch (err) {
    if (err instanceof TemplateEditError) throw new HttpError(400, 'bad_edits', err.message)
    throw err
  }
}

// POST /templates/:key/edit-draft —— 受控编辑草案（edits 白名单应用 → 序列化 YAML；不落盘）
// body { edits } → { yaml, validation, editsApplied }；模板缺失 404；edits 非法 400 bad_edits
templatesRoutes.post('/templates/:key/edit-draft', h(async (c) => {
  const key = c.req.param('key') ?? ''
  assertNotRetiredEasy(key)
  if (!templateFileOf(key)) throw new HttpError(404, 'template_not_found', `模板「${key}」不存在`)
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const result = applyEditsOr400(loadTemplate(key), body['edits'])
  const yaml = serializeTemplate(result.template)
  return c.json({ yaml, validation: validateTemplateText(yaml, key), editsApplied: result.applied })
}))

// POST /templates/:key/edit-save —— edits 落盘为新模板（key 缺省 <原key>-edit；冲突自动后缀避让；
// 原文件零触碰）→ { templateKey, validation, editsApplied }；校验失败 400 template_invalid
templatesRoutes.post('/templates/:key/edit-save', h(async (c) => {
  const key = c.req.param('key') ?? ''
  assertNotRetiredEasy(key)
  if (!templateFileOf(key)) throw new HttpError(404, 'template_not_found', `模板「${key}」不存在`)
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const result = applyEditsOr400(loadTemplate(key), body['edits'])
  const newKeyRaw = body['newKey']
  if (newKeyRaw !== undefined && newKeyRaw !== null && typeof newKeyRaw !== 'string') {
    throw new HttpError(400, 'bad_key', 'newKey 需为字符串')
  }
  const proposed = typeof newKeyRaw === 'string' && newKeyRaw.trim() ? newKeyRaw.trim() : `${key}-edit`
  const baseKey = proposed.slice(0, 60)
  if (!/^[\w-]+$/.test(baseKey)) {
    throw new HttpError(400, 'bad_key', `key「${baseKey}」非法（仅字母/数字/下划线/中划线）`)
  }
  const finalKey = avoidTemplateKeyConflict(baseKey)
  if (!finalKey) throw new HttpError(409, 'key_conflict', `模板 key「${baseKey}」冲突无法避让`)
  const yaml = serializeTemplate(result.template, { key: finalKey })
  const validation = validateTemplateText(yaml, finalKey)
  if (!validation.ok || !validation.template) {
    throw new HttpError(400, 'template_invalid', validation.errors.join('；'))
  }
  saveTemplate(finalKey, yaml)
  return c.json({ templateKey: finalKey, validation, editsApplied: result.applied })
}))
