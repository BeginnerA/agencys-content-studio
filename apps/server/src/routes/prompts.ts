import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { Hono } from 'hono'
import { PROMPTS_DIR } from '../env'
import { isBuiltinPrompt, promptOrigin, type PromptOrigin } from '../pipeline/builtin-assets'
import { HttpError, h } from './helpers'

export const promptsRoutes = new Hono()

const PREFIX = '/prompts/'
/** 单文件内容上限（提示词文本，512KB 足够） */
const MAX_BYTES = 512 * 1024

/** 相对路径 → PROMPTS_DIR 内安全绝对路径（防目录穿越；支持子目录与中文名） */
function safeJoin(relRaw: string): { abs: string; rel: string } {
  if (!relRaw.trim()) throw new HttpError(400, 'bad_path', '缺少文件路径')
  if (relRaw.includes('\0')) throw new HttpError(400, 'bad_path', '路径非法')
  const root = resolve(PROMPTS_DIR)
  const abs = resolve(root, relRaw)
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new HttpError(400, 'bad_path', '路径越界（限定在 prompts 目录内）')
  }
  // 以真实落点 abs 反推规范相对路径作为内置身份：消除 foo/../x.md 、./x.md 等冗余段对字符串比对的绕过
  const canonRel = relative(root, abs).replace(/\\/g, '/')
  if (!canonRel || canonRel === '.') throw new HttpError(400, 'bad_path', '缺少文件路径')
  return { abs, rel: canonRel }
}

/** 请求路径 → PROMPTS_DIR 内安全绝对路径 */
function resolvePromptPath(reqPath: string): { abs: string; rel: string } {
  const idx = reqPath.indexOf(PREFIX)
  const raw = idx >= 0 ? reqPath.slice(idx + PREFIX.length) : ''
  let rel = ''
  try {
    rel = decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, 'bad_path', '路径编码非法')
  }
  return safeJoin(rel)
}

interface PromptItem {
  name: string
  size: number
  updatedAt: number
  /** [内置保护] 系统出厂内置提示词（BUILTIN_PROMPT_NAMES 真源）：用户只读，不可修改/删除 */
  builtin?: boolean
  /** 来源分类（promptOrigin 真源）：role 角色人设 / builtin 内置 / custom 自定义，供列表筛选与徽标消费；与 builtin 只读守卫正交 */
  origin?: PromptOrigin
}

/** 只读拒绝文案里的分类称呼：与列表徽标共用 promptOrigin 真源，避免报错说「内置」而界面标「角色」 */
function readonlyKindLabel(rel: string): string {
  return promptOrigin(rel) === 'role' ? '系统角色提示词' : '系统内置提示词'
}

/** 递归收集目录内文件（相对路径统一 POSIX 斜杠） */
function walk(dir: string, base = ''): PromptItem[] {
  const out: PromptItem[] = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${ent.name}` : ent.name
    const abs = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(abs, rel))
    else if (ent.isFile()) {
      const st = statSync(abs)
      out.push({ name: rel, size: st.size, updatedAt: st.mtimeMs })
    }
  }
  return out
}

// GET /prompts —— 提示词文件清单（相对路径）
// ?origin=role|builtin|custom 按来源过滤；缺省与未知值一律视为全量（与模板列表同一归一语义），
// total 恒为过滤前条数，供列表头显示「当前档 / 全部」。
const PROMPT_ORIGINS: readonly string[] = ['role', 'builtin', 'custom']

promptsRoutes.get('/prompts', h((c) => {
  if (!existsSync(PROMPTS_DIR)) return c.json({ items: [], total: 0 })
  const rawOrigin = c.req.query('origin')
  const originFilter = PROMPT_ORIGINS.includes(rawOrigin ?? '') ? rawOrigin : 'all'
  const all = walk(PROMPTS_DIR)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((it) => ({ ...it, builtin: isBuiltinPrompt(it.name), origin: promptOrigin(it.name) }))
  const items = originFilter === 'all' ? all : all.filter((it) => it.origin === originFilter)
  return c.json({ items, total: all.length })
}))

// GET /prompts/* —— 读取文本内容
promptsRoutes.get('/prompts/*', h((c) => {
  const { abs, rel } = resolvePromptPath(c.req.path)
  let isFile = false
  try {
    isFile = statSync(abs).isFile()
  } catch {
    // 不存在按 404 处理
  }
  if (!isFile) throw new HttpError(404, 'prompt_not_found', `提示词「${rel}」不存在`)
  const content = readFileSync(abs, 'utf8')
  // 单项读取同时给出内置身份与来源分类：模板页的提示词弹窗据此决定是否只读、徽标写哪一档，不依赖列表筛选后的内存状态
  return c.json({ name: rel, content, builtin: isBuiltinPrompt(rel), origin: promptOrigin(rel) })
}))

// POST /prompts —— 仅创建空文件 {path}；同名已存在 → 409（覆盖走 PUT，由调用方确认后发起）
promptsRoutes.post('/prompts', h(async (c) => {
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const raw = body['path']
  if (typeof raw !== 'string') throw new HttpError(400, 'bad_path', 'path 需为字符串')
  const { abs, rel } = safeJoin(raw)
  if (isBuiltinPrompt(rel)) throw new HttpError(409, 'prompt_builtin', `提示词「${rel}」是${readonlyKindLabel(rel)}，不可修改；如需定制请新建自定义文件并在模板中改引用`)
  if (existsSync(abs)) throw new HttpError(409, 'prompt_exists', `提示词「${rel}」已存在`)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, '', 'utf8')
  return c.json({ ok: true, name: rel, size: 0 }, 201)
}))

// PUT /prompts/* —— 覆盖写 {content}（父目录自动创建；新建请用 POST，避免静默清空已有内容）
promptsRoutes.put('/prompts/*', h(async (c) => {
  const { abs, rel } = resolvePromptPath(c.req.path)
  if (isBuiltinPrompt(rel)) throw new HttpError(409, 'prompt_builtin', `提示词「${rel}」是${readonlyKindLabel(rel)}，不可修改；如需定制请新建自定义文件并在模板中改引用`)
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  const content = body['content']
  if (typeof content !== 'string') throw new HttpError(400, 'bad_content', 'content 需为字符串')
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
    throw new HttpError(400, 'too_large', 'content 超过 512KB 上限')
  }
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return c.json({ ok: true, name: rel, size: Buffer.byteLength(content, 'utf8') })
}))

// DELETE /prompts/* —— 删除文件
promptsRoutes.delete('/prompts/*', h((c) => {
  const { abs, rel } = resolvePromptPath(c.req.path)
  let isFile = false
  try {
    isFile = statSync(abs).isFile()
  } catch {
    // 不存在按 404 处理
  }
  if (!isFile) throw new HttpError(404, 'prompt_not_found', `提示词「${rel}」不存在`)
  if (isBuiltinPrompt(rel)) throw new HttpError(409, 'prompt_builtin', `提示词「${rel}」是${readonlyKindLabel(rel)}，不可删除`)
  unlinkSync(abs)
  return c.json({ ok: true })
}))
