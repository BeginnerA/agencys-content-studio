/**
 * 载体 → 项目「专业工作台默认模板」解析（服务端真源）。
 * 注意：此值只决定项目之后到专业工作台可跑的默认模板，与本次创作执行通道完全解耦
 * （执行通道由运行装配时选定的模板决定）。
 *
 * 旧版「LLM 随方案给出立项建议（名称/载体/模板/标签/简介）→ 服务端逐项校验归一并写库」整块已随
 * 批准链的确认执行入口退场：新对话工作区的项目行在「发送一句话」时按内容自建，
 * 立项建议既无写侧也无读侧，故派生、归一、提示注入与 notes 渲染一并删除。
 */
import { listTemplates, templateFileOf } from '../../pipeline/loader'
import { isCreationTemplate } from './recipe'

/** 载体 → 项目「专业工作台默认模板」映射（与 web/src/lib/scene GENRE_DEFAULT_TPL 同源）。 */
const GENRE_DEFAULT_TPL: Record<string, string> = {
  drama_short: 'mengbao-episode',
  note: 'note-clip',
  article: 'article-clip',
  talking_head: 'talking-clip',
  other: 'talking-clip',
}
/** 映射项不可用时的最终兜底专业模板 */
const FALLBACK_PROJECT_TEMPLATE_KEY = 'talking-clip'

/** 可作为项目专业默认模板：文件存在且非轻松创作批准链模板（conversationOnly）；真源为服务端 isCreationTemplate。 */
function isSelectableProjectTemplate(key: string): boolean {
  return !!key && templateFileOf(key) != null && !isCreationTemplate(key)
}

/** 按载体解析项目专业默认模板：映射命中且可用 → 用；否则兜底模板可用 → 用；再否则取列表首个非批准链模板；全无 → 空串。 */
export function resolveDefaultTemplateKey(genre: string): string {
  const mapped = GENRE_DEFAULT_TPL[genre]
  if (mapped && isSelectableProjectTemplate(mapped)) return mapped
  if (isSelectableProjectTemplate(FALLBACK_PROJECT_TEMPLATE_KEY)) return FALLBACK_PROJECT_TEMPLATE_KEY
  return listTemplates().find((t) => !isCreationTemplate(t.key))?.key ?? ''
}
