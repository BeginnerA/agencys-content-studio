/**
 * 封面抽取点解析与钳制。
 * 参数优先，非法值回退「片头 + 字卡 + 0.2 秒」并标记 rejected（运行日志据此说明参数为什么没生效）。
 * 抽取点落在成片时长之外时 ffmpeg 抽不到帧，封面落资产读文件会失败，所以钳进 [0, 片长-0.05]。
 */
import { round3 } from './util'

export interface CoverPick {
  atSec: number
  source: 'param' | 'default'
  rejected: boolean
}

/** 接受有限非负数字与数字串（run 级输入桥可能把参数传成字符串）；其余一律视为非法 */
function parseCoverParam(raw: unknown): number | null {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? Number(raw.trim())
        : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function resolveCoverAt(input: { coverAtParam: unknown; introSec: number; cardSec: number }): CoverPick {
  const parsed = parseCoverParam(input.coverAtParam)
  if (parsed !== null) return { atSec: round3(parsed), source: 'param', rejected: false }
  const hasParam = input.coverAtParam !== undefined && input.coverAtParam !== null
  return { atSec: round3(input.introSec + input.cardSec + 0.2), source: 'default', rejected: hasParam }
}

export function clampCoverAt(atSec: number, totalSec: number): number {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return atSec
  return round3(Math.max(0, Math.min(atSec, totalSec - 0.05)))
}

/** 解析与钳制一步完成，并把需要写进运行日志的说明一并返回（参数生效或非法回退时非空） */
export function resolveCoverPlan(input: {
  coverAtParam: unknown
  introSec: number
  cardSec: number
  totalSec: number
}): { atSec: number; note: string | null } {
  const pick = resolveCoverAt({ coverAtParam: input.coverAtParam, introSec: input.introSec, cardSec: input.cardSec })
  const atSec = clampCoverAt(pick.atSec, input.totalSec)
  const note = pick.rejected
    ? `params.cover_at 非法（${String(input.coverAtParam)}），已回退默认取帧点 ${atSec}s`
    : pick.source === 'param'
      ? `封面取帧点由参数指定：${atSec}s（片长 ${round3(input.totalSec)}s）`
      : null
  return { atSec, note }
}