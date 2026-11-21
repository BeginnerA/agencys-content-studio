/**
 * 端点钉（通用能力）：从 run settings 记录提取已冻结的供应商实例引用。
 * EndpointPin 类型的真源在 adapters/provider（自 provider kit 透传），此处只消费不重声明。
 */
import type { EndpointPin } from '../adapters/provider'

export function pinOf(settings?: Record<string, unknown>): EndpointPin | undefined {
  if (typeof settings?.configId !== 'number') return undefined
  return { configId: settings.configId, configHash: String(settings.configHash ?? '') }
}
