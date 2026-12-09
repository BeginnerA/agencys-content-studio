/**
 * 数据库文本列里存 JSON 的统一读法。
 *
 * 病灶：同一句「parse 失败就退回默认值」在路由与服务里各写了一份，退回值还不统一
 * （null / {} / [] / 原样字符串四种），于是同一个损坏列在 A 接口显形、在 B 接口被吞成空值。
 * 这里只留一种实现：空值或解析失败 → 返回调用点传入的 fallback；可选把损坏留痕到 warn 日志。
 *
 * 约束：本模块不预设任何默认值。fallback 一律由调用点给，且必须等于迁移前那个值，
 * 否则一次纯重构就会改变接口返回值。
 */
import { createLogger } from '../logger'

const log = createLogger('json-column')

/** warn 日志里带出的列值前缀长度（长文本/内嵌 base64 不进日志） */
const RAW_HINT = 120

export interface JsonColumnOptions {
  /**
   * 解析失败时原样返回列文本，而不是 fallback。
   * 给「这一列历史上可能存的是纯文本而非 JSON」的读模型用（运行快照、画布 spec 之类），
   * 这类读法把坏值当成可展示的原文，吞成空值反而会丢信息。
   */
  rawOnInvalid?: boolean
  /** 坏值是否打 warn 日志留痕；默认不打（纯读路径不改变现有日志面） */
  warn?: boolean
}

/**
 * 读一个「文本列存 JSON」。
 * null / undefined / 空串 / 非法 JSON 一律走 fallback；rawOnInvalid 时非空坏值改回原文。
 * 合法标量（0、false、"abc"、null 字面量）按 JSON.parse 结果原样返回，不做类型收窄。
 */
export function parseJsonColumn<T = unknown>(
  raw: string | null | undefined,
  fallback: T,
  opts: JsonColumnOptions = {},
): T {
  if (raw === null || raw === undefined || raw === '') return fallback
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    if (opts.warn) {
      log.warn('JSON 列内容无法解析，已按调用点默认值处理', {
        raw: raw.slice(0, RAW_HINT),
        reason: (err as Error).message,
        strategy: opts.rawOnInvalid ? 'raw' : 'fallback',
      })
    }
    return opts.rawOnInvalid ? (raw as unknown as T) : fallback
  }
}

/**
 * 「这一列可能存 JSON，也可能就是段纯文本」的读法：空列 → null，坏值 → 原文照抄。
 * 运行快照与画布节点 spec 这类读模型用它，坏值直接摊开展示，比退化成空值更容易定位。
 */
export function parseJsonColumnOrText(raw: string | null | undefined): unknown {
  return parseJsonColumn<unknown>(raw, null, { rawOnInvalid: true })
}

/**
 * 把列值收窄成普通对象（数组与标量算非法）。
 * 参数形状与 parseJsonColumn 对齐，调用点迁移时只换函数名。
 */
export function parseJsonObjectColumn<T>(
  raw: string | null | undefined,
  fallback: T,
  opts: JsonColumnOptions = {},
): T {
  const parsed = parseJsonColumn<T | null>(raw, fallback, opts)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  if (parsed === fallback) return fallback
  if (opts.rawOnInvalid && typeof raw === 'string' && raw !== '') return raw as unknown as T
  return fallback
}
