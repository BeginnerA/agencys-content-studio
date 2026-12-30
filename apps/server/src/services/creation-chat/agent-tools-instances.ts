/**
 * 工具面的在册实例层：查在册 AI 配置、解析生效端点与能力，并执行「首次生成必须用默认实例」的准入判定。
 * 这里只出判定与清单，不落步骤台账——写台账与触发动作在工具执行层。
 */
import { and, asc, desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { apiConfigs, pipelineSteps } from '../../db/schema'
import { resolveVideoInstanceCapabilities } from './preflight'
import { resolveImageCaps } from '../image-caps'
import { webSearchAvailability } from '../llm'
import { resolveTtsVoice } from '../tts'
import { normalizeProviderKey, resolveEndpoint, resolveImageRoute } from '../../adapters/provider'
import { pinOf } from '../endpoint-pin'
import { mergeRunSettings, readRunInput, type RunSettings } from '../../pipeline/run-settings'
import { readRunParams } from '../run-params'
import { modelRetirementNotice, modelRetirementStatus } from '../../adapters/model-retirement'
import { errorText, fail, parseExtra, projectSettingsOf, type AgentRunToolCallContext, type AgentToolResult } from './agent-tools-base'

export async function activeConfigs(serviceType: string) {
  return await db
    .select()
    .from(apiConfigs)
    .where(and(eq(apiConfigs.serviceType, serviceType), eq(apiConfigs.isActive, 1)))
    .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
}

/** 通道在本 run 是否已有执行尝试：任何终态都算，失败过的尝试正是「换道」的准入依据 */
export async function channelAttempted(runId: number, actionKey: string): Promise<boolean> {
  const rows = await db
    .select({ id: pipelineSteps.id })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.actionKey, actionKey)))
    .limit(1)
  return rows.length > 0
}

/** 不带 Agent 覆盖时该通道实际会解析出的生效端点（与动作层同口径：settings 三层叠加 → 通道端点解析） */
export async function effectiveChannelEndpoint(
  callCtx: AgentRunToolCallContext,
  channel: 'image' | 'video',
): Promise<{ providerKey: string; model: string | null } | null> {
  try {
    const merged: RunSettings = mergeRunSettings(
      callCtx.template.defaults as RunSettings | undefined,
      await projectSettingsOf(callCtx.run.projectId),
      readRunParams(callCtx.run.input),
      readRunInput(callCtx.run.input),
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
export async function defaultInstanceFirstIssue(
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
export async function pinForConfigRow(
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

export function videoModelKey(providerKey: string, model: string | null): string {
  return `${providerKey}/${model?.trim() || '(未填型号)'}`
}

export async function listCapabilities(): Promise<AgentToolResult> {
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
      } else if (cfg.serviceType === 'llm') {
        const avail = webSearchAvailability(cfg.providerKey)
        item.web_search = avail.available ? { available: true, vendor: avail.vendor, notes: avail.notes } : { available: false, notes: avail.notes }
      }
    } catch (error) {
      item.capabilities_error = errorText(error).message
    }
    items.push(item)
  }
  return { ok: true, items }
}
