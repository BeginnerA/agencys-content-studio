import type { CharacterRow } from '../../../db/schema'
import { lookupEntity } from '../../../services/entity-name'
import { matchStateEntry } from '../../../services/state-match'
import type { ShotSpec } from './types'

/** 实体索引查询：精确优先，未命中按「限定名 ↔ 裸名」归一兜底（见 services/entity-name） */
function lookupCharacter(index: Map<string, CharacterRow>, name: string): CharacterRow | undefined {
  return lookupEntity(index, name)
}

/**
 * 角色锚定注入（纯函数，供探针直接 import 断言）：
 * 逐镜按 shot.characters 命中角色库 → prompt 追加「角色锚定（{name}）：{appearance}」
 * 与（有 negative 时）「必须剔除：{negative}」；未命中角色名 → missing；
 * 返回新数组（不修改入参）；injected = 实际被注入的镜数。
 */
export function injectCharacterAnchors(
  shots: ShotSpec[],
  index: Map<string, CharacterRow>,
): { shots: ShotSpec[]; injected: number; missing: string[] } {
  const missing: string[] = []
  let injected = 0
  const out = shots.map((shot) => {
    const names = Array.isArray(shot.characters)
      ? shot.characters.filter((n) => typeof n === 'string' && !!n.trim())
      : []
    if (names.length === 0) return shot
    const bits: string[] = []
    for (const raw of names) {
      const row = lookupCharacter(index, raw.trim())
      if (!row) {
        missing.push(raw.trim())
        continue
      }
      if (row.appearance) bits.push(`角色锚定（${row.name}）：${row.appearance}`)
      if (row.negative) bits.push(`必须剔除：${row.negative}`)
    }
    if (bits.length === 0) return shot
    injected += 1
    return { ...shot, image_prompt: `${shot.image_prompt.trim()}\n${bits.join('\n')}` }
  })
  return { shots: out, injected, missing }
}

/**
 * 角色状态锚定注入（纯函数，供探针直接 import 断言）：
 * 逐镜按 shot.characters 命中角色库 → 取该行 states 中命中条目（**多条命中取数组最后一条**：数组序即时间序，后覆盖前）
 * → 追加「状态锚定（{角色名}·{节点}）：{状态短语}」到 image_prompt；details = 逐条注入明细（供日志）。
 * 无 characters / 实体无 states / 无命中 / 短语为空 → 该镜原样返回；全零注入 → 返回入参数组引用（零 diff）。
 */
export function injectStateAnchors(
  shots: ShotSpec[],
  index: Map<string, CharacterRow>,
  episode?: number,
): { shots: ShotSpec[]; injected: number; details: string[] } {
  const details: string[] = []
  let injected = 0
  const out = shots.map((shot) => {
    const names = Array.isArray(shot.characters)
      ? shot.characters.filter((n) => typeof n === 'string' && !!n.trim())
      : []
    if (names.length === 0) return shot
    const scene = typeof shot.scene === 'number' && Number.isFinite(shot.scene) ? shot.scene : undefined
    const text = [shot.id, shot.location ?? '', shot.image_prompt].join(' ')
    const bits: string[] = []
    for (const raw of names) {
      const row = lookupCharacter(index, raw.trim())
      if (!row) continue // 未命中角色由角色锚定段报告，此处静默
      let best: { node: string; phrase: string } | null = null
      for (const entry of parseStrArr(row.states)) {
        const m = matchStateEntry(entry, { scene, episode, text })
        if (m.hit && m.phrase) best = { node: m.node, phrase: m.phrase } // 后覆盖前
      }
      if (!best) continue
      bits.push(`状态锚定（${row.name}·${best.node}）：${best.phrase}`)
      details.push(`${shot.id} ${row.name}「${best.node}」→ ${best.phrase}`)
    }
    if (bits.length === 0) return shot
    injected += 1
    return { ...shot, image_prompt: `${shot.image_prompt.trim()}\n${bits.join('\n')}` }
  })
  if (injected === 0) return { shots, injected: 0, details: [] }
  return { shots: out, injected, details }
}

/**
 * 场景/道具锚定注入（纯函数，供探针直接 import 断言）：
 * shot.location 命中场景库 → 追加「场景锚定（{name}）：{appearance}」（+「必须剔除：{negative}」）；
 * shot.props[] 逐项命中道具库 → 追加「道具锚定（{name}）：{appearance}」（+ 必须剔除）；
 * 未命中名进 missing；返回新数组（不修改入参）。
 */
export function injectSetAnchors(
  shots: ShotSpec[],
  sceneIndex: Map<string, CharacterRow>,
  propIndex: Map<string, CharacterRow>,
): { shots: ShotSpec[]; sceneInjected: number; propInjected: number; missing: string[] } {
  const missing: string[] = []
  let sceneInjected = 0
  let propInjected = 0
  const out = shots.map((shot) => {
    const bits: string[] = []
    let sceneHit = false
    const loc = typeof shot.location === 'string' ? shot.location.trim() : ''
    if (loc) {
      const row = lookupCharacter(sceneIndex, loc)
      if (row) {
        const before = bits.length
        if (row.appearance) bits.push(`场景锚定（${row.name}）：${row.appearance}`)
        if (row.negative) bits.push(`必须剔除：${row.negative}`)
        sceneHit = bits.length > before
      } else {
        missing.push(loc)
      }
    }
    let propHit = false
    for (const raw of shot.props ?? []) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const row = lookupCharacter(propIndex, raw.trim())
      if (!row) {
        missing.push(raw.trim())
        continue
      }
      const before = bits.length
      if (row.appearance) bits.push(`道具锚定（${row.name}）：${row.appearance}`)
      if (row.negative) bits.push(`必须剔除：${row.negative}`)
      if (bits.length > before) propHit = true
    }
    if (bits.length === 0) return shot
    if (sceneHit) sceneInjected += 1
    if (propHit) propInjected += 1
    return { ...shot, image_prompt: `${shot.image_prompt.trim()}\n${bits.join('\n')}` }
  })
  return { shots: out, sceneInjected, propInjected, missing }
}

/**
 * 本镜命中实体 id（不改纯函数派生）：characters 命中 + location 命中 + props 命中 → characters.id 集（去重）。
 * 供快照记录实体版本指针（编辑角色/场景/道具外观 → 下游命中的镜可报）。
 */
export function matchedEntityIds(
  shot: ShotSpec,
  indexes: { characters: Map<string, CharacterRow>; scenes: Map<string, CharacterRow>; props: Map<string, CharacterRow> },
): number[] {
  const ids: number[] = []
  const add = (row: CharacterRow | undefined): void => {
    if (row && !ids.includes(row.id)) ids.push(row.id)
  }
  for (const raw of shot.characters ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    add(lookupCharacter(indexes.characters, raw.trim()))
  }
  const loc = typeof shot.location === 'string' ? shot.location.trim() : ''
  if (loc) add(lookupCharacter(indexes.scenes, loc))
  for (const raw of shot.props ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    add(lookupCharacter(indexes.props, raw.trim()))
  }
  return ids
}

/**
 * 风格锚定注入（纯函数）：snippet 非空 → 逐镜 image_prompt 尾追「视觉风格：{snippet}」；
 * 空/未绑定 → 原样返回（同一引用，零注入）。
 */
export function injectStyleAnchor(shots: ShotSpec[], snippet: string | null): ShotSpec[] {
  const s = typeof snippet === 'string' ? snippet.trim() : ''
  if (!s) return shots
  return shots.map((shot) => ({ ...shot, image_prompt: `${shot.image_prompt.trim()}\n视觉风格：${s}` }))
}

/** 字符串数组列（states/aliases 等 JSON 文本）宽容解析：非数组/坏 JSON → []；剔空白项 */
function parseStrArr(s: string): string[] {
  try {
    const v = JSON.parse(s) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []
  } catch {
    return []
  }
}
