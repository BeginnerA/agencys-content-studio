import { strictVoicePlan } from '../../../pipeline/actions/ffmpeg-merge/strict'
import { runSubtitle, subtitle } from '../../../pipeline/actions/subtitle'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { recipeOf } from '../recipe'

export async function strictSubtitle(ctx: StepContext): Promise<StepResult> {
  if (ctx.def.params?.['strict_delivery'] !== true) return subtitle(ctx)
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('严格字幕缺少批准方案')
  return runSubtitle(ctx, {
    async alignVoices(voices) {
      const aligned = strictVoicePlan(recipe.plan, voices, ctx.run.projectId)
      return new Map(aligned.lines.map((line) => [
        line.lineId,
        Math.round((line.timelineStart - line.speechStart) * 1000),
      ]))
    },
  })
}
