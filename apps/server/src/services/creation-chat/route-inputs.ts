/**
 * route 输入物化：InputSpecItem → 具体值（纯函数、零 IO）。
 * 只剩连续性目标定位侧一个调用方；旧版批准链的确认侧曾与此同源物化，随批准链一起退场。
 * default/prev 不参与单模板物化——prev 仅链内运行期由编排器解析。
 */
import type { InputSpecItem } from './agent/decision-schema'

export function materializeRouteInputs(spec: Record<string, InputSpecItem>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [field, item] of Object.entries(spec)) {
    switch (item.kind) {
      case 'text': out[field] = item.value; break
      case 'number': out[field] = item.value; break
      case 'boolean': out[field] = item.value; break
      case 'asset': out[field] = item.assetId; break
      case 'assets': out[field] = item.assetIds; break
      case 'default':
      case 'prev': break
    }
  }
  return out
}
