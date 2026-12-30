/**
 * 端点钉（通用能力）：从 run settings 记录提取已冻结的供应商实例引用。
 * EndpointPin 类型的真源在 adapters/provider（自 provider kit 透传），此处只消费不重声明。
 */
import type { EndpointPin } from '../adapters/provider'

export function pinOf(settings?: Record<string, unknown>): EndpointPin | undefined {
  if (typeof settings?.configId !== 'number') return undefined
  return { configId: settings.configId, configHash: String(settings.configHash ?? '') }
}

/** 一个通道设置块解算出的端点择优入参 */
export interface EndpointSelector {
  provider?: string
  model?: string
  pin?: EndpointPin
}

const filledTrimmed = (settings: Record<string, unknown> | undefined, key: string): string | undefined => {
  const raw = settings?.[key]
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

/**
 * 通道设置块 → 端点择优入参（供应商族 + 型号 + 实例钉），链路预检与各执行径共用的唯一读法。
 *
 * 「算不算填了值」与设置轴同判据：非空串才算——空白串拿去筛实例会得到「查无实例」，
 * 把本该回落默认择优的块做成硬失败。`pin` 只从这一块取：`configId` 与 `configHash` 是
 * 同一次解析冻结下来的一对，跨块拼会拿一个实例的 id 去核验另一个实例的内容哈希。
 */
export function endpointSelectorOf(settings?: Record<string, unknown>): EndpointSelector {
  return { provider: filledTrimmed(settings, 'provider'), model: filledTrimmed(settings, 'model'), pin: pinOf(settings) }
}
