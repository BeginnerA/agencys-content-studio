/**
 * 轻松创作 Agent 化编排层——留在盘上的只有「给模型喂什么」与「决策输入怎么物化」两件：
 * 路由上下文注入（可调度目录 + 角色注册表 + 候选角色人设 + 本会话可用素材 id）与 route 决策的具体输入物化。
 * 旧的「规划期决策落库」整段（归一 → 结构预检 → decision/decisionHash/preflight + 换角留痕 + route 助手消息）
 * 随批准链写侧退场：新对话工作区每轮自己起 run，不再有把决策冻成待确认方案的环节，也就没有可校验落库的入口。
 * 护栏照旧：物化输入只引用会话可用素材，模板须命中目录，一切拒绝走中文可见文案。
 */
import { loadPromptTemplate, type ChatMessage } from '../llm'
import type { AgentDecision } from './agent/decision-schema'
import { renderCatalogForPrompt, type CatalogEntry } from './agent/template-catalog'
import { renderRolesForPrompt, rolePersonaBundle, selectPersonaCandidates } from './agent/roles'

/**
 * agent 模式追加的路由上下文注入（四模式判定提示 + 可调度目录 + 角色注册表 + 候选角色人设 + 本会话可用素材 id）。
 * 角色注册表全量进 system（key/定位/能力/模板范围），人设正文只注入按 userText 预选的候选（兜底角色恒在），
 * 所以加角色只加一行注册表，不线性抬高每轮 prompt 成本。
 */
export async function buildAgentSystemMessages(opts: { catalog: CatalogEntry[]; allowedAssetIds: number[]; userText: string }): Promise<ChatMessage[]> {
  const ids = opts.allowedAssetIds.length ? opts.allowedAssetIds.join(', ') : '（本会话暂无可用素材，route 的 asset/assets 不得引用任何 id）'
  const candidates = selectPersonaCandidates(opts.userText, opts.catalog)
  const personas = await rolePersonaBundle(candidates)
  return [
    { role: 'system', content: loadPromptTemplate('agent-route.md') },
    { role: 'system', content: `【可调度模板目录】route 形态的 templateKey 必须逐字取自下方 key：\n${renderCatalogForPrompt(opts.catalog)}` },
    { role: 'system', content: `【角色注册表】roleKey 必须是下列已登记 key 之一（拿不准用 planner）：\n${renderRolesForPrompt()}` },
    ...(personas.length ? [{
      role: 'system' as const,
      content: `${personas.map((p) => `【角色人设｜${p.roleKey}】${p.name}\n${p.content}`).join('\n\n')}\n\n以上是按本轮话语预选的候选角色人设（兜底角色恒在）；全部可登记角色只看上方角色注册表，roleKey 可任选其中一员。人设只影响语气与关注点，不扩张能力声明（能力仍以角色注册表与模板目录为准）。`,
    }] : []),
    { role: 'system', content: `【本会话可用素材 id】route 的 inputSpec 中 asset / assets 只能引用以下素材 id，绝不编造其它 id：${ids}` },
  ]
}

/** 输入物化：template 直调用的具体 input（default/prev 不参与单模板物化——prev 仅链内运行期解析） */
export function materializeInputSpec(decision: AgentDecision): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [field, item] of Object.entries(decision.templateRun?.inputSpec ?? {})) {
    switch (item.kind) {
      case 'text': out[field] = item.value; break
      case 'number': out[field] = item.value; break
      case 'boolean': out[field] = item.value; break
      case 'asset': out[field] = item.assetId; break
      case 'assets': out[field] = item.assetIds; break
      case 'default':
      case 'prev': break
    }
  }
  return out
}
