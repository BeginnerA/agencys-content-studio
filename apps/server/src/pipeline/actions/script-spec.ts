/**
 * 逐字稿规格软校验（台词文本的作者侧自检）。
 *
 * 与输出契约校验（validateTextOutput：结构非法 → 抛错中断运行）不同，这里检查的是**内容规格**——
 * 总字数区间、单行显示长度。规格是风格与时长约束，不该让一次跑批整体失败，所以只产警告文案，
 * 由运行日志与人工闸消费。
 *
 * 总字数区间：模板给了显式 min_total_chars / max_total_chars 时以显式为准；
 * 两者都没给时由 params.target_seconds × params.cps 推导（模板用引用把输入接到这两个参数上），
 * 避免把「时长 × 语速」的结果手抄成常量、改时长后规格不跟着走。
 *
 * 单行上限的意义在烧录侧：字幕行的显示宽度预算由输出画幅与字号决定（见 ffmpeg-merge/subtitle-wrap），
 * 作者侧写得更长时不会报错，只会在烧录时被再折一行——本模块把它变成看得见的一句话。
 */
import { extractJson } from './text-output'

/** 规格值：数字或数字串（模板与输入桥可能直通字符串）；非法/非正 → null（该条规则不生效） */
function specNum(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.trim()) : typeof v === 'number' ? v : Number.NaN
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/** 带小数的规格值（目标秒数 / 语速）：非法/非正 → null */
function specFloat(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.trim()) : typeof v === 'number' ? v : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 由 target_seconds × cps 推导总字数预算时的容差比例（口播自然语速波动） */
export const SCRIPT_SPEC_BUDGET_TOLERANCE = 0.08

/** 总字数上下限：显式声明优先；两端都缺时由 target_seconds × cps 推导（缺任一则不推导） */
function totalCharBounds(opts: Record<string, unknown>): { min: number | null; max: number | null } {
  const explicitMin = specNum(opts['min_total_chars'])
  const explicitMax = specNum(opts['max_total_chars'])
  if (explicitMin !== null || explicitMax !== null) return { min: explicitMin, max: explicitMax }
  const seconds = specFloat(opts['target_seconds'])
  const cps = specFloat(opts['cps'])
  if (seconds === null || cps === null) return { min: null, max: null }
  const budget = seconds * cps
  return {
    min: Math.round(budget * (1 - SCRIPT_SPEC_BUDGET_TOLERANCE)),
    max: Math.round(budget * (1 + SCRIPT_SPEC_BUDGET_TOLERANCE)),
  }
}

/** 显示长度：去首尾空白后的 code point 数（代理对算 1） */
function displayLen(text: string): number {
  return Array.from(text.trim()).length
}

/**
 * 台词条目 → 规格警告（区间含端点；未配置的规则整条跳过）。
 * 总字数 = 各行显示长度之和；单行超上限逐句点名（带句 id，便于回台词表定位）。
 */
export function checkScriptSpec(
  lines: Array<{ id: string; text: string }>,
  opts: Record<string, unknown>,
): string[] {
  const { min, max } = totalCharBounds(opts)
  const maxLine = specNum(opts['max_line_chars'])
  if (min === null && max === null && maxLine === null) return []

  const out: string[] = []
  const total = lines.reduce((s, l) => s + displayLen(l.text), 0)
  if (min !== null && total < min) out.push(`逐字稿规格：总字数 ${total} 低于下限 ${min}（信息量不足，需扩写）`)
  if (max !== null && total > max) out.push(`逐字稿规格：总字数 ${total} 超上限 ${max}（口播时长按字数会超预算，需精简）`)
  if (maxLine !== null) {
    for (const l of lines) {
      const n = displayLen(l.text)
      if (n > maxLine) out.push(`逐字稿规格：句 ${l.id} 单行 ${n} 字 > 上限 ${maxLine}（烧录时会被再折一行）`)
    }
  }
  return out
}

/** LLM 原文（可带 ```json 围栏）→ 规格警告；结构不可解析 → 零警告（契约校验在前，这里不抢判） */
export function checkScriptSpecFromJson(content: string, opts: Record<string, unknown>): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJson(content))
  } catch {
    return []
  }
  const obj = parsed as { lines?: unknown }
  if (!Array.isArray(obj.lines)) return []
  const rows: Array<{ id: string; text: string }> = []
  obj.lines.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return
    const o = raw as Record<string, unknown>
    if (typeof o.text !== 'string') return
    rows.push({ id: typeof o.id === 'string' && o.id ? o.id : `第${i + 1}句`, text: o.text })
  })
  return checkScriptSpec(rows, opts)
}

/** 警告写运行日志（零抛错、零产物变更）；仅 lines-json 生效 */
export function logScriptSpec(
  ctx: { log: (msg: string) => void },
  content: string,
  params: Record<string, unknown>,
  format: string,
): void {
  if (format !== 'lines-json') return
  for (const w of checkScriptSpecFromJson(content, params)) ctx.log(w)
}
