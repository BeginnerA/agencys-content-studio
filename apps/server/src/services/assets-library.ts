/**
 * 资产库聚合读模型：实体（角色 / 场景 / 道具）与项目资产（文本 / 图片 / 视频 / 音频）统一成同一批条目。
 * - 类别固定 7 类（顺序与中文标签固定），空分类照样列出（计数 0）；
 * - 集归属与筛选只认 episode_links（出现集数唯一真源），不从 run / shot 反推；
 * - 分面计数：categories 应用 episode + q（忽略当前 category）；episodes 应用 category + q（忽略当前 episode）；
 * - 批量导出复用画布 zip 写出能力，产物登记为 archive 资产，不新增执行面。
 */
import { existsSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { extname, join } from 'node:path'
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db'
import { assets, characters, entityReferences, episodeLinks, episodes, projects, type Asset } from '../db/schema'
import { parseJsonColumn } from './json-column'
import { excludeReservedPurpose } from './continuity/reserved'
import { absPathOf, ensureProjectDirs, registerAsset, sanitizeName } from './storage'
import { toAssetLite } from './creation/canvas'
import { writeZipStream } from './creation/export'
import type { AssetLite } from './creation/spec'

export const ASSET_LIBRARY_CATEGORIES = [
  { key: 'character', label: '角色' },
  { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' },
  { key: 'text', label: '文本' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
] as const

export type AssetLibraryCategory = (typeof ASSET_LIBRARY_CATEGORIES)[number]['key']

export const ASSET_LIBRARY_PAGE_SIZE = 50

const ENTITY_CATEGORY_KINDS = ['character', 'scene', 'prop'] as const
const ASSET_CATEGORY_KINDS = ['text', 'image', 'video', 'audio'] as const

export interface AssetLibraryEpisodeRef {
  episodeId: number
  number: number
  title: string | null
}

export interface AssetLibraryItem {
  kind: 'entity' | 'asset'
  id: number
  category: AssetLibraryCategory
  name: string
  summary: string | null
  aliases: string[]
  asset: AssetLite | null
  variantCount: number | null
  episodes: AssetLibraryEpisodeRef[]
  updatedAt: number
}

export interface AssetLibraryCategoryCount {
  key: AssetLibraryCategory
  label: string
  count: number
}

export interface AssetLibraryEpisodeCount extends AssetLibraryEpisodeRef {
  count: number
}

export interface AssetLibraryResult {
  categories: AssetLibraryCategoryCount[]
  episodes: AssetLibraryEpisodeCount[]
  items: AssetLibraryItem[]
  total: number
  page: number
  pageSize: number
}

export interface AssetLibraryQuery {
  category?: AssetLibraryCategory | null
  episode?: number | null
  q?: string | null
  page?: number
}

export function isAssetLibraryCategory(raw: string): raw is AssetLibraryCategory {
  return ASSET_LIBRARY_CATEGORIES.some((c) => c.key === raw)
}

interface EpRow {
  id: number
  number: number
  title: string | null
}

interface EntityRefLite {
  id: number
  entityId: number
  assetId: number
  enabled: number
}

function isEntityCategory(kind: string): kind is 'character' | 'scene' | 'prop' {
  return (ENTITY_CATEGORY_KINDS as readonly string[]).includes(kind)
}

function isAssetCategory(kind: string): kind is 'text' | 'image' | 'video' | 'audio' {
  return (ASSET_CATEGORY_KINDS as readonly string[]).includes(kind)
}

function parseStrArray(raw: string | null | undefined): string[] {
  const v = parseJsonColumn<unknown>(raw, [])
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

function parseNumArray(raw: string | null | undefined): number[] {
  const v = parseJsonColumn<unknown>(raw, [])
  if (!Array.isArray(v)) return []
  return v.map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

/** 资产库聚合读取（调用方保证 projectId 为 live 项目；分页 page 从 1 开始） */
export async function getAssetLibrary(projectId: number, query: AssetLibraryQuery = {}): Promise<AssetLibraryResult> {
  const page = Number.isInteger(query.page) && (query.page as number) > 0 ? (query.page as number) : 1
  const q = (query.q ?? '').trim().toLowerCase()
  const category = query.category ?? null
  const episode = query.episode ?? null

  const [episodeRows, entityRows, assetRows, linkRows] = await Promise.all([
    db
      .select({ id: episodes.id, number: episodes.number, title: episodes.title })
      .from(episodes)
      .where(eq(episodes.projectId, projectId))
      .orderBy(asc(episodes.number), asc(episodes.id)),
    db
      .select()
      .from(characters)
      .where(
        and(
          or(eq(characters.projectId, projectId), isNull(characters.projectId)),
          inArray(characters.kind, [...ENTITY_CATEGORY_KINDS]),
        ),
      )
      .orderBy(desc(characters.updatedAt), desc(characters.id)),
    db
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.projectId, projectId),
          isNull(assets.deletedAt),
          excludeReservedPurpose(),
          inArray(assets.kind, [...ASSET_CATEGORY_KINDS]),
        ),
      )
      .orderBy(desc(assets.updatedAt), desc(assets.id)),
    db.select().from(episodeLinks).where(eq(episodeLinks.projectId, projectId)),
  ])

  const epById = new Map<number, EpRow>(episodeRows.map((e) => [e.id, e]))
  const linksByKey = new Map<string, Set<number>>()
  for (const l of linkRows) {
    if (!epById.has(l.episodeId)) continue
    const key = `${l.targetKind}:${l.targetId}`
    const set = linksByKey.get(key) ?? new Set<number>()
    set.add(l.episodeId)
    linksByKey.set(key, set)
  }
  const episodesOf = (key: string): AssetLibraryEpisodeRef[] => {
    const ids = [...(linksByKey.get(key) ?? [])].sort((a, b) => {
      const na = epById.get(a)?.number ?? 0
      const nb = epById.get(b)?.number ?? 0
      return na - nb || a - b
    })
    return ids.map((id) => {
      const ep = epById.get(id)!
      return { episodeId: ep.id, number: ep.number, title: ep.title }
    })
  }

  // 实体形象：entity_references 行 + 缩略图候选资产（含全局素材池资产，只读资产行不按项目过滤）
  const entityIds = entityRows.map((e) => e.id)
  const refRows: EntityRefLite[] =
    entityIds.length > 0
      ? await db
          .select({
            id: entityReferences.id,
            entityId: entityReferences.entityId,
            assetId: entityReferences.assetId,
            enabled: entityReferences.enabled,
          })
          .from(entityReferences)
          .where(inArray(entityReferences.entityId, entityIds))
          .orderBy(asc(entityReferences.id))
      : []
  const refsByEntity = new Map<number, EntityRefLite[]>()
  for (const r of refRows) {
    const list = refsByEntity.get(r.entityId) ?? []
    list.push(r)
    refsByEntity.set(r.entityId, list)
  }
  const candidateAssetIds = new Set<number>()
  for (const r of refRows) candidateAssetIds.add(r.assetId)
  for (const e of entityRows) for (const id of parseNumArray(e.refAssetIds)) candidateAssetIds.add(id)
  const thumbAssetRows =
    candidateAssetIds.size > 0 ? await db.select().from(assets).where(inArray(assets.id, [...candidateAssetIds])) : []
  const thumbAssetById = new Map<number, Asset>(thumbAssetRows.map((a) => [a.id, a]))

  const items: AssetLibraryItem[] = []

  for (const e of entityRows) {
    if (!isEntityCategory(e.kind)) continue
    const refs = refsByEntity.get(e.id) ?? []
    const refAssetIds = parseNumArray(e.refAssetIds)
    const thumbIds = [
      ...refs.filter((r) => r.enabled === 1).map((r) => r.assetId),
      ...refs.map((r) => r.assetId),
      ...refAssetIds,
    ]
    let thumb: Asset | null = null
    for (const id of thumbIds) {
      const a = thumbAssetById.get(id)
      if (a && a.deletedAt == null) {
        thumb = a
        break
      }
    }
    items.push({
      kind: 'entity',
      id: e.id,
      category: e.kind,
      name: e.name,
      summary: e.summary,
      aliases: parseStrArray(e.aliases),
      asset: thumb ? toAssetLite(thumb) : null,
      variantCount: refs.length > 0 ? refs.length : new Set(refAssetIds).size,
      episodes: episodesOf(`entity:${e.id}`),
      updatedAt: e.updatedAt,
    })
  }

  for (const a of assetRows) {
    if (!isAssetCategory(a.kind)) continue
    items.push({
      kind: 'asset',
      id: a.id,
      category: a.kind,
      name: a.name,
      summary: a.prompt ?? null,
      aliases: [],
      asset: toAssetLite(a),
      variantCount: null,
      episodes: episodesOf(`asset:${a.id}`),
      updatedAt: a.updatedAt,
    })
  }

  items.sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id || a.kind.localeCompare(b.kind))

  const matchQ = (it: AssetLibraryItem): boolean => {
    if (!q) return true
    if (it.name.toLowerCase().includes(q)) return true
    if ((it.summary ?? '').toLowerCase().includes(q)) return true
    return it.aliases.some((al) => al.toLowerCase().includes(q))
  }
  const matchEpisode = (it: AssetLibraryItem): boolean => {
    if (episode == null) return true
    return it.episodes.some((e) => e.episodeId === episode)
  }

  const categoryCounts = new Map<AssetLibraryCategory, number>(ASSET_LIBRARY_CATEGORIES.map((c) => [c.key, 0]))
  for (const it of items) {
    if (!matchQ(it) || !matchEpisode(it)) continue
    categoryCounts.set(it.category, (categoryCounts.get(it.category) ?? 0) + 1)
  }

  const episodeCounts = new Map<number, number>(episodeRows.map((e) => [e.id, 0]))
  for (const it of items) {
    if (!matchQ(it) || (category != null && it.category !== category)) continue
    for (const ref of it.episodes) {
      if (episodeCounts.has(ref.episodeId)) {
        episodeCounts.set(ref.episodeId, (episodeCounts.get(ref.episodeId) ?? 0) + 1)
      }
    }
  }

  const filtered = items.filter(
    (it) => matchQ(it) && matchEpisode(it) && (category == null || it.category === category),
  )
  const total = filtered.length
  const start = (page - 1) * ASSET_LIBRARY_PAGE_SIZE
  const pageItems = filtered.slice(start, start + ASSET_LIBRARY_PAGE_SIZE)

  return {
    categories: ASSET_LIBRARY_CATEGORIES.map((c) => ({
      key: c.key,
      label: c.label,
      count: categoryCounts.get(c.key) ?? 0,
    })),
    episodes: episodeRows.map((e) => ({
      episodeId: e.id,
      number: e.number,
      title: e.title,
      count: episodeCounts.get(e.id) ?? 0,
    })),
    items: pageItems,
    total,
    page,
    pageSize: ASSET_LIBRARY_PAGE_SIZE,
  }
}

export interface AssetLibraryExportItem {
  kind: 'entity' | 'asset'
  id: number
}

export interface AssetLibraryExportResult {
  asset: Asset
  stats: { packed: number; skipped: number }
}

function digest(s: string | null | undefined, max = 100): string | null {
  const t = (s ?? '').trim()
  if (!t) return null
  return t.length > max ? t.slice(0, max) : t
}

function uniqueEntryName(used: Set<string>, name: string): string {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let i = 1
  let candidate = `${stem}-${i}${ext}`
  while (used.has(candidate)) {
    i += 1
    candidate = `${stem}-${i}${ext}`
  }
  used.add(candidate)
  return candidate
}

interface ResolvedFile {
  absPath: string
  size: number
  ext: string
}

function resolveAssetFile(a: Asset | undefined): { file?: ResolvedFile; reason?: string } {
  if (!a) return { reason: '资产不存在' }
  if (a.deletedAt != null) return { reason: '资产已删除' }
  if (!a.relPath) return { reason: '资产无本地文件' }
  const absPath = absPathOf(a.relPath)
  if (!existsSync(absPath)) return { reason: '资产文件缺失' }
  let size = 0
  try {
    size = statSync(absPath).size
  } catch {
    return { reason: '资产文件读取失败' }
  }
  const ext = (a.ext ?? extname(a.relPath).slice(1)) || 'bin'
  return { file: { absPath, size, ext } }
}

/** 资产库批量导出：实体导出启用中的形象参考图（无分层行回退扁平 refAssetIds），资产导出自身文件 */
export async function exportAssetLibrary(
  projectId: number,
  rawItems: AssetLibraryExportItem[],
): Promise<AssetLibraryExportResult> {
  const deduped = new Map<string, AssetLibraryExportItem>()
  for (const it of rawItems) deduped.set(`${it.kind}:${it.id}`, it)
  const items = [...deduped.values()]
  const used = new Set<string>()
  const zipItems: Array<{ name: string; absPath: string }> = []
  const manifestFiles: Array<Record<string, unknown>> = []
  const manifestSkipped: Array<Record<string, unknown>> = []

  const addAsset = (meta: { kind: string; id: number; assetId: number }, a: Asset, displayName: string): void => {
    const resolved = resolveAssetFile(a)
    if (!resolved.file) {
      manifestSkipped.push({ ...meta, name: displayName, reason: resolved.reason })
      return
    }
    const name = uniqueEntryName(used, `${displayName}.${resolved.file.ext}`)
    zipItems.push({ name, absPath: resolved.file.absPath })
    manifestFiles.push({
      ...meta,
      name,
      size: resolved.file.size,
      prompt: digest(a.prompt),
    })
  }

  const entityIds = items.filter((i) => i.kind === 'entity').map((i) => i.id)
  const assetIds = items.filter((i) => i.kind === 'asset').map((i) => i.id)
  const refRows =
    entityIds.length > 0
      ? await db
          .select()
          .from(entityReferences)
          .where(inArray(entityReferences.entityId, entityIds))
          .orderBy(asc(entityReferences.id))
      : []
  const refsByEntity = new Map<number, typeof refRows>()
  for (const r of refRows) {
    const list = refsByEntity.get(r.entityId) ?? []
    list.push(r)
    refsByEntity.set(r.entityId, list)
  }
  const entityRows = entityIds.length > 0 ? await db.select().from(characters).where(inArray(characters.id, entityIds)) : []
  const entityById = new Map(entityRows.map((e) => [e.id, e]))
  const allAssetIds = new Set<number>([...assetIds, ...refRows.filter((r) => r.enabled === 1).map((r) => r.assetId)])
  for (const e of entityRows) for (const id of parseNumArray(e.refAssetIds)) allAssetIds.add(id)
  const assetRows = allAssetIds.size > 0 ? await db.select().from(assets).where(inArray(assets.id, [...allAssetIds])) : []
  const assetById = new Map(assetRows.map((a) => [a.id, a]))

  for (const it of items) {
    if (it.kind === 'asset') {
      const a = assetById.get(it.id)
      if (!a || a.projectId !== projectId) {
        manifestSkipped.push({ kind: 'asset', id: it.id, reason: '资产不存在或不属于该项目' })
        continue
      }
      addAsset({ kind: 'asset', id: it.id, assetId: a.id }, a, `asset-${a.id}-${sanitizeName(a.name)}`)
      continue
    }
    const e = entityById.get(it.id)
    if (!e || (e.projectId != null && e.projectId !== projectId)) {
      manifestSkipped.push({ kind: 'entity', id: it.id, reason: '实体不存在或不属于该项目' })
      continue
    }
    const refs = refsByEntity.get(e.id) ?? []
    const enabledIds = [...new Set(refs.filter((r) => r.enabled === 1).map((r) => r.assetId))]
    const fallbackIds = [...new Set(parseNumArray(e.refAssetIds))]
    const ids = enabledIds.length > 0 ? enabledIds : fallbackIds
    if (ids.length === 0) {
      manifestSkipped.push({ kind: 'entity', id: e.id, name: e.name, reason: '实体无参考资产' })
      continue
    }
    for (const assetId of ids) {
      const a = assetById.get(assetId)
      if (!a) {
        manifestSkipped.push({ kind: 'entity', id: e.id, assetId, name: e.name, reason: '资产不存在' })
        continue
      }
      addAsset({ kind: 'entity', id: e.id, assetId: a.id }, a, `entity-${e.id}-${sanitizeName(e.name)}-${a.id}-${sanitizeName(a.name)}`)
    }
  }

  const manifest = {
    version: 1,
    project: { id: projectId },
    generatedAt: Date.now(),
    files: manifestFiles,
    skipped: manifestSkipped,
  }
  const manifestData = new TextEncoder().encode(JSON.stringify(manifest, null, 2))

  const projectRow = (await db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).limit(1))[0]
  const projectName = projectRow?.name ?? `project-${projectId}`
  ensureProjectDirs(projectId)
  const zipName = `${sanitizeName(projectName)}-assets-${Date.now()}.zip`
  const relPath = join(String(projectId), 'exports', sanitizeName(zipName))
  const absFinal = absPathOf(relPath)
  const absTmp = `${absFinal}.tmp-${Date.now()}`
  try {
    await writeZipStream(absTmp, manifestData, zipItems)
    renameSync(absTmp, absFinal)
  } catch (err) {
    try {
      if (existsSync(absTmp)) unlinkSync(absTmp)
    } catch {
      /* 清理失败不覆盖原始错误 */
    }
    throw err
  }
  const fileSize = statSync(absFinal).size
  const asset = await registerAsset(projectId, {
    kind: 'archive',
    purpose: 'asset_library_export',
    name: zipName,
    relPath,
    mime: 'application/zip',
    ext: 'zip',
    fileSize,
    params: {
      itemCount: items.length,
      fileCount: zipItems.length,
      skipped: manifestSkipped.length,
    },
  })
  return { asset, stats: { packed: zipItems.length, skipped: manifestSkipped.length } }
}
