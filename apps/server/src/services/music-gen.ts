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
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { and, desc, eq } from 'drizzle-orm'
import { resolveEndpoint } from '../adapters/provider'
import { modelRetirementNotice, modelRetirementRejection } from '../adapters/model-retirement'
import { getMusicAdapter } from '@agencys/ai-provider-kit'
import {
  classifyEndpointFingerprint,
  ENDPOINT_FP_KEY,
  makeEndpointFingerprint,
} from './endpoint-fingerprint'
import { db } from '../db'
import { absPathOf, registerAsset, relPathOf, sha256Hex } from './storage'
import { labelGeneratedFile } from './compliance-label'
import { probeMediaDuration } from './ffmpeg'
import { recordUsage } from './usage'
import { mediaFailure, extractAcceptedTaskId } from './provider-error'
import { assets, genTasks, type Asset } from '../db/schema'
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
  // 生效端点指纹：实例 configId/configHash 与生效型号一并落任务 params，端点数变即视同任务变化
  const endpointFp = makeEndpointFingerprint(ep, { adapterProvider: ep.providerKey, model: model || null })

  // 真 pipeline 上下文（带 createTask 且 run/step id 有效）才持久化受理号以便重启续跑；探针假上下文走旧行为
  const canPersist =
    typeof ctx.createTask === 'function' &&
    Number.isInteger(ctx.run?.id) &&
    ctx.run.id > 0 &&
    Number.isInteger(ctx.step?.id) &&
    ctx.step.id > 0
  const promptHash = sha256Hex(Buffer.from(prompt, 'utf8'))
  const taskParams = JSON.stringify({ source: 'music_gen', prompt, promptHash, [ENDPOINT_FP_KEY]: endpointFp })
  let taskRowId: number | null = null
  let resumeTaskId: string | undefined
  if (canPersist) {
    try {
      const rows = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, ctx.run.id), eq(genTasks.stepId, ctx.step.id), eq(genTasks.kind, 'music')))
        .orderBy(desc(genTasks.id))
        .limit(20)
      const mine = rows.find((r) => {
        try {
          return (JSON.parse(r.params) as { source?: unknown }).source === 'music_gen'
        } catch {
          return false
        }
      })
      if (!mine) {
        const row = await ctx.createTask({
          kind: 'music',
          provider: ep.providerKey,
          model: model || null,
          prompt,
          params: taskParams,
        })
        taskRowId = row.id
        // 提交前先持久化 attempts：提交在途/结果未知也能被 isAmbiguousSubmitted 识别为不可盲投
        await db
          .update(genTasks)
          .set({ status: 'processing', attempts: 1, errorMsg: null, updatedAt: Date.now() })
          .where(eq(genTasks.id, row.id))
      } else {
        taskRowId = mine.id
        let samePrompt = false
        try {
          const last = JSON.parse(mine.params) as { promptHash?: unknown; prompt?: unknown }
          samePrompt = last.promptHash === promptHash || (typeof last.prompt === 'string' && last.prompt === prompt)
        } catch {
          samePrompt = false
        }
        // 已成功产物优先复用（无论端点指纹是否变更）：不产生新请求、不清 resultAssetId
        if (samePrompt && mine.status === 'succeeded' && mine.resultAssetId != null) {
          const existingAsset = (await db.select().from(assets).where(eq(assets.id, mine.resultAssetId)).limit(1))[0]
          if (
            existingAsset &&
            existingAsset.deletedAt == null &&
            !!existingAsset.relPath &&
            existsSync(absPathOf(existingAsset.relPath))
          ) {
            ctx.log(`AI 生乐复用既有成功产物（asset#${existingAsset.id}），不重复调用供应商`)
            return existingAsset
          }
        }
        const endpointMatch = classifyEndpointFingerprint(
          mine.params,
          { provider: mine.provider, model: mine.model },
          endpointFp,
        )
        if (samePrompt && endpointMatch === 'unverified' && mine.taskId) {
          ctx.log('AI 生乐旧任务缺少端点指纹与供应商/型号信息，无法核验续跑端点，待人工核验，本次不自动续跑/重投，已降级库内')
          return null
        }
        const sameTask = samePrompt && endpointMatch !== 'mismatch'
        if (!sameTask) {
          if (samePrompt) ctx.log('AI 生乐端点/型号已变更，清空旧受理号并按当前端点重新提交')
          // prompt 或端点指纹变化：旧受理失效，清 taskId/产物且归零重排
          await db
            .update(genTasks)
            .set({
              taskId: null,
              prompt,
              params: taskParams,
              status: 'pending',
              attempts: 0,
              errorMsg: null,
              resultAssetId: null,
              completedAt: null,
              updatedAt: Date.now(),
            })
            .where(eq(genTasks.id, mine.id))
          mine.taskId = null
          mine.attempts = 0
          mine.status = 'pending'
          mine.resultAssetId = null
          mine.completedAt = null
        }
        if (sameTask && mine.taskId) {
          resumeTaskId = mine.taskId
          await db
            .update(genTasks)
            .set({
              status: 'processing',
              provider: ep.providerKey,
              model: model || null,
              prompt,
              params: taskParams,
              errorMsg: null,
              updatedAt: Date.now(),
            })
            .where(eq(genTasks.id, mine.id))
        } else if (sameTask && mine.status === 'failed' && mine.attempts > 0) {
          // 同 prompt、同端点、无受理号且已尝试过：结果未知，禁止自动重投（避免重复计费）
          ctx.log(
            `AI 生乐此前提交结果未知（attempts=${mine.attempts}，无受理号），待人工核验，本次不自动重投，已降级库内`,
          )
          return null
        } else {
          // 新提交（prompt/端点变化 / 显式重置 attempts=0 / 首次）：提交前先递增并持久化 attempts
          const nextAttempts = mine.attempts + 1
          await db
            .update(genTasks)
            .set({
              taskId: mine.taskId ?? null,
              status: 'processing',
              attempts: nextAttempts,
              provider: ep.providerKey,
              model: model || null,
              prompt,
              params: taskParams,
              errorMsg: null,
              updatedAt: Date.now(),
            })
            .where(eq(genTasks.id, mine.id))
        }
      }
    } catch (err) {
      ctx.log(`AI 生乐任务台账读写失败（继续生成不影响结果）：${(err as Error).message}`)
      taskRowId = null
      resumeTaskId = undefined
    }
  }

  ctx.log(`AI 生成 BGM：${ep.providerKey}/${model || '默认'}（prompt ${prompt.length} 字，纯音乐）…`)
  if (resumeTaskId) ctx.log(`AI 生乐复用已受理任务（task_id=${resumeTaskId}），只查询不重新提交`)
  try {
    const adapter = getMusicAdapter(ep.providerKey)
    const baseOpts = { prompt, instrumental: true, timeoutMs: MUSIC_GEN_TIMEOUT_MS }
    const music = await adapter.generate(
      { providerKey: ep.providerKey, baseUrl: ep.baseUrl, apiKey: ep.apiKey, model, extra: ep.extra },
      resumeTaskId
        ? { ...baseOpts, resumeTaskId }
        : taskRowId != null
          ? {
              ...baseOpts,
              onAccepted: async (id: string) => {
                await db.update(genTasks).set({ taskId: id, updatedAt: Date.now() }).where(eq(genTasks.id, taskRowId))
              },
            }
          : baseOpts,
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
    if (taskRowId != null) {
      const now = Date.now()
      await db
        .update(genTasks)
        .set({ status: 'succeeded', resultAssetId: asset.id, errorMsg: null, completedAt: now, updatedAt: now })
        .where(eq(genTasks.id, taskRowId))
    }
    return asset
  } catch (err) {
    const acceptedId = extractAcceptedTaskId(err)
    let errorMsg = mediaFailure(err, pin != null)
    if (acceptedId) {
      let persisted = false
      if (taskRowId != null) {
        try {
          await db
            .update(genTasks)
            .set({ taskId: acceptedId, updatedAt: Date.now() })
            .where(eq(genTasks.id, taskRowId))
          persisted = true
        } catch (persistErr) {
          ctx.log(`AI 生乐受理号 ${acceptedId} 落库失败（请人工补录）：${(persistErr as Error).message}`)
        }
      }
      if (!persisted) {
        errorMsg = `${errorMsg}（已产生受理号 ${acceptedId}，落库失败请人工补录）`
        if (taskRowId == null) ctx.log(`AI 生乐已产生受理号 ${acceptedId}，但当前无任务行可落库，请人工补录`)
      }
    }
    if (taskRowId != null) {
      const now = Date.now()
      try {
        await db
          .update(genTasks)
          .set({ status: 'failed', errorMsg: (errorMsg || 'AI 生乐失败').slice(0, 800), completedAt: now, updatedAt: now })
          .where(eq(genTasks.id, taskRowId))
      } catch (persistErr) {
        ctx.log(`AI 生乐失败状态落库失败（降级库内继续）：${(persistErr as Error).message}`)
      }
    }
    ctx.log(`AI 生乐失败（降级库内）：${errorMsg}`)
    return null
  }
}
