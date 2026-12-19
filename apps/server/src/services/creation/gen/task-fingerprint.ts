import { getImageAdapter, resolveEndpoint, resolveImageRoute } from '../../../adapters/provider'
import { getVideoAdapter } from '../../../adapters/video'
import { makeEndpointFingerprint, type EndpointFingerprint } from '../../endpoint-fingerprint'
import type { NodeSpec } from '../spec'

/** 解算画布节点配置当前生效端点指纹（与 executeOnce 各路径解析与型号口径同源；仅解析不发请求） */
export async function resolveCanvasSpecFingerprint(spec: NodeSpec): Promise<EndpointFingerprint> {
  if (spec.edit) {
    const endpoint = (await resolveImageRoute(spec.provider, spec.model)).endpoint
    const adapter = getImageAdapter(endpoint.providerKey)
    return makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: spec.model ?? endpoint.model ?? null })
  }
  if (spec.genKind === 'image') {
    const endpoint = (await resolveImageRoute(spec.provider, spec.model)).endpoint
    const adapter = getImageAdapter(endpoint.providerKey)
    return makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: spec.model ?? endpoint.model ?? null })
  }
  if (spec.genKind === 'video') {
    const endpoint = await resolveEndpoint('video', spec.provider)
    const adapter = getVideoAdapter(endpoint.providerKey)
    return makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: spec.model ?? endpoint.model ?? null })
  }
  throw new Error(`任务类型 ${spec.genKind} 不支持凭受理号续跑`)
}
