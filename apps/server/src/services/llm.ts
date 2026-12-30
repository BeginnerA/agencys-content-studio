import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { asc, desc, eq, and } from 'drizzle-orm'
import {
  chatCompleteDetailed as kitChatCompleteDetailed,
  resolveChatProtocol,
  chatCompleteWithSearch,
  webSearchCapabilities,
  listWebSearchCapabilities,
  type ChatContentPart,
  type ChatMessage,
  type ChatOptions,
  type ChatProtocol,
  type ChatUsage,
  type WebSearchVendor,
  type WebSearchCitation,
  type WebSearchChatResult,
  type WebSearchCapability,
} from '@agencys/ai-provider-kit'
import { db } from '../db'
import { apiConfigs, apiProviders, vendorCredentials } from '../db/schema'
import { env, PROMPTS_DIR } from '../env'
import { createLogger } from '../logger'
import { resolveApiKey } from './secrets'

// 联网对话（厂商原生 web search）：宿主唯一引入口，业务层不直接依赖 kit
export {
  chatCompleteWithSearch,
  webSearchCapabilities,
  listWebSearchCapabilities,
  type WebSearchVendor,
  type WebSearchCitation,
  type WebSearchChatResult,
  type WebSearchCapability,
}

const log = createLogger('llm')

export interface LlmEndpoint {
  baseUrl: string
  apiKey: string
  model: string
  /** 用量来源标识：api_configs 的 providerKey；env 兜底 'env' */
  providerKey: string
  /** Chat 协议族：实例 extra.chat_protocol > providerKey 默认表（anthropic_llm → anthropic_compatible）> openai_compatible */
  protocol?: ChatProtocol
  /** 实例原始扩展参数（api_configs.extra 解析产物；kit 消费通用键 headers = 自定义请求头） */
  extra?: Record<string, unknown>
}

/** api_configs.extra 文本列 → 对象；缺失、损坏或非对象按空对象（非法内容由 kit 在发请求前报错） */
function parseConfigExtra(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 供应商目录 defaultUrl 兜底：实例未填 base_url 时回退目录内置端点（base_url 语义为「覆盖 default_url」） */
export async function providerDefaultUrl(providerKey: string): Promise<string> {
  const rows = await db
    .select({ url: apiProviders.defaultUrl })
    .from(apiProviders)
    .where(eq(apiProviders.key, providerKey))
    .limit(1)
  return rows[0]?.url?.trim() ?? ''
}

/** 解析 llm 端点：api_configs（is_default 优先）→ env 兜底；密钥优先从 credential 解析。
 *  selector.providerKey 指定实例（如只有 deepseek-flash 才支持联网工具、或检索走另一家供应商）。 */
export async function resolveLlmEndpoint(selector?: { providerKey?: string }): Promise<LlmEndpoint> {
  const where = selector?.providerKey
    ? and(eq(apiConfigs.serviceType, 'llm'), eq(apiConfigs.isActive, 1), eq(apiConfigs.providerKey, selector.providerKey))
    : and(eq(apiConfigs.serviceType, 'llm'), eq(apiConfigs.isActive, 1))
  const rows = await db
    .select()
    .from(apiConfigs)
    .where(where)
    .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority))
    .limit(1)
  const cfg = rows[0]
  if (cfg) {
    // 密钥解析：credential 优先，fallback 到实例级 apiKeyRef
    let apiKey = ''
    let credBaseUrl = ''
    if (cfg.credentialId != null) {
      const credRows = await db
        .select()
        .from(vendorCredentials)
        .where(eq(vendorCredentials.id, cfg.credentialId))
        .limit(1)
      const cred = credRows[0]
      if (cred) {
        apiKey = resolveApiKey(cred.apiKeyRef)
        credBaseUrl = cred.baseUrl?.trim() ?? ''
      }
    }
    if (!apiKey) apiKey = resolveApiKey(cfg.apiKeyRef)
    const baseUrl = (cfg.baseUrl?.trim() || credBaseUrl || (await providerDefaultUrl(cfg.providerKey))).replace(/\/+$/, '')
    const extra = parseConfigExtra(cfg.extra)
    // 协议族解析：显式 extra.chat_protocol 优先，其次 providerKey 默认表；非法值在此抛错，不静默落回 openai
    const rawProtocol = typeof extra['chat_protocol'] === 'string' ? extra['chat_protocol'].trim() : ''
    const protocol = resolveChatProtocol({ providerKey: cfg.providerKey, ...(rawProtocol ? { protocol: rawProtocol } : {}) })
    return { baseUrl, apiKey, model: cfg.model ?? env.llm.model, providerKey: cfg.providerKey, protocol, extra }
  }
  if (selector?.providerKey) {
    const avail = await db
      .select({ key: apiConfigs.providerKey })
      .from(apiConfigs)
      .where(and(eq(apiConfigs.serviceType, 'llm'), eq(apiConfigs.isActive, 1)))
    const keys = [...new Set(avail.map((r) => r.key))]
    throw new Error(
      `指定的 LLM 实例「${selector.providerKey}」不存在或未启用（可用：${keys.join(' / ') || '无'}）`,
    )
  }
  return {
    baseUrl: env.llm.baseUrl.replace(/\/+$/, ''),
    apiKey: env.llm.apiKey,
    model: env.llm.model,
    providerKey: 'env',
    protocol: 'openai_compatible',
    extra: {},
  }
}

/** 能力矩阵判据的唯一实现：厂商支持 + 本版已实现 + 有方言 + 有来源覆盖才算能启用可核验的联网检索 */
function capabilityCanVerify(row: Pick<WebSearchCapability, 'supported' | 'implemented' | 'kitVendor' | 'citationCoverage'>): boolean {
  return row.supported && row.implemented && !!row.kitVendor && row.citationCoverage !== 'none'
}

/** 查询某 providerKey 的实例能否启用可核验的联网检索（能力面与检索工具共用这一判据） */
export function webSearchAvailability(providerKey: string): { available: boolean; vendor: WebSearchVendor | null; notes: string } {
  const cap = webSearchCapabilities(providerKey)
  const available = capabilityCanVerify(cap)
  return { available, vendor: available ? (cap.kitVendor as WebSearchVendor) : null, notes: cap.notes }
}

/** 矩阵中「已实现且有可核验引用」的方言——显式覆盖只允许这些值 */
function explicitSearchVendors(): Array<{ vendor: WebSearchVendor; notes: string }> {
  return listWebSearchCapabilities()
    .filter((row) => capabilityCanVerify(row))
    .map((row) => ({ vendor: row.kitVendor as WebSearchVendor, notes: row.notes }))
}

/**
 * 联网方言解析（能力矩阵驱动，不按 baseUrl 域名猜）：
 * - auto（缺省）：按实例 providerKey 查矩阵；厂商不支持 / 本版未实现 / 无来源覆盖 → 抛可行动错误；
 * - 显式方言：必须在「已实现且有来源」的集合内（auto 之外的人工逃生口）。
 */
export function resolveSearchVendor(
  param: unknown,
  endpoint: { providerKey: string; baseUrl: string },
): { vendor: WebSearchVendor; notes: string } {
  const raw = typeof param === 'string' ? param.trim() : ''
  const opts = explicitSearchVendors()
  if (raw && raw !== 'auto') {
    const hit = opts.find((o) => o.vendor === raw)
    if (!hit) {
      const list = [...new Set(opts.map((o) => o.vendor))].join(' / ')
      throw new Error(`联网检索的 search_vendor 非法（${raw}）：可选 auto / ${list}`)
    }
    return hit
  }
  const cap = webSearchCapabilities(endpoint.providerKey)
  if (!capabilityCanVerify(cap)) {
    throw new Error(`当前 LLM 实例（providerKey=${endpoint.providerKey}）不支持可核验的联网检索：${cap.notes}`)
  }
  return { vendor: cap.kitVendor as WebSearchVendor, notes: cap.notes }
}

/**
 * 给 Agent 的联网检索挑一条可用端点：默认 LLM 实例过得了能力矩阵就用它；
 * 默认实例不支持时，按实例排序找第一条过得了矩阵的已启用 LLM 实例（不把用户绑死在默认实例上）；
 * 一条都没有就抛可行动错误：点名默认实例的缺口与当前支持联网检索的 providerKey 清单。
 */
export async function resolveWebSearchEndpoint(): Promise<{ endpoint: LlmEndpoint; vendor: WebSearchVendor; notes: string }> {
  const fallback = await resolveLlmEndpoint()
  let defaultIssue = ''
  try {
    const hit = resolveSearchVendor('auto', fallback)
    return { endpoint: fallback, vendor: hit.vendor, notes: hit.notes }
  } catch (error) {
    defaultIssue = error instanceof Error ? error.message : String(error)
  }
  const rows = await db
    .select({ providerKey: apiConfigs.providerKey })
    .from(apiConfigs)
    .where(and(eq(apiConfigs.serviceType, 'llm'), eq(apiConfigs.isActive, 1)))
    .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
  const tried = new Set<string>([fallback.providerKey])
  for (const row of rows) {
    if (!row.providerKey || tried.has(row.providerKey)) continue
    tried.add(row.providerKey)
    try {
      const endpoint = await resolveLlmEndpoint({ providerKey: row.providerKey })
      const hit = resolveSearchVendor('auto', endpoint)
      return { endpoint, vendor: hit.vendor, notes: hit.notes }
    } catch {
      continue
    }
  }
  const capable = [
    ...new Set(
      listWebSearchCapabilities()
        .filter((row) => capabilityCanVerify(row))
        .map((row) => row.providerKey),
    ),
  ].join(' / ')
  throw new Error(
    `当前没有支持可核验联网检索的 LLM 实例（默认实例不可用：${defaultIssue}）；` +
      `请在 AI 配置里添加以下任一 provider 的 LLM 实例：${capable || '无'}`,
  )
}

/**
 * 多模态内容分片 / 对话消息 / 调用选项：以 kit 的 Chat 协议族契约为单一真源，
 * 宿主侧仅 re-export 以保持既有 import 路径（services/llm）零改动。
 */
export type { ChatContentPart, ChatMessage, ChatOptions }
/** 补全用量（OpenAI 兼容 usage 字段） */
export type LlmUsage = ChatUsage

/** 补全结果（含用量与来源；用量记录用）。provider/model 为宿主侧补充，kit 不携带来源信息 */
export interface LlmResult {
  content: string
  usage: LlmUsage | null
  provider: string
  model: string
  /** OpenAI 兼容 finish_reason（'length' = 输出被 max_tokens 截断，推理模型 reasoning 占预算的信号） */
  finishReason?: string
}

export class LlmNotConfiguredError extends Error {
  constructor(detail?: string) {
    super(
      detail
        ? `LLM 未配置：${detail}`
        : 'LLM 未配置：请在 .env 设置 AGENT_LLM_BASE_URL/AGENT_LLM_API_KEY，或在 Settings 中配置 llm 类型 api_configs',
    )
    this.name = 'LlmNotConfiguredError'
  }
}

/**
 * 推理模型的安全兜底档：deepseek 系 reasoning_content 实测独占 18-19K token，
 * 低于此档时思维链会在正文写出之前耗尽输出预算。所有「未显式配置预算」的入口共用这一档，
 * 调用点不得再各写一份数字（含分镜等长输出档之外的默认值）。
 */
export const LLM_SAFE_MAX_TOKENS = 24_000

/**
 * 截断闸：正文被 max_tokens 掐断时立即抛错，别让残片以成功产物的形态落库、进闸门或进下游。
 *
 * Why 前置而不是「解析失败后补一句诊断」：只有带 schema 的输出（各类 JSON）会在解析失败时
 * 走到诊断分支；markdown 等正文无 schema 的通道解析恒成功，截断就被静默接受——
 * 闸门会端出一屏残片等人批准。判据必须在内容被消费之前跑一次，覆盖所有输出形态。
 *
 * finish_reason 缺失不拦：部分供应商不回该字段，缺字段不等于截断。
 *
 * @param what 是哪一路输出（步骤标题、节点名），供报错直接定位到调用点
 */
export function assertNotTruncated(
  res: Pick<LlmResult, 'content' | 'finishReason'>,
  maxTokens: number,
  what: string,
): void {
  if (res.finishReason !== 'length') return
  throw new Error(
    `LLM 输出被 max_tokens=${maxTokens} 截断（${what} 实得 ${res.content.length} 字符）：` +
      `推理模型的思维链可能占满输出预算，需调大 max_tokens 或改用非推理模型`,
  )
}

/**
 * 非流式 chat 补全（详细版）：内容 + usage + 来源（用量记录用）。
 * 协议层 POST 委派给 kit（按协议族派发：openai_compatible / anthropic_compatible，实例 extra 随端点下传）；
 * 宿主保留 resolveLlmEndpoint 兑底与 LlmNotConfiguredError 文案，并将结果映射为携带 provider/model 的 LlmResult。
 */
export async function chatCompleteDetailed(
  messages: ChatMessage[],
  endpoint?: LlmEndpoint,
  opts: ChatOptions = {},
): Promise<LlmResult> {
  const ep = endpoint ?? (await resolveLlmEndpoint())
  if (!ep.baseUrl)
    throw new LlmNotConfiguredError('端点缺失：实例未填 base_url 且供应商目录无默认端点（或 .env 未设置 AGENT_LLM_BASE_URL）')
  if (!ep.apiKey) throw new LlmNotConfiguredError('API Key 缺失：请在 Settings → AI 配置检查实例密钥，或 .env 设置 AGENT_LLM_API_KEY')

  // 推理模型安全兜底：未显式传参的入口统一取 LLM_SAFE_MAX_TOKENS + 10 分钟超时，显式传参优先
  // （分镜/方案的 64000 长输出档不受影响）；kit 自带默认值会在正文产出前耗尽，报「模型仅输出推理未产出正文」
  const r = await kitChatCompleteDetailed(
    messages,
    {
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      model: ep.model,
      providerKey: ep.providerKey,
      ...(ep.protocol ? { protocol: ep.protocol } : {}),
      extra: ep.extra ?? {},
    },
    { maxTokens: LLM_SAFE_MAX_TOKENS, timeoutMs: 600_000, ...opts },
  )
  return { content: r.content, usage: r.usage, provider: ep.providerKey, model: ep.model, finishReason: r.finishReason }
}

/** 非流式 chat 补全，返回完整文本（chatCompleteDetailed 薄封装；签名不变） */
export async function chatComplete(
  messages: ChatMessage[],
  endpoint?: LlmEndpoint,
  opts: ChatOptions = {},
): Promise<string> {
  return (await chatCompleteDetailed(messages, endpoint, opts)).content
}

/** 提示词模板目录读取（供 ai-text action 使用） */
export function loadPromptTemplate(path: string): string {
  return readFileSync(join(PROMPTS_DIR, path), 'utf8')
}