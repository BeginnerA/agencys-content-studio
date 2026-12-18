import { runAiImage, type AiImageApprovedPolicy } from '../../../pipeline/actions/ai-image'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { MAX_REFS_PER_SHOT } from '../../../services/ref-selection'
import { compileDialogueShot } from '../dialogue'
import { recipeOf, recipeRefImageIds } from '../recipe'

/** 并入 ai_image 参考图通道的批准参考角色（风格/主体/首帧） */
const IMAGE_REF_ROLES = ['style', 'subject', 'first_frame'] as const

export async function creationImage(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('轻松创作图像缺少批准方案')
  const dialogue = recipe.plan.performance === 'dialogue'
  const approved: AiImageApprovedPolicy = {
    dialogue,
    maxAttempts: 1,
    unitPrice: recipe.endpoints.image!.unitPrice,
    refReadFailureMessage: dialogue ? '对白批准参考图读取失败，禁止静默跳过' : null,
    assertShots(shots) {
      if (dialogue && JSON.stringify(shots) !== JSON.stringify(recipe.plan.shots)) {
        throw new Error('对白首帧输入必须与批准分镜一致')
      }
    },
    assertRefCapability(shots, refCap) {
      if (!dialogue) return
      if (shots.some((shot) => {
        const count = recipeRefImageIds(recipe, shot.id, IMAGE_REF_ROLES).length
        return count > MAX_REFS_PER_SHOT || (count > 0 && refCap !== 'base64')
      })) throw new Error('对白批准参考图无法完整传递，请调整参考数量或图像实例')
    },
    approvedRefIds(shotId) {
      return recipeRefImageIds(recipe, shotId, IMAGE_REF_ROLES)
    },
    promptForShot(shotId, fallback) {
      return dialogue ? compileDialogueShot(recipe.plan, shotId).imagePrompt : fallback
    },
    rejectParamDrift() {
      throw new Error('已批准图像任务参数发生变化，请重新规划')
    },
    assertCanSubmit(task) {
      if (task.attempts > 0 && !task.taskId && task.status !== 'succeeded') {
        throw new Error('此前媒体提交状态需核验，不能自动重发')
      }
    },
  }
  return runAiImage(ctx, { approved })
}
