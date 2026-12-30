/**
 * 自主 Agent 循环：给一句目标描述，由模型在循环内自行选择工具、观察真实返回、失败自决，
 * 直到给出终态产物引用或命中硬终止条件（步数上限 / 预算闸 / 模型请求失败）。
 *
 * 模型通道：kit 的 chat 薄封装不转发 OpenAI 兼容的 tools/tool_choice 与 tool_calls，
 * 这里由宿主直接向已解析的 llm 端点发送 /chat/completions 请求；其余归属、预算、
 * 退场与能力判定全部复用既有服务真源，不新建第二套判定。
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineRuns, projects, type PipelineRun } from '../../db/schema'
import { resolveLlmEndpoint } from '../llm'
import { recordLlmUsage } from '../usage'
import { assertBudgetAllows, BudgetBlockedError } from '../budget'
import { CreationError } from './contract'
import { AGENT_LOOP_KIND } from '../../pipeline/agent-loop-kind'
import { AGENT_TOOL_SCHEMAS, agentLoopSpec, executeAgentTool, type AgentToolResult } from './agent-tools'
import { chatWithTools, type ToolChannelEndpoint, type ToolChannelOptions, type ToolChannelResponse, type ToolChannelToolCall } from './agent-tool-channel'
import { notifyRunSettled } from '../../pipeline/engine'
import { applyVoiceGenderTruth, executedVoiceGenderOfRun } from '../voice-effective'

/**
 * 默认步数上限按行为反推，不是抬数：给定一份合法方案，模型要从 取料→生文→预检→配音→生图→合成→交付
 * 全程自走，实测最少 8 枚工具 + 1 次交付回复；再留出同额预算给「预检被拒后整份改完重交」一轮
 * （真跑 run 160 就是在同一族约束上连吃 6 次拒绝、12 步见底零媒体产出）。
 * 判据由 scripts/probe-agent-loop.ts 的 plan 段按真实入口钉住：默认上限内 delivered + 出成片，
 * 且预算闸仍在任何一步先于超限断掉（沿用 assertBudgetAllows 单点，未新建第二枚闸）。
 */
export const AGENT_LOOP_DEFAULT_MAX_STEPS = 20
const MAX_STEPS_LIMIT = 50

/** 步数上限归一化：缺省沿用默认值，显式值钳制到 1..上限 的整数。 */
export function normalizeAgentLoopMaxSteps(maxSteps: number | undefined): number {
  if (maxSteps === undefined) return AGENT_LOOP_DEFAULT_MAX_STEPS
  return Math.min(MAX_STEPS_LIMIT, Math.max(1, Math.floor(Number(maxSteps)) || 1))
}

export type AgentLoopTermination = 'delivered' | 'max_steps' | 'budget_blocked' | 'model_error'

/** 指定运行名下已落库的成片资产：终态失败但成片已产出时据此改判「已完成待交付」而非失败 */
export async function findFinalVideoAssetOfRuns(runIds: number[]): Promise<{ id: number } | null> {
  const ids = runIds.filter((id) => Number.isInteger(id) && id > 0)
  if (!ids.length) return null
  const [row] = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(inArray(assets.runId, ids), eq(assets.purpose, 'final_video'), isNull(assets.deletedAt)))
    .orderBy(desc(assets.id))
    .limit(1)
  return row ?? null
}

const MODEL_REQUEST_ERROR_PREFIX = '模型请求失败'

/** 模型请求失败统一前缀：内层通道已带该前缀时原样保留，网络异常等无前缀错误才补齐。 */
function formatModelRequestError(message: unknown): string {
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text) return `${MODEL_REQUEST_ERROR_PREFIX}：未返回错误详情`
  if (text.startsWith(MODEL_REQUEST_ERROR_PREFIX)) return text
  return `${MODEL_REQUEST_ERROR_PREFIX}：${text}`
}

/** 生成工具族：交付文案里的尝试/重试计数必须按同族执行真值改写，不跨族混算 */
export type AttemptToolFamily = 'audio' | 'text' | 'image' | 'video'
export type AttemptCountTruth = Record<AttemptToolFamily, number | null>
const ATTEMPT_FAMILIES: AttemptToolFamily[] = ['audio', 'text', 'image', 'video']
const FAMILY_KEYWORDS: Record<AttemptToolFamily, RegExp> = {
  audio: /配音|音频|语音|旁白|朗读|口播|声线|audio/i,
  text: /文案|文本|文字|剧本|脚本|text/i,
  image: /配图|图片|图像|插画|画面|封面|image/i,
  video: /视频|成片|video/i,
}

/** 生成类工具执行真值：按工具族分别统计失败调用次数；该族无生成事件返回 null（不猜 0） */
export function attemptCountTruthOfToolEvents(events: ReadonlyArray<Record<string, unknown>>): AttemptCountTruth {
  const truth: AttemptCountTruth = { audio: null, text: null, image: null, video: null }
  for (const e of events) {
    if (typeof e.tool !== 'string' || !e.tool.startsWith('generate_')) continue
    const family = e.tool.slice('generate_'.length) as AttemptToolFamily
    if (!ATTEMPT_FAMILIES.includes(family)) continue
    if (truth[family] === null) truth[family] = 0
    if (e.ok !== true) truth[family] = (truth[family] ?? 0) + 1
  }
  return truth
}

/** 句子所指工具族：出现且仅出现一个族的关键词才可归属，否则返回 null 走无数字措辞 */
function attemptFamilyOfSegment(segment: string): AttemptToolFamily | null {
  const matched = ATTEMPT_FAMILIES.filter((family) => FAMILY_KEYWORDS[family].test(segment))
  return matched.length === 1 ? matched[0]! : null
}

function rewriteAttemptCounters(text: string, truth: number | null): string {
  const before = /(\d+)(\s*)(次\s*)(尝试|重跑|重试)/g
  const after = /(尝试|重跑|重试)(\s*)(\d+)(\s*)(次)/g
  if (truth === null) return text.replace(/(\s*)(\d+)(\s*)(次\s*)(尝试|重跑|重试)/g, '多次$5').replace(after, '$1多次')
  return text.replace(before, `${truth}$2$3$4`).replace(after, `$1$2${truth}$4$5`)
}

/** 交付文案尝试/重跑类计数按工具族执行真值改写：归属不明或该族真值未知时改为无数字固定措辞，绝不留模型自述数字 */
export function applyAttemptCountTruth(summary: string, truths: Partial<AttemptCountTruth> | null): string {
  if (!summary) return summary
  return summary
    .split(/([；;。\n])/)
    .map((segment) => {
      if (!/\d+\s*次\s*(尝试|重跑|重试)|(尝试|重跑|重试)\s*\d+\s*次/.test(segment)) return segment
      const family = attemptFamilyOfSegment(segment)
      const truth = family && truths ? truths[family] ?? null : null
      return rewriteAttemptCounters(segment, truth)
    })
    .join('')
}

export interface AgentLoopSummary {
  termination: AgentLoopTermination
  goal: string
  max_steps: number
  steps: number
  rounds: number
  model_calls: number
  delivery: { asset_ids: number[]; summary: string } | null
  tool_events: Array<Record<string, unknown>>
  budget_block: { code: string; message: string; where: string } | null
  error: string | null
  /** 交付终态步骤健康摘要：由规划交付事务聚合本 run 步骤态写入（历史 summary 可缺省，读侧按步骤回算） */
  step_health?: import('./diagnosis').AgentStepHealth
}

interface ModelResponse {
  content: string
  toolCalls: ToolChannelResponse['toolCalls']
  usage: ToolChannelResponse['usage']
}

function systemPrompt(projectId: number): string {
  const toolNames = AGENT_TOOL_SCHEMAS.map((t) => t.function.name).join(' / ')
  return ['你是可以调用工具的创作执行 Agent，当前项目编号：' + String(projectId) + '。', '请根据用户目标自行决定调用哪些工具；每次工具调用都会收到真实返回（成功产物编号，或失败原因与可选键）。', '各通道优先使用 AI 配置的默认实例（list_capabilities 里 is_default=true 的实例）：generate_image / generate_video 首次调用不要传 provider / model，缺省即默认实例；只有默认实例失败（或它在本 run 已失败过），才可按返回的可选键显式换道。', '工具失败时可以自行决定重试、调整参数、更换工具或放弃；已成功并拿到幂等键的动作不要重复提交。', '工具清单：' + toolNames + '。', '当任务完成时，不再调用工具，直接输出一个 JSON 对象：', '{"delivery":{"asset_ids":[最终产物资产编号...],"summary":"中文交付说明"}}', 'asset_ids 只能填工具真实返回过的资产编号，不得编造。'].join('\n')
}

async function payGate(projectId: number): Promise<void> {
  await assertBudgetAllows({ projectId })
}

async function guardBudget(projectId: number): Promise<{ code: string; message: string } | null> {
  try {
    await payGate(projectId)
    return null
  } catch (error) {
    if (error instanceof BudgetBlockedError) return { code: error.code, message: error.message }
    throw error
  }
}

function parseDelivery(content: string): { ok: true; assetIds: number[]; summary: string } | { ok: false; error: string } {
  const trimmed = content.trim()
  if (!trimmed) return { ok: false, error: '回复内容为空' }
  const candidates: string[] = [trimmed]
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fence) candidates.push(fence[1]!)
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const delivery = (parsed as { delivery?: unknown }).delivery
      if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) continue
      const rawIds = (delivery as { asset_ids?: unknown }).asset_ids
      if (!Array.isArray(rawIds) || rawIds.length === 0) continue
      const ids = rawIds.map(Number)
      if (!ids.every((id) => Number.isInteger(id) && id > 0)) continue
      const summary = (delivery as { summary?: unknown }).summary
      return { ok: true, assetIds: ids, summary: typeof summary === 'string' ? summary : '' }
    } catch {
      /* 尝试下一个候选片段 */
    }
  }
  return { ok: false, error: '未找到有效的 delivery.asset_ids' }
}

async function validateDeliveredAssets(projectId: number, ids: number[], runId: number | null): Promise<{ missing: number[]; crossRun: number[] }> {
  const rows = await db
    .select({ id: assets.id, runId: assets.runId })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), isNull(assets.deletedAt), inArray(assets.id, ids)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const missing = ids.filter((id) => !byId.has(id))
  const crossRun = runId === null ? [] : ids.filter((id) => {
    const row = byId.get(id)
    return !!row && row.runId !== null && row.runId !== runId
  })
  return { missing, crossRun }
}

/** 从工具真实返回里收集资产编号：asset_ids / assets[].id / asset_id 三种既有返回形状 */
function assetIdsFromResult(result: Record<string, unknown>): number[] {
  const ids: number[] = []
  const add = (value: unknown) => {
    const n = Number(value)
    if (Number.isInteger(n) && n > 0) ids.push(n)
  }
  if (Array.isArray(result.asset_ids)) result.asset_ids.forEach(add)
  if (Array.isArray(result.assets)) {
    for (const row of result.assets) {
      if (row && typeof row === 'object') add((row as { id?: unknown }).id)
    }
  }
  add(result.asset_id)
  return [...new Set(ids)]
}

/** 收集工具真实返回过的资产编号：交付只能引用这些编号（另有项目归属与未删校验兜底） */
function collectKnownAssetIds(result: Record<string, unknown>, known: Set<number>): void {
  for (const id of assetIdsFromResult(result)) known.add(id)
}

export interface AgentToolLoopCompatResult<TCompat> {
  matched: boolean
  value?: TCompat
  feedback?: string
}

export interface AgentToolLoopOptions<TCompat = undefined> {
  projectId: number
  messages: Record<string, unknown>[]
  endpoint: ToolChannelEndpoint
  maxSteps: number
  channel?: ToolChannelOptions
  guardBudget: (ctx: { stage: 'model' | 'tool'; tool?: string; messages: Record<string, unknown>[] }) => Promise<{ code: string; message: string } | null>
  onModelResponse?: (response: ToolChannelResponse) => Promise<void> | void
  executeTool: (tc: ToolChannelToolCall) => Promise<AgentToolResult>
  /** 交付校验用：当前 run 归属（null = 尚无 run；跨 run 资产拒绝受理） */
  deliveryRunIdOf?: () => number | null
  onNoToolText?: (content: string, finishReason: string | null) => Promise<AgentToolLoopCompatResult<TCompat>> | AgentToolLoopCompatResult<TCompat>
}

export type AgentLoopCoreTermination = AgentLoopTermination | 'compat'

export interface AgentLoopCoreResult<TCompat = undefined> {
  termination: AgentLoopCoreTermination
  compat: TCompat | null
  steps: number
  rounds: number
  model_calls: number
  delivery: { asset_ids: number[]; summary: string } | null
  tool_events: Array<Record<string, unknown>>
  budget_block: { code: string; message: string; where: string } | null
  error: string | null
}

/**
 * 自主循环核心：模型请求、工具执行、交付防伪与四态终止判定的唯一实现。
 * 自主 run（createAgentLoopRun）与轻松创作规划轮共用这里；预算、记账与工具上下文由调用方注入，
 * 保证既有的预算单点与工具执行器不被绕开。
 */
export async function runAgentToolLoop<TCompat = undefined>(opts: AgentToolLoopOptions<TCompat>): Promise<AgentLoopCoreResult<TCompat>> {
  const { messages, endpoint, maxSteps } = opts
  const toolEvents: Array<Record<string, unknown>> = []
  const knownAssetIds = new Set<number>()
  let steps = 0
  let rounds = 0
  let modelCalls = 0
  let termination: AgentLoopCoreTermination | null = null
  let compat: TCompat | null = null
  let delivery: { asset_ids: number[]; summary: string } | null = null
  let errorMessage: string | null = null
  let budgetBlock: { code: string; message: string; where: string } | null = null

  while (termination === null) {
    if (steps >= maxSteps) {
      termination = 'max_steps'
      errorMessage = `已达到步数上限 ${maxSteps}，循环终止`
      break
    }
    const modelBudget = await opts.guardBudget({ stage: 'model', messages })
    if (modelBudget) {
      termination = 'budget_blocked'
      budgetBlock = { ...modelBudget, where: 'model_request' }
      errorMessage = `预算阻断（模型请求前）：${modelBudget.message}`
      break
    }
    let response: ToolChannelResponse
    try {
      response = await chatWithTools(endpoint, messages, opts.channel)
    } catch (error) {
      termination = 'model_error'
      errorMessage = formatModelRequestError((error as Error).message)
      break
    }
    modelCalls += 1
    if (opts.onModelResponse) await opts.onModelResponse(response)
    if (response.toolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: response.content || null,
        // thinking 模式供应商要求下一轮把本轮推理内容原样带回，丢了会被 400 拒绝
        ...(typeof response.reasoningContent === 'string' ? { reasoning_content: response.reasoningContent } : {}),
        tool_calls: response.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      })
      for (const tc of response.toolCalls) {
        if (steps >= maxSteps) {
          termination = 'max_steps'
          errorMessage = `已达到步数上限 ${maxSteps}，循环终止`
          break
        }
        const toolBudget = await opts.guardBudget({ stage: 'tool', tool: tc.name, messages })
        if (toolBudget) {
          termination = 'budget_blocked'
          budgetBlock = { ...toolBudget, where: `tool:${tc.name}` }
          errorMessage = `预算阻断（工具「${tc.name}」执行前）：${toolBudget.message}`
          break
        }
        let result: AgentToolResult
        try {
          result = await opts.executeTool(tc)
        } catch (error) {
          if (error instanceof BudgetBlockedError) {
            termination = 'budget_blocked'
            budgetBlock = { code: error.code, message: error.message, where: `tool:${tc.name}` }
            errorMessage = `预算阻断（工具「${tc.name}」执行前）：${error.message}`
            break
          }
          const err = error as { code?: unknown; message?: unknown }
          result = {
            ok: false as const,
            error: {
              code: typeof err?.code === 'string' ? err.code : 'tool_failed',
              message: typeof err?.message === 'string' ? err.message : '工具执行失败',
            },
          }
        }
        steps += 1
        const resultObj = result as unknown as Record<string, unknown>
        if (result.ok === true) collectKnownAssetIds(resultObj, knownAssetIds)
        messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) })
        const stepId = typeof resultObj.step_id === 'number' ? resultObj.step_id : null
        const stepAttribution =
          stepId !== null
            ? 'created'
            : resultObj.step_attribution === 'unknown'
              ? 'unknown'
              : result.ok === true || resultObj.step_attribution === 'not_created'
                ? 'not_created'
                : 'unknown'
        const voiceResolution = resultObj.voice_resolution
        const hasVoiceResolution = !!voiceResolution && typeof voiceResolution === 'object' && !Array.isArray(voiceResolution)
        toolEvents.push({
          round: rounds,
          tool: tc.name,
          call_id: tc.id,
          ok: result.ok === true,
          ...(result.ok === true ? { asset_ids: assetIdsFromResult(resultObj) } : { error: (result as { error?: unknown }).error }),
          ...(result.ok === true && result.idempotent_replay === true ? { idempotent_replay: true } : {}),
          step_id: stepId,
          step_attribution: stepAttribution,
          ...(result.ok === false && hasVoiceResolution ? { voice_resolution: voiceResolution } : {}),
        })
      }
      if (termination !== null) break
      rounds += 1
      continue
    }
    const parsed = parseDelivery(response.content)
    if (parsed.ok) {
      const unknown = parsed.assetIds.filter((id) => !knownAssetIds.has(id))
      const { missing, crossRun } = await validateDeliveredAssets(opts.projectId, parsed.assetIds, opts.deliveryRunIdOf?.() ?? null)
      if (unknown.length === 0 && missing.length === 0 && crossRun.length === 0) {
        delivery = { asset_ids: parsed.assetIds, summary: parsed.summary }
        termination = 'delivered'
        break
      }
      const reasons: string[] = []
      if (unknown.length > 0) reasons.push(`资产编号 ${unknown.join('、')} 不是本轮工具真实返回过的编号`)
      if (missing.length > 0) reasons.push(`资产编号 ${missing.join('、')} 不属于本项目或已删除`)
      if (crossRun.length > 0) reasons.push(`资产编号 ${crossRun.join('、')} 归属其他运行，不能作为本轮交付产物`)
      messages.push({
        role: 'user',
        content: `交付校验失败：${reasons.join('；')}。请依据工具真实返回的资产编号重新交付。`,
      })
    } else {
      let compatResult: AgentToolLoopCompatResult<TCompat> | null = null
      if (opts.onNoToolText) compatResult = await opts.onNoToolText(response.content, response.finishReason)
      if (compatResult?.matched) {
        compat = compatResult.value ?? null
        termination = 'compat'
        break
      }
      messages.push({
        role: 'user',
        content: compatResult?.feedback ?? `交付格式无效：${parsed.error}。任务完成请输出 {"delivery":{"asset_ids":[...],"summary":"..."}}；仍需操作请继续调用工具。`,
      })
    }
    steps += 1
    rounds += 1
  }

  return {
    termination: termination ?? 'max_steps',
    compat,
    steps,
    rounds,
    model_calls: modelCalls,
    delivery,
    tool_events: toolEvents,
    budget_block: budgetBlock,
    error: errorMessage,
  }
}

export async function createAgentLoopRunRow(input: {
  projectId: number
  goal: string
  callerId?: string
  maxSteps?: number
  inputExtra?: Record<string, unknown>
}): Promise<PipelineRun> {
  const runInput: Record<string, unknown> = {
    goal: input.goal,
    ...(input.inputExtra ?? {}),
    ...(input.callerId ? { _caller: input.callerId } : {}),
    ...(input.maxSteps !== undefined ? { max_steps: input.maxSteps } : {}),
  }
  const start = Date.now()
  const [inserted] = await db
    .insert(pipelineRuns)
    .values({
      projectId: input.projectId,
      templateKey: AGENT_LOOP_KIND,
      status: 'running',
      currentStepKey: null,
      input: JSON.stringify(runInput),
      templateSnapshot: JSON.stringify(agentLoopSpec),
      summary: null,
      error: null,
      startedAt: start,
      completedAt: null,
      createdAt: start,
      updatedAt: start,
      chainKind: 'route',
    })
    .returning()
  return inserted!
}

export interface AgentLoopFailureContext {
  termination: AgentLoopTermination
  error: string | null
  steps: number
  maxSteps: number
}

export interface AgentLoopAssemblyOptions {
  projectId: number
  goal: string
  maxSteps: number
  callerId?: string
  inputMaxSteps?: number
  inputExtra?: Record<string, unknown>
  existingRun?: PipelineRun
  previousFailure?: AgentLoopFailureContext
  notifyOnSettle?: boolean
}

export interface AgentLoopAssemblyResult {
  run: PipelineRun
  summary: AgentLoopSummary
}

function previousFailureMessage(context: AgentLoopFailureContext): string {
  const errorText = (context.error ?? '').trim() || '无'
  return [
    '上一轮自主循环未完成，失败事实如下：',
    `终态：${context.termination}`,
    `错误原文：${errorText}`,
    `已执行步数：${context.steps}/${context.maxSteps} 步`,
    '这是同一次任务的自动重试：请据此改道（避免重复同一调用，调整参数或更换工具），继续完成目标。',
  ].join('\n')
}

/**
 * 自主循环唯一装配点：端点解析、预算单点、工具执行器、消息初值与 run 行懒建/复用都在这里收口。
 * 新建入口与自愈再入均经此构造；再入复用既有 run 行与同一 runId，记账与交付归属保持同一条链。
 */
export async function executeAgentLoopAssembly(opts: AgentLoopAssemblyOptions): Promise<AgentLoopAssemblyResult> {
  const { projectId, goal, maxSteps } = opts
  const notify = opts.notifyOnSettle !== false
  let run: PipelineRun
  if (opts.existingRun) {
    const now = Date.now()
    const [reset] = await db
      .update(pipelineRuns)
      .set({ status: 'running', error: null, completedAt: null, currentStepKey: null, updatedAt: now })
      .where(eq(pipelineRuns.id, opts.existingRun.id))
      .returning()
    if (!reset) throw new Error('自主循环运行不存在，无法再入')
    run = reset
  } else {
    run = await createAgentLoopRunRow({
      projectId,
      goal,
      ...(opts.callerId ? { callerId: opts.callerId } : {}),
      ...(opts.inputMaxSteps !== undefined ? { maxSteps: opts.inputMaxSteps } : {}),
      ...(opts.inputExtra ? { inputExtra: opts.inputExtra } : {}),
    })
  }
  let endpoint: Awaited<ReturnType<typeof resolveLlmEndpoint>>
  try {
    endpoint = await resolveLlmEndpoint()
  } catch (error) {
    const message = `模型端点不可用：${(error as Error).message}`
    const summary: AgentLoopSummary = {
      termination: 'model_error',
      goal,
      max_steps: maxSteps,
      steps: 0,
      rounds: 0,
      model_calls: 0,
      delivery: null,
      tool_events: [],
      budget_block: null,
      error: message,
    }
    const finish = Date.now()
    const [updated] = await db
      .update(pipelineRuns)
      .set({ status: 'failed', summary: JSON.stringify(summary), error: message, completedAt: finish, updatedAt: finish })
      .where(eq(pipelineRuns.id, run.id))
      .returning()
    if (notify) notifyRunSettled(run.id)
    return { run: updated ?? run, summary }
  }
  const messages: Record<string, unknown>[] = [
    { role: 'system', content: systemPrompt(projectId) },
    { role: 'user', content: goal },
  ]
  if (opts.previousFailure) messages.push({ role: 'user', content: previousFailureMessage(opts.previousFailure) })
  const core = await runAgentToolLoop({
    projectId,
    messages,
    endpoint,
    maxSteps,
    channel: { tools: AGENT_TOOL_SCHEMAS, toolChoice: 'auto' },
    guardBudget: () => guardBudget(projectId),
    onModelResponse: async (response) => {
      if (response.usage && response.usage.totalTokens > 0) {
        try {
          await recordLlmUsage({
            projectId,
            runId: run.id,
            stepId: null,
            provider: endpoint.providerKey,
            model: endpoint.model,
            usage: response.usage,
          })
        } catch {
          /* 用量记账失败不阻断循环 */
        }
      }
    },
    executeTool: async (tc) => await executeAgentTool({ run, template: agentLoopSpec, toolCallId: tc.id }, tc.name, tc.arguments),
    deliveryRunIdOf: () => run.id,
  })
  const finalTermination: AgentLoopTermination = core.termination === 'compat' ? 'model_error' : core.termination
  const delivery = core.delivery
    ? {
        ...core.delivery,
        summary: applyAttemptCountTruth(
          applyVoiceGenderTruth(core.delivery.summary, await executedVoiceGenderOfRun(run.id)),
          attemptCountTruthOfToolEvents(core.tool_events),
        ),
      }
    : null
  const summary: AgentLoopSummary = {
    termination: finalTermination,
    goal,
    max_steps: maxSteps,
    steps: core.steps,
    rounds: core.rounds,
    model_calls: core.model_calls,
    delivery,
    tool_events: core.tool_events,
    budget_block: core.budget_block,
    error: core.error,
  }
  const finish = Date.now()
  const delivered = finalTermination === 'delivered'
  // 成片已产出而循环因模型请求等非交付原因终止：记「已完成待交付」，不再显示成失败
  const awaitingDelivery = !delivered && (await findFinalVideoAssetOfRuns([run.id])) !== null
  const [updated] = await db
    .update(pipelineRuns)
    .set({
      status: delivered ? 'completed' : awaitingDelivery ? 'completed_awaiting_delivery' : 'failed',
      summary: JSON.stringify(summary),
      error: delivered ? null : core.error,
      completedAt: finish,
      updatedAt: finish,
    })
    .where(eq(pipelineRuns.id, run.id))
    .returning()
  if (notify) notifyRunSettled(run.id)
  return { run: updated ?? run, summary }
}

export async function createAgentLoopRun(opts: { projectId: number; goal: string; callerId?: string; maxSteps?: number }): Promise<{ run: PipelineRun; summary: AgentLoopSummary }> {
  const projectId = Number(opts.projectId)
  if (!Number.isInteger(projectId) || projectId <= 0) throw new CreationError('bad_project', '项目编号非法', 400)
  const goal = typeof opts.goal === 'string' ? opts.goal.trim() : ''
  if (!goal) throw new CreationError('bad_goal', '目标描述不能为空', 400)
  const projectRows = await db.select({ id: projects.id, deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, projectId)).limit(1)
  const project = projectRows[0]
  if (!project || project.deletedAt !== null) throw new CreationError('bad_project', '项目不存在或已删除', 404)
  const maxSteps = normalizeAgentLoopMaxSteps(opts.maxSteps)
  return executeAgentLoopAssembly({
    projectId,
    goal,
    maxSteps,
    ...(opts.callerId ? { callerId: opts.callerId } : {}),
    ...(opts.maxSteps !== undefined ? { inputMaxSteps: maxSteps } : {}),
  })
}
