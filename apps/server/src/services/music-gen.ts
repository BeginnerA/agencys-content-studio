/**
 * AI 生成 BGM：kit music 协议族（百炼 Fun-Music/火山 GenBGM/MiniMax）的宿主 glue。
 * 端点：api_configs service_type='music'（目录行 aliyun_bailian_music/volcengine_music；minimax_music
 * 已退役不再预种——接口不再面向新用户，仅存量实例仍经 kit 适配器派发，
 * service_type 自由 text 零迁移）；供应商派发走 kit getMusicAdapter 注册表（能力真源在 kit）。
 * 降级红线：未配置/失败/超时 → 返回 null 由 smart-bgm 降级库内 auto，绝不断链；
 * 成功产物落 purpose='source' 音频资产（绑定动作由 compose-config.bindBgmSlotFromAsset 统一建独立绑定行），
 * 用量走既有 usage_records（kind='music'，second 口径，付费可见）。
 * 协议形态与契约纯函数（build/parse 系列）在 kit，探针 live 节经 globalThis.fetch 桩做契约测试（不真付费），本文件不直接触碰 HTTP。
 */
import { writeFileSync, readFileSync } from 'node:fs'
import { resolveEndpoint } from '../adapters/provider'
import { modelRetirementNotice, modelRetirementRejection } from '../adapters/model-retirement'
import { getMusicAdapter } from '@agencys/ai-provider-kit'
import { absPathOf, registerAsset, relPathOf, sha256Hex } from './storage'
import { labelGeneratedFile } from './compliance-label'
import { probeMediaDuration } from './ffmpeg'
import { recordUsage } from './usage'
import type { Asset } from '../db/schema'
import type { StepContext } from '../pipeline/context'
import type { EndpointSnapshot } from './creation-chat/recipe'

/** 生乐请求超时（同步长请求；超时按失败降级库内，绝不重试二次付费） */
export const MUSIC_GEN_TIMEOUT_MS = 300_000

/**
 * 生成一首纯音乐 BGM 并登记为项目音频资产（未绑定态 purpose='source'）。
 * 严格链传入已批准端点快照（pin）：确认时问过的那台实例与单价就是实际出乐用的，
 * 否则续跑重钉后的实例会与用户批准的不是同一台。非严格链不传 pin → 沿用当前默认实例。
 * 任何异常（未配置/HTTP 失败/契约不符/写盘失败）→ log + null（调用方降级库内，不硬断链）。
 */
export async function generateMusicAsset(ctx: StepContext, prompt: string, pin?: EndpointSnapshot | null): Promise<Asset | null> {
  let ep: Awaited<ReturnType<typeof resolveEndpoint>>
  try {
    // 严格链按已批准快照钉实例（确认时问过的就是出乐用的）；非严格链不传 pin → 沿用当前默认实例
    ep = pin ? await resolveEndpoint('music', pin.provider, pin) : await resolveEndpoint('music')
  } catch (err) {
    ctx.log(`AI 生乐端点不可用：${(err as Error).message}`)
    return null
  }
  // 模型缺省传空：各适配器自带官方默认（minimax music-3.0 / 百炼 fun-music-v1 / 火山 v5.0）
  const model = pin ? pin.model : (ep.model || (typeof ep.extra['model'] === 'string' ? ep.extra['model'] : ''))
  // 退场判定（全域真源 model-retirement，判定不在此另立）：
  // - 已停服型号：出网前即拒并降级库内 auto——绝不静默换型号、绝不向停服端点提交付费请求；
  // - 计划下线型号：照常放行（停止新购≠停现有服务），但运行日志必须带两个日期，供面板回溯可解释。
  const retiredMsg = modelRetirementRejection(model)
  if (retiredMsg) {
    ctx.log(`AI 生乐被拒绝：${retiredMsg}已降级库内自动选曲，未向停服型号提交请求。`)
    return null
  }
  const scheduledMsg = modelRetirementNotice(model)
  if (scheduledMsg) ctx.log(`AI 生乐退场提示：${scheduledMsg}`)
  ctx.log(`AI 生成 BGM：${ep.providerKey}/${model || '默认'}（prompt ${prompt.length} 字，纯音乐）…`)
  try {
    const adapter = getMusicAdapter(ep.providerKey)
    const music = await adapter.generate(
      { providerKey: ep.providerKey, baseUrl: ep.baseUrl, apiKey: ep.apiKey, model, extra: ep.extra },
      { prompt, instrumental: true, timeoutMs: MUSIC_GEN_TIMEOUT_MS },
    )
    const name = `bgm-ai-${Date.now()}.mp3`
    const rel = relPathOf(ctx.run.projectId, 'audio', name)
    const abs = absPathOf(rel)
    writeFileSync(abs, Buffer.from(music.audio))
    // AI 生成音乐恒打标（不可关；失败旁路 warn + tags，不阻断登记）
    const label = await labelGeneratedFile(abs, 'mp3')
    const labeledBuf = readFileSync(abs)
    const aigc = label.ok && label.produceId ? { produceId: label.produceId, produceAt: Date.now() } : null
    const duration = music.durationMs !== null ? Math.round(music.durationMs / 100) / 10 : probeMediaDuration(abs) ?? undefined
    const asset = await registerAsset(ctx.run.projectId, {
      name,
      kind: 'audio',
      purpose: 'source',
      relPath: rel,
      ext: 'mp3',
      mime: 'audio/mpeg',
      fileSize: labeledBuf.byteLength,
      duration,
      sha256: sha256Hex(labeledBuf),
      prompt,
      params: { generator: ep.providerKey, model, music_duration_ms: music.durationMs, ...(aigc ? { aigc } : {}) },
      tags: ['bgm_ai', ...(aigc ? ['aigc'] : ['aigc', 'compliance_failed'])],
    })
    await recordUsage({
      projectId: ctx.run.projectId,
      runId: ctx.run.id,
      stepId: ctx.step.id,
      assetId: asset.id,
      kind: 'music',
      provider: ep.providerKey,
      model,
      quantity: duration ?? 0,
      unit: 'second',
      // 批准单价优先（未计价则如实记 null），不走写入时的当前定价反查
      ...(pin ? { unitPrice: pin.unitPrice } : {}),
      meta: { source: 'music_gen', bgm_asset: asset.id },
    })
    return asset
  } catch (err) {
    ctx.log(`AI 生乐失败（降级库内）：${(err as Error).message}`)
    return null
  }
}
