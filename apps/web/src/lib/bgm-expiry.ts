/**
 * 授权到期判定（音乐库卡片与后续选曲告警共用的一份口径）。
 *
 * 侧车里的 license.expires 是人手填的自由文本，服务端只做去空白与截断、不校验格式，
 * 所以这里必须区分三种情况：认得出的日期、认不出格式的日期（判不了要显形而不是当没到期）、
 * 以及压根没填（不渲染）。阈值按后果定档：过期后仍在成片里商用是法务风险，
 * 留 30 天足够在排产里换掉一支曲子，故 30 天内与当天到期同档警示。
 */

/** 距到期 ≤ 该天数即进警示档（含当天） */
export const BGM_EXPIRY_WARN_DAYS = 30

export type BgmExpiryTone = 'plain' | 'warn' | 'bad'

export interface BgmExpiry {
  tone: BgmExpiryTone
  /** 距到期的日历天数（负数＝已过期）；日期形态认不出来时为 null */
  days: number | null
  /** 卡片上那一行 */
  text: string
  /** 判不了时的解释，挂 title 让人知道为什么没颜色 */
  hint?: string
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86400000

/** 本地时区的「今天零点」毫秒戳：按日历天算，免得 23:59 打开页面差出一天 */
function todayMs(nowMs: number): number {
  const n = new Date(nowMs)
  return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())
}

function undecidable(raw: string, why: string): BgmExpiry {
  return { tone: 'plain', days: null, text: `到期 ${raw}`, hint: why }
}

/**
 * @param raw 侧车原值（可能为空、可能是自由文本）
 * @param nowMs 取数时刻（由调用方给，探针据此喂固定时钟）
 */
export function bgmExpiryOf(
  raw: string | null | undefined,
  nowMs: number,
): BgmExpiry | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  const m = ISO_DATE.exec(v)
  if (!m) return undecidable(v, '到期日不是 YYYY-MM-DD，判不了是否过期')
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const target = Date.UTC(y, mo - 1, d)
  const back = new Date(target)
  // Date.UTC 会把 2027-02-31 顺延成 3 月 3 日，回读对不上即原值不是真日期
  if (
    Number.isNaN(target) ||
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d
  )
    return undecidable(v, '这个日期不存在，判不了是否过期')
  const days = Math.round((target - todayMs(nowMs)) / DAY_MS)
  if (days < 0) return { tone: 'bad', days, text: `已过期 · ${v}` }
  if (days === 0) return { tone: 'warn', days, text: `今天到期 · ${v}` }
  if (days <= BGM_EXPIRY_WARN_DAYS)
    return { tone: 'warn', days, text: `剩 ${days} 天 · ${v}` }
  return { tone: 'plain', days, text: `至 ${v}` }
}
