import { absPathOf } from '../../../services/storage'
import { runAiVideo, type AiVideoApprovedPolicy } from '../../../pipeline/actions/ai-video'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { compileDialogueShot, dialogueAudioOptions } from '../dialogue'
import { dialogueSource } from '../dialogue-cache'
import { inspectDialogueMedia } from '../dialogue-media'
import { recipeOf, recipeFirstFrameId } from '../recipe'

export async function creationVideo(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('轻松创作视频缺少批准方案')
  const dialogue = recipe.plan.performance === 'dialogue'
  const approved: AiVideoApprovedPolicy = {
    dialogue,
    i2v: recipe.videoMode === 'i2v',
    maxAttempts: 1,
    unitPrice: recipe.endpoints.video!.unitPrice,
    firstFrameReadFailureMessage: '首帧读取失败，禁止降级文生视频',
    assertInputs(shots, voiceIds) {
      if (dialogue && (voiceIds.length || JSON.stringify(shots) !== JSON.stringify(recipe.plan.shots))) {
        throw new Error('对白视频输入必须与批准分镜一致且不能混入 TTS')
      }
    },
    audioOptions(provider, model) {
      return dialogue ? dialogueAudioOptions(provider!, model!) : null
    },
    firstFrameAssetId(shotId) {
      return recipeFirstFrameId(recipe, shotId)
    },
    requestDuration(shotId, fallback) {
      return recipe.requestDurations[shotId] ?? fallback
    },
    promptForShot(shotId) {
      if (!dialogue) return null
      const compiled = compileDialogueShot(recipe.plan, shotId)
      return { prompt: compiled.prompt, dialogueHash: compiled.dialogueHash }
    },
    dialogueHashForShot(shotId) {
      return compileDialogueShot(recipe.plan, shotId).dialogueHash
    },
    rejectParamDrift() {
      throw new Error('已批准视频任务参数发生变化，请重新规划')
    },
    assertCanSubmit(task) {
      if (task.attempts > 0 && !task.taskId && task.status !== 'succeeded') {
        throw new Error('此前视频提交状态需核验，不能自动重发')
      }
    },
    inspectDialogue(path) {
      inspectDialogueMedia(path)
    },
    async verifyAssets(outputs, shotIds) {
      for (const [index, asset] of outputs.entries()) {
        if (!recipe.estimatedDialogue) dialogueSource(recipe, shotIds[index]!, asset, ctx.run.projectId)
        inspectDialogueMedia(absPathOf(asset.relPath!))
      }
    },
  }
  return runAiVideo(ctx, { approved })
}