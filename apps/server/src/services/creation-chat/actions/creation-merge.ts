import { readFileSync } from 'node:fs'
import { hashJson } from '../../../hash'
import { absPathOf } from '../../../services/storage'
import { runFfmpegMerge } from '../../../pipeline/actions/ffmpeg-merge'
import type { MergeApprovedPolicy, MergeDialogueClip } from '../../../pipeline/actions/ffmpeg-merge/types'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import type { Asset } from '../../../db/schema'
import { validatedDialogueClip } from '../dialogue-cache'
import {
  dialogueSrt,
  estimateDialogueClip,
  estimatedDialogueSrt,
  estimatedValidationHash,
  inspectDialogueMedia,
  type EstimatedDialogueClip,
} from '../dialogue-media'
import { recipeOf } from '../recipe'
import { assertStrictOutput, assertStrictSrt, strictSegments, strictVoicePlan } from '../strict-merge'

const ASPECT_RESOLUTION = { '9:16': '720x1280', '16:9': '1280x720', '1:1': '720x720' } as const

export async function creationMerge(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('轻松创作合成缺少批准方案')
  const estimated = recipe.estimatedDialogue === true
  const approved: MergeApprovedPolicy = {
    dialogue: recipe.plan.performance === 'dialogue',
    estimatedDialogue: estimated,
    resolution: ASPECT_RESOLUTION[recipe.plan.aspectRatio],
    strictBgmAssetId: recipe.refs.find((ref) => ref.role === 'bgm')?.assetId ?? null,
    musicMode: recipe.plan.music ?? null,
    musicPin: recipe.endpoints.music ?? null,
    musicStyle: recipe.plan.style ?? '',
    segments(rows) {
      return strictSegments(recipe.plan, rows, ctx.run.projectId)
    },
    async dialogueClips(rows) {
      if (estimated) {
        return recipe.plan.shots.map((shot, index) =>
          estimateDialogueClip(recipe.plan, shot.id, rows[index]!, ctx.run.projectId)) as unknown as MergeDialogueClip[]
      }
      return await Promise.all(recipe.plan.shots.map((shot, index) =>
        validatedDialogueClip(recipe, shot.id, rows[index]!, ctx.run.projectId))) as unknown as MergeDialogueClip[]
    },
    verifyDialogueSubtitle(args) {
      if (args.voiceCount || !args.srtRelPath || args.subtitleCount !== 1) {
        throw new Error('人物对白必须使用原声和配套字幕，禁止混入 TTS')
      }
      const expected = estimated
        ? estimatedDialogueSrt(recipe.plan, args.clips as unknown as EstimatedDialogueClip[])
        : dialogueSrt(args.clips as Array<Awaited<ReturnType<typeof validatedDialogueClip>>>)
      const validationHash = estimated
        ? estimatedValidationHash(args.clips as unknown as EstimatedDialogueClip[])
        : hashJson({ policy: recipe.asr!.policy, clips: args.clips })
      const subtitle = args.subtitle
      if (!subtitle || subtitle.projectId !== args.projectId || subtitle.deletedAt !== null || subtitle.kind !== 'text'
        || JSON.parse(subtitle.params ?? '{}').validationHash !== validationHash
        || readFileSync(absPathOf(args.srtRelPath), 'utf8') !== expected) {
        throw new Error('对白字幕与当前原声不匹配，禁止使用陈旧字幕')
      }
    },
    voicePlan(voices: Asset[]) {
      return strictVoicePlan(recipe.plan, voices, ctx.run.projectId)
    },
    assertSrt(path, plan, voices) {
      assertStrictSrt(path, recipe.plan, plan, voices)
    },
    assertOutput(path) {
      assertStrictOutput(path, recipe.plan.duration)
    },
    inspectOutput(path) {
      const timing = inspectDialogueMedia(path)
      if (Math.abs(timing.videoDuration - recipe.plan.duration) > 0.15
        || Math.abs(timing.audioDuration - recipe.plan.duration) > 0.15
        || Math.abs(timing.audioStart - timing.videoStart) > 0.05) {
        throw new Error('原声成片音画时长或时间基准检查失败')
      }
    },
  }
  return runFfmpegMerge(ctx, { approved })
}