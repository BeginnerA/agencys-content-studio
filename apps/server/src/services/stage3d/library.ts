/**
 * 3D 导演台预设素材库读取面（只读）：catalog 载入与缓存、按类型/分组/关键词分页检索、条目 id → 素材文件绝对路径。
 *
 * 素材正文（FBX 骨架与封面，约 600MB）由 apps/web/scripts/prepare-stage3d-library.ts 从外部抓取目录归一产出，
 * 不进 git；本模块只读不写，也不在建库缺件时自动创建目录——静默建出空目录只会让页面把「没跑脚本」显示成「库里没东西」。
 *
 * 取文件一律先用 id 反查 catalog，再由 catalog 里记录的相对路径拼绝对路径：调用方给不出任何路径片段，
 * 也就不存在「拿 id 当文件名」的穿越面。catalog 是磁盘上的可编辑文件，所以其中的相对路径仍要过一道形态校验，
 * 落点必须锁在库目录内。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { STAGE3D_LIBRARY_DIR } from '../../env'
import { mimeOfExt } from '../storage'

export type Stage3dAssetKind = 'character' | 'motion' | 'primitive' | 'prop'
export const STAGE3D_ASSET_KINDS: readonly Stage3dAssetKind[] = ['character', 'motion', 'primitive', 'prop']

export class Stage3dLibraryError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 500,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'Stage3dLibraryError'
  }
}

export interface Stage3dLibraryItem {
  id: string
  kind: Stage3dAssetKind
  order: number
  name: string
  nameEn: string
  desc: string
  group: string
  groupKey: string
  /** 库目录内的相对路径；物体类（无正文模型）为 null */
  model: string | null
  cover: string | null
  bytes: number | null
  coverBytes: number | null
  durationSec: number | null
  heightM: number | null
  bones: number | null
  bonesDriven: number | null
  bonesUnbound: number | null
}

export interface Stage3dLibraryGroup {
  key: string
  label: string
  count: number
}

interface Stage3dLibraryCatalog {
  version: number
  preparedAt: string
  sourceDir: string
  counts: Record<string, number>
  groups: Record<string, Stage3dLibraryGroup[]>
  items: Stage3dLibraryItem[]
}

/** 载入结果：ready=false 时 reason 说明差在哪一环，页面据此区分「没跑脚本」与「脚本产物损坏」 */
export interface Stage3dLibraryReadiness {
  dir: string
  ready: boolean
  reason: 'dir_missing' | 'catalog_missing' | 'catalog_unreadable' | 'catalog_shape' | null
  preparedAt: string | null
  itemCount: number
  counts: Record<string, number>
  groups: Record<string, Stage3dLibraryGroup[]>
}

function emptyReadiness(reason: Stage3dLibraryReadiness['reason'], dir = STAGE3D_LIBRARY_DIR): Stage3dLibraryReadiness {
  return { dir, ready: false, reason, preparedAt: null, itemCount: 0, counts: {}, groups: {} }
}

function asString(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function asNullableNumber(v: unknown): number | null {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n
}

/** catalog 条目的最小_SHAPE_校验：只要求 id/kind 成对且 id 唯一，其余字段宽松取值（缺了就是 null） */
function normalizeCatalog(raw: unknown): Stage3dLibraryCatalog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  if (!Array.isArray(src.items)) return null
  const items: Stage3dLibraryItem[] = []
  const seen = new Set<string>()
  for (const entry of src.items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const e = entry as Record<string, unknown>
    const id = asString(e.id, 64)
    const kind = asString(e.kind, 16)
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null
    if (!STAGE3D_ASSET_KINDS.includes(kind as Stage3dAssetKind)) return null
    if (seen.has(id)) return null
    seen.add(id)
    items.push({
      id,
      kind: kind as Stage3dAssetKind,
      order: asNullableNumber(e.order) ?? 0,
      name: asString(e.name, 120),
      nameEn: asString(e.nameEn, 160),
      desc: asString(e.desc, 400),
      group: asString(e.group, 60),
      groupKey: asString(e.groupKey, 60),
      model: typeof e.model === 'string' && e.model ? e.model.slice(0, 300) : null,
      cover: typeof e.cover === 'string' && e.cover ? e.cover.slice(0, 300) : null,
      bytes: asNullableNumber(e.bytes),
      coverBytes: asNullableNumber(e.coverBytes),
      durationSec: asNullableNumber(e.durationSec),
      heightM: asNullableNumber(e.heightM),
      bones: asNullableNumber(e.bones),
      bonesDriven: asNullableNumber(e.bonesDriven),
      bonesUnbound: asNullableNumber(e.bonesUnbound),
    })
  }
  const groups: Record<string, Stage3dLibraryGroup[]> = {}
  const rawGroups = src.groups
  if (rawGroups && typeof rawGroups === 'object' && !Array.isArray(rawGroups)) {
    for (const [kind, list] of Object.entries(rawGroups as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      groups[kind] = list
        .filter((g): g is Record<string, unknown> => !!g && typeof g === 'object')
        .map((g) => ({ key: asString(g.key, 60), label: asString(g.label, 60), count: asNullableNumber(g.count) ?? 0 }))
    }
  }
  const counts: Record<string, number> = {}
  const rawCounts = src.counts
  if (rawCounts && typeof rawCounts === 'object' && !Array.isArray(rawCounts)) {
    for (const [k, v] of Object.entries(rawCounts as Record<string, unknown>)) counts[k] = asNullableNumber(v) ?? 0
  }
  return {
    version: asNullableNumber(src.version) ?? 0,
    preparedAt: asString(src.preparedAt, 60),
    sourceDir: asString(src.sourceDir, 500),
    counts,
    groups,
    items,
  }
}

/**
 * catalog 缓存：键是 {size, mtimeMs}，脚本重跑即自动失效，不需要过期时间。
 * 载入失败也缓存（带 reason），免得页面每帧都去读一次不存在的文件。
 */
let cache: { key: string; readiness: Stage3dLibraryReadiness; catalog: Stage3dLibraryCatalog | null } | null = null

function loadCatalog(dir: string): { readiness: Stage3dLibraryReadiness; catalog: Stage3dLibraryCatalog | null } {
  if (!existsSync(dir)) return { readiness: emptyReadiness('dir_missing', dir), catalog: null }
  const file = join(dir, 'catalog.json')
  if (!existsSync(file)) return { readiness: emptyReadiness('catalog_missing', dir), catalog: null }
  let st
  try {
    st = statSync(file)
  } catch {
    return { readiness: emptyReadiness('catalog_unreadable', dir), catalog: null }
  }
  const key = `${dir}|${st.size}|${st.mtimeMs}`
  if (cache && cache.key === key) return cache
  let catalog: Stage3dLibraryCatalog | null = null
  try {
    catalog = normalizeCatalog(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    catalog = null
  }
  if (!catalog) {
    const reason = st.size === 0 ? 'catalog_unreadable' : 'catalog_shape'
    const result = { readiness: emptyReadiness(reason, dir), catalog: null }
    cache = { key, ...result }
    return result
  }
  const result = {
    readiness: {
      dir,
      ready: true,
      reason: null,
      preparedAt: catalog.preparedAt || null,
      itemCount: catalog.items.length,
      counts: catalog.counts,
      groups: catalog.groups,
    } as Stage3dLibraryReadiness,
    catalog,
  }
  cache = { key, ...result }
  return result
}

/** 素材库状态（编辑页开场用：未就绪也要正常返回 200，让页面把「未就绪」渲染成提示而不是报错） */
export function readStage3dLibraryStatus(dir = STAGE3D_LIBRARY_DIR): Stage3dLibraryReadiness {
  return loadCatalog(dir).readiness
}

export interface Stage3dItemQuery {
  kind?: string
  group?: string
  q?: string
  limit?: string
  offset?: string
}

export interface Stage3dItemList {
  readiness: Stage3dLibraryReadiness
  total: number
  limit: number
  offset: number
  items: Stage3dLibraryItem[]
}

const LIST_DEFAULT_LIMIT = 60
const LIST_MAX_LIMIT = 500

/**
 * 分页检索：kind 必给（页面每个面板只取自己那一类），group 传分组键，q 命中主名/英文名/说明/分组名。
 * 排序按 catalog 里的 order（即源目录序号），与人在源目录里看到的顺序一致。
 */
export function listStage3dItems(query: Stage3dItemQuery, dir = STAGE3D_LIBRARY_DIR): Stage3dItemList {
  const { readiness, catalog } = loadCatalog(dir)
  const base: Stage3dItemList = { readiness, total: 0, limit: LIST_DEFAULT_LIMIT, offset: 0, items: [] }
  const kind = (query.kind ?? '').trim()
  if (!STAGE3D_ASSET_KINDS.includes(kind as Stage3dAssetKind)) {
    throw new Stage3dLibraryError(400, 'bad_kind', `kind 需是 ${STAGE3D_ASSET_KINDS.join('/')} 之一`)
  }
  if (!catalog) return base
  const group = (query.group ?? '').trim()
  const needle = (query.q ?? '').trim().toLowerCase()
  let rows = catalog.items.filter((it) => it.kind === kind)
  if (group) rows = rows.filter((it) => it.groupKey === group || it.group === group)
  if (needle) {
    rows = rows.filter((it) =>
      [it.name, it.nameEn, it.desc, it.group].some((v) => v.toLowerCase().includes(needle)),
    )
  }
  rows = rows.slice().sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const limitRaw = Number(query.limit)
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, LIST_MAX_LIMIT) : LIST_DEFAULT_LIMIT
  const offsetRaw = Number(query.offset)
  const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0
  return { readiness, total: rows.length, limit, offset, items: rows.slice(offset, offset + limit) }
}

export type Stage3dAssetField = 'model' | 'cover'

/** 按条目 id 查 catalog：放置预设角色 / 物体前校验条目存在与类别，不碰磁盘正文 */
export function findStage3dLibraryItem(id: string, dir = STAGE3D_LIBRARY_DIR): Stage3dLibraryItem | null {
  const rawId = (id ?? '').trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(rawId)) return null
  const { catalog } = loadCatalog(dir)
  return catalog?.items.find((it) => it.id === rawId) ?? null
}

/** catalog 里的相对路径 → 库目录内的绝对路径（拒绝绝对路径、反斜杠上级段与越界落点） */
function confineRelPath(rel: string, dir: string): string | null {
  const norm = rel.replace(/\\/g, '/')
  if (!norm || norm.startsWith('/') || isAbsolute(rel)) return null
  const parts = norm.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) return null
  const abs = resolve(dir, ...parts)
  const root = resolve(dir)
  if (abs !== root && !abs.startsWith(root + sep)) return null
  return abs
}

export interface Stage3dAssetFile {
  abs: string
  size: number
  mime: string
  /** 条目主名（下载文件名与加载态文案用，不让前端再查一次清单） */
  name: string
}

/**
 * 条目 id + 字段名 → 盘上文件。id 不在册、该字段为空、文件不在盘，都是 404（前端只需要知道「取不到」）。
 * 不在盘时顺带把缓存丢掉：脚本重跑会换 id，旧 id 留在内存里只会让页面反复拿到 404 而看不出目录已变。
 */
export function resolveStage3dAssetFile(id: string, field: Stage3dAssetField, dir = STAGE3D_LIBRARY_DIR): Stage3dAssetFile {
  const rawId = (id ?? '').trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(rawId)) throw new Stage3dLibraryError(400, 'bad_id', '素材 id 非法')
  const { readiness, catalog } = loadCatalog(dir)
  if (!catalog) throw new Stage3dLibraryError(409, 'library_not_ready', libraryReasonText(readiness.reason))
  const item = catalog.items.find((it) => it.id === rawId)
  if (!item) throw new Stage3dLibraryError(404, 'not_found', `素材库中没有条目「${rawId}」`)
  const rel = field === 'model' ? item.model : item.cover
  if (!rel) throw new Stage3dLibraryError(404, 'no_asset', `条目「${item.name}」没有${field === 'model' ? '模型正文' : '封面'}`)
  const abs = confineRelPath(rel, dir)
  if (!abs) {
    cache = null
    throw new Stage3dLibraryError(500, 'bad_catalog_path', `条目「${item.name}」的 catalog 路径非法（素材库需重新归一）`)
  }
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    cache = null
    throw new Stage3dLibraryError(404, 'asset_missing', `素材文件缺失：${rel}（素材库需重新归一）`)
  }
  const st = statSync(abs)
  const dot = abs.lastIndexOf('.')
  return { abs, size: st.size, mime: mimeOfExt(dot >= 0 ? abs.slice(dot) : ''), name: item.name }
}

export function libraryReasonText(reason: Stage3dLibraryReadiness['reason']): string {
  switch (reason) {
    case 'dir_missing':
      return '素材库目录不存在，请先运行预设素材归一脚本'
    case 'catalog_missing':
      return '素材库缺 catalog.json，请先运行预设素材归一脚本'
    case 'catalog_unreadable':
      return '素材库 catalog.json 读不出来（空文件或权限问题）'
    case 'catalog_shape':
      return '素材库 catalog.json 结构不合预期，请重跑归一脚本'
    default:
      return '素材库未就绪'
  }
}
