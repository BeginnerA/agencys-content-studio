import { z } from 'zod'
import { type PipelineRun } from '../../db/schema'
import { resolveEndpoint } from '../../adapters/provider'
import { creationPlanSchema, refSchema, type CreationRef } from './contract'
import { hashJson } from '../../hash'
import { isEasyChainRun } from '../../pipeline/chain'
import { resolveStrictAsrEndpoint } from '../strict-asr'
import { resolveAudioEndpoint, resolveTtsVoice } from '../tts'

export const endpointSnapshotSchema = z.object({
  configId: z.number().int().positive(), configHash: z.string().length(64),
  provider: z.string(), model: z.string().min(1),
  unitPrice: z.number().nonnegative().nullable(),
}).strict()
export type EndpointSnapshot = z.infer<typeof endpointSnapshotSchema>
export const recipeSchema = z.object({
  sessionId: z.number().int().positive(),
  plan: creationPlanSchema,
  endpoints: z.object({ image: endpointSnapshotSchema.optional(), video: endpointSnapshotSchema.optional(), audio: endpointSnapshotSchema.optional(), music: endpointSnapshotSchema.optional() }),
  videoMode: z.enum(['i2v', 't2v', 'none']),
  requestDurations: z.record(z.string(), z.number().positive()),
  // resolution=null = 该实例不按档位消费画质（像素尺寸或忽略档位的通道），非「未填」占位
  voice: z.string().min(1).optional(), imageSize: z.string(), resolution: z.string().nullable(),
  templateHash: z.string().length(64),
  sources: z.array(z.object({ id: z.number().int().positive(), hash: z.string().length(64) })).min(3).max(3),
  // 参考素材指纹（PreparedRecipe 随之携带 → hashJson({plan,execution}) 天然含参考 → 编辑/删除即停机）
  refs: z.array(refSchema).max(12).default([]),
  asr: endpointSnapshotSchema.extend({
    model: z.literal('whisper-1'), protocol: z.literal('openai_verbose_json'), policy: z.literal('verbatim-segments-v1'),
  }).strict().optional(),
  // 免核验对白标记（历史只读兼容：对白通道已退场，不再新写）：无默认值 → 存量 recipe（narration/旧会话）序列化不增键，hashJson 重算逐字不变（零回归）。
  estimatedDialogue: z.literal(true).optional(),
}).strict().superRefine((recipe, ctx) => {
  const issue = (message: string): void => ctx.addIssue({ code: 'custom', message })
  // 配乐档与端点快照互斥：生乐必须有已批准快照，免费/不配乐档不得挂计费端点。
  // 批准 bgm 参考与配乐档并存不在此拒绝（执行期参考优先，属正常输入）。
  if (recipe.plan.music === 'generated' && !recipe.endpoints.music) issue('AI 生乐缺少已批准端点快照')
  if (recipe.plan.music !== 'generated' && recipe.endpoints.music) issue('非 AI 生乐档不得携带配乐端点快照')
  if (recipe.plan.performance !== 'dialogue') {
    if (!recipe.endpoints.audio || !recipe.voice) issue('旁白必须包含 TTS 实例和音色')
    if (recipe.asr) issue('旁白不得携带对白 ASR 快照')
    if (recipe.estimatedDialogue) issue('旁白不得携带免核验对白标记')
    return
  }
  if (!recipe.endpoints.video || recipe.videoMode === 'none') issue('对白必须包含原生视频实例')
  // 对白两条路线互斥（历史只读兼容：执行链已退场，仅用于历史 recipe 解析/哈希兼容）：strict（逐字 ASR 快照）或 estimated（原生出声 + 估算字幕）
  if (!recipe.asr && !recipe.estimatedDialogue) issue('对白必须携带严格 ASR 快照或显式免核验标记')
  if (recipe.asr && recipe.estimatedDialogue) issue('严格 ASR 快照与免核验标记互斥')
  if (recipe.endpoints.audio || recipe.voice) issue('对白不得使用独立 TTS 或旁白音色')
  if (recipe.videoMode === 'i2v' && !recipe.endpoints.image) issue('图生对白缺少首帧图像实例')
  if (recipe.plan.shots.some((s) => !recipe.requestDurations[s.id] || recipe.requestDurations[s.id]! < s.duration)) issue('对白请求镜长不得小于批准镜长')
})
export type CreationRecipe = z.infer<typeof recipeSchema>
export type { CreationRef }

/** 对话专用内部模板判定：判定真源分两处——历史轻松创作模板名单与各模板 YAML 顶层 `visibility: conversation` 标记，见 retired-easy-templates；
 *  此处转发导出以保持既有调用方的导入路径不变。 */
export { isCreationTemplate } from './retired-easy-templates'

/**
 * 「受理状态不明」任务判定（单一真源）：已提交过（attempts>0）但既无第三方任务号（taskId）
 * 也无已捕获产物（resultAssetId）且未成功——供应商侧可能已受理并在计费，盲目重投=重复扣费，必须人工核验。
 * 供 resume 闸门、task 重试、画布读侧聚合、返修能力判定与自愈环统一消费；409 needs_verification 的任务清单即由它筛出。
 */
export const isAmbiguousSubmitted = (
  t: { status: string; attempts: number; taskId?: string | null; resultAssetId?: number | null },
): boolean => t.status !== 'succeeded' && t.attempts > 0 && !t.taskId && !t.resultAssetId

function taskParams(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 已成功任务按 (kind, params[key] === id) 归属：剩余预算与剩余未计价共用同一「还会重跑什么」判据。 */
export function succeededTaskOf(
  tasks: Array<{ kind: string; status: string; params: string | null }>,
): (kind: string, key: 'shotId' | 'lineId', id: string) => boolean {
  return (kind, key, id) =>
    tasks.some((t) => t.kind === kind && t.status === 'succeeded' && taskParams(t.params)[key] === id)
}

/**
 * 续跑「剩余工作」的未计价项：只看会被重跑的任务所绑定的端点快照。
 * 规划期已消费的参考解析与已成功任务不计入——旧预检快照里的它们曾是永久闸门。
 * musicPending 表达「本 run 是否仍可能出乐」：调用点按 loadBgmAsset(runId) === null 传入；
 * 缺省 true 为保守取值——宁可多问一次，不可漏计费。
 */
export function remainingUnpriced(
  recipe: CreationRecipe,
  tasks: Array<{ kind: string; status: string; params: string | null }>,
  musicPending = true,
): string[] {
  const done = succeededTaskOf(tasks)
  const pendingShots = (kind: string): number => recipe.plan.shots.filter((s) => !done(kind, 'shotId', s.id)).length
  const items: string[] = []
  const push = (pin: EndpointSnapshot | undefined, label: string, count: number): void => {
    if (pin && pin.unitPrice === null && count > 0) items.push(`${pin.provider} / ${pin.model}（${label} × ${count}）`)
  }
  if (recipe.plan.performance !== 'dialogue') {
    push(recipe.endpoints.audio, '配音', recipe.plan.lines.filter((l) => !done('audio', 'lineId', l.id)).length)
  }
  if (recipe.asr) push(recipe.asr, '原声转写', pendingShots('asr'))
  push(recipe.endpoints.image, recipe.videoMode === 'i2v' ? '动态首帧' : '图文画面', pendingShots('image'))
  push(recipe.endpoints.video, '动态镜头', pendingShots('video'))
  // 生乐按「一次」计：尚未绑定乐曲且档位快照未计价时，续跑必须先让用户确认这笔可能的费用。
  if (musicPending) push(recipe.endpoints.music, 'AI 生乐', 1)
  return items
}

export function recipeOf(run: Pick<PipelineRun, 'templateKey' | 'input' | 'chainKind'>): CreationRecipe | null {
  if (!isEasyChainRun(run)) return null
  const input = JSON.parse(run.input)
  return recipeSchema.parse(JSON.parse(input.recipe))
}

export interface ResumeConfigDrift { service: string; from: string; to: string | null; detail?: string }

/** 恢复前只读配置检查，供运行详情和会话详情共用；不重钉快照、不触发供应商请求。 */
export async function describeRunConfigDrift(run: Pick<PipelineRun, 'templateKey' | 'input' | 'status' | 'chainKind'>): Promise<ResumeConfigDrift[]> {
  if (!isEasyChainRun(run) || !['failed', 'cancelled'].includes(run.status)) return []
  let recipe: CreationRecipe | null
  try { recipe = recipeOf(run) } catch { return [] }
  if (!recipe) return []
  const drift: ResumeConfigDrift[] = []
  for (const service of ['audio', 'image', 'video'] as const) {
    const pin = recipe.endpoints[service]
    if (!pin) continue
    try { await resolveEndpoint(service, pin.provider, pin) }
    catch {
      let to: string | null = null
      try { to = (await resolveEndpoint(service, pin.provider, { configId: pin.configId })).model ?? null } catch { /* 当前实例不可用 */ }
      const entry: ResumeConfigDrift = { service, from: pin.model, to }
      // 音色不在端点快照里却随配置生效：音频漂移时一并透出演色变化，避免用户在不知情下改声或撞上跨族冲突。
      if (service === 'audio' && recipe.voice) {
        try {
          const ep = await resolveAudioEndpoint(pin.provider, { configId: pin.configId })
          const resolved = resolveTtsVoice(ep.providerKey, ep.model, ep.voice || recipe.voice)
          if (resolved.issue) entry.detail = `音色「${recipe.voice}」不适用于当前语音模型，恢复前需在语音实例改选音色`
          else if (resolved.voice && resolved.voice !== recipe.voice) entry.detail = `音色 ${recipe.voice} → ${resolved.voice}`
        } catch { /* 实例不可解析时 to=null 已表达 */ }
      }
      drift.push(entry)
    }
  }
  if (recipe.asr) {
    try { await resolveStrictAsrEndpoint(recipe.asr) }
    catch {
      let to: string | null = null
      // 与显式接受漂移后的 snapshotStrictAsr 同源；展示 ASR 型号，不拿语音实例的 TTS 型号替代。
      try { to = (await resolveStrictAsrEndpoint()).model } catch { /* 无合格严格 ASR */ }
      drift.push({ service: 'asr', from: recipe.asr.model, to })
    }
  }
  // 生乐快照与 audio/image/video 同一判据：实例被删或改到不可解析 → 恢复前如实报告漂移。
  if (recipe.endpoints.music) {
    const pin = recipe.endpoints.music
    try { await resolveEndpoint('music', pin.provider, pin) }
    catch {
      let to: string | null = null
      try { to = (await resolveEndpoint('music', pin.provider, { configId: pin.configId })).model ?? null } catch { /* 当前实例不可用 */ }
      drift.push({ service: 'music', from: pin.model, to })
    }
  }
  return drift
}
