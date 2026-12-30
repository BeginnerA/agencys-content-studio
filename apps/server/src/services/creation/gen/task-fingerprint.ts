import { getImageAdapter, resolveEndpoint, resolveImageRoute } from '../../../adapters/provider'
import { getVideoAdapter } from '../../../adapters/video'
import { makeEndpointFingerprint, type EndpointFingerprint } from '../../endpoint-fingerprint'
import type { NodeSpec } from '../spec'
import { canvasEndpointChoice, loadCanvasSettingsLayers } from './canvas-settings'

/**
 * 解算画布节点配置当前生效端点指纹（与 executeOnce 各路径解析与型号口径同源；仅解析不发请求）。
 *
 * 必须带上设置轴：执行径按「节点 spec > 项目设置 / 集级热调」择优出网，续跑核验若只读 spec，
 * 项目设置换了实例就会被判成「端点已变更」而挡下本来该凭受理号取回的旧任务；
 * 反过来，热调改掉的实例若不再参与解算，指纹就会和真正出网的端点对不上，凭号续跑变成静默错配。
 * `runId` 为空（历史无 run 归属的任务）时只剩项目档，与执行径同形。
 */
export async function resolveCanvasEndpointFingerprint(
  spec: NodeSpec,
  projectId: number,
  runId: number | null,
): Promise<EndpointFingerprint> {
  const sel = canvasEndpointChoice(await loadCanvasSettingsLayers(projectId, runId), spec) ?? {}
  if (spec.edit || spec.genKind === 'image') {
    const endpoint = (await resolveImageRoute(sel.provider, sel.model, sel.pin)).endpoint
    const adapter = getImageAdapter(endpoint.providerKey)
    return makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: sel.model ?? endpoint.model ?? null })
  }
  if (spec.genKind === 'video') {
    const endpoint = await resolveEndpoint('video', sel.provider, sel.pin)
    const adapter = getVideoAdapter(endpoint.providerKey)
    return makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: sel.model ?? endpoint.model ?? null })
  }
  throw new Error(`任务类型 ${spec.genKind} 不支持凭受理号续跑`)
}
