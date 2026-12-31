/**
 * run 级步骤健康探针 · 共享夹具与判定辅助（自 probe-run-detail-health.ts 拆出：m26 split-audit 红线单文件 ≤800 行）。
 * 文件名故意不带 probe- 前缀：本模块是被主探针 import 的库，不是可独立执行的探针
 * （run-probes 按 probe-*.ts 扫描）。db / 表 / check / creationDetail 原语由主探针在
 * 环境隔离 + 动态 import src 之后注入（保持「env 先于 src 加载」不变量，行为零变更）。
 * 源码扫描 / 候选域采集 / 判定数据常量均为纯读，零网络、零计费、零落库写（夹具写只落隔离临时库）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT } from './probe-lib'

export type Health = {
  failed_step_count: number
  blocking_failed_step_count: number
  retry_recovered_step_count: number
  degraded: boolean
  has_usable_artifact: boolean
}

/** 探针夹具读侧断言的通用形状：check 为主探针 checker.check，creationDetail 为聊天投影读侧函数。 */
export interface RunDetailSeedDeps {
  db: any
  projects: any
  pipelineRuns: any
  pipelineSteps: any
  creationSessions: any
  check: (ok: boolean, title: string) => void
  creationDetail: (sessionId: number) => Promise<any>
}

export async function getJson(path: string): Promise<{ status: number; body: any }> {
  const { app } = await import('../src/app')
  const res = await app.request(path)
  let body: any = null
  try {
    body = await res.json()
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, body }
}

export function createRunDetailSeedKit(deps: RunDetailSeedDeps) {
  const { db, projects, pipelineRuns, pipelineSteps, creationSessions, check, creationDetail } = deps
  const t = Date.now()
  let sequence = 0
  const mkProject = async (tag: string): Promise<number> =>
    (
      await db
        .insert(projects)
        .values({ name: `rdh-${tag}-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
        .returning()
    )[0]!.id
  const mkRun = async (projectId: number, status: string, summary: string | null): Promise<number> => (await db.insert(pipelineRuns).values({ projectId, templateKey: 'agent-loop', chainKind: 'route', status, input: '{}', summary, templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning())[0]!.id
  const mkSession = async (projectId: number, runId: number): Promise<number> =>
    (
      await db
        .insert(creationSessions)
        .values({ projectId, requestKey: `rdh-${++sequence}-${t}`, status: 'started', agentMode: 1, planRevision: 1, runHistory: '[]', runId, createdAt: t, updatedAt: t })
        .returning()
    )[0]!.id
  const addStep = async (runId: number, seq: number, stepKey: string, actionKey: string, title: string, status: string, output: string | null = null): Promise<void> => {
    await db.insert(pipelineSteps).values({ runId, seq, stepKey, actionKey, title, status, output, error: status === 'failed' ? 'boom' : null, createdAt: t, updatedAt: t })
  }
  const compare = async (label: string, runId: number, sessionId: number, expected: { blocking: number; degraded: boolean; failed: number; retry: number; usable: boolean }) => {
    const api = await getJson(`/api/v1/runs/${runId}`)
    const detail = await creationDetail(sessionId)
    const apiHealth = api.body?.run?.summary?.step_health as Health | undefined
    const chatHealth = detail.progress?.stepHealth as Health | null | undefined
    check(api.status === 200 && !!apiHealth && !!chatHealth, `${label}：run 详情响应与聊天投影都带出 step_health 结构`)
    check(JSON.stringify(apiHealth) === JSON.stringify(chatHealth), `${label}：两读侧 step_health 整对象同值（同为 blocking=${expected.blocking} / degraded=${expected.degraded}）`)
    check(apiHealth?.blocking_failed_step_count === expected.blocking && apiHealth?.degraded === expected.degraded && apiHealth?.failed_step_count === expected.failed && apiHealth?.retry_recovered_step_count === expected.retry && apiHealth?.has_usable_artifact === expected.usable && chatHealth?.blocking_failed_step_count === expected.blocking && chatHealth?.degraded === expected.degraded, `${label}：blocking=${expected.blocking}、degraded=${expected.degraded}、failed=${expected.failed}、retry=${expected.retry}、usable=${expected.usable} 双面一致`)
    return { api, detail }
  }
  return { t, mkProject, mkRun, mkSession, addStep, compare }
}

/** skipped 步骤 output 夹具：跳过事实只经 output.skipped.reason 表达，时间戳用调用时的 Date.now() */
export function skipOutput(reason: string): string {
  return JSON.stringify({ asset_ids: [], skipped: { reason, at: Date.now() } })
}

/** 历史快照夹具：旧口径缺 skipped 维度（无 skipped_step_count / skipped_reason_counts） */
export const OLD_STORED_SUMMARY = JSON.stringify({
  step_health: {
    failed_step_count: 0,
    failed_step_keys: [],
    blocking_failed_step_count: 0,
    blocking_failed_step_keys: [],
    retry_recovered_step_count: 0,
    retry_recovered_step_keys: [],
    degraded: false,
    has_usable_artifact: true,
  },
})

/** 交付步顺序无关夹具（正例：交付步 skipped；反例：中间步 skipped 且交付步 succeeded） */
export const SKIP_ORDER_POSITIVE = [
  { seq: 1, stepKey: 'generate_text:ok', actionKey: 'ai_text', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) },
  { seq: 2, stepKey: 'generate_audio:ok', actionKey: 'tts', status: 'succeeded', output: JSON.stringify({ asset_ids: [] }) },
  { seq: 3, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'skipped', output: JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition' } }) },
]
export const SKIP_ORDER_NEGATIVE = [
  { seq: 1, stepKey: 'generate_text:ok', actionKey: 'ai_text', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) },
  { seq: 2, stepKey: 'generate_audio:variant', actionKey: 'tts', status: 'skipped', output: JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition' } }) },
  { seq: 3, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'succeeded', output: JSON.stringify({ asset_ids: [] }) },
]
export const orderPerms = (steps: typeof SKIP_ORDER_POSITIVE) => [
  [steps[0]!, steps[1]!, steps[2]!],
  [steps[2]!, steps[1]!, steps[0]!],
  [steps[1]!, steps[0]!, steps[2]!],
]
/** summarizeStepHealth 返回值中本探针读数用到的子集（结构化承接，避免库层静态 import src） */
export interface SkipReading {
  degraded: boolean
  failed_step_count: number
  blocking_failed_step_count: number
  has_usable_artifact: boolean
  skipped_step_count: number
  skipped_reason_counts: Record<string, number>
}
export const skipReadingOf = (h: SkipReading) => ({
  delivery_step_skipped: h.degraded && h.failed_step_count === 0 && h.blocking_failed_step_count === 0 && h.has_usable_artifact === true,
  degraded: h.degraded,
  skipped_step_count: h.skipped_step_count,
  skipped_reason_counts: JSON.stringify(h.skipped_reason_counts),
})

// ===== 源码扫描与候选域采集辅助（纯读，自 probe-run-detail-health.ts 逐字搬移） =====

export type Source = { rel: string; src: string }

export const relPosix = (file: string): string => relative(REPO_ROOT, file).replace(/\\/g, '/')

export function walkFiles(dir: string, exts: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    return entry.isDirectory() ? walkFiles(full, exts) : exts.some((ext) => entry.name.endsWith(ext)) ? [full] : []
  })
}

export function toSources(files: string[]): Source[] {
  return files.map((file) => ({ rel: relPosix(file), src: readFileSync(file, 'utf8') }))
}

export const sourceOf = (sources: Source[], rel: string): string => sources.find((item) => item.rel === rel)?.src ?? ''

export const offendingFilesIn = (sources: Source[], re: RegExp): string[] => sources.filter((item) => re.test(item.src)).map((item) => item.rel)

export const webRead = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps/web/src', rel), 'utf8')

export function templateOf(src: string): string {
  const start = src.indexOf('<template>')
  const end = src.lastIndexOf('</template>')
  return start >= 0 && end > start ? src.slice(start, end) : ''
}

export function visibleInterpolations(tpl: string): string[] {
  const cleaned = tpl.replace(/<!--[\s\S]*?-->/g, '')
  const mustache = [...cleaned.matchAll(/{{[\s\S]*?}}/g)].map((m) => m[0])
  const attrs = [...cleaned.matchAll(/\bv-(?:text|html)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
  return [...mustache, ...attrs]
}

/** 递归枚举的 .vue 文件中，模板可见插值命中谓词的站点清单（rel:插值 压缩形态，逐枚带空白归一） */
export function scanVisibleVueExprs(vueFiles: string[], pred: (expr: string) => boolean): string[] {
  return vueFiles.flatMap((file) =>
    visibleInterpolations(templateOf(readFileSync(file, 'utf8')))
      .filter(pred)
      .map((expr) => `${relPosix(file)}:${expr.replace(/\s+/g, ' ')}`),
  )
}

/** 模板可见插值命中谓词的文件清单（只到 rel 粒度，用于违规文件点名文案） */
export function filesWithVisibleVueExpr(vueFiles: string[], pred: (expr: string) => boolean): string[] {
  return vueFiles.filter((file) => visibleInterpolations(templateOf(readFileSync(file, 'utf8'))).some(pred)).map((file) => relPosix(file))
}

export const candidateKeysOf = (map: Map<string, Set<string>>, mark: string): Set<string> => new Set([...map.entries()].filter(([, files]) => [...files].some((f) => f.includes(mark))).map(([k]) => k))

/** 候选域采集：key → 命中文件集合。采集顺序即输出文案里的来源顺序，不得重排。 */
export function addCandidate(map: Map<string, Set<string>>, key: string, rel: string): void {
  if (!key) return
  const files = map.get(key) ?? new Set<string>()
  files.add(rel)
  map.set(key, files)
}

export const literalFromExpr = (expr: string): string[] => [...expr.matchAll(/(['"])([^'"]+)\1/g)].map((m) => m[2] ?? '').filter((lit) => lit && lit !== '[]' && lit !== ':' && lit !== 'x' && lit !== 'tags')

export function balancedAt(src: string, start: number, open: string, close: string): string {
  let depth = 0
  for (let j = start; j < src.length; j += 1) {
    if (src[j] === open) depth += 1
    else if (src[j] === close) {
      depth -= 1
      if (depth === 0) return src.slice(start, j + 1)
    }
  }
  return ''
}

/** tags 候选形状采集：tags: 字面量/JSON.stringify 数组、const tags 数组、tags.push/unshift 实参 */
export function harvestTagCandidates(sources: Source[], tagCandidates: Map<string, Set<string>>): void {
  for (const { rel, src } of sources) {
    for (const m of src.matchAll(/\btags\s*:\s*/g)) {
      let i = m.index + m[0].length
      while (i < src.length && /\s/.test(src[i] ?? '')) i += 1
      let expr = ''
      if (src[i] === '[') expr = balancedAt(src, i, '[', ']')
      else if (src.startsWith('JSON.stringify(', i)) expr = balancedAt(src, i, '(', ')')
      else {
        const nl = src.indexOf('\n', i)
        expr = src.slice(i, nl < 0 ? src.length : nl)
      }
      for (const lit of literalFromExpr(expr)) addCandidate(tagCandidates, lit, rel)
    }
    for (const m of src.matchAll(/\bconst\s+tags\b[^=\n]*=\s*\[/g)) {
      const idx = src.indexOf('[', m.index + m[0].length - 1)
      for (const lit of literalFromExpr(balancedAt(src, idx, '[', ']'))) addCandidate(tagCandidates, lit, rel)
    }
    for (const m of src.matchAll(/\btags\.(?:push|unshift)\(/g)) {
      const idx = src.indexOf('(', m.index)
      for (const lit of literalFromExpr(balancedAt(src, idx, '(', ')'))) addCandidate(tagCandidates, lit, rel)
    }
  }
}

export const splitArgs = (inner: string): string[] => {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of inner) {
    if ('<([{'.includes(ch)) depth += 1
    else if ('>)]}'.includes(ch)) depth -= 1
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out
}

export function collectConstStringLiterals(sources: Source[]): Map<string, string> {
  const constStringLiterals = new Map<string, string>()
  for (const { src } of sources) {
    for (const m of src.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*(?::[^=\n]+)?=\s*'([A-Za-z0-9_-]+)'/g)) {
      if (!constStringLiterals.has(m[1]!)) constStringLiterals.set(m[1]!, m[2]!)
    }
  }
  return constStringLiterals
}

export const ASSET_WRITE_MARKS = ['writeTextAsset(', 'registerAsset(', 'insert(assets)', 'update(assets)']

/** 定点迭代到不动点：凡形参含 purpose 且函数体触达资产写点（或已知写入器）的 helper，记其 purpose 位次 */
export function collectPurposeWriterParams(sources: Source[]): Map<string, { index: number; rel: string }> {
  const purposeWriterParams = new Map<string, { index: number; rel: string }>()
  for (let round = 0; round < 4; round += 1) {
    let grown = false
    for (const { rel, src } of sources) {
      for (const m of src.matchAll(/\b(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/g)) {
        const open = src.indexOf('(', m.index + m[0].length - 1)
        const sig = open < 0 ? '' : balancedAt(src, open, '(', ')')
        if (!sig) continue
        const index = splitArgs(sig.slice(1, -1)).findIndex((p) => /^\s*purpose\b/.test(p))
        if (index < 0) continue
        const brace = src.indexOf('{', open + sig.length)
        const body = brace < 0 ? '' : balancedAt(src, brace, '{', '}')
        if (!/\bpurpose\b/.test(body)) continue
        const reachesSink = ASSET_WRITE_MARKS.some((mark) => body.includes(mark))
        const reachesKnownWriter = [...purposeWriterParams.keys()].some((w) => new RegExp(`\\b${w}\\s*\\(`).test(body))
        if ((reachesSink || reachesKnownWriter) && !purposeWriterParams.has(m[1]!)) {
          purposeWriterParams.set(m[1]!, { index, rel })
          grown = true
        }
      }
    }
    if (!grown) break
  }
  return purposeWriterParams
}

/** 位置参数 purpose 采集：对每个已知写入器逐调用点解引用字面量（或 UPPER_SNAKE 常量），写进候选域 */
export function harvestPositionalPurposes(sources: Source[], purposeCandidates: Map<string, Set<string>>, purposeWriterParams: Map<string, { index: number; rel: string }>, constStringLiterals: Map<string, string>): void {
  for (const [name, meta] of purposeWriterParams) {
    for (const { rel, src } of sources) {
      for (const m of src.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
        const open = src.indexOf('(', m.index + m[0].length - 1)
        const call = open < 0 ? '' : balancedAt(src, open, '(', ')')
        if (!call) continue
        const arg = (splitArgs(call.slice(1, -1))[meta.index] ?? '').trim()
        const quoted = /^'([^']+)'$/.exec(arg) ?? /^"([^"]+)"$/.exec(arg)
        const lit = quoted ? quoted[1]! : /^[A-Z][A-Z0-9_]*$/.test(arg) ? (constStringLiterals.get(arg) ?? '') : ''
        if (lit) addCandidate(purposeCandidates, lit, `${rel}:${name}(位置参数${quoted ? '' : '←常量解引用'})`)
      }
    }
  }
}

export function collectTemplatePurposes(node: unknown, bucket: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTemplatePurposes(item, bucket)
    return
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'purpose' || key === 'output_purpose') && typeof value === 'string') bucket.push(value)
      else if (key === 'output_purpose_by_category' && value && typeof value === 'object') {
        for (const v of Object.values(value)) if (typeof v === 'string') bucket.push(v)
      }
      collectTemplatePurposes(value, bucket)
    }
  }
}

/** 模板 YAML 声明采集：purpose / output_purpose / output_purpose_by_category 全形态入库，回报命中文件名清单 */
export async function harvestTemplatePurposes(purposeCandidates: Map<string, Set<string>>): Promise<string[]> {
  const { parse: parseYaml } = await import('yaml')
  const templateDir = join(REPO_ROOT, 'workspace', 'templates')
  const templatePurposeFiles: string[] = []
  for (const entry of readdirSync(templateDir)
    .filter((n) => n.endsWith('.yaml'))
    .sort()) {
    let doc: unknown
    try {
      doc = parseYaml(readFileSync(join(templateDir, entry), 'utf8'))
    } catch {
      continue
    }
    const bucket: string[] = []
    collectTemplatePurposes(doc, bucket)
    for (const key of new Set(bucket)) {
      addCandidate(purposeCandidates, key, `workspace/templates/${entry}(output_purpose 声明)`)
      templatePurposeFiles.push(`workspace/templates/${entry}`)
    }
  }
  return templatePurposeFiles
}

export const isHumanLabel = (key: string, out: string): boolean => {
  if (!out || !/[\u4e00-\u9fff]/.test(out)) return false
  if (/^[\x00-\x7F]+$/.test(key) && out === key) return false
  if (/^[\x00-\x7F]+$/.test(key) && (out.includes(`（${key}）`) || out.includes(`(${key})`))) return false
  return true
}

export const KNOWN_FREE_TAGS = ['auto', 'link', 'aigc', 'voice']

/** 候选域形状哨兵：新补的两类形状必须真的在供料。只盯并集总数会被「采集器被删、字典里恰好还留着词」
 *  蒙过去，所以按关键来源逐项点名：agent_* 只能从写入入口的位置参数采到，overlay/title_card_bg 只在模板声明里出现。 */
export const SHAPE_EVIDENCE = [
  { key: 'agent_plan_draft', must: '位置参数' },
  { key: 'agent_plan_shots', must: '位置参数' },
  { key: 'agent_shots', must: '位置参数' },
  { key: 'agent_lines', must: '位置参数' },
  { key: 'overlay', must: 'output_purpose 声明' },
  { key: 'title_card_bg', must: 'output_purpose 声明' },
]

/** v-for <v> in *Tags 站点枚举：元素闭区间内的可见插值是否全部经 actionText/tagText 真源 */
export interface TagSite {
  rel: string
  line: number
  coll: string
  domain: string
  visible: string[]
  throughDict: boolean
}
export function collectTagCollectionSites(vueFiles: string[]): TagSite[] {
  const tagCollectionSites: TagSite[] = []
  for (const file of vueFiles) {
    const rel = relPosix(file)
    const src = readFileSync(file, 'utf8')
    const tpl = templateOf(src)
    const tplStart = src.indexOf('<template>')
    const sites: Array<{ rel: string; line: number; coll: string; domain: string; visible: string[]; throughDict: boolean }> = []
    for (const m of tpl.matchAll(/\bv-for\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
      const expr = m[1] ?? m[2] ?? ''
      const inMatch = /^\s*\(?\s*[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)?\s*\)?\s+(?:in|of)\s+([\s\S]+?)\s*$/.exec(expr)
      const coll = inMatch?.[1]?.trim() ?? ''
      if (!/[A-Za-z]*Tags\b/.test(coll)) continue
      const idx = m.index ?? 0
      const openStart = tpl.lastIndexOf('<', idx)
      if (openStart < 0) continue
      const tagName = /^<([A-Za-z][\w-]*)/.exec(tpl.slice(openStart))?.[1]
      if (!tagName) continue
      let cursor = openStart + 1
      let quote: string | null = null
      for (; cursor < tpl.length; cursor += 1) {
        const ch = tpl[cursor]
        if (quote) {
          if (ch === quote) quote = null
        } else if (ch === '"' || ch === "'") quote = ch
        else if (ch === '>') break
      }
      const openEnd = cursor + 1
      let depth = 1
      let content = ''
      const tagRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'g')
      tagRe.lastIndex = openEnd
      let tm: RegExpExecArray | null
      while ((tm = tagRe.exec(tpl))) {
        if (tm[0].startsWith('</')) {
          depth -= 1
          if (depth === 0) {
            content = tpl.slice(openEnd, tm.index)
            break
          }
        } else if (!tm[0].endsWith('/>')) depth += 1
      }
      const visible = visibleInterpolations(content)
      const throughDict = visible.length > 0 && visible.every((item) => /\b(?:actionText|tagText)\s*\(/.test(item))
      const domain = rel.startsWith('apps/web/src/views/projects/') ? 'project' : rel.includes('/components/asset/') || rel.includes('/views/project-detail/') ? 'asset' : 'other'
      sites.push({ rel, line: src.slice(0, tplStart + idx).split('\n').length, coll, domain, visible, throughDict })
    }
    tagCollectionSites.push(...sites)
  }
  return tagCollectionSites
}

/** 具名函数体抽取：从声明 index 起找到参数表右括号后的首个 {，按括号深度配平取整段函数体 */
export function bodyOfFn(src: string, declIndex: number): string {
  const close = src.indexOf(')', declIndex)
  const brace = close < 0 ? -1 : src.indexOf('{', close)
  if (brace < 0) return ''
  let depth = 0
  for (let i = brace; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(brace, i + 1)
    }
  }
  return ''
}

/** .vue 模板可见 .error 插值站点（rel + 空白归一后的插值原文） */
export function collectErrorVisibleSites(vueFiles: string[]): Array<{ rel: string; expr: string }> {
  return vueFiles.flatMap((file) => {
    const relPath = relPosix(file)
    return visibleInterpolations(templateOf(readFileSync(file, 'utf8')))
      .filter((expr) => /\.error\b/.test(expr))
      .map((expr) => ({ rel: relPath, expr: expr.replace(/\s+/g, ' ').trim() }))
  })
}

// ===== 判定数据常量（自 probe-run-detail-health.ts 逐字搬移） =====

/** 无生产者的自由标签白名单（当前为空：所有标签均有代码内生产者，走转写链） */
export const FREE_TAG_WHITELIST: Array<{ tag: string; reasonCode: string; basis: string }> = []

/** 非 run 域 .error 直显归类表：每条带理由码，命中即豁免「运行失败原因必须经摘要链」判定 */
export const NON_RUN_ERROR_DOMAINS: Array<{ file: string; expr: string; code: string }> = [
  { file: 'apps/web/src/components/pipeline-canvas/drawer/index.vue', expr: '{{ rn.error }}', code: 'step-error-no-prefix：画布步骤抽屉的 rn 是步骤行（同屏有 attempts/skippedReason/gateTrace/重跑步骤），引擎步骤失败写 pipelineSteps.error 为不带步骤键前缀的原 msg，非运行记录同形文本' },
  { file: 'apps/web/src/views/run-detail/RunStepCard.vue', expr: '{{ s.error }}', code: 'step-error-no-prefix：步骤卡片读 pipelineSteps.error，写侧无前缀' },
  { file: 'apps/web/src/views/run-detail/ComplianceBlockPanel.vue', expr: "{{ failedStep?.error ?? '' }}", code: 'step-error-no-prefix：合规块读步骤行 error，写侧无前缀' },
  { file: 'apps/web/src/components/project/OneLinerPanel.vue', expr: "{{ res.llm.error ? '模型补全未成功' : '用了一次模型补全' }}", code: 'ternary-emits-human-text：三元两臂都是人话字面量，原值不进可见文本' },
  { file: 'apps/web/src/views/workspace/TimelineTrace.vue', expr: '{{ line.error }}', code: 'tool-step-state：轨迹行来自 timeline-turn-history 的 buildTrace，读 tool_finished 事件 payload.error，非运行记录同形文本' },
  { file: 'apps/web/src/views/workspace/TimelineTurn.vue', expr: "{{ turn.error || '未知原因' }}", code: 'turn-session-state：轮次失败原因是 turn-engine 写的带中文前缀会话态文本（模型请求失败／预算阻断／步数上限），不来自运行记录' },
  { file: 'apps/web/src/views/workspace/TimelineTurn.vue', expr: "{{ turn.error ? `：${turn.error}` : '' }}", code: 'turn-session-state：已完成待交付态把同一份 failTurn 文案缀在「交付收尾未完成」句后，生产者与失败态站点同为 turn-terminal.failTurn' },
  { file: 'apps/web/src/views/workspace/detail.vue', expr: '{{ ws.state.error }}', code: 'agent-session-state：会话加载与发送的 API 错误文本，不来自运行记录' },
  { file: 'apps/web/src/views/workspace/detail.vue', expr: '{{ a.error }}', code: 'upload-attachment-state：附件上传失败原因，不来自运行记录' },
  { file: 'apps/web/src/views/workspace/Workbench.vue', expr: '{{ s.error }}', code: 'process-step-state：过程步骤同时承载工具调用事件 payload.error、模板运行步骤 pipelineSteps.error 与轮次失败原因，均非运行记录同形文本' },
]

/** 标签集合站点豁免表：唯一豁免带理由码（项目标签本身就是人话编辑对象，不承载 step/action 键） */
export const TAG_COLLECTION_EXEMPTIONS: Array<{ file: string; code: string; reason: string }> = [
  {
    file: 'apps/web/src/views/projects/index.vue',
    code: 'project-tags-are-human-edited-labels',
    reason: 'project-tags-are-human-edited-labels：项目标签不承载 step/action 键——真库只读副本 13 个项目的 projects.tags 全为中文人话标签（如「轻松创作」「赛事」「预测」，其中「轻松创作」是批准链时期写入的存量值）；系统侧生产者只剩对话工作区建影子项目时写的一枚「智能创作」（services/creation-workspace/turn-engine.ts）；用户侧入口 components/project/ProjectFormModal.vue:293 自由文本 tagsInput；属「键本身就是被编辑的对象」，原样显示合法',
  },
  {
    file: 'apps/web/src/views/project-detail/index.vue',
    code: 'project-tags-are-human-edited-labels',
    reason: 'project-tags-are-human-edited-labels：项目总览页页头是同一批数据的第二个渲染面——headerTags 取自 projects.tags（该文件内 computed(() => (project.value?.tags ?? []).slice(0, 2))），生产者同样是 components/project/ProjectFormModal.vue 的自由文本 tagsInput，不承载 step/action 键；套 tagText 只会原样返回，却把「这是字典键」的假信号写进调用侧，故与项目列表页同码豁免',
  },
]

/** 运行失败原因摘要档位 ledger：三载体各自 cap，档位只许在此单点声明 */
export const RUN_ERROR_SUMMARY_LEDGER = [
  { file: 'apps/web/src/components/pipeline-canvas/overview/run-card.vue', fn: 'errOf', cap: 72 },
  { file: 'apps/web/src/views/batch-detail/index.vue', fn: 'errOf', cap: 64 },
  { file: 'apps/web/src/views/project-detail/use-project-detail.ts', fn: 'errOf', cap: 90 },
] as const
