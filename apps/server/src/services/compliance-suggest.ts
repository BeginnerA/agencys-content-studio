import { and, eq, isNull, like } from 'drizzle-orm'
import { db } from '../db'
import { assets } from '../db/schema'
import { normalizeText, loadRules } from './compliance'
import { sanitizeWord } from './compliance-rules'

// 合规词库补充建议（Tier B，零新 LLM 计费）：从**既有已付费的** compliance_check 结论
// （assets.params.compliance.llm.items）聚合候选新词，交词库编辑层写入。不新增任何 LLM 调用，
// 不猜测——建议一律 warn 起步（是否升 block 属法务判断，保留人工）。
// 本文件只读聚合，不含写盘逻辑：写入统一走 services/compliance-rules。

export interface SuggestedRule {
  category: string
  word: string
  level: 'block' | 'warn'
  evidence: string
  times: number
}

/** 候选词上限：复审引文常是整句，截到 20 字符当关键词候选（界面手工录入走更严的词校验） */
const SUGGEST_WORD_MAX = 20

/**
 * 聚合项目域（projectId=null → 全域）资产的 params.compliance.llm.items 为候选新规则。
 * 去重：(category, 归一词) 聚合计数；剔除当前词库已有词（不重复建议）；level 一律 warn（升 block 交人工）。
 */
export async function suggestRules(projectId: number | null): Promise<SuggestedRule[]> {
  const conds = [isNull(assets.deletedAt), like(assets.params, '%compliance%')]
  if (projectId !== null) conds.push(eq(assets.projectId, projectId))
  const rows = await db
    .select({ params: assets.params })
    .from(assets)
    .where(and(...conds))
    .limit(1000)

  const existing = new Set(loadRules().rules.map((r) => normalizeText(r.word)))
  const agg = new Map<string, SuggestedRule>()

  for (const row of rows) {
    if (!row.params) continue
    let compliance: unknown
    try {
      compliance = (JSON.parse(row.params) as Record<string, unknown>)['compliance']
    } catch {
      continue
    }
    const llm = (compliance as { llm?: unknown } | undefined)?.llm as { items?: unknown } | undefined
    if (!llm || !Array.isArray(llm.items)) continue
    for (const it of llm.items) {
      if (!it || typeof it !== 'object') continue
      const i = it as Record<string, unknown>
      const category = typeof i.category === 'string' && i.category.trim() ? i.category.trim() : '未分类'
      const word = sanitizeWord(i.quote, SUGGEST_WORD_MAX)
      if (!word) continue
      const norm = normalizeText(word)
      if (existing.has(norm)) continue // 词库已有 → 不重复建议
      const key = `${category}\u0000${norm}`
      const prev = agg.get(key)
      if (prev) {
        prev.times += 1
      } else {
        agg.set(key, {
          category,
          word,
          level: 'warn',
          evidence: typeof i.reason === 'string' ? i.reason : '',
          times: 1,
        })
      }
    }
  }

  return [...agg.values()]
    .sort((a, b) => (a.times === b.times ? a.word.localeCompare(b.word, 'zh') : b.times - a.times))
    .slice(0, 50)
}
