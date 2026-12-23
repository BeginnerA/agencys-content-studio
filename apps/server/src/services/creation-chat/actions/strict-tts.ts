import { readFileSync, writeFileSync } from 'node:fs'
import { and, eq } from 'drizzle-orm'
import { db } from '../../../db'
import { genTasks } from '../../../db/schema'
import { recipeOf } from '../recipe'
import { mediaFailure } from '../../provider-error'
import { runCancelled } from '../../../pipeline/cancel'
import { parseEmotionMapOverride, projectAudioSettings, resolveAudioEndpoint, resolveEmotionPayload, synthSpeech } from '../../tts'
import { absPathOf, ensureProjectDirs, registerAsset, relPathOf, sha256Hex } from '../../storage'
import { labelGeneratedFile } from '../../compliance-label'
import { recordUsage } from '../../usage'
import { emitStudioEvent } from '../../events'
import { strictVoicePlan } from '../strict-merge'
import { RunCancelledError, type StepResult } from '../../../pipeline/types'
import type { StepContext } from '../../../pipeline/context'

/** 单次付费提交＋台词级成功复用，不改变旧 TTS 的声线/重试链。
 * 动作 key 已不注册进任何槽位，付费体无派发通道——不可达登记是有意裁定（预算门禁按此豁免出网闸）。 */
export async function strictTts(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('严格配音缺少批准方案')
  const pin = recipe.endpoints.audio
  if (recipe.plan.performance === 'dialogue' || !pin || !recipe.voice) throw new Error('人物对白禁止进入 TTS 旁白流程')
  const assetIds: number[] = []
  // 方案冻结的 settings 只含批准端点快照，不含项目设置：情绪映射的项目覆盖单独从项目取
  const projectEmotionMap = parseEmotionMapOverride((await projectAudioSettings(ctx.run.projectId))['emotion_map'])
  const existing = await db.select().from(genTasks).where(and(eq(genTasks.runId, ctx.run.id), eq(genTasks.stepId, ctx.step.id)))
  for (const line of recipe.plan.lines) {
    if (await runCancelled(ctx.run.id)) throw new RunCancelledError()
    let task = existing.find((t) => JSON.parse(t.params).lineId === line.id)
    if (task?.status === 'succeeded' && task.resultAssetId) {
      assetIds.push(task.resultAssetId)
      continue
    }
    if (task && task.attempts > 0) throw new Error('配音提交状态需核验，不能自动重发')
    const endpoint = await resolveAudioEndpoint(pin.provider, pin)
    if (!task) {
      task = await ctx.createTask({ kind: 'audio', provider: pin.provider, model: pin.model, prompt: line.text, params: JSON.stringify({ lineId: line.id, configId: pin.configId }) })
    }
    await db.update(genTasks).set({ status: 'processing', attempts: 1, updatedAt: Date.now() }).where(eq(genTasks.id, task!.id))
    emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task!.id, status: 'processing' })
    try {
      // 情绪透传：按端点的情绪声明下发（实例 extra 显式声明优先，未声明走该型号的协议固定字段兜底）；透传完整 emotion_hint
      const emotionPayload = resolveEmotionPayload(line.emotion_hint ?? '', endpoint.emotion, projectEmotionMap)
      const data = await synthSpeech(line.text, endpoint, { voice: recipe.voice, emotion: emotionPayload ?? undefined })
      ensureProjectDirs(ctx.run.projectId)
      const name = `${Date.now()}-voice-${line.id}.mp3`
      const relPath = relPathOf(ctx.run.projectId, 'voice', name)
      writeFileSync(absPathOf(relPath), data)
      // AI 生成语音恒打标（不可关；失败旁路 warn + tags，不阻断登记）
      const abs = absPathOf(relPath)
      const label = await labelGeneratedFile(abs, 'mp3')
      const labeledBuf = readFileSync(abs)
      const aigc = label.ok && label.produceId ? { produceId: label.produceId, produceAt: Date.now() } : null
      const asset = await registerAsset(ctx.run.projectId, {
        runId: ctx.run.id, stepId: ctx.step.id, taskId: task!.id, kind: 'audio', purpose: 'voice',
        name, relPath, mime: 'audio/mpeg', ext: 'mp3', fileSize: labeledBuf.byteLength, sha256: sha256Hex(labeledBuf),
        prompt: line.text, params: { lineId: line.id, voice: recipe.voice, provider: pin.provider, model: pin.model, emotionHint: line.emotion_hint ?? null, emotionSent: emotionPayload?.value ?? null, ...(aigc ? { aigc } : {}) },
        tags: aigc ? ['aigc'] : ['aigc', 'compliance_failed'],
      })
      await db.update(genTasks).set({ status: 'succeeded', resultAssetId: asset.id, updatedAt: Date.now(), completedAt: Date.now() }).where(eq(genTasks.id, task!.id))
      await recordUsage({ projectId: ctx.run.projectId, runId: ctx.run.id, stepId: ctx.step.id, taskId: task!.id, assetId: asset.id,
        kind: 'tts', provider: pin.provider, model: pin.model, quantity: line.text.length, unit: 'char', unitPrice: pin.unitPrice })
      assetIds.push(asset.id)
      emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task!.id, status: 'succeeded' })
    } catch (error) {
      const message = mediaFailure(error, true)
      await db.update(genTasks).set({ status: 'failed', errorMsg: message, updatedAt: Date.now() }).where(eq(genTasks.id, task!.id))
      throw new Error(message)
    }
  }
  strictVoicePlan(recipe.plan, await ctx.assetsOf(assetIds), ctx.run.projectId)
  ctx.log('逐镜旁白时长检查通过，允许开始生成镜头')
  return { assetIds }
}
