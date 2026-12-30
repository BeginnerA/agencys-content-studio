/**
 * 工具面的执行层：把一次工具调用落进 pipeline_steps 承载幂等，并在其上实现动作类工具
 * （图像 / 音频 / 视频 / 合成 / 配乐绑槽 / 方案预检）。
 *
 * 命中已成功的同键步骤时只复放已产的 asset_ids，不再触发动作、任务登记或计费；
 * 在册实例与端点判定取自同域实例层，本模块不重复解析通道。
 */
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineSteps, type Asset, type PipelineRun, type PipelineStep } from '../../db/schema'
import { getAction } from '../../pipeline/actions'
import { createStepContext, type StepContext } from '../../pipeline/context'
import type { TemplateBatch, TemplateStepDef, StepResult } from '../../pipeline/types'
import { bindBgmSlotFromAsset } from '../compose-config'
import { BudgetBlockedError } from '../budget'
import { preflightPlan, resolveVideoInstanceCapabilities } from './preflight'
import { CreationError } from './contract'
import { buildPlanDraft, planContractReport } from './agent-plan-draft'
import { resolveImageCaps } from '../image-caps'
import { modelRetirementRejection } from '../../adapters/model-retirement'
import { chatCompleteWithSearch, LLM_SAFE_MAX_TOKENS, resolveWebSearchEndpoint } from '../llm'
import { todayStamp } from '../date-stamp'
import { recordLlmUsage } from '../usage'
import { readTextAsset, rewriteTextAsset, sha256Hex, writeTextAsset } from '../storage'
import { agentToolTitle } from './agent-tool-schemas'
import { activeConfigs, defaultInstanceFirstIssue, pinForConfigRow, videoModelKey } from './agent-tools-instances'
import {
  errorText,
  fail,
  parseExtra,
  parseJsonObject,
  positiveInt,
  positiveInts,
  projectSettingsOf,
  type AgentRunToolCallContext,
  type AgentToolResult,
} from './agent-tools-base'

export async function runIdempotentTool(
  callCtx: AgentRunToolCallContext,
  toolName: string,
  args: Record<string, unknown>,
  actionKey: string,
  build: (step: PipelineStep) => Promise<{
    inputs: Record<string, unknown>
    params?: Record<string, unknown>
    batch?: TemplateBatch
    configure?: (ctx: StepContext) => void
    run?: (ctx: StepContext, step: PipelineStep) => Promise<{ assetIds: number[]; extra?: Record<string, unknown> }>
  }>,
): Promise<AgentToolResult> {
  const rawKey = typeof args.idempotency_key === 'string' ? args.idempotency_key.trim() : ''
  const stepKey = `${toolName}:${rawKey || callCtx.toolCallId}`
  const existingRows = await db
    .select()
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, callCtx.run.id), eq(pipelineSteps.stepKey, stepKey)))
    .limit(1)
  const existing = existingRows[0]
  if (existing && existing.status === 'succeeded') {
    const out = parseJsonObject(existing.output)
    return { ...out, ok: true, asset_ids: Array.isArray(out.asset_ids) ? out.asset_ids : [], step_id: existing.id, idempotent_replay: true }
  }
  const now = Date.now()
  let step: PipelineStep
  if (existing) {
    const [updated] = await db
      .update(pipelineSteps)
      .set({
        status: 'running',
        attempts: existing.attempts + 1,
        input: JSON.stringify(args),
        output: null,
        error: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      })
      .where(eq(pipelineSteps.id, existing.id))
      .returning()
    step = updated!
  } else {
    const seqRows = await db.select({ seq: pipelineSteps.seq }).from(pipelineSteps).where(eq(pipelineSteps.runId, callCtx.run.id)).orderBy(desc(pipelineSteps.seq)).limit(1)
    const [inserted] = await db
      .insert(pipelineSteps)
      .values({
        runId: callCtx.run.id,
        seq: (seqRows[0]?.seq ?? 0) + 1,
        stepKey,
        actionKey,
        title: agentToolTitle(toolName),
        status: 'running',
        input: JSON.stringify(args),
        attempts: 1,
        startedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    step = inserted!
  }
  try {
    const built = await build(step)
    const def: TemplateStepDef = {
      key: stepKey,
      action: actionKey,
      title: agentToolTitle(toolName),
      inputs: built.inputs,
      ...(built.params ? { params: built.params } : {}),
      ...(built.batch ? { batch: built.batch } : {}),
    }
    const ctx = await createStepContext({
      run: callCtx.run,
      step,
      template: callCtx.template,
      def,
      input: built.inputs,
      projectSettings: await projectSettingsOf(callCtx.run.projectId),
    })
    built.configure?.(ctx)
    const result: StepResult & { extra?: Record<string, unknown> } = built.run ? await built.run(ctx, step) : await getAction(actionKey)(ctx)
    const out: Record<string, unknown> = {
      asset_ids: result.assetIds,
      ...(result.reuseByShot ? { reuse_by_shot: result.reuseByShot } : {}),
      ...(result.extra ?? {}),
    }
    const done = Date.now()
    await db
      .update(pipelineSteps)
      .set({ status: 'succeeded', output: JSON.stringify(out), error: null, completedAt: done, updatedAt: done })
      .where(eq(pipelineSteps.id, step.id))
    return { ...out, ok: true, step_id: step.id }
  } catch (error) {
    const done = Date.now()
    const info = errorText(error)
    await db.update(pipelineSteps).set({ status: 'failed', error: info.message, output: null, completedAt: done, updatedAt: done }).where(eq(pipelineSteps.id, step.id))
    if (error instanceof BudgetBlockedError) throw error
    const voiceResolution = (error as { voiceResolution?: unknown })?.voiceResolution
    const hasVoiceResolution = !!voiceResolution && typeof voiceResolution === 'object' && !Array.isArray(voiceResolution)
    return {
      ok: false,
      error: info,
      step_id: step.id,
      step_attribution: 'created',
      ...(hasVoiceResolution ? { voice_resolution: voiceResolution as Record<string, unknown> } : {}),
    }
  }
}

function normalizeShots(value: unknown, promptKey: string): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const shots: Array<Record<string, unknown>> = []
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const shot = { ...(raw as Record<string, unknown>) }
    if (typeof shot.id !== 'string' || !shot.id.trim()) shot.id = `s${i + 1}`
    if (typeof shot[promptKey] !== 'string' || !(shot[promptKey] as string).trim()) return null
    shots.push(shot)
  }
  return shots
}

async function intermediateTextAsset(run: PipelineRun, step: PipelineStep, name: string, purpose: string, content: string): Promise<Asset> {
  const sha256 = sha256Hex(new TextEncoder().encode(content))
  const [existing] = await db
    .select()
    .from(assets)
    .where(and(eq(assets.runId, run.id), eq(assets.purpose, purpose), eq(assets.sha256, sha256), isNull(assets.deletedAt)))
    .orderBy(asc(assets.id))
    .limit(1)
  if (existing) return existing
  return writeTextAsset(run.projectId, {
    name,
    content,
    purpose,
    stepId: step.id,
    runId: run.id,
    params: { source: 'agent-loop' },
    tags: ['agent-loop'],
  })
}

/** 方案契约相关文本资产的固定名字：同 run 内内容未变就复放，不堆重复台账 */
const PLAN_DRAFT_ASSET_NAME = 'agent-plan-draft.json'
const PLAN_SHOTS_ASSET_NAME = 'agent-plan-shots.json'

/** 写（或复放）一条本 run 的文本资产，返回编号：内容逐字相同就不新建。
 *  草稿影子资产按「同槽改写」处理：同一 run 只留最新一份草稿，内容变了就地改写这条正文与哈希体积，
 *  不在同名下堆第二条活行——堆行会让模型和读侧在同一 run 里猜哪份草稿才是当前的。
 *  已被产物引用的资产（预检通过后的分镜文本）按「逐字复放」处理：内容不同才新建，绝不回写既有产物的正文。 */
async function upsertRunTextAsset(run: PipelineRun, name: string, purpose: string, content: string, mode: 'rewrite' | 'replay' = 'replay'): Promise<number> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.runId, run.id), eq(assets.projectId, run.projectId), eq(assets.name, name), isNull(assets.deletedAt)))
    .orderBy(desc(assets.id))
  for (const row of rows) {
    if (row.kind !== 'text' || !row.relPath) continue
    const existing = await readTextAsset(row.id).catch(() => null)
    if (existing === content) return row.id
    if (mode === 'rewrite') {
      await rewriteTextAsset(row.id, content)
      return row.id
    }
  }
  const asset = await writeTextAsset(run.projectId, {
    name,
    content,
    purpose,
    runId: run.id,
    params: { source: 'agent-loop' },
    tags: ['agent-loop'],
  })
  return asset.id
}

const WEB_SEARCH_SYSTEM = '你是联网检索助手：先用联网检索核实最新信息，再用简洁中文给出可核对的事实结论；查不到就明确说查不到，不要凭记忆补全。'

/** 联网检索的提示词：补上当前日期——检索模型自己没有时钟，相对日期不换算就会被当成别的日子 */
function buildWebSearchPrompt(query: string, now: Date = new Date()): string {
  return [
    `【当前日期】今天是 ${todayStamp(now)}`,
    '【检索需求】',
    query.trim(),
    '',
    '要求：只写有检索来源的事实并保留来源链接；检索需求里的「今天」「明天」「下周」等相对日期一律按上面的当前日期换算。',
  ].join('\n')
}

/** 联网检索工具：按能力矩阵挑一条支持可核验检索的 LLM 实例，带来源返回；无来源引用即失败，不把无出处内容当检索结果 */
async function webSearch(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return fail('bad_arguments', 'query 必须为非空字符串')
  return await runIdempotentTool(callCtx, 'web_search', args, 'web_search', async () => ({
    inputs: { query },
    run: async (ctx, step) => {
      const { endpoint, vendor, notes } = await resolveWebSearchEndpoint()
      const res = await chatCompleteWithSearch(
        [
          { role: 'system', content: WEB_SEARCH_SYSTEM },
          { role: 'user', content: buildWebSearchPrompt(query) },
        ],
        endpoint,
        { search: { vendor }, temperature: 0.2, maxTokens: LLM_SAFE_MAX_TOKENS },
      )
      await recordLlmUsage({
        projectId: ctx.run.projectId,
        runId: ctx.run.id,
        stepId: step.id,
        provider: endpoint.providerKey,
        model: endpoint.model,
        usage: res.usage,
      })
      if (res.citations.length === 0) {
        throw new Error(
          `联网检索未取得任何来源引用（provider=${endpoint.providerKey}，model=${endpoint.model}，vendor=${vendor}）：拒绝把无出处的内容当作检索结果；${notes}`,
        )
      }
      return {
        assetIds: [],
        extra: {
          query,
          answer: res.content,
          citations: res.citations.map((c) => ({
            url: c.url,
            ...(c.title ? { title: c.title } : {}),
            ...(c.snippet ? { snippet: c.snippet } : {}),
          })),
          provider: endpoint.providerKey,
          model: endpoint.model,
          vendor,
        },
      }
    },
  }))
}

async function generateImage(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const shots = normalizeShots(args.shots, 'image_prompt')
  if (!shots) return fail('bad_arguments', 'shots 必须为非空数组，且每项含 id 与 image_prompt')
  const provider = typeof args.provider === 'string' && args.provider.trim() ? args.provider.trim() : undefined
  const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined
  if (model) {
    const retired = modelRetirementRejection(model)
    if (retired) return fail('model_retired', retired)
  }
  let chosenImage: { providerKey: string; model: string | undefined; pin: { configId: number; configHash: string } } | undefined
  if (model || provider) {
    const candidates = await activeConfigs('image')
    const keys = candidates.map((c) => `${c.providerKey}/${c.model ?? ''}`)
    const matched = candidates.filter((c) => (!provider || c.providerKey === provider) && (!model || c.model === model))
    if (matched.length === 0) {
      return fail('capability_not_registered', `图像型号「${provider ?? '*'}/${model ?? '*'}」未在册或未启用；可选键：${keys.join(' / ') || '无'}`)
    }
    const row = matched[0]!
    try {
      const caps = await resolveImageCaps(row.providerKey, row.model ?? undefined)
      if (caps.routingError) return fail('capabilities_unverified', caps.routingError)
    } catch (error) {
      return fail('capabilities_unverified', errorText(error).message)
    }
    const firstIssue = await defaultInstanceFirstIssue(callCtx, 'image', 'ai_image', provider, model, keys)
    if (firstIssue) return firstIssue
    const pin = await pinForConfigRow('image', row.id, row.providerKey)
    if (typeof pin === 'string') return fail('endpoint_unresolved', `图像实例端点解析失败：${pin}；可选键：${keys.join(' / ') || '无'}`)
    chosenImage = { providerKey: row.providerKey, model: row.model ?? undefined, pin }
  }
  return await runIdempotentTool(callCtx, 'generate_image', args, 'ai_image', async (step) => {
    const sb = await intermediateTextAsset(callCtx.run, step, 'agent-shots.json', 'agent_shots', JSON.stringify({ shots }))
    return {
      inputs: { shots: [sb.id] },
      params: {
        ...(typeof args.image_size === 'string' ? { image_size: args.image_size } : {}),
        ...(typeof args.output_purpose === 'string' ? { output_purpose: args.output_purpose } : {}),
      },
      configure: (ctx) => {
        if (chosenImage) {
          ctx.settings.image = {
            ...(ctx.settings.image ?? {}),
            provider: chosenImage.providerKey,
            ...(chosenImage.model ? { model: chosenImage.model } : {}),
            configId: chosenImage.pin.configId,
            configHash: chosenImage.pin.configHash,
          }
        }
      },
    }
  })
}

async function generateAudio(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  if (!Array.isArray(args.lines) || args.lines.length === 0) return fail('bad_arguments', 'lines 必须为非空台词数组')
  const lines = args.lines.map((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    if (typeof item.text !== 'string' || !item.text.trim()) return null
    return {
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `l${i + 1}`,
      text: item.text,
      ...(typeof item.speaker === 'string' ? { speaker: item.speaker } : {}),
      ...(typeof item.voice_hint === 'string' ? { voice_hint: item.voice_hint } : {}),
      ...(typeof item.emotion_hint === 'string' ? { emotion_hint: item.emotion_hint } : {}),
    }
  })
  if (lines.some((l) => l === null)) return fail('bad_arguments', '每句台词都必须有非空 text')
  const normalized = lines as Array<Record<string, unknown>>
  return await runIdempotentTool(callCtx, 'generate_audio', args, 'tts', async (step) => {
    const linesAsset = await intermediateTextAsset(callCtx.run, step, 'agent-lines.json', 'agent_lines', JSON.stringify({ lines: normalized }))
    return {
      inputs: { lines: [linesAsset.id] },
      params: { ...(typeof args.voice === 'string' && args.voice.trim() ? { voice: args.voice.trim() } : {}) },
    }
  })
}

async function generateVideo(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const promptField = typeof args.prompt_field === 'string' && args.prompt_field.trim() ? args.prompt_field.trim() : 'image_prompt'
  const shots = normalizeShots(args.shots, promptField)
  if (!shots) return fail('bad_arguments', `shots 必须为非空数组，且每项含 id 与 ${promptField}`)
  const provider = typeof args.provider === 'string' && args.provider.trim() ? args.provider.trim() : undefined
  const requestedModel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined
  const candidates = await activeConfigs('video')
  const keys = candidates.map((c) => videoModelKey(c.providerKey, c.model))
  if (requestedModel) {
    const retiredRequested = modelRetirementRejection(requestedModel)
    if (retiredRequested) {
      return fail('model_retired', `${retiredRequested}；可选键：${keys.join(' / ') || '无'}`)
    }
  }
  const matched = candidates.filter((c) => (!provider || c.providerKey === provider) && (!requestedModel || c.model === requestedModel))
  if (matched.length === 0) {
    return fail('capability_not_registered', `视频型号「${provider ?? '*'}/${requestedModel ?? '*'}」未在册或未启用，不能静默换型号或降级；可选键：${keys.join(' / ') || '无'}`)
  }
  const chosen = matched[0]!
  const retiredChosen = modelRetirementRejection(chosen.model)
  if (retiredChosen) return fail('model_retired', `${retiredChosen}；可选键：${keys.join(' / ') || '无'}`)
  const resolved = resolveVideoInstanceCapabilities(chosen.providerKey, chosen.model ?? '', parseExtra(chosen.extra))
  if (resolved.kind === 'unverified') {
    return fail('capabilities_unverified', `${resolved.error.message}；可选键：${keys.join(' / ') || '无'}`)
  }
  if (resolved.kind === 'declared' && resolved.issue) {
    return fail(resolved.issue.code, `${resolved.issue.message}；可选键：${keys.join(' / ') || '无'}`)
  }
  if (provider || requestedModel) {
    const firstIssue = await defaultInstanceFirstIssue(callCtx, 'video', 'ai_video', provider, requestedModel, keys)
    if (firstIssue) return firstIssue
  }
  const videoPin = await pinForConfigRow('video', chosen.id, chosen.providerKey)
  if (typeof videoPin === 'string') return fail('endpoint_unresolved', `视频实例端点解析失败：${videoPin}；可选键：${keys.join(' / ') || '无'}`)
  const voices = positiveInts(args.voices)
  return await runIdempotentTool(callCtx, 'generate_video', args, 'ai_video', async (step) => {
    const sb = await intermediateTextAsset(callCtx.run, step, 'agent-shots.json', 'agent_shots', JSON.stringify({ shots }))
    return {
      inputs: { shots: [sb.id], ...(voices.length > 0 ? { voices } : {}) },
      params: { ...(promptField !== 'image_prompt' ? { prompt_field: promptField } : {}) },
      configure: (ctx) => {
        ctx.settings.video = {
          ...(ctx.settings.video ?? {}),
          provider: chosen.providerKey,
          ...(chosen.model ? { model: chosen.model } : {}),
          configId: videoPin.configId,
          configHash: videoPin.configHash,
          ...(typeof args.duration === 'number' ? { duration: args.duration } : {}),
          ...(typeof args.aspect_ratio === 'string' ? { aspect_ratio: args.aspect_ratio } : {}),
          ...(typeof args.resolution === 'string' ? { resolution: args.resolution } : {}),
        }
      },
    }
  })
}

async function compose(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const inputs: Record<string, unknown> = {}
  for (const key of ['images', 'motion_clips', 'shots', 'voices', 'subtitle'] as const) {
    const ids = positiveInts(args[key])
    if (ids.length > 0) inputs[key] = ids
  }
  if (!inputs.images && !inputs.motion_clips) return fail('bad_arguments', 'compose 需要 images 或 motion_clips 至少一项')
  // 方案是「沿用还是显式」由本参数决定：显式携带先过方案契约（不合契约整份拒绝、不触发动作、不落库），
  // 省略即沿用本次预检通过的那份方案（预检产出的分镜文本资产与方案草稿资产已随回执给出编号）。
  const planProvided = args.plan !== undefined && args.plan !== null
  if (planProvided) {
    const draft = buildPlanDraft(args.plan)
    if (draft.rejection) return fail(draft.rejection.code, draft.rejection.message)
    if (!draft.structured || draft.issues.length || !draft.planJson) {
      return fail('invalid_plan', draft.receipt || `plan 不符合创作方案契约：形状与跨字段约束见 preflight 的工具说明，被拒的方案不会进入合成`)
    }
    await upsertRunTextAsset(callCtx.run, PLAN_DRAFT_ASSET_NAME, 'agent_plan_draft', draft.planJson, 'rewrite')
  }
  const params: Record<string, unknown> = {}
  for (const key of ['resolution', 'bgm_mode', 'transition'] as const) {
    if (typeof args[key] === 'string' && (args[key] as string).trim()) params[key] = (args[key] as string).trim()
  }
  for (const key of ['fps', 'duration_per_shot'] as const) {
    if (typeof args[key] === 'number' && Number.isFinite(args[key] as number)) params[key] = args[key]
  }
  const result = await runIdempotentTool(callCtx, 'compose', args, 'ffmpeg_merge', async () => ({ inputs, params }))
  if (result.ok !== true) return result
  return {
    ...result,
    plan_source: planProvided ? 'explicit' : 'inherited',
    plan_source_hint: planProvided
      ? '本次按你显式携带的创作方案合成（方案已落草稿文本资产）'
      : '本次省略 plan，沿用最近一次预检通过的那份方案；要改分镜请显式带 plan 重走 preflight',
  }
}

async function bindBgm(callCtx: AgentRunToolCallContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const sourceId = positiveInt(args.source_asset_id)
  if (!sourceId) return fail('bad_arguments', 'source_asset_id 必须为正整数')
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, sourceId), eq(assets.projectId, callCtx.run.projectId), isNull(assets.deletedAt)))
    .limit(1)
  const source = rows[0]
  if (!source) return fail('bad_asset', `源音频资产 #${sourceId} 不存在、已删除或不属于本项目`)
  if (source.kind !== 'audio') return fail('bad_asset', `源资产 #${sourceId} 不是音频资产（实际类型 ${source.kind}）`)
  if (!source.relPath) return fail('bad_asset', `源音频资产 #${sourceId} 无本地文件`)
  return await runIdempotentTool(callCtx, 'bind_bgm', args, 'bind_bgm', async () => ({
    inputs: { source_asset_id: sourceId },
    run: async (ctx) => {
      const binding = await bindBgmSlotFromAsset(ctx.run, source, {
        params: { source: 'asset', source_asset_id: source.id, original_name: source.name },
      })
      return { assetIds: [binding.id], extra: { binding_id: binding.id, source_asset_id: source.id } }
    },
  }))
}

export async function preflightTool(run: PipelineRun, args: Record<string, unknown>): Promise<AgentToolResult> {
  // 判定权仍在方案契约单点（creation-plan/contract）：这里只把它的结论一次收齐、翻译成模型能照着改的形状回执。
  const draft = buildPlanDraft(args.plan)
  if (draft.rejection) return fail(draft.rejection.code, draft.rejection.message)
  if (!draft.structured) return fail('invalid_plan', draft.receipt)
  if (draft.issues.length) {
    // 形状已过、跨字段不变量未过：把归一后的半份方案落成草稿影子资产，让模型在同一份 JSON 上改完再交
    const draftAssetId = await upsertRunTextAsset(run, PLAN_DRAFT_ASSET_NAME, 'agent_plan_draft', draft.planJson ?? '{}', 'rewrite')
    return fail(
      'invalid_plan',
      `${draft.receipt}\n【方案草稿影子资产】本次过了形状层的那半份方案在文本资产 #${draftAssetId}（purpose=agent_plan_draft）；按上面的最小合法骨架或它改完整份，再整份重新调 preflight，别只改一处。`,
    )
  }
  const plan = draft.plan
  if (!plan || !draft.planJson) return fail('invalid_plan', draft.receipt || '方案未通过契约校验')
  try {
    const result = await preflightPlan(run.projectId, plan)
    // 预检通过：方案本身与它的分镜条目都落成文本资产，compose 的 shots 直接复放这个编号，不必另写一份
    const draftAssetId = await upsertRunTextAsset(run, PLAN_DRAFT_ASSET_NAME, 'agent_plan_draft', draft.planJson, 'rewrite')
    const shotAssetId = await upsertRunTextAsset(run, PLAN_SHOTS_ASSET_NAME, 'agent_plan_shots', JSON.stringify({ shots: plan.shots }))
    return {
      ok: true,
      preflight: result,
      invariants: draft.heldInvariants,
      plan_draft_asset_id: draftAssetId,
      shot_text_asset_id: shotAssetId,
      shot_text_hint: `预检通过：把 shot_text_asset_id=${shotAssetId} 原样放进 compose 的 shots 数组即可，分镜 JSON 与方案 shots 逐字同形，无需另写。`,
    }
  } catch (error) {
    if (error instanceof CreationError) return fail(error.code, error.message)
    const err = error as { issues?: unknown; message?: string }
    if (err?.issues) return fail('invalid_plan', planContractReport(args.plan, err.issues as unknown[]))
    return fail('preflight_failed', err?.message ?? '预检失败')
  }
}

export { generateImage, generateAudio, generateVideo, compose, bindBgm, webSearch }
