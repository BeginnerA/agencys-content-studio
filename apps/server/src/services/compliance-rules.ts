import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { COMPLIANCE_DIR } from '../env'
import { BASE_RULES, normalizeText, parseRules, type ComplianceRule } from './compliance'

// 合规词库编辑层：把 words.txt 当作「带注释的行文档」原地增删改，注释与分组头逐字保留。
// 词库真源仍是文件本身（loadRules 每次审核现读），本层不引入第二份存储，也不改扫描语义。
// 行身份 = 磁盘行号；写请求必须带该行的 (类别, 词) 作为 expect，与磁盘不符即拒绝——
// 用户手改文件或另一会话刚删过一行都会让行号漂移，静默按位置写会改错行。

export type RuleLineKind = 'comment' | 'blank' | 'rule'

export interface RuleLine {
  /** 0-based 磁盘行号；写操作据此定位，行号会因增删漂移，故每次写都带 expect 复核 */
  lineNo: number
  kind: RuleLineKind
  /** 原始行文本（未 trim），保证未触碰的行逐字回写 */
  raw: string
  rule?: ComplianceRule
}

export interface RulesDoc {
  exists: boolean
  source: 'file' | 'builtin'
  path: string
  lines: RuleLine[]
}

export class ComplianceRulesError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}

const MAX_WORD_LEN = 40
const MAX_CATEGORY_LEN = 20
const MAX_BATCH = 500
const MAX_FILE_BYTES = 1024 * 1024

const NEW_FILE_HEADER = [
  '# 合规审核本地词库（行格式：类别|词|级别[|允许次数]；# 注释；编辑保存即生效）',
  '# 结论为「标记/拦截」语义，不构成法务意见；级别与增删请按业务自行复核。',
]

/**
 * 词面清洗：`|` 与换行会破坏 `类别|词|级别` 行格式，统一换成空格再压合空白。
 * maxLen 超限截断——建议聚合把 LLM 引文当候选词时截断比丢弃有用；界面手工录入走 requireWord 严格拒绝。
 */
export function sanitizeWord(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  const s = raw.replace(/\|/g, ' ').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

function requireWord(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new ComplianceRulesError('bad_word', '词不能为空')
  if (raw.length > MAX_WORD_LEN) throw new ComplianceRulesError('bad_word', `词长度不能超过 ${MAX_WORD_LEN} 字符`)
  const word = sanitizeWord(raw, MAX_WORD_LEN)
  if (!word) throw new ComplianceRulesError('bad_word', '词清洗后为空（只含分隔符或空白）')
  return word
}

/** 类别清洗后为空 → 「未分类」（沿用词库解析对缺类别的既有宽容），不因此判 400 */
function requireCategory(raw: unknown): string {
  const cleaned = sanitizeWord(raw, MAX_CATEGORY_LEN)
  return cleaned || '未分类'
}

function requireLevel(raw: unknown): 'block' | 'warn' {
  if (raw === 'block' || raw === 'warn') return raw
  throw new ComplianceRulesError('bad_level', `级别只能是 block 或 warn（收到 ${String(raw)}）`)
}

function requireMaxCount(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n) || n < 0) throw new ComplianceRulesError('bad_quota', '允许次数需为非负整数')
  return n
}

/** 去重键：词按全角归一后比较，比解析层的小写去重更严——同一词的半角/全角写法不该占两行 */
function ruleKey(category: string, word: string): string {
  return `${category}\u0000${normalizeText(word)}`
}

/** 规则 → 行文本；配额 0 省略第四段，让新写入的行与既有 55 行的格式逐字同构 */
function renderRule(r: ComplianceRule): string {
  const base = `${r.category}|${r.word}|${r.level}`
  return r.maxCount > 0 ? `${base}|${r.maxCount}` : base
}

function classifyLine(raw: string): RuleLineKind {
  const t = raw.trim()
  if (!t) return 'blank'
  if (t.startsWith('#')) return 'comment'
  return 'rule'
}

/** 读词库为行文档（逐行保留原文）；文件缺失 → exists=false 零行，读取失败抛错（编辑层不在误读内容上写） */
export function readRulesDoc(dir: string = COMPLIANCE_DIR): RulesDoc {
  const file = join(dir, 'words.txt')
  if (!existsSync(file)) return { exists: false, source: 'builtin', path: file, lines: [] }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    throw new ComplianceRulesError('rules_read_failed', `词库文件读取失败：${(err as Error).message}`, 500)
  }
  // 解析按「补集」而非逐行：parseRules 会跳过坏行，这里把它的输出按 (类别,词) 回填到对应行，
  // 保证 kind='rule' 的行都带可编辑的解析结果；坏行（缺词段）留 kind='rule' 但无 rule，编辑时按未解析拒绝。
  const parsed = parseRules(text)
  const byKey = new Map<string, ComplianceRule>()
  for (const r of parsed) byKey.set(ruleKey(r.category, r.word), r)
  const lines: RuleLine[] = text.split(/\r?\n/).map((raw, lineNo) => {
    const kind = classifyLine(raw)
    if (kind !== 'rule') return { lineNo, kind, raw }
    const parts = raw.trim().split('|').map((p) => p.trim())
    const category = parts[0] || '未分类'
    const word = parts[1] ?? ''
    const rule = word ? byKey.get(ruleKey(category, word)) : undefined
    return { lineNo, kind, raw, rule }
  })
  return { exists: true, source: 'file', path: file, lines }
}

function ruleLinesOf(doc: RulesDoc): RuleLine[] {
  return doc.lines.filter((l) => l.kind === 'rule' && l.rule)
}

/** 生效条数：交给扫描器用的同一个解析函数算，界面显示的「共 N 条」与审核实际生效的词数不会是两套口径 */
function effectiveTotal(lines: RuleLine[]): number {
  return parseRules(serialize(lines)).length
}

/** 行文档 → 磁盘文本；始终补一个结尾换行，避免多次写入把最后一行与追加内容黏成一行 */
function serialize(lines: RuleLine[]): string {
  const text = lines.map((l) => l.raw).join('\n')
  return text.endsWith('\n') ? text : `${text}\n`
}

function writeDoc(doc: RulesDoc, lines: RuleLine[]): void {
  const text = serialize(lines)
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
    throw new ComplianceRulesError('too_large', `词库超过 ${MAX_FILE_BYTES / 1024}KB 上限`)
  }
  const dir = dirname(doc.path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${doc.path}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, doc.path)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      /* 半成品清理失败不掩盖原始异常 */
    }
    throw new ComplianceRulesError('rules_write_failed', `词库写入失败：${(err as Error).message}`, 500)
  }
}

/** 在末尾追加新分组：先收掉文件尾部已有的空行，再补恰好一个空行作分组间隔——多次追加不会堆积连续空行 */
function appendAtEnd(lines: RuleLine[], entries: RuleLine[]): void {
  while (lines.length && lines[lines.length - 1]?.kind === 'blank') lines.pop()
  lines.push({ lineNo: -1, kind: 'blank', raw: '' }, ...entries)
}

export interface ComplianceRuleInput {
  category: unknown
  word: unknown
  level: unknown
  maxCount?: unknown
}

export interface AddRulesResult {
  added: number
  /** 清洗后为空、或与既有/同批词重复的条数——回执必须能区分「写进去了」与「被跳过了」 */
  skipped: number
  total: number
}

/**
 * 新增规则：同类别插到该分组最后一条规则之后（词库靠分组注释组织，追加到文件尾巴会打乱它）；
 * 未知类别新建 `# ── 类别 ──` 分组头。词清洗后为空或 (类别,词) 重复 → 计入 skipped 且不改动文件；
 * 级别/配额非法 → 直接抛错（写入侧严格，坏值不静默降级成 warn/0）。
 */
export function addRules(inputs: ComplianceRuleInput[], dir: string = COMPLIANCE_DIR): AddRulesResult {
  if (!Array.isArray(inputs)) throw new ComplianceRulesError('bad_rules', 'rules 需为数组')
  if (inputs.length > MAX_BATCH) throw new ComplianceRulesError('too_many', `单次最多提交 ${MAX_BATCH} 条`)

  const doc = readRulesDoc(dir)
  const lines = doc.lines.map((l) => ({ ...l }))
  const seen = new Set<string>()
  for (const l of lines) if (l.kind === 'rule' && l.rule) seen.add(ruleKey(l.rule.category, l.rule.word))

  const pending: ComplianceRule[] = []
  let skipped = 0
  for (const raw of inputs) {
    if (!raw || typeof raw !== 'object') {
      skipped += 1
      continue
    }
    const level = requireLevel(raw.level)
    const maxCount = requireMaxCount(raw.maxCount)
    const category = requireCategory(raw.category)
    const word = sanitizeWord(raw.word, MAX_WORD_LEN)
    if (!word) {
      skipped += 1
      continue
    }
    const key = ruleKey(category, word)
    if (seen.has(key)) {
      skipped += 1
      continue
    }
    seen.add(key)
    pending.push({ category, word, level, maxCount })
  }

  if (pending.length === 0) return { added: 0, skipped, total: effectiveTotal(readRulesDoc(dir).lines) }

  const newGroups = new Map<string, ComplianceRule[]>()
  for (const rule of pending) {
    let lastRuleIdx = -1
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (l && l.kind === 'rule' && l.rule?.category === rule.category) lastRuleIdx = i
    }
    if (lastRuleIdx >= 0) {
      lines.splice(lastRuleIdx + 1, 0, { lineNo: -1, kind: 'rule', raw: renderRule(rule), rule })
    } else {
      const bucket = newGroups.get(rule.category)
      if (bucket) bucket.push(rule)
      else newGroups.set(rule.category, [rule])
    }
  }

  for (const [category, rules] of newGroups) {
    appendAtEnd(
      lines,
      [
        { lineNo: -1, kind: 'comment', raw: `# ── ${category} ──` },
        ...rules.map((rule) => ({ lineNo: -1, kind: 'rule' as RuleLineKind, raw: renderRule(rule), rule })),
      ],
    )
  }

  if (!doc.exists) lines.unshift(...NEW_FILE_HEADER.map((raw) => ({ lineNo: -1, kind: 'comment' as RuleLineKind, raw })))
  writeDoc(doc, lines)
  return { added: pending.length, skipped, total: effectiveTotal(readRulesDoc(dir).lines) }
}

export interface RulePatch {
  category: unknown
  word: unknown
  level: unknown
  maxCount?: unknown
}

/** 写请求携带的行身份（该行的当前类别与词）；缺失 → 400，不接受无身份的定位写 */
export interface RuleExpect {
  category: unknown
  word: unknown
}

function requireExpect(expect: RuleExpect | undefined): { category: string; word: string } {
  if (!expect || typeof expect !== 'object') throw new ComplianceRulesError('bad_expect', '缺少 expect（该行的当前类别与词）')
  const category = requireCategory(expect.category)
  const word = sanitizeWord(expect.word, MAX_WORD_LEN)
  if (!word) throw new ComplianceRulesError('bad_expect', 'expect.word 清洗后为空')
  return { category, word }
}

/** 定位并校验一行：文件在位、行号命中规则行、行内容与 expect 逐一对应 */
function locateEditable(doc: RulesDoc, lineNo: number, expect: { category: string; word: string }): RuleLine {
  if (!doc.exists) throw new ComplianceRulesError('rules_builtin_readonly', '词库文件缺失，当前生效的是内置基准词；内置基准词不可按行改删，请改为新增', 409)
  const line = doc.lines.find((l) => l.lineNo === lineNo)
  if (!line || line.kind !== 'rule') throw new ComplianceRulesError('rule_not_found', `第 ${lineNo + 1} 行不是可编辑的规则行`, 404)
  if (!line.rule) throw new ComplianceRulesError('rule_unparsed', `第 ${lineNo + 1} 行不是合法的「类别|词|级别」结构，请在词库文件中修正后再编辑`, 409)
  if (line.rule.category !== expect.category || normalizeText(line.rule.word) !== normalizeText(expect.word)) {
    throw new ComplianceRulesError('rule_conflict', `第 ${lineNo + 1} 行已不是「${expect.category}|${expect.word}」（词库被手改过或行号已漂移），请刷新列表后重试`, 409)
  }
  return line
}

export interface MutateResult {
  ok: true
  total: number
}

/** 原地改一行（类别/词/级别/允许次数）；改出与另一条重复的 (类别,词) → 409，不做静默合并 */
export function updateRule(lineNo: number, patch: RulePatch, expect: RuleExpect | undefined, dir: string = COMPLIANCE_DIR): MutateResult {
  const doc = readRulesDoc(dir)
  const want = requireExpect(expect)
  const line = locateEditable(doc, lineNo, want)

  const category = requireCategory(patch.category)
  const word = requireWord(patch.word)
  const level = requireLevel(patch.level)
  const maxCount = requireMaxCount(patch.maxCount)

  const nextKey = ruleKey(category, word)
  const clash = doc.lines.some((l) => l.kind === 'rule' && l.rule && l.lineNo !== lineNo && ruleKey(l.rule.category, l.rule.word) === nextKey)
  if (clash) throw new ComplianceRulesError('rule_exists', `「${category}|${word}」已存在于词库，请改为编辑已有那条`, 409)

  line.raw = renderRule({ category, word, level, maxCount })
  writeDoc(doc, doc.lines)
  return { ok: true, total: effectiveTotal(readRulesDoc(dir).lines) }
}

/** 删一行；分组注释头保留（「空分组该不该删」属编排偏好，不替用户猜） */
export function deleteRule(lineNo: number, expect: RuleExpect | undefined, dir: string = COMPLIANCE_DIR): MutateResult {
  const doc = readRulesDoc(dir)
  const want = requireExpect(expect)
  locateEditable(doc, lineNo, want)
  doc.lines.splice(lineNo, 1)
  writeDoc(doc, doc.lines)
  return { ok: true, total: effectiveTotal(readRulesDoc(dir).lines) }
}

/** 用代码内置地板重建词库文件（重建源只有 BASE_RULES 一份，不另存出厂副本文件）；按类别分组渲染，分组法源注释不随重建保留 */
export function resetToBuiltin(dir: string = COMPLIANCE_DIR): AddRulesResult {
  const lines: RuleLine[] = NEW_FILE_HEADER.map((raw) => ({ lineNo: -1, kind: 'comment' as RuleLineKind, raw }))
  const order: string[] = []
  const grouped = new Map<string, ComplianceRule[]>()
  for (const r of BASE_RULES) {
    const bucket = grouped.get(r.category)
    if (bucket) bucket.push(r)
    else {
      grouped.set(r.category, [r])
      order.push(r.category)
    }
  }
  for (const category of order) {
    if (lines.length > NEW_FILE_HEADER.length) lines.push({ lineNo: -1, kind: 'blank', raw: '' })
    lines.push({ lineNo: -1, kind: 'comment', raw: `# ── ${category}（内置基准地板）──` })
    for (const r of grouped.get(category)!) lines.push({ lineNo: -1, kind: 'rule', raw: renderRule(r), rule: r })
  }
  const doc = readRulesDoc(dir)
  writeDoc({ ...doc, path: join(dir, 'words.txt') }, lines)
  return { added: BASE_RULES.length, skipped: 0, total: effectiveTotal(readRulesDoc(dir).lines) }
}

export interface ComplianceRuleItem {
  lineNo: number
  category: string
  word: string
  level: 'block' | 'warn'
  maxCount: number
  /** 内置兜底行来自代码常量，无对应磁盘行，不可按行改删 */
  editable: boolean
}

export interface ComplianceRulesList {
  /** 过滤前规则条数（列表头显示「命中 / 全部」） */
  total: number
  matched: number
  items: ComplianceRuleItem[]
  byCategory: Record<string, number>
  byLevel: Record<string, number>
  source: 'file' | 'builtin'
}

/** 规则明细列表（GET /compliance/rules/list）；文件缺失时回落内置地板并标 editable=false */
export function listRules(filters: { q?: string; category?: string; level?: string }, dir: string = COMPLIANCE_DIR): ComplianceRulesList {
  const doc = readRulesDoc(dir)
  const all: ComplianceRuleItem[] = doc.exists
    ? ruleLinesOf(doc).map((l) => ({ lineNo: l.lineNo, category: l.rule!.category, word: l.rule!.word, level: l.rule!.level, maxCount: l.rule!.maxCount, editable: true }))
    : BASE_RULES.map((r, i) => ({ lineNo: i, category: r.category, word: r.word, level: r.level, maxCount: r.maxCount, editable: false }))

  const byCategory: Record<string, number> = {}
  const byLevel: Record<string, number> = { block: 0, warn: 0 }
  for (const it of all) {
    byCategory[it.category] = (byCategory[it.category] ?? 0) + 1
    byLevel[it.level] = (byLevel[it.level] ?? 0) + 1
  }

  const q = normalizeText(filters.q ?? '').trim()
  const matched = all.filter((it) => {
    if (q && !normalizeText(it.word).includes(q) && !normalizeText(it.category).includes(q)) return false
    if (filters.category && it.category !== filters.category) return false
    if (filters.level && it.level !== filters.level) return false
    return true
  })
  return { total: all.length, matched: matched.length, items: matched, byCategory, byLevel, source: doc.exists ? 'file' : 'builtin' }
}
