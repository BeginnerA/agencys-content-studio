/**
 * ai_video 首帧与参考图相关的能力判定与注入规划辅助。
 * 自 ai-video 主文件拆出（逐字搬移，行为不变）：首帧/参考图能力判定、shotFirstFrameOf、
 * collectSetRefAssetIds、planVideoRefs，以及仅供本文件内用的 lookupEntity / parseNumArr。
 */
import { getVideoAdapter } from '../../adapters/video'
import { resolveEndpoint } from '../../adapters/provider'
import type { CharacterRow } from '../../db/schema'
import type { VideoShotSpec as ShotSpec } from './ai-video/types'

/** 首帧能力判定（入队前 resolve 一次）：端点/适配器不可用 → 'none'（不阻断主线） */
async function videoFirstFrameCapability(provider?: string): Promise<'none' | 'base64' | 'as-reference'> {
  try {
    const endpoint = await resolveEndpoint('video', provider)
    return getVideoAdapter(endpoint.providerKey).firstFrame ?? 'none'
  } catch {
    return 'none'
  }
}

/** 参考图能力判定（入队前 resolve 一次）：端点/适配器不可用 → 'none' */
async function videoReferenceCapability(provider?: string): Promise<'none' | 'base64'> {
  try {
    const endpoint = await resolveEndpoint('video', provider)
    return getVideoAdapter(endpoint.providerKey).referenceImages ?? 'none'
  } catch {
    return 'none'
  }
}

/** 分镜直通首帧资产读取（正整数校验；无效 → null，回退 gen_frames 索引） */
export function shotFirstFrameOf(shot: ShotSpec): number | null {
  const v = shot.first_frame_asset_id
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null
}

/**
 * 本镜场景/道具参考图收集（纯函数，任务 params.setRefAssetIds 快照源）：
 * 场景（location 命中行 → refAssetIds[0]，≤1）→ 道具（props 顺序首个命中行 → refAssetIds[0]，≤1）；
 * 保序去重，总量 ≤2（镜像 ai_image 场景/道具段；角色参考图不参与——视频侧由首帧承载）。
 */
export function collectSetRefAssetIds(
  shot: ShotSpec,
  sceneIndex: Map<string, CharacterRow>,
  propIndex: Map<string, CharacterRow>,
): number[] {
  const ids: number[] = []
  const loc = typeof shot.location === 'string' ? shot.location.trim() : ''
  if (loc) {
    const row = lookupEntity(sceneIndex, loc)
    const id = row ? parseNumArr(row.refAssetIds)[0] : undefined
    if (id !== undefined) ids.push(id)
  }
  for (const raw of shot.props ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const row = lookupEntity(propIndex, raw.trim())
    const id = row ? parseNumArr(row.refAssetIds)[0] : undefined
    if (id !== undefined) {
      if (!ids.includes(id)) ids.push(id)
      break
    }
  }
  return ids
}

/**
 * 视频参考图注入决策（纯函数，供探针断言；首帧优先为产品决策——规避 Wan 帧/参考互斥）：
 * - refCap 非 base64 或 setRefIds 空 → 不注入；
 * - 有首帧图 → 不注入（frame_first：首帧已承载视觉一致性）；
 * - 无首帧图 → 注入全部（ok）。
 */
export function planVideoRefs(p: {
  hasFirstFrame: boolean
  setRefIds: number[]
  refCap: 'none' | 'base64'
}): { inject: number[]; reason: 'ok' | 'frame_first' | 'no_cap' | 'none' } {
  if (p.setRefIds.length === 0) return { inject: [], reason: 'none' }
  if (p.refCap !== 'base64') return { inject: [], reason: 'no_cap' }
  if (p.hasFirstFrame) return { inject: [], reason: 'frame_first' }
  return { inject: p.setRefIds, reason: 'ok' }
}

/** 名称/别名命中（原样精确 + 小写兜底；与 ai_image lookupCharacter 同口径） */
function lookupEntity(index: Map<string, CharacterRow>, name: string): CharacterRow | null {
  return index.get(name) ?? index.get(name.toLowerCase()) ?? null
}

function parseNumArr(s: string): number[] {
  try {
    const v = JSON.parse(s) as unknown
    return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
  } catch {
    return []
  }
}

export { videoFirstFrameCapability, videoReferenceCapability }
