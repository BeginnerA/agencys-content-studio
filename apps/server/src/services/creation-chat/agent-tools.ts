/**
 * 自主 Agent 循环的工具面：把已存在的宿主能力登记成 OpenAI 兼容的工具声明，
 * 执行体一律调用既有动作/服务函数，不复制业务逻辑。
 *
 * 读取类工具直接查库或走能力真源；动作类工具复用 pipeline_steps 行承载幂等键，
 * 命中已成功的同键步骤时只复放已产的 asset_ids，不再触发动作、任务登记或计费。
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { apiConfigs, assets, genTasks, pipelineSteps, projects, type Asset, type PipelineRun, type PipelineStep } from '../../db/schema'
import { getAction } from '../../pipeline/actions'
import { createStepContext, type StepContext } from '../../pipeline/context'
import type { Template, TemplateBatch, TemplateStepDef } from '../../pipeline/types'
import type { StepResult } from '../../pipeline/types'
import { bindBgmSlotFromAsset, isBgmBindingRow, loadBgmAsset } from '../compose-config'
import { budgetGuard, BudgetBlockedError, loadBudget } from '../budget'
import { recipeOf, remainingUnpriced } from '../creation-chat/recipe'
import { preflightPlan, resolveVideoInstanceCapabilities } from '../creation-chat/preflight'
import { CreationError } from '../creation-chat/contract'
import { buildPlanDraft, planContractReport } from './agent-plan-draft'
import { resolveImageCaps } from '../image-caps'
import { resolveTtsVoice } from '../tts'
import { normalizeProviderKey, resolveEndpoint, resolveImageRoute } from '../../adapters/provider'
import { pinOf } from '../endpoint-pin'
import { mergeRunSettings, type RunSettings } from '../../pipeline/run-settings'
import { readRunParams } from '../run-params'
import { modelRetirementNotice, modelRetirementRejection, modelRetirementStatus } from '../../adapters/model-retirement'
import { readTextAsset, rewriteTextAsset, sha256Hex, writeTextAsset } from '../storage'
import { usageSummary } from '../usage'
import { AGENT_TOOL_SCHEMAS, AGENT_TOOL_NAMES, TEXT_OUTPUT_FORMATS, agentToolTitle } from './agent-tool-schemas'
export { AGENT_TOOL_SCHEMAS, AGENT_TOOL_NAMES } from './agent-tool-schemas'

import { AGENT_LOOP_KIND } from '../../pipeline/agent-loop-kind'


/** 自主循环运行使用的合成模板快照：没有预置步骤，动作由模型按工具调用动态驱动 */
export const agentLoopSpec: Template = {
  key: AGENT_LOOP_KIND,
  version: 1,
  name: '自主 Agent 循环',
  genre: 'other',
  inputs: [],
  steps: [],
}

export interface AgentToolResultError {
  code: string
  message: string
}

export type AgentStepAttribution = 'created' | 'not_created' | 'unknown'

export type AgentToolResult =
  | ({ ok: true } & Record<string, unknown>)
  | {
      ok: false
      error: AgentToolResultError
      /** 本次失败调用关联的步骤编号（确实创建/复用步骤时存在） */
      step_id?: number
      /** created=已建步；not_created=未进入执行体（参数/前置校验拒绝）；unknown=执行体抛错且无步骤元数据 */
      step_attribution?: AgentStepAttribution
      /** 声线意图拒绝等动作携带的判定摘要（按既有 voice_resolution 形状投影） */
      voice_resolution?: Record<string, unknown>
    }

export interface AgentRunToolCallContext {
  run: PipelineRun
  template: Template
  toolCallId: string
}

export type AgentToolCallContext = AgentRunToolCallContext

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function fail(code: string, message: string): AgentToolResult {
  return { ok: false, error: { code, message }, step_attribution: 'not_created' }
}

function errorText(error: unknown): { code: string; message: string } {
  const err = error as { code?: unknown; message?: unknown }
  const code = typeof err?.code === 'string' && err.code ? err.code : 'tool_failed'
  const message = typeof err?.message === 'string' && err.message ? err.message : '工具执行失败'
  return { code, message }
}

function positiveInts(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

function positiveInt(value: unknown): number | null {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

async function projectSettingsOf(projectId: number): Promise<Record<string, unknown>> {
  const rows = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  return parseJsonObject(rows[0]?.settings)
}

async function listAssets(projectId: number, includeDeleted: boolean): Promise<AgentToolResult> {
  const conds = [eq(assets.projectId, projectId)]
  if (!includeDeleted) conds.push(isNull(assets.deletedAt))
  const rows = await db
    .select()
    .from(assets)
    .where(and(...conds))
    .orderBy(asc(assets.id))
  return {
    ok: true,
    assets: rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      purpose: row.purpose,
      mime: row.mime,
      duration: row.duration,
      run_id: row.runId,
      step_id: row.stepId,
      rel_path: row.relPath,
      deleted_at: row.deletedAt,
      is_bgm_binding_row: isBgmBindingRow(row),
    })),
  }
}

async function costSnapshot(run: PipelineRun): Promise<AgentToolResult> {
  const projectUsage = await usageSummary({ projectId: run.projectId, groupBy: 'kind' })
  const runUsage = await usageSummary({ projectId: run.projectId, runId: run.id, groupBy: 'kind' })
  const guard = await budgetGuard(run.projectId)
  const config = await loadBudget()
  let remaining: string[] = []
  let remainingNote: string | null = null
  try {
    const recipe = recipeOf(run)
    if (recipe) {
      const tasks = await db.select({ kind: genTasks.kind, status: genTasks.status, params: genTasks.params }).from(genTasks).where(eq(genTasks.runId, run.id))
      const musicPending = (await loadBgmAsset(run.id)) === null
      remaining = remainingUnpriced(recipe, tasks, musicPending)
    } else {
      remainingNote = '本 run 非轻松创作批准链，无冻结配方，剩余未计价项为空'
    }
  } catch (error) {
    remainingNote = `剩余未计价读取失败：${errorText(error).message}`
  }
  return {
    ok: true,
    project_usage: projectUsage,
    run_usage: runUsage,
    budget: { guard, config },
    remaining_unpriced: remaining,
    remaining_unpriced_note: remainingNote,
  }
}

function parseExtra(raw: string | null | undefined): Record<string, unknown> {
  return parseJsonObject(raw)
}

async function activeConfigs(serviceType: string) {
  return await db
    .select()
    .from(apiConfigs)
    .where(and(eq(apiConfigs.serviceType, serviceType), eq(apiConfigs.isActive, 1)))
    .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
}

/** 通道在本 run 是否已有执行尝试：任何终态都算，失败过的尝试正是「换道」的准入依据 */
async function channelAttempted(runId: number, actionKey: string): Promise<boolean> {
  const rows = await db
    .select({ id: pipelineSteps.id })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.actionKey, actionKey)))
    .limit(1)
  return rows.length > 0
}

/** 不带 Agent 覆盖时该通道实际会解析出的生效端点（与动作层同口径：settings 三层叠加 → 通道端点解析） */
async function effectiveChannelEndpoint(
  callCtx: AgentRunToolCallContext,
  channel: 'image' | 'video',
): Promise<{ providerKey: string; model: string | null } | null> {
  try {
    const merged: RunSettings = mergeRunSettings(
      callCtx.template.defaults as RunSettings | undefined,
      await projectSettingsOf(callCtx.run.projectId),
      readRunParams(callCtx.run.input),
    )
    const cfg = (merged[channel] ?? {}) as Record<string, unknown>
    const provider = typeof cfg['provider'] === 'string' && cfg['provider'].trim() ? cfg['provider'].trim() : undefined
    const model = typeof cfg['model'] === 'string' && cfg['model'].trim() ? cfg['model'].trim() : undefined
    const ep =
      channel === 'image'
        ? (await resolveImageRoute(provider, model, pinOf(cfg))).endpoint
        : await resolveEndpoint('video', provider, pinOf(cfg))
    return { providerKey: ep.providerKey, model: ep.model ?? null }
  } catch {
    return null
  }
}

/**
 * 首次调用不得绕开 AI 配置的默认实例：该通道在本 run 尚无任何执行尝试时，
 * Agent 显式指定的 provider/model 必须与默认配置解析出的实例一致，否则响亮拒绝；
 * 默认配置本身解析不出端点（未配置/密钥缺失）时不拦——此时指定在册型号是唯一出路。
 */
async function defaultInstanceFirstIssue(
  callCtx: AgentRunToolCallContext,
  channel: 'image' | 'video',
  actionKey: string,
  agentProvider: string | undefined,
  agentModel: string | undefined,
  keys: string[],
): Promise<AgentToolResult | null> {
  if (await channelAttempted(callCtx.run.id, actionKey)) return null
  const effective = await effectiveChannelEndpoint(callCtx, channel)
  if (!effective) return null
  const providerDiffers = !!agentProvider && normalizeProviderKey(agentProvider) !== effective.providerKey
  const modelDiffers = !!agentModel && (effective.model ?? '') !== agentModel
  if (!providerDiffers && !modelDiffers) return null
  const label = channel === 'image' ? '图像' : '视频'
  return fail(
    'default_instance_first',
    `首次${label}生成必须先用 AI 配置的默认实例（${effective.providerKey}/${effective.model ?? '(未填型号)'}）：请去掉 provider/model 参数后重试；` +
      `只有该默认实例在本 run 失败后，才允许显式指定其它在册型号换道。可选键：${keys.join(' / ') || '无'}`,
  )
}

/** 把命中的在册实例钉成端点 pin：执行、展示与配置漂移检测落到同一行 */
async function pinForConfigRow(
  service: 'image' | 'video',
  rowId: number,
  providerKey: string,
): Promise<{ configId: number; configHash: string } | string> {
  try {
    const ep = await resolveEndpoint(service, providerKey, { configId: rowId })
    return { configId: ep.configId, configHash: ep.configHash }
  } catch (error) {
    return errorText(error).message
  }
}

function videoModelKey(providerKey: string, model: string | null): string {
  return `${providerKey}/${model?.trim() || '(未填型号)'}`
}

async function listCapabilities(): Promise<AgentToolResult> {
  const rows = await db.select().from(apiConfigs).where(eq(apiConfigs.isActive, 1)).orderBy(asc(apiConfigs.serviceType), desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
  const items: Record<string, unknown>[] = []
  for (const cfg of rows) {
    const extra = parseExtra(cfg.extra)
    const item: Record<string, unknown> = {
      id: cfg.id,
      service_type: cfg.serviceType,
      provider: cfg.providerKey,
      model: cfg.model,
      is_default: cfg.isDefault === 1,
      retirement: { status: modelRetirementStatus(cfg.model), notice: modelRetirementNotice(cfg.model) },
    }
    try {
      if (cfg.serviceType === 'video') {
        const resolved = resolveVideoInstanceCapabilities(cfg.providerKey, cfg.model ?? '', extra)
        const resolvedIssue = resolved.kind === 'declared' ? resolved.issue : null
        item.capabilities =
          resolved.kind === 'unverified'
            ? { kind: resolved.kind, error: resolved.error.code, message: resolved.error.message }
            : {
                kind: resolved.kind,
                caps: resolved.caps,
                issue: resolvedIssue ? { code: resolvedIssue.code, message: resolvedIssue.message } : null,
              }
      } else if (cfg.serviceType === 'image') {
        const caps = await resolveImageCaps(cfg.providerKey, cfg.model ?? undefined)
        item.capabilities = {
          ref_status: caps.refStatus,
          supports_refs: caps.supportsRefs,
          routing_error: caps.routingError,
          resolved_model: caps.model,
          notes: caps.notes,
        }
      } else if (cfg.serviceType === 'audio') {
        item.audio = resolveTtsVoice(cfg.providerKey, cfg.model ?? '', typeof extra.voice === 'string' ? extra.voice : undefined)
      }
    } catch (error) {
      item.capabilities_error = errorText(error).message
    }
    items.push(item)
  }
  return { ok: true, items }
}

async function runIdempotentTool(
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

function requirePrompt(args: Record<string, unknown>): string | null {
  const prompt = args.prompt
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : null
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

async function readTextTool(projectId: number, args: Record<string, unknown>): Promise<AgentToolResult> {
  const assetId = positiveInt(args.asset_id)
  if (!assetId) return fail('bad_arguments', 'asset_id 必须为正整数')
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, assetId), eq(assets.projectId, projectId), isNull(assets.deletedAt)))
    .limit(1)
  const asset = rows[0]
  if (!asset) return fail('asset_not_found', `资产 #${assetId} 不存在、已删除或不属于本项目`)
  if (asset.kind !== 'text') return fail('bad_asset', `资产 #${assetId} 不是文本资产（实际类型 ${asset.kind}）`)
  const content = await readTextAsset(asset.id)
  return { ok: true, asset_id: asset.id, name: asset.name, content }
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

async function preflightTool(run: PipelineRun, args: Record<string, unknown>): Promise<AgentToolResult> {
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

export async function executeAgentTool(callCtx: AgentToolCallContext, name: string, rawArguments: unknown): Promise<AgentToolResult> {
  let args: Record<string, unknown> = {}
  if (typeof rawArguments === 'string' && rawArguments.trim()) {
    try {
      const parsed = JSON.parse(rawArguments) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fail('bad_arguments', '工具参数必须是 JSON 对象')
      }
      args = parsed as Record<string, unknown>
    } catch {
      return fail('bad_arguments', `工具参数不是有效 JSON 对象：${rawArguments.slice(0, 200)}`)
    }
  } else if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    args = rawArguments as Record<string, unknown>
  }
  if (!AGENT_TOOL_NAMES.includes(name)) {
    return fail('unknown_tool', `未知工具「${name}」；可用工具：${AGENT_TOOL_NAMES.join(' / ')}`)
  }
  const runCtx = callCtx
  try {
    switch (name) {
      case 'list_project_assets':
        return await listAssets(runCtx.run.projectId, args.include_deleted === true)
      case 'cost_snapshot':
        return await costSnapshot(runCtx.run)
      case 'list_capabilities':
        return await listCapabilities()
      case 'read_text_asset':
        return await readTextTool(runCtx.run.projectId, args)
      case 'preflight':
        return await preflightTool(runCtx.run, args)
      case 'generate_text': {
        const prompt = requirePrompt(args)
        if (!prompt) return fail('bad_arguments', 'prompt 必须为非空字符串')
        const rawFormat = typeof args.output_format === 'string' ? args.output_format.trim() : ''
        if (rawFormat && !(TEXT_OUTPUT_FORMATS as readonly string[]).includes(rawFormat)) {
          return fail('bad_arguments', `output_format 仅支持：${TEXT_OUTPUT_FORMATS.join(' | ')}；收到「${rawFormat}」`)
        }
        const refs = positiveInts(args.reference_asset_ids)
        if (refs.length > 0) {
          // 文本模型只能读文本资产全文：图片/音视频编号传进来会被静默降级成一行占位说明，
          // 模型会误以为「资料里看到了图」——在工具层直接拒绝并指路，不让它拿着空描述继续编
          const rows = await db
            .select({ id: assets.id, kind: assets.kind, name: assets.name })
            .from(assets)
            .where(and(eq(assets.projectId, runCtx.run.projectId), inArray(assets.id, refs), isNull(assets.deletedAt)))
          const byId = new Map(rows.map((row) => [row.id, row]))
          const missing = refs.filter((id) => !byId.has(id))
          if (missing.length > 0) {
            return fail('bad_asset', `参考资产 ${missing.map((id) => `#${id}`).join('、')} 不存在、已删除或不属于本项目`)
          }
          const nonText = rows.filter((row) => row.kind !== 'text')
          if (nonText.length > 0) {
            return fail(
              'bad_asset',
              `generate_text 只能注入文本资产全文；参考资产 ${nonText.map((row) => `#${row.id}（${row.kind}：${row.name}）`).join('、')} 不是文本资产。本轮附件里的图片在你的消息里已直接可见，无需再传；要按现成模板制作请用 run_template。`,
            )
          }
        }
        return await runIdempotentTool(runCtx, 'generate_text', args, 'ai_text', async () => ({
          inputs: refs.length > 0 ? { refs } : {},
          params: {
            prompt_inline: prompt,
            ...(rawFormat ? { output_format: rawFormat } : {}),
            ...(typeof args.output_purpose === 'string' && args.output_purpose.trim() ? { output_purpose: args.output_purpose.trim() } : {}),
          },
        }))
      }
      case 'generate_image':
        return await generateImage(runCtx, args)
      case 'generate_audio':
        return await generateAudio(runCtx, args)
      case 'generate_video':
        return await generateVideo(runCtx, args)
      case 'compose':
        return await compose(runCtx, args)
      case 'bind_bgm':
        return await bindBgm(runCtx, args)
      default:
        return fail('unknown_tool', `未知工具「${name}」`)
    }
  } catch (error) {
    if (error instanceof BudgetBlockedError) throw error
    const info = errorText(error)
    return fail(info.code, info.message)
  }
}
