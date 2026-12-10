/**
 * 材料准备（赛事口播双模式的统一入料口）。
 *
 * - 手动（data_mode=manual）：把上传的素材表合并为一份《素材汇编》，零模型调用、零网络；
 * - 自动（data_mode=auto）：按赛事信息联网检索（厂商原生 web search），产出《检索材料》
 *   与《来源.json》两件产物；无来源引用直接报错，拒绝产出无出处的事实。
 *
 * 方言判定：步骤参数 search_vendor 缺省 auto 时按 LLM 实例 baseUrl 主机判定；
 * 判不出的网关端点必须显式指定（普通 OpenAI 兼容网关没有联网参数，猜测只会发出必然 400 的请求）。
 */
import { chatCompleteWithSearch, loadPromptTemplate, resolveLlmEndpoint, type LlmEndpoint } from '../../services/llm'
import { writeTextAsset } from '../../services/storage'
import { LinkAssetError, registerLinkAsset } from '../../services/link-asset'
import type { WebSearchCitation, WebSearchVendor } from '../../services/llm'
import { recordLlmUsage } from '../../services/usage'
import type { StepContext } from '../context'
import type { StepResult } from '../types'

/** 主机后缀 → 方言（顺序敏感：先具体后宽泛） */
const VENDOR_HOSTS: ReadonlyArray<readonly [string, WebSearchVendor]> = [
  ['bigmodel.cn', 'zhipu'],
  ['dashscope.aliyuncs.com', 'dashscope'],
  ['api.openai.com', 'openai'],
]

const VENDORS: readonly WebSearchVendor[] = ['zhipu', 'dashscope', 'openai']

/** LLM 实例主机 → 联网方言；普通兼容网关返回 null */
export function detectSearchVendor(baseUrl: string): WebSearchVendor | null {
  let host: string
  try {
    host = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return null
  }
  for (const [suffix, vendor] of VENDOR_HOSTS) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return vendor
  }
  return null
}

/** 步骤参数 search_vendor（auto/显式三方言）→ 实际方言；判不出或非法即抛错并列出可选值 */
export function resolveSearchVendor(param: unknown, baseUrl: string): WebSearchVendor {
  const raw = typeof param === 'string' ? param.trim() : ''
  if (raw && raw !== 'auto') {
    if (!(VENDORS as readonly string[]).includes(raw)) {
      throw new Error(`research 的 search_vendor 非法（${raw}）：可选 auto / zhipu / dashscope / openai`)
    }
    return raw as WebSearchVendor
  }
  const detected = detectSearchVendor(baseUrl)
  if (!detected) {
    const host = (() => {
      try {
        return new URL(baseUrl).host
      } catch {
        return baseUrl
      }
    })()
    throw new Error(
      `research 无法判定联网检索方言（baseUrl 主机 ${host}）：请在步骤 params.search_vendor 显式指定 zhipu / dashscope / openai`,
    )
  }
  return detected
}

/** 多份素材 → 汇编 markdown（文件名作来源标注；零素材属于调用方应先拦截的输入错误） */
export function mergeMaterials(sections: Array<{ name: string; text: string }>): string {
  if (sections.length === 0) throw new Error('research 素材合并输入为空')
  const parts = sections.map((s) => `## 素材：${s.name}\n\n${s.text.trim()}`)
  return `# 素材汇编（手动上传）\n\n${parts.join('\n\n---\n\n')}\n`
}

/** 检索结果 → 材料文档（事实正文 + 来源段落；来源为空时只留正文，由调用方决定是否放行） */
export function composeResearchDoc(facts: string, citations: WebSearchCitation[]): string {
  const body = facts.trim()
  if (citations.length === 0) return `${body}\n`
  const lines = citations.map((c) => `- [${c.title || c.url}](${c.url})`)
  return `${body}\n\n## 来源\n\n${lines.join('\n')}\n`
}

/** 检索提示词组装（赛事为必填；日期/人物缺省写成「未提供」而不是省略该段） */
export function buildResearchUserPrompt(
  templateText: string,
  vars: { match: string; publishDate?: string; characterName?: string },
): string {
  const match = vars.match.trim()
  if (!match) throw new Error('research 缺赛事信息（input.match）：自动联网模式需要「赛事（联赛 主队 vs 客队）」才能检索')
  return [
    templateText,
    `===== 赛事 =====`,
    match,
    `===== 发布日期 =====`,
    vars.publishDate?.trim() || '（未提供）',
    `===== 出镜人物 =====`,
    vars.characterName?.trim() || '（未提供）',
  ].join('\n')
}

/** 手动模式：上传素材 → 《素材汇编》（零模型、零网络） */
export async function packMaterials(ctx: StepContext): Promise<StepResult> {
  const ids = ctx.assetIdsOf('materials')
  if (ids.length === 0) {
    throw new Error('research 无可打包的素材（input.materials 为空）：手动模式需先上传赛事素材表（md / txt）')
  }
  const rows = await ctx.assetsOf(ids)
  const sections: Array<{ name: string; text: string }> = []
  for (const a of rows) {
    if (a.kind !== 'text') {
      ctx.log(`素材准备忽略非文本资产 asset#${a.id}（kind=${a.kind}）`)
      continue
    }
    sections.push({ name: a.name, text: await ctx.readText(a.id) })
  }
  if (sections.length === 0) {
    throw new Error('research 无可用文本素材（input.materials 全为非文本）：请上传 md / txt 素材表')
  }
  const content = mergeMaterials(sections)
  const params = (ctx.def.params ?? {}) as Record<string, unknown>
  const name = typeof params['name_tpl'] === 'string' && params['name_tpl'] ? params['name_tpl'] : '素材汇编.md'
  const asset = await writeTextAsset(ctx.run.projectId, {
    name,
    content,
    purpose: 'materials',
    stepId: ctx.step.id,
    runId: ctx.run.id,
    tags: ['research', 'manual'],
  })
  ctx.log(`素材准备（手动）：合并 ${sections.length} 份素材 → ${name}`)
  return { assetIds: [asset.id] }
}

/** 自动模式：联网检索 → 《检索材料》+《来源.json》；无来源引用即抛错 */
export async function webResearch(ctx: StepContext, endpoint: LlmEndpoint): Promise<StepResult> {
  const params = (ctx.def.params ?? {}) as Record<string, unknown>
  const match = typeof ctx.input['match'] === 'string' ? (ctx.input['match'] as string).trim() : ''
  if (!match) {
    throw new Error('research 缺赛事信息（input.match）：自动联网模式需要「赛事（联赛 主队 vs 客队）」才能检索')
  }
  const vendor = resolveSearchVendor(params['search_vendor'], endpoint.baseUrl)
  const tplFile = typeof params['prompt_tpl'] === 'string' && params['prompt_tpl'] ? (params['prompt_tpl'] as string) : 'match-research.md'
  const tpl = loadPromptTemplate(tplFile)
  const userPrompt = buildResearchUserPrompt(tpl, {
    match,
    publishDate: typeof ctx.input['publish_date'] === 'string' ? (ctx.input['publish_date'] as string) : undefined,
    characterName: typeof ctx.input['character_name'] === 'string' ? (ctx.input['character_name'] as string) : undefined,
  })
  const llm = (ctx.settings.llm ?? {}) as Record<string, unknown>
  const maxTokens = typeof llm['max_tokens'] === 'number' ? (llm['max_tokens'] as number) : 24_000
  const forced = params['forced_search'] === true ? true : undefined

  ctx.log(`联网检索（${vendor}）：${endpoint.model} · ${match}…`)
  const res = await chatCompleteWithSearch(
    [
      { role: 'system', content: '你是赛事资料检索员：先用联网检索核实，再只输出带来源链接的事实清单。' },
      { role: 'user', content: userPrompt },
    ],
    endpoint,
    { search: { vendor, forced }, temperature: 0.2, maxTokens },
  )
  await recordLlmUsage({
    projectId: ctx.run.projectId,
    runId: ctx.run.id,
    stepId: ctx.step.id,
    provider: endpoint.providerKey,
    model: endpoint.model,
    usage: res.usage,
  })
  if (res.citations.length === 0) {
    throw new Error(
      'research 未取得任何来源引用（citations 为空）：拒绝产出无出处的事实材料——请确认该模型/方言支持返回检索来源，或改用手动素材模式',
    )
  }

  const nameTpl = typeof params['name_tpl'] === 'string' && params['name_tpl'] ? (params['name_tpl'] as string) : '检索材料.md'
  const sourcesNameTpl =
    typeof params['sources_name_tpl'] === 'string' && params['sources_name_tpl'] ? (params['sources_name_tpl'] as string) : '来源.json'
  const doc = await writeTextAsset(ctx.run.projectId, {
    name: nameTpl,
    content: composeResearchDoc(res.content, res.citations),
    purpose: 'materials',
    stepId: ctx.step.id,
    runId: ctx.run.id,
    params: { vendor, model: endpoint.model, citations: res.citations.length },
    tags: ['research', 'auto'],
  })
  const sources = await writeTextAsset(ctx.run.projectId, {
    name: sourcesNameTpl,
    content: JSON.stringify({ vendor, model: endpoint.model, matchedAt: Date.now(), citations: res.citations }, null, 2),
    purpose: 'research_sources',
    format: 'json',
    stepId: ctx.step.id,
    runId: ctx.run.id,
    tags: ['research'],
  })
  // 来源逐条登记为网址资产（kind=link），供资产页与预览器直接核验出处。
  // 刻意不进 assetIds：下游按 steps.<key>.asset 取本步首个产物当素材，网址资产没有正文可喂模型，
  // 混进产物链会让引用解析把链接当素材读。单条 URL 非法（厂商回相对地址等）只跳过该条，
  // 不废掉整次检索——检索正文已经拿到，来源登记是附赠的核验面。
  let linkCount = 0
  for (const cit of res.citations) {
    try {
      const r = await registerLinkAsset(ctx.run.projectId, {
        url: cit.url,
        title: cit.title ?? null,
        stepId: ctx.step.id,
        runId: ctx.run.id,
        tags: ['research'],
      })
      if (r.created) linkCount += 1
    } catch (err) {
      if (err instanceof LinkAssetError) {
        ctx.log(`来源链接无法登记为资产（${err.message}）→ 跳过该条`)
        continue
      }
      throw err
    }
  }
  ctx.log(`素材准备（自动）：检索 ${res.citations.length} 条来源 → ${nameTpl}（新增网址资产 ${linkCount} 条）`)
  return { assetIds: [doc.id, sources.id] }
}

/**
 * research action：按 input.data_mode 分派。deps.endpointOverride 供探针与组合根注入端点
 * （生产路径始终从实例配置解析）。
 */
export async function research(ctx: StepContext, deps?: { endpointOverride?: LlmEndpoint }): Promise<StepResult> {
  const mode = typeof ctx.input['data_mode'] === 'string' ? (ctx.input['data_mode'] as string) : 'manual'
  if (mode === 'manual') return packMaterials(ctx)
  if (mode !== 'auto') {
    throw new Error(`research 未知 data_mode「${mode}」：仅支持 manual / auto`)
  }
  const endpoint = deps?.endpointOverride ?? (await resolveLlmEndpoint())
  return webResearch(ctx, endpoint)
}