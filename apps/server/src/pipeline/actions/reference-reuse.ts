import type { CharacterRow } from '../../db/schema'
import { isBaselineIdentityShot, lookupEntity, entityNamesEquivalent } from '../../services/entity-name'

/**
 * 参考图复用判定纯函数集（定妆照 / 场景 / 道具参考图「智能判断是否需要重新生成」的确定性依据）。
 * 与出图能力（provider refCap）解耦：复用只是把库内既有资产 id 透传为步产物，不涉及任何出图请求。
 * 全部为纯函数（零 DB / 零网络），供探针直接 import 断言。
 */

/** 实体索引集合（角色 / 场景 / 道具三库；与 ai_image 注入链同一 loadEntityIndex 源） */
type EntityIndexes = {
  characters: Map<string, CharacterRow>
  scenes: Map<string, CharacterRow>
  props: Map<string, CharacterRow>
}

/** 复用判定所需的镜头最小形（与 ShotSpec 结构兼容，纯函数只读这几项） */
type ReuseShot = {
  id: string
  characters?: string[]
  location?: string
  props?: string[]
  category?: string
}

/** 索引查询：精确优先，未命中按「限定名 ↔ 裸名」归一兜底（见 services/entity-name） */
const lookupRow = (index: Map<string, CharacterRow>, name: string): CharacterRow | undefined => lookupEntity(index, name)

/** 实体行库内已有参考图首张 id（无行 / 无 refAssetIds → undefined） */
const firstExistingRef = (row: CharacterRow | undefined): number | undefined =>
  row ? parseNumArr(row.refAssetIds)[0] : undefined

/** JSON 数字数组列宽容解析：非数组/坏 JSON/非正整数 → 剔除 */
function parseNumArr(s: string): number[] {
  try {
    const v = JSON.parse(s) as unknown
    return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
  } catch {
    return []
  }
}

/**
 * 定妆照身份锚定映射（纯函数）：
 * 参考图资产名（去末段扩展名 → trim → 小写）与镜头 id、镜头 characters 列表（角色名，同源归一）匹配；
 * 返回「镜头 id → 身份参考图资产 id」映射（命中才收录；同镜同名多处命中取先命中的名称；同名多资产取首个）。
 *
 * 两条通道都要认：角色设定图的镜头 id 就是角色名，而口播/剧情分镜的镜头 id 是 S1 这类序号、
 * 角色名写在 characters 里。只比镜头 id 会让「文件名=角色名」上传的定妆照在分镜类步骤永远挂不上。
 *
 * 名称全不命中时的单人物兜底：只有一张底图、且整批镜头里没有出现第二个角色名，这张图就是本期出镜人本身
 * （手机/相机导出的原名如 ys.jpg 与分镜里的「主播」天然对不上，要求改名才生效等于让「上传底图」这个动作失效）。
 * 多角色名或多多张底图时不兜底——那种情况下一张图绑到所有人会直接把两个角色画成同一张脸。
 *
 * 精确同名之后还有一层「限定 ↔ 裸名」兜底：角色登记名常带尾部限定（小小杨（6个月）），分镜却写裸名（小小杨），
 * 只比字面会让这张定妆照永远挂不上。兜底沿用实体名的等价口径，不同限定之间（6个月 / 1岁）不互相冒充。
 */
export function buildIdentityRefMap(
  refAssets: Array<{ id: number; name: string }>,
  shots: Array<{ id: string; characters?: string[] }>,
): Map<string, number> {
  const stems = refAssets.map((a) => a.name.replace(/\.[^.]+$/, '').trim())
  const byChar = new Map<string, number>()
  for (const [i, stem] of stems.entries()) {
    const key = stem.toLowerCase()
    if (key && !byChar.has(key)) byChar.set(key, refAssets[i]!.id)
  }
  /** 等价兜底：按资产原序取首个等价名，避免两张限定底图抢同一裸名时结果随输入序漂移 */
  const equivalentRefId = (name: string): number | undefined => {
    for (const [i, stem] of stems.entries()) if (stem && entityNamesEquivalent(stem, name)) return refAssets[i]!.id
    return undefined
  }
  const out = new Map<string, number>()
  for (const s of shots) {
    const names = [String(s.id), ...(Array.isArray(s.characters) ? s.characters : [])]
    for (const n of names) {
      const raw = String(n).trim()
      if (!raw) continue
      const id = byChar.get(raw.toLowerCase()) ?? equivalentRefId(raw)
      if (id !== undefined) {
        out.set(s.id, id)
        break
      }
    }
  }
  if (out.size > 0 || refAssets.length !== 1 || shots.length === 0) return out
  const characters = new Set(
    shots.flatMap((s) => (Array.isArray(s.characters) ? s.characters : []).map((n) => String(n).trim()).filter(Boolean)),
  )
  if (characters.size > 1) return out
  for (const s of shots) out.set(s.id, refAssets[0]!.id)
  return out
}

/**
 * 库内已有参考图复用映射（纯函数，auto 模式核心判定）：
 * 逐镜取「该镜头主实体在角色 / 场景 / 道具库内已有的首张参考图 asset id」：
 * - 有 characters（定妆照镜：characters=[角色名]）→ 角色库首名命中；
 * - category=scene → 场景库按 shot.id 命中；category=prop → 道具库按 shot.id 命中；
 * - 二者皆不中时回退：location→场景库、props 首项→道具库（分镜式镜头兜底）；
 * 仅取库内实体行 refAssetIds，**不含**画布 ref_asset_ids、不含 identity 上传图；
 * 无命中（新角色 / 库里无图）→ 不入表（该镜头照常生成）。返回「镜头 id → 可复用 asset id」。
 */
export function pickExistingRefs(
  shots: ReuseShot[],
  indexes: EntityIndexes,
): Map<string, number> {
  const out = new Map<string, number>()
  for (const shot of shots) {
    const names = (Array.isArray(shot.characters) ? shot.characters : [])
      .filter((n): n is string => typeof n === 'string' && !!n.trim())
      .map((n) => n.trim())
    let id: number | undefined
    // 1) 定妆照：仅基准身份镜头（镜头 id 即角色名 / 与角色同名）复用既有定妆照；
    //    带场景限定（如「小小杨·梦境」）属状态变体，须以既有定妆照为参考重新生成。
    if (names.length > 0) {
      const row = lookupRow(indexes.characters, names[0]!)
      if (row && isBaselineIdentityShot(shot.id, names, row.name)) id = firstExistingRef(row)
    }
    // 2) 场景/道具参考图：按 category 定向名称库（shot.id = 名称逐字）
    if (id === undefined && shot.category === 'scene') id = firstExistingRef(lookupRow(indexes.scenes, String(shot.id).trim()))
    if (id === undefined && shot.category === 'prop') id = firstExistingRef(lookupRow(indexes.props, String(shot.id).trim()))
    // 3) 分镜式兜底：location→场景库、props 首项→道具库
    if (id === undefined) {
      const loc = typeof shot.location === 'string' ? shot.location.trim() : ''
      if (loc) id = firstExistingRef(lookupRow(indexes.scenes, loc))
    }
    if (id === undefined) {
      for (const raw of shot.props ?? []) {
        if (typeof raw !== 'string' || !raw.trim()) continue
        id = firstExistingRef(lookupRow(indexes.props, raw.trim()))
        if (id !== undefined) break
      }
    }
    if (id !== undefined) out.set(shot.id, id)
  }
  return out
}
