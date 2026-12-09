/**
 * 循环补齐决策：该镜配音总长超过 clip 实测时才把段长改到配音时长，其余镜一律原样。
 * 映射键为分镜 shotId；只有具备 clip 实测的镜可判断（缺实测 → 保持原时长，交给后续估长语义）。
 * 与「motion 段长不拉伸」不冲突：不超长的镜仍取 clip 实测，超长镜靠画面循环铺满到台词结束。
 */
import { round3 } from './util'
import type { Segment } from './segments'

export const LOOP_FILL_EPS_SEC = 0.05

export interface LoopFillPlan {
  /** 逐镜时长（补齐镜已改为配音总长；未补齐镜保持入参值） */
  durByShotId: Map<string, number>
  /** 实际被补齐的镜（调用方据此在段上打标记） */
  filled: Set<string>
}

export function planLoopFill(input: {
  audioDriven: Map<string, number>
  clipDurByShotId: Map<string, number>
  eps?: number
}): LoopFillPlan {
  const eps = input.eps ?? LOOP_FILL_EPS_SEC
  const durByShotId = new Map(input.clipDurByShotId)
  const filled = new Set<string>()
  for (const [shotId, voiceSec] of input.audioDriven) {
    const clip = durByShotId.get(shotId)
    if (clip === undefined) continue
    if (voiceSec > clip + eps) {
      durByShotId.set(shotId, round3(voiceSec))
      filled.add(shotId)
    }
  }
  return { durByShotId, filled }
}

/** 把补齐标记打到对应段上（按资产 → 分镜映射）；返回实际标记段数供日志 */
export function markLoopFilledSegments(
  segments: Segment[],
  shotIdByAssetId: Map<number, string>,
  filled: Set<string>,
): number {
  let marked = 0
  for (const seg of segments) {
    const sid = shotIdByAssetId.get(seg.id)
    if (sid && filled.has(sid)) {
      seg.loopFill = true
      marked += 1
    }
  }
  return marked
}