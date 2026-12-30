import { and, eq } from 'drizzle-orm'
import { db } from '../../db'
import { episodes, pipelineRuns, projects } from '../../db/schema'
import { loadTemplate } from '../../pipeline/loader'
import { pickSettingsValue, resolveSettingsLayers, type RunSettings, type SettingsLayers } from '../../pipeline/run-settings'
import type { Template } from '../../pipeline/types'
import type { LlmEndpoint } from '../llm'
import { parseJsonObjectColumn } from '../json-column'
import { runParamsFromInput } from '../run-params'
import { ContinuityError, TargetRequestSchema, TemplateSchema,
  type Executor, type Target, type TargetRequest, type Unit } from './contract'
import { canonicalHash } from './fold'
import { continuityIO } from './runtime'
import { resolveUnit } from './scope'
import { resolveRouteContinuityTarget } from './route-bridge'
import { resolveWorkflowContinuityTarget } from './workflow-bridge'
import { NON_EXECUTION_INPUT_KEYS } from '../internal-run-keys'

export const TARGET_LIMITS = { render: 24_000, input: 160_000 } as const
const LLM_FALLBACK = { temperature: 0, maxTokens: 24_000, timeoutMs: 600_000 } as const
export type ContinuityLlmOptions = { temperature: number; maxTokens: number; timeoutMs: number }

export type MaterializedTarget = {
  target: Target
  input: Record<string, unknown>
  template: Template
  maxChars: number
  /** 本次目标的生效调用参数：与 `target.configHash` 同源同批算出，消费侧只能读它，不得再自行推导 */
  options: ContinuityLlmOptions
}

const unsupported = (): never => { throw new ContinuityError('continuity_unsupported', 400) }
const invalid = (): never => { throw new ContinuityError('continuity_source_invalid', 400) }
const missing = (): never => { throw new ContinuityError('continuity_source_invalid', 404) }

/** 只保留 protocol/host/path：凭据、查询串与片段永远不会进入哈希或日志。 */
export function sanitizeBaseUrl(raw: string): string {
  try {
    const url = new URL(raw)
    return `${url.protocol}//${url.host}${url.pathname}`
  } catch { return '' }
}

/** 模板可以为自身的提示词调低渲染上限；但永远不能抬高 24000 的硬上限。 */
export function maxRenderChars(template: Template): number {
  const raw = template.defaults?.['continuity']
  const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)['max_render_chars'] : undefined
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? Math.min(TARGET_LIMITS.render, value) : TARGET_LIMITS.render
}

/** 有且只有一个显式声明、非 batch 的 episode_script ai_text 步骤可以消费打包结果。 */
export function targetStep(template: Template): Template['steps'][number] {
  const found = template.steps.filter(step => step.action === 'ai_text' && !step.batch
    && (step.params as Record<string, unknown> | undefined)?.['continuity_role'] === 'episode_script')
  if (found.length !== 1) unsupported()
  return found[0]!
}

const declaredInput = (template: Template, wanted: string): Template['inputs'][number] | undefined =>
  template.inputs.find(input => input.key === wanted)

/** 目标模板必须声明两个必备连续性输入；缺声明的模板不支持。 */
export function requireTargetInputs(template: Template): void {
  const brief = declaredInput(template, 'brief')
  const episode = declaredInput(template, 'episode_number')
  if (!brief || brief.kind !== 'text' || !episode || episode.kind !== 'int') unsupported()
}

function declaredValue(kind: Template['inputs'][number]['kind'], value: unknown): boolean {
  switch (kind) {
    case 'bool': return typeof value === 'boolean'
    case 'int': return typeof value === 'number' && Number.isInteger(value)
    case 'float': return typeof value === 'number' && Number.isFinite(value)
    case 'text': case 'date': return typeof value === 'string' && value.trim().length > 0
    case 'select': return typeof value === 'string' && value.length > 0
    case 'multi_select': return Array.isArray(value) && value.every(entry => typeof entry === 'string')
    default: return value !== null && value !== undefined
  }
}

/** 目标运行的连续性永远开启；台账槽位由系统保留，绝不由调用方提供。 */
export function effectiveInput(template: Template, unit: Unit, raw: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = { ...raw }
  delete input['continuity_context']
  // 服务端追加的内部键（续跑审计、自愈审计、归属戳）不是执行输入：参与 inputHash 会让
  // 承接包被自己的历史误判为来源漂移（续跑改日志、开关改留痕都会触发）。
  // 清单真源在 services/internal-run-keys；带戳 run 与非 resume 承接包（manual/route/workflow
  // 从请求侧重导出，天然无戳）共用同一套排除，避免删除护栏把承接链打成 409。
  for (const key of NON_EXECUTION_INPUT_KEYS) delete input[key]
  if (declaredInput(template, 'episode_number') && input['episode_number'] !== unit.unitOrdinal) invalid()
  if (declaredInput(template, 'with_continuity')) input['with_continuity'] = true
  for (const def of template.inputs) {
    if (def.required && !declaredValue(def.kind, input[def.key])) invalid()
  }
  return input
}

/**
 * 目标步的生效调用参数：三层（模板 defaults < 项目 settings < 集级 `_params`）里自高到低第一个
 * 「填了值且形态合法」的取值，三层都没填才落 `LLM_FALLBACK`。
 * 层序与「算不算填了值」都来自设置轴唯一实现——本函数此前直接把模板 defaults 的 llm 原始值当唯一取值面，
 * 于是项目设置里的温度/输出预算对连续性目标步静默失效，而同模板的其它 ai_text 步照常生效。
 * 合法值判据保持原样（温度取有限数、预算取正整数），改动只在「读哪几层」，不在「收什么值」。
 */
export function llmOptions(layers: SettingsLayers): ContinuityLlmOptions {
  const temperature = pickSettingsValue(layers, 'llm', 'temperature', (v) => typeof v === 'number' && Number.isFinite(v))
  const maxTokens = pickSettingsValue(layers, 'llm', 'max_tokens', (v) => typeof v === 'number' && Number.isInteger(v) && v > 0)
  return {
    temperature: (temperature?.value as number) ?? LLM_FALLBACK.temperature,
    maxTokens: (maxTokens?.value as number) ?? LLM_FALLBACK.maxTokens,
    timeoutMs: LLM_FALLBACK.timeoutMs,
  }
}

/** 设置轴的项目档：与配音生效链同口径，整表交给层序，各组形态由写入侧闸门保证 */
async function readProjectSettings(ex: Executor, projectId: number): Promise<RunSettings> {
  const rows = await ex.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  return parseJsonObjectColumn<Record<string, unknown>>(rows[0]?.settings, {}) as RunSettings
}

/** 目标步三层设置轴：defaults 引用位按目标输入解算，run 档取 `input._params`（与 configHash 哈希的同一份） */
function targetSettingsLayers(template: Template, projectSettings: RunSettings, input: Record<string, unknown>): SettingsLayers {
  return resolveSettingsLayers(template.defaults as RunSettings | undefined, projectSettings, runParamsFromInput(input), input)
}

/** 模板快照哈希（JSON round-trip 规范化：文件加载与快照解析的模板哈希恒等）。 */
export function snapshotHashOf(template: Template): string {
  const normalized = JSON.parse(JSON.stringify(template)) as Template
  return canonicalHash(normalized)
}

/** 续跑目标模板只认源 run 快照：缺失/非法/key 不符一律 unsupported，
 * 绝不静默换成最新版模板或自动关闭 with_continuity。 */
export function resumeSnapshotTemplate(run: { templateKey: string; templateSnapshot: string | null }): Template {
  if (!run.templateSnapshot) return unsupported()
  let snapshot: unknown
  try { snapshot = JSON.parse(run.templateSnapshot) } catch { return unsupported() }
  const parsed = TemplateSchema.safeParse(snapshot)
  if (!parsed.success || parsed.data.key !== run.templateKey) return unsupported()
  return parsed.data
}

function finish(unit: Unit, request: TargetRequest, template: Template, stepKey: string,
    input: Record<string, unknown>, projectId: number, endpoint: LlmEndpoint,
    projectSettings: RunSettings): MaterializedTarget {
  const templateSnapshotHash = snapshotHashOf(template)
  const options = llmOptions(targetSettingsLayers(template, projectSettings, input))
  // 配置身份不含任何凭据：只有 provider/model、脱敏后的端点、options、模板与项目。
  const configHash = canonicalHash({ kind: 'continuity_config', provider: endpoint.providerKey, model: endpoint.model,
    baseUrl: sanitizeBaseUrl(endpoint.baseUrl), options,
    template: { key: template.key, version: template.version, snapshotHash: templateSnapshotHash },
    project: projectId, params: input['_params'] ?? null })
  return {
    target: { unit, request, templateKey: template.key, templateSnapshotHash, stepKey,
      inputHash: canonicalHash(input), configHash },
    input, template, maxChars: maxRenderChars(template), options,
  }
}

/** 手动目标读当前真实模板库；续跑目标读源 run 的原始快照。 */
export async function materializeTarget(projectId: number, request: TargetRequest, ex: Executor,
    endpoint: LlmEndpoint): Promise<MaterializedTarget> {
  // 项目档只读一次：同一次材质化里四个分支共用同一份设置层，避免不同分支读到不同时刻的项目设置
  const projectSettings = await readProjectSettings(ex, projectId)
  if (request.kind === 'route') {
    // 定位信息只是线索：实际决策/模板/输入由 route-bridge 从会话行重导出（纯解析，无副作用）；
    // 模板级支持性（单非 batch 目标步 + 必备声明）与本管线其余 kind 同闸。
    const material = await resolveRouteContinuityTarget(projectId, request, ex)
    const step = targetStep(material.template)
    requireTargetInputs(material.template)
    const input = effectiveInput(material.template, material.unit, material.input)
    return finish(material.unit, request, material.template, step.key, input, projectId, endpoint, projectSettings)
  }
  if (request.kind === 'workflow') {
    // 定位信息只是线索：实际段/模板/输入由 workflow-bridge 从链状态重导出（纯解析，无副作用）。
    const material = await resolveWorkflowContinuityTarget(projectId, request, ex)
    const step = targetStep(material.template)
    requireTargetInputs(material.template)
    const input = effectiveInput(material.template, material.unit, material.input)
    return finish(material.unit, request, material.template, step.key, input, projectId, endpoint, projectSettings)
  }
  if (request.kind === 'manual') {
    const unit = await resolveUnit(projectId, request.episodeId, ex)
    let template: Template
    // 手动目标引用的模板缺失或损坏时按目标不存在处理，不静默回退当前模板库的其它条目。
    try { template = loadTemplate(request.templateKey) } catch { return missing() }
    const step = targetStep(template)
    requireTargetInputs(template)
    const input = effectiveInput(template, unit, request.input)
    return finish(unit, request, template, step.key, input, projectId, endpoint, projectSettings)
  }
  const [run] = await ex.select().from(pipelineRuns).where(and(eq(pipelineRuns.id, request.runId), eq(pipelineRuns.projectId, projectId))).limit(1)
  if (!run) return missing()
  const template = resumeSnapshotTemplate(run)
  let raw: Record<string, unknown>
  try {
    const parsedInput: unknown = JSON.parse(run.input)
    if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) return invalid()
    raw = parsedInput as Record<string, unknown>
  } catch { return invalid() }
  if (typeof raw['episode_number'] !== 'number' || !Number.isInteger(raw['episode_number'])) return invalid()
  const [episode] = await ex.select({ id: episodes.id }).from(episodes)
    .where(and(eq(episodes.projectId, projectId), eq(episodes.number, raw['episode_number']))).limit(1)
  if (!episode) return missing()
  const unit = await resolveUnit(projectId, episode.id, ex)
  const step = targetStep(template)
  requireTargetInputs(template)
  const input = effectiveInput(template, unit, raw)
  return finish(unit, request, template, step.key, input, projectId, endpoint, projectSettings)
}

/** 端点解析发生在调用时、任何写事务之前；冻结时由调用方显式回传。 */
export async function resolveTarget(projectId: number, request: TargetRequest, ex: Executor): Promise<MaterializedTarget> {
  const parsed = TargetRequestSchema.safeParse(request)
  if (!parsed.success) return invalid()
  return materializeTarget(projectId, parsed.data, ex, await continuityIO().endpoint())
}
