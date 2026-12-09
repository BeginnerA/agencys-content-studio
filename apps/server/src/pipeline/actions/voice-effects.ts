/**
 * 配音后处理：本地变速（atempo，保音高不变调）与句后留白（apad 补静音）。
 * 两者都缺省时 filter 为 null，调用方据此跳过 ffmpeg——未用该能力的 run 逐字节不变。
 * atempo 取 1 视为不处理：避免为一次无变化的滤镜白做重编码。
 */
import { spawnSync } from 'node:child_process'
import { round3 } from './ffmpeg-merge/util'

export interface VoiceEffects {
  filter: string | null
  atempo: number | null
  pauseMs: number
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)

function parseNum(raw: unknown): number | null {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? Number(raw.trim())
        : Number.NaN
  return Number.isFinite(n) ? n : null
}

export function planVoiceEffects(input: { atempoParam?: unknown; pauseAfterMs?: unknown }): VoiceEffects {
  const atRaw = parseNum(input.atempoParam)
  const clamped = atRaw !== null && atRaw > 0 ? round3(clamp(atRaw, 0.5, 2)) : null
  const atempo = clamped !== null && clamped !== 1 ? clamped : null
  const pauseRaw = parseNum(input.pauseAfterMs)
  const pauseMs = pauseRaw !== null && pauseRaw > 0 ? Math.round(clamp(pauseRaw, 0, 2000)) : 0
  const parts: string[] = []
  if (atempo !== null) parts.push(`atempo=${atempo}`)
  if (pauseMs > 0) parts.push(`apad=pad_dur=${round3(pauseMs / 1000)}`)
  return { filter: parts.length > 0 ? parts.join(',') : null, atempo, pauseMs }
}

/** 执行一次后处理：输入/输出均落盘，输出恒为 mp3；失败返回 stderr 尾段供调用方记日志 */
export function runVoiceFilter(ffmpeg: string, inAbs: string, outAbs: string, filter: string): { ok: boolean; error?: string } {
  const r = spawnSync(ffmpeg, ['-y', '-i', inAbs, '-af', filter, '-c:a', 'libmp3lame', '-b:a', '192k', outAbs], {
    encoding: 'utf8',
  })
  if (r.status === 0) return { ok: true }
  return { ok: false, error: (r.stderr ?? '').slice(-400) }
}