/**
 * 实体名归一口径（只用于匹配，不改任何显示名）。
 *
 * 现场背景：分镜与角色引用按用户/模型口语写裸名或状态名（「小小杨」「小小杨·梦境」），
 * 角色库实体却是带限定的登记名（「小小杨（6个月）」）。旧的精确/小写查表把二者当成陌生人：
 * 已有定妆照不复用而被重复生成，角色/状态/场景锚定也一并落空。
 *
 * 三层口径：
 *   foldEntityName   —— 全角括号/冒号归一 + 小写 + 空白折叠；
 *   baseEntityName   —— 再去掉尾部括号限定，并按 · / ・ / : 取主体名；
 *   entityNamesEquivalent —— 全等，或一方恰为另一方的主体名。
 * 只允许「限定 ↔ 裸名」互通：不同限定之间（夜晚/白天、6个月/1岁）绝不互相冒充，
 * 状态变体（·梦境）也只在匹配到主体实体后由上层决定如何出图。
 */
import type { CharacterRow } from '../db/schema'

/** 统一折叠：全角括号/冒号 → ASCII、小写、空白折叠。 */
export function foldEntityName(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw
    .trim()
    .toLowerCase()
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/【/g, '[')
    .replace(/】/g, ']')
    .replace(/：/g, ':')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 主体名：去掉尾部括号限定，再按 · / ・ / : 取第一段；剥空时回退折叠全名。 */
export function baseEntityName(raw: string): string {
  const folded = foldEntityName(raw)
  if (!folded) return ''
  const withoutQualifier = folded.replace(/\s*\([^()]*\)\s*$/, '').trim()
  const head = withoutQualifier.split(/[·・:]/)[0]!.trim()
  return head || folded
}

/** 等价：全等，或一方恰是另一方的主体名（限定名 ↔ 裸名）。 */
export function entityNamesEquivalent(a: string, b: string): boolean {
  const fa = foldEntityName(a)
  const fb = foldEntityName(b)
  if (!fa || !fb) return false
  if (fa === fb) return true
  return baseEntityName(a) === fb || fa === baseEntityName(b)
}

function aliasesOf(row: CharacterRow): string[] {
  try {
    const v = JSON.parse(row.aliases) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []
  } catch {
    return []
  }
}

function rowMatches(row: CharacterRow, name: string): boolean {
  return entityNamesEquivalent(row.name, name) || aliasesOf(row).some((alias) => entityNamesEquivalent(alias, name))
}

/** 项目行优先于全局行；同域取更新时间较新者（再以 id 兜底保持确定性）。 */
function preferredRow(candidate: CharacterRow, current: CharacterRow | undefined): boolean {
  if (!current) return true
  const candidateScoped = candidate.projectId !== null
  const currentScoped = current.projectId !== null
  if (candidateScoped !== currentScoped) return candidateScoped
  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt
  return candidate.id > current.id
}

/** 写侧查重命中类型：name/alias 为逐字（大小写不敏感）命中，equivalent 为「限定 ↔ 裸名」等价命中 */
export type EntityNameMatchKind = 'name' | 'alias' | 'equivalent'

export interface EntityNameMatch {
  row: CharacterRow
  matchedBy: EntityNameMatchKind
}

/** 逐字命中：名称或别名与入参全等（大小写不敏感） */
function exactMatchBy(row: CharacterRow, name: string): 'name' | 'alias' | null {
  const lower = name.toLowerCase()
  if (row.name === name || row.name.toLowerCase() === lower) return 'name'
  if (aliasesOf(row).some((alias) => alias === name || alias.toLowerCase() === lower)) return 'alias'
  return null
}

/**
 * 写侧查重：与读侧 lookupEntity 共用同一等价口径（限定 ↔ 裸名），但区分逐字命中与等价命中。
 * 逐字命中优先（同名/别名照旧走 upsert 更新）；仅有等价命中时交调用方决定拒绝，避免静默并入近名实体。
 */
export function findEntityNameMatch(rows: CharacterRow[], raw: string): EntityNameMatch | undefined {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return undefined
  let exact: EntityNameMatch | undefined
  let equivalent: EntityNameMatch | undefined
  for (const row of rows) {
    const by = exactMatchBy(row, name)
    if (by) {
      if (preferredRow(row, exact?.row)) exact = { row, matchedBy: by }
      continue
    }
    if (!rowMatches(row, name)) continue
    if (preferredRow(row, equivalent?.row)) equivalent = { row, matchedBy: 'equivalent' }
  }
  return exact ?? equivalent
}

/**
 * 实体索引查询：先按原样/小写直查（保持既有精确语义），未命中再按归一/主体名扫描唯一行。
 * 索引含全局与项目两域行；同一实体在索引里可能出现多条键，扫描按 id 去重。
 */
export function lookupEntity(index: Map<string, CharacterRow>, raw: string): CharacterRow | undefined {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return undefined
  const direct = index.get(name) ?? index.get(name.toLowerCase())
  if (direct) return direct
  let best: CharacterRow | undefined
  const seen = new Set<number>()
  for (const row of index.values()) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    if (!rowMatches(row, name)) continue
    if (preferredRow(row, best)) best = row
  }
  return best
}

/**
 * 基准身份镜头：镜头 id 本身就是角色名或实体登记名才算「同一个人的基准身份」。
 * 「小小杨·梦境」这类状态变体不算——它要出图，但必须拿同一实体的既有定妆照作参考。
 */
export function isBaselineIdentityShot(shotId: string, characterNames: readonly string[] = [], entityName?: string): boolean {
  const id = foldEntityName(shotId)
  if (!id) return false
  if (characterNames.some((name) => foldEntityName(name) === id)) return true
  return !!entityName && foldEntityName(entityName) === id
}
