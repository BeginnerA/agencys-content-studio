/**
 * 生效端点指纹：任务受理时把「实际使用的供应商适配器 + 请求型号 + 实例 configId/configHash」
 * 持久化进 gen_tasks.params 的内部键，续跑复用旧外部受理号前重算比对。
 * 旧行无该键时按任务行 provider/model 列尽量比对，缺失信息不误清。
 */
import { normalizeProviderKey } from '../adapters/provider'

export const ENDPOINT_FP_KEY = 'endpointFingerprint'

export interface EndpointFingerprint {
  providerKey: string
  model: string | null
  configId: number
  configHash: string
}

export interface EndpointLike {
  configId: number
  configHash: string
  providerKey: string
  model?: string
}

export function makeEndpointFingerprint(
  endpoint: EndpointLike,
  opts: { adapterProvider?: string; model?: string | null } = {},
): EndpointFingerprint {
  const model = String(opts.model ?? '').trim() || String(endpoint.model ?? '').trim() || null
  return {
    providerKey: normalizeProviderKey(opts.adapterProvider || endpoint.providerKey),
    model,
    configId: endpoint.configId,
    configHash: endpoint.configHash,
  }
}

export function parseEndpointFingerprint(paramsJson: string | null | undefined): EndpointFingerprint | null {
  if (!paramsJson) return null
  try {
    const parsed = JSON.parse(paramsJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const raw = (parsed as Record<string, unknown>)[ENDPOINT_FP_KEY]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const r = raw as Record<string, unknown>
    const providerKey = typeof r['providerKey'] === 'string' ? r['providerKey'].trim() : ''
    const configHash = typeof r['configHash'] === 'string' ? r['configHash'].trim() : ''
    const configId = typeof r['configId'] === 'number' && Number.isFinite(r['configId']) ? r['configId'] : NaN
    const modelRaw = r['model']
    const model = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null
    if (!providerKey || !configHash || !Number.isFinite(configId)) return null
    return { providerKey: normalizeProviderKey(providerKey), model, configId, configHash }
  } catch {
    return null
  }
}

export function sameEndpointFingerprint(a: EndpointFingerprint | null, b: EndpointFingerprint | null): boolean {
  if (!a || !b) return false
  return (
    a.configId === b.configId &&
    a.configHash === b.configHash &&
    a.providerKey === b.providerKey &&
    (a.model ?? '').toLowerCase() === (b.model ?? '').toLowerCase()
  )
}

export type EndpointFingerprintMatch = 'matched' | 'mismatch' | 'unverified'

/** 持久指纹优先精确比对；旧行无指纹时退回行 provider/model 列；两列都缺 → unverified（不得当作匹配任意端点） */
export function classifyEndpointFingerprint(
  paramsJson: string | null | undefined,
  row: { provider?: string | null; model?: string | null },
  current: EndpointFingerprint,
): EndpointFingerprintMatch {
  const stored = parseEndpointFingerprint(paramsJson)
  if (stored) return sameEndpointFingerprint(stored, current) ? 'matched' : 'mismatch'
  const rowProvider = String(row.provider ?? '').trim()
  const rowModel = String(row.model ?? '').trim()
  if (!rowProvider && !rowModel) return 'unverified'
  if (rowProvider && normalizeProviderKey(rowProvider) !== current.providerKey) return 'mismatch'
  if (rowModel) {
    const curModel = String(current.model ?? '').trim()
    if (!curModel || rowModel.toLowerCase() !== curModel.toLowerCase()) return 'mismatch'
  }
  return 'matched'
}

/** 兼容/测试用谓词：仅明确匹配返 true（unverified 不算匹配；生产判定请用 classifyEndpointFingerprint） */
export function endpointFingerprintMatches(
  paramsJson: string | null | undefined,
  row: { provider?: string | null; model?: string | null },
  current: EndpointFingerprint,
): boolean {
  return classifyEndpointFingerprint(paramsJson, row, current) === 'matched'
}

/** 把端点指纹写入 params JSON 内部键（保留其余键与顺序；坏 JSON 归零为仅含指纹对象） */
export function paramsWithEndpointFingerprint(
  paramsJson: string | null | undefined,
  fp: EndpointFingerprint,
): string {
  let obj: Record<string, unknown> = {}
  if (paramsJson) {
    try {
      const parsed = JSON.parse(paramsJson) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
    } catch {
      obj = {}
    }
  }
  obj[ENDPOINT_FP_KEY] = fp
  return JSON.stringify(obj)
}

/** 去掉端点指纹键后的 params 字符串（用于旧行内容比对时忽略新增内部键） */
export function stripEndpointFingerprintJson(paramsJson: string): string {
  try {
    const parsed = JSON.parse(paramsJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return paramsJson
    const obj = parsed as Record<string, unknown>
    if (!(ENDPOINT_FP_KEY in obj)) return paramsJson
    delete obj[ENDPOINT_FP_KEY]
    return JSON.stringify(obj)
  } catch {
    return paramsJson
  }
}
