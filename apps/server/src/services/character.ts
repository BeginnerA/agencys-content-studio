import { and, eq, isNull, or } from 'drizzle-orm'
import { db } from '../db'
import { characters, type CharacterRow } from '../db/schema'
import { recordEntityVersion, type VersionSource } from './provenance'
import { attachDerivedRefs, hasEntityRefRows } from './entity-references'
import { findEntityNameMatch, lookupEntity, type EntityNameMatch } from './entity-name'
import { parseJsonColumn } from './json-column'

/**
 * 角色库服务（泛化为实体素材库：kind 多态 character|scene|prop）。
 * 一致性锚定档案（appearance/negative/voice/refAssetIds）。
 * 索引键 = name 与 aliases 各项（原样精确匹配；英文别名兜底 toLowerCase）；同名时项目行覆盖全局行。
 * 全部为小数据量全表查询（单机百条级）。
 */

export type EntityKind = 'character' | 'scene' | 'prop'

/** 实体类型全集（路由/服务校验复用） */
export const ENTITY_KINDS = ['character', 'scene', 'prop'] as const

/** 名称冲突错误：写侧查重命中既有行且按调用语义不得静默并入（createOnly 撞任意命中、非 createOnly 撞等价命中） */
export class EntityConflictError extends Error {
  constructor(public match: EntityNameMatch, message: string) {
    super(message)
    this.name = 'EntityConflictError'
  }
}

/** 实体索引：kind 限定（项目域 + 全局行 → Map（name/aliases → 行））；供 ai_image 注入与 tts 声线链复用。
 * projectId=null → 仅全局域行（全局实体按名挂图用，不遮蔽进项目私有行）。 */
export async function loadEntityIndex(projectId: number | null, kind: EntityKind = 'character'): Promise<Map<string, CharacterRow>> {
  const rows = await db
    .select()
    .from(characters)
    .where(
      and(
        eq(characters.kind, kind),
        projectId === null ? isNull(characters.projectId) : or(eq(characters.projectId, projectId), isNull(characters.projectId)),
      ),
    )
  const index = new Map<string, CharacterRow>()
  // 全局先入、项目后入 → 同名时项目行覆盖（项目优先）
  const globalRows = rows.filter((x) => x.projectId === null)
  const projectRows = projectId === null ? [] : rows.filter((x) => x.projectId === projectId)
  for (const r of [...globalRows, ...projectRows]) {
    putKeys(index, r)
  }
  return index
}

/** 单实体查询（name 含别名命中；kind 限定）；projectId=null → 仅全局域行 */
export async function findEntity(projectId: number | null, name: string, kind: EntityKind = 'character'): Promise<CharacterRow | null> {
  const index = await loadEntityIndex(projectId, kind)
  return lookupEntity(index, name) ?? null
}

/** 具名 upsert（kind 分派）：写侧查重与读侧同用实体名等价口径（限定 ↔ 裸名）。
 * - 逐字命中（name/别名，大小写不敏感）→ 更新非空字段（保 id、保未传字段；aliases/refAssetIds 并集去重； states 非空覆盖）；
 * - 仅有等价命中（如填裸名撞带括号限定行）→ 抛 EntityConflictError 拒绝静默并入（避免同域双行让读侧遮蔽权随 updatedAt 漂移）；
 * - createOnly=true（新建入口）→ 任意命中都拒绝并回带既有行信息，由界面明确提示改为编辑或换名；
 * - 无命中 → 插入，created=true。
 * refAssetIds 在更新分支走分层真源：已有分层登记行的实体改由 entity_references 描述参考集，扁平列只是派生列。 */
export async function upsertEntity(p: {
  projectId: number | null
  kind?: EntityKind
  name: string
  aliases?: string[]
  summary?: string | null
  appearance?: string | null
  negative?: string | null
  voice?: string | null
  /** [B③] 自然语言声线描述（仅展示/审计，不进 TTS 声链） */
  voiceDesc?: string | null
  /** 状态变体（「{剧情节点}：{状态短语}」字符串数组；非空覆盖写） */
  states?: string[]
  refAssetIds?: number[]
  meta?: Record<string, unknown>
  /** 新建入口语义：命中既有行（任意方式）时拒绝而不是更新既有行 */
  createOnly?: boolean
}): Promise<{ id: number; created: boolean }> {
  const now = Date.now()
  const kind = p.kind ?? 'character'
  const scopeCond = and(
    eq(characters.kind, kind),
    p.projectId === null ? isNull(characters.projectId) : eq(characters.projectId, p.projectId),
  )
  const rows = await db.select().from(characters).where(scopeCond)
  const match = findEntityNameMatch(rows, p.name)
  if (match && p.createOnly) {
    throw new EntityConflictError(match, conflictMessage(p.name, match))
  }
  if (match && match.matchedBy === 'equivalent') {
    throw new EntityConflictError(match, conflictMessage(p.name, match))
  }
  const hit = match?.row
  if (hit) {
    const patch: Record<string, unknown> = { updatedAt: now }
    if (p.aliases && p.aliases.length > 0) patch['aliases'] = JSON.stringify([...new Set([...safeArr(hit.aliases), ...p.aliases])])
    if (p.summary) patch['summary'] = p.summary
    if (p.appearance) patch['appearance'] = p.appearance
    if (p.negative) patch['negative'] = p.negative
    if (p.voice) patch['voice'] = p.voice
    if (p.voiceDesc) patch['voiceDesc'] = p.voiceDesc
    if (p.states && p.states.length > 0) patch['states'] = JSON.stringify(p.states)
    const wantedRefs = p.refAssetIds ?? []
    // 分层行存在时扁平列只是派生列：直写它不参与出图取用，且会被下一次分层写整体覆盖（等于白写）。
    // 未分层实体保持旧的「并集直写扁平列」语义；已分层实体在下面改走真源入口。
    const refsLayered = wantedRefs.length > 0 ? await hasEntityRefRows(hit.id) : false
    if (wantedRefs.length > 0 && !refsLayered) {
      patch['refAssetIds'] = JSON.stringify([...new Set([...safeArrNum(hit.refAssetIds), ...wantedRefs])])
    }
    if (p.meta) patch['meta'] = JSON.stringify(p.meta)
    await db.update(characters).set(patch).where(eq(characters.id, hit.id))
    // 仅当有实质字段变更时记版本（避免空 upsert 污染版本链）
    if (Object.keys(patch).length > 1) {
      await recordEntityVersion({ entityId: hit.id, projectId: p.projectId, source: 'edit', label: p.name })
    }
    if (refsLayered) await attachDerivedRefs(hit.id, wantedRefs, 'edit', p.projectId)
    return { id: hit.id, created: false }
  }
  const inserted = (
    await db
      .insert(characters)
      .values({
        projectId: p.projectId,
        kind,
        name: p.name,
        aliases: JSON.stringify(p.aliases ?? []),
        summary: p.summary ?? null,
        appearance: p.appearance ?? null,
        negative: p.negative ?? null,
        voice: p.voice ?? null,
        voiceDesc: p.voiceDesc ?? null,
        states: JSON.stringify(p.states ?? []),
        refAssetIds: JSON.stringify(p.refAssetIds ?? []),
        meta: JSON.stringify(p.meta ?? {}),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
  )[0]!
  // 新建实体登记初始版本（baseline）
  await recordEntityVersion({ entityId: inserted.id, projectId: p.projectId, source: 'baseline', label: p.name })
  return { id: inserted.id, created: true }
}

/** 参考图挂接（kind 限定）：与已有参考集并集后更新，返回新增数量（未命中实体 / 无新增 → 0）。
 * 有新增时记实体版本（source 由调用上下文区分上传/生成）。projectId=null → 命中全局域行。
 * 分层登记已存在的实体由 attachDerivedRefs 改写成真源（见 entity-references 服务的派生列说明）。 */
export async function attachRefAssets(
  projectId: number | null,
  name: string,
  assetIds: number[],
  kind: EntityKind = 'character',
  source: VersionSource = 'edit',
): Promise<number> {
  const row = await findEntity(projectId, name, kind)
  if (!row || assetIds.length === 0) return 0
  return attachRefAssetsById(row.id, assetIds, source, projectId)
}

/** 按实体行 id 直接挂接（上传/联动通道已持有行 id，免按名解析——避免同名项目行遮蔽全局行）。
 * 实现收口在 attachDerivedRefs：未分层实体保持「并集写扁平列 + 记版本」的既有语义，
 * 已分层实体写 entity_references 基准行后派生同步（直写派生列会被下一次分层写覆盖，等于丢数据）。 */
export async function attachRefAssetsById(
  entityId: number,
  assetIds: number[],
  source: VersionSource = 'edit',
  projectId: number | null = null,
): Promise<number> {
  if (assetIds.length === 0) return 0
  return attachDerivedRefs(entityId, assetIds, source, projectId)
}

// ---- 兼容委托：旧签名保留（kind 恒为 character）；probe-m3 / tts 链 / 存量调用零改动 ----

/** 角色索引（旧签名）：等价 loadEntityIndex(projectId, 'character') */
export async function loadCharacterIndex(projectId: number): Promise<Map<string, CharacterRow>> {
  return loadEntityIndex(projectId, 'character')
}

/** 单角色查询（旧签名）：等价 findEntity(projectId, name, 'character') */
export async function findCharacter(projectId: number, name: string): Promise<CharacterRow | null> {
  return findEntity(projectId, name, 'character')
}

/** 具名 upsert（旧签名）：等价 upsertEntity({ ...p, kind: 'character' }) */
export async function upsertCharacter(p: {
  projectId: number | null
  name: string
  aliases?: string[]
  summary?: string | null
  appearance?: string | null
  negative?: string | null
  voice?: string | null
  /** [B③] 自然语言声线描述（透传 upsertEntity） */
  voiceDesc?: string | null
  /** 状态变体（透传 upsertEntity） */
  states?: string[]
  refAssetIds?: number[]
  meta?: Record<string, unknown>
}): Promise<{ id: number; created: boolean }> {
  return upsertEntity({ ...p, kind: 'character' })
}

/** 写侧名称冲突文案：区分同名/别名/等价三种命中，带既有行名称与编号供界面直接展示 */
function conflictMessage(name: string, match: EntityNameMatch): string {
  const row = match.row
  if (match.matchedBy === 'name') {
    return `同域已存在同名素材「${row.name}」（#${row.id}），未新建；请直接编辑该素材或换名`
  }
  if (match.matchedBy === 'alias') {
    return `名称「${name}」命中既有素材「${row.name}」（#${row.id}）的别名，未新建；请直接编辑该素材或换名`
  }
  return `名称「${name}」与既有素材「${row.name}」（#${row.id}）按限定/裸名等价，拒绝静默并入；请直接编辑该素材或换名`
}

function putKeys(index: Map<string, CharacterRow>, r: CharacterRow): void {
  index.set(r.name, r)
  index.set(r.name.toLowerCase(), r)
  for (const a of safeArr(r.aliases)) {
    index.set(a, r)
    index.set(a.toLowerCase(), r)
  }
}

/**
 * 实体别名字符串数组读取（坏 JSON/非数组 → []）。
 * 解析走统一读法，本函数只留数组形状判定与逐项清洗（与迁移前逐位一致）。
 */
function safeArr(s: string): string[] {
  const v = parseJsonColumn<unknown>(s, null)
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** 实体引用素材 id 数组读取（坏 JSON/非数组 → []；仅留正整数） */
function safeArrNum(s: string): number[] {
  const v = parseJsonColumn<unknown>(s, null)
  return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
}
