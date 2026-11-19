import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, projects, creationSessions, type PipelineRun } from '../../db/schema'
import { loadTemplate, templateFlags } from '../../pipeline/loader'
import { resolveEndpoint, type EndpointPin } from '../../adapters/provider'
import { absPathOf, readTextAsset, sha256Hex } from '../storage'
import { creationPlanSchema, hashJson, refSchema, type CreationRef } from './contract'
import type { RunSettings } from '../../pipeline/context'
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
  voice: z.string().min(1).optional(), imageSize: z.string(), resolution: z.string(),
  templateHash: z.string().length(64),
  sources: z.array(z.object({ id: z.number().int().positive(), hash: z.string().length(64) })).min(3).max(3),
  // 参考素材指纹（PreparedRecipe 随之携带 → hashJson({plan,execution}) 天然含参考 → 编辑/删除即停机）
  refs: z.array(refSchema).max(12).default([]),
  asr: endpointSnapshotSchema.extend({
    model: z.literal('whisper-1'), protocol: z.literal('openai_verbose_json'), policy: z.literal('verbatim-segments-v1'),
  }).strict().optional(),
  // 免核验对白标记（路 B）：仅当用户显式关闭严格 ASR（dialogue_asr.strict=false）且视频模型命中原生对白背书时
  // 由预检写入；无默认值 → 存量 recipe（narration/旧会话）序列化不增键，hashJson 重算逐字不变（零回归）。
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
  // 对白两条路线互斥：strict（逐字 ASR 快照，执行链仍冻结）或 estimated（原生出声 + 估算字幕）
  if (!recipe.asr && !recipe.estimatedDialogue) issue('对白必须携带严格 ASR 快照或显式免核验标记')
  if (recipe.asr && recipe.estimatedDialogue) issue('严格 ASR 快照与免核验标记互斥')
  if (recipe.endpoints.audio || recipe.voice) issue('对白不得使用独立 TTS 或旁白音色')
  if (recipe.videoMode === 'i2v' && !recipe.endpoints.image) issue('图生对白缺少首帧图像实例')
  if (recipe.plan.shots.some((s) => !recipe.requestDurations[s.id] || recipe.requestDurations[s.id]! < s.duration)) issue('对白请求镜长不得小于批准镜长')
})
export type CreationRecipe = z.infer<typeof recipeSchema>
export type { CreationRef }

/** 轻松创作批准链内部模板判定（单一真源 = 各 easy-* YAML 顶层 `visibility: conversation` 标记，经 loader.templateFlags 派生）：
 *  治理可见性阻断（专业选择器/默认模板/路由白名单/启动守卫）一律按此判定，不维护中心键集；新增/下架内部模板只需改该模板自身 YAML。 */
export const isCreationTemplate = (key: string): boolean => templateFlags(key).conversationOnly

/** 本 run 是否走轻松创作批准链（六段精细投影 / recipe 端点冻结 / 逐镜续跑）。
 *  优先读 run 上的显式种类标记 chainKind（新建 run 由确认/续跑入口落库）；
 *  无标记（本列上线前的存量 run）时回退按模板可见性判定，保证既有 run 行为逐字不变。 */
export const isEasyChainRun = (run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): boolean =>
  run.chainKind != null ? run.chainKind === 'easy' : isCreationTemplate(run.templateKey)

/**
 * 「受理状态不明」任务判定（单一真源）：已提交过（attempts>0）但既无第三方任务号（taskId）
 * 也无已捕获产物（resultAssetId）且未成功——供应商侧可能已受理并在计费，盲目重投=重复扣费，必须人工核验。
 * 与 retryCreation 的 needs_verification 判定同源；供 resume 委派、task 重试、画布读模型统一消费。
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

export function pinOf(settings?: Record<string, unknown>): EndpointPin | undefined {
  if (typeof settings?.configId !== 'number') return undefined
  return { configId: settings.configId, configHash: String(settings.configHash ?? '') }
}

/** 参考媒体内容摘要（二进制 sha256；与 importFiles 登记口径一致，供执行前篡改核验）。 */
export function refContentHash(asset: { relPath: string | null }): string {
  if (!asset.relPath) throw new Error('参考素材无本地文件，禁止执行')
  return sha256Hex(new Uint8Array(readFileSync(absPathOf(asset.relPath))))
}

/** 本镜可用图片参考 assetId（保序去重）：kind image 且 role∈roles 且（全局 shotId=null 或 ===shotId）。 */
export function recipeRefImageIds(recipe: CreationRecipe | null, shotId: string, roles: readonly CreationRef['role'][]): number[] {
  if (!recipe) return []
  const ids: number[] = []
  const seen = new Set<number>()
  for (const ref of recipe.refs) {
    if (ref.kind !== 'image' || !roles.includes(ref.role)) continue
    if (ref.shotId != null && ref.shotId !== shotId) continue
    if (!seen.has(ref.assetId)) { seen.add(ref.assetId); ids.push(ref.assetId) }
  }
  return ids
}

/** 本镜首帧参考 assetId：shot 级 first_frame 优先，否则全局（shotId=null）；无 → null。 */
export function recipeFirstFrameId(recipe: CreationRecipe | null, shotId: string): number | null {
  if (!recipe) return null
  const shotLevel = recipe.refs.find((r) => r.kind === 'image' && r.role === 'first_frame' && r.shotId === shotId)
  if (shotLevel) return shotLevel.assetId
  return recipe.refs.find((r) => r.kind === 'image' && r.role === 'first_frame' && (r.shotId ?? null) === null)?.assetId ?? null
}

/** 只读核验批准素材；被编辑或删除则停机，不静默消费新版本。 */
export async function assertRecipeSources(run: PipelineRun, recipe: CreationRecipe): Promise<void> {
  const [project] = await db.select().from(projects).where(and(eq(projects.id, run.projectId), isNull(projects.deletedAt)))
  if (!project) throw new Error('项目不存在或已删除，禁止继续制作')
  const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, recipe.sessionId))
  if (!session || session.projectId !== run.projectId || session.runId !== run.id || !session.approvedPlan || hashJson(JSON.parse(session.approvedPlan)) !== hashJson(recipe)) throw new Error('运行未关联当前已批准方案，禁止执行')
  if (!run.templateSnapshot || hashJson(JSON.parse(run.templateSnapshot)) !== recipe.templateHash || hashJson(loadTemplate(run.templateKey)) !== recipe.templateHash) throw new Error('已批准模板版本发生变化，请重新规划')
  const input = JSON.parse(run.input)
  if (input.motion !== (recipe.plan.mode === 'dynamic') || input.i2v !== (recipe.videoMode === 'i2v') || input._params) throw new Error('执行模式与批准方案不符')
  for (const [i, field] of ['script', 'lines', 'shots'].entries()) if (JSON.stringify(input[field]) !== JSON.stringify([recipe.sources[i]!.id])) throw new Error('执行素材与批准方案不符')
  const expected = [recipe.plan.script, JSON.stringify(recipe.plan.lines), JSON.stringify(recipe.plan.shots)]
  if (recipe.sources.some((s, i) => s.hash !== hashJson(expected[i]))) throw new Error('批准素材摘要与计划不符')
  const rows = await db.select().from(assets).where(inArray(assets.id, [...recipe.sources.map((s) => s.id), ...recipe.refs.map((r) => r.assetId)]))
  for (const src of recipe.sources) {
    const a = rows.find((row) => row.id === src.id)
    if (!a || a.projectId !== run.projectId || a.deletedAt !== null || a.kind !== 'text') throw new Error('批准素材不存在、已删除或不属于本项目')
    if (hashJson(await readTextAsset(a.id)) !== src.hash) throw new Error('已批准脚本或分镜被修改，请重新规划并确认')
  }
  // 参考素材核验：项目归属 / 未软删 / kind 相符 / 二进制摘要一致；任一不符停机（不静默消费新素材）
  for (const ref of recipe.refs) {
    const a = rows.find((row) => row.id === ref.assetId)
    if (!a || a.projectId !== run.projectId || a.deletedAt !== null) throw new Error('参考素材不存在、已删除或不属于本项目，请重新确认')
    if (a.kind !== ref.kind) throw new Error('参考素材类型已变化，请重新确认')
    if (refContentHash(a) !== ref.hash) throw new Error('参考素材内容已变化，请重新确认新方案')
  }
}

export async function frozenSettings(run: PipelineRun, action: string): Promise<RunSettings | null> {
  const recipe = recipeOf(run)
  if (!recipe) return null
  await assertRecipeSources(run, recipe)
  if (action === 'dialogue_subtitle') {
    if (recipe.plan.performance !== 'dialogue') throw new Error('对白字幕仅适用对白方案')
    // estimated 分支零 ASR：字幕由批准台词估算，不需也不解析 ASR 端点
    if (!recipe.estimatedDialogue) {
      if (!recipe.asr) throw new Error('严格对白字幕缺少 ASR 批准快照')
      const { resolveStrictAsrEndpoint } = await import('../strict-asr')
      await resolveStrictAsrEndpoint(recipe.asr)
    }
  }
  const service = action === 'ai_image' ? 'image' : action === 'ai_video' ? 'video' : action === 'tts' ? 'audio' : null
  if (service) {
    const pin = recipe.endpoints[service]
    if (!pin) throw new Error('批准方案缺少供应商实例')
    await resolveEndpoint(service, pin.provider, pin)
  }
  return {
    image: { ...recipe.endpoints.image, size: recipe.imageSize },
    video: { ...recipe.endpoints.video, aspect_ratio: recipe.plan.aspectRatio, resolution: recipe.resolution },
    audio: { ...recipe.endpoints.audio, voice: recipe.voice },
    llm: {},
  }
}

/**
 * 账户余额类硬失败：钱不到位时重试与「核验供应商任务状态」都没有意义，必须先充值。
 * 只认现场确证过的形态（MiniMax 任务错误 [1008] insufficient balance、HTTP 402、
 * 通用 insufficient balance/quota 与欠费字样）——限速、参数非法、内容审核不在其列，
 * 归到「请充值」会把用户引向错误的处置方向。
 */
const BILLING_FAILURE = /insufficient[_\s-]?(?:balance|quota)|exceeded your current quota|arrearage|余额不足|欠费|\[1008\]/i

/** 固定错误文本不回显供应商响应体，避免网关回显凭证进入日志/对话；仅保留可读的 code/message。 */
export function mediaFailure(error: unknown, pinned: boolean): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (!pinned) return raw
  const match = /HTTP\s+(\d{3})(?::\s*([\s\S]{1,300}))?/.exec(raw)
  const status = match?.[1]
  // 异步任务轮询失败由供应商状态回传错误（无 HTTP 前缀），同样保留方括号 code 与 message
  const task = /\[[A-Za-z0-9._-]{1,40}\][^\n]{0,240}/.exec(raw)
  const detail = providerErrorDetail(match?.[2] ?? task?.[0] ?? '')
  // 余额不足先行分支：该类失败既无产物可恢复也无状态可核验，走通用文案只会把用户引向错误的处置方向。
  if (status === '402' || BILLING_FAILURE.test(raw)) return billingFailure(status, detail)
  return `媒体请求未完成${status ? `（HTTP ${status}）` : ''}${detail ? `：${detail}` : ''}，请核验供应商任务状态后显式恢复；可能已计费`
}

/** 余额不足的可行动文案：直接指向充值；本次未落产物、未计入用量，不必再到供应商侧核验任务状态。 */
function billingFailure(status: string | undefined, detail: string): string {
  return `供应商账户余额不足${status ? `（HTTP ${status}）` : ''}${detail ? `：${detail}` : ''}，本次未产出结果，请充值后重新提交`
}

/**
 * 供应商错误细节脱敏：保留 code/message 便于判断（如音色不兼容、参数非法），
 * 但剥离 URL 查询串、Bearer 令牌与 key/token 赋值，避免凭证经失败文案落库或回显。
 */
function providerErrorDetail(raw: string): string {
  let detail = raw.replace(/\s+/g, ' ').trim()
  if (!detail) return ''
  detail = detail
    .replace(/https?:\/\/[^\s?]+\?[^\s]*/gi, (url) => url.split('?')[0]!)
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'bearer ***')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{6,}/g, '***')
    .replace(/((?:api[_-]?key|apikey|token|secret|authorization)\s*[=:]\s*)[A-Za-z0-9._~+/=-]+/gi, '$1***')
  return detail.slice(0, 200)
}
