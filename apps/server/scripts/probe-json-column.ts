/**
 * JSON 列读法收敛探针
 *   cd apps/server && npx tsx scripts/probe-json-column.ts [--section=semantics|legacy|sites]
 *
 * semantics 节：单一 helper 的三种读法（退回调用点默认值 / 退回列原文 / 收窄成普通对象）
 *   与边界值：null、空串、非法 JSON、合法标量 0 与 false、null 字面量、warn 留痕开关。
 * legacy 节：把迁移前散落在各路由/服务里的私有实现按原样抄回本文件，与迁移后的调用逐输入比对，
 *   证明纯重构没有改变任何返回值——包括退回值本身（{} / [] / null / 原文 四种各自对齐调用点）。
 *   另附收口闸，可证范围只有两条（口径写在各闸注释里，不对外宣称「全仓已无第二份实现」）：
 *   ① 迁移前那些私有实现的名字，在 src 递归全量文件里不再被定义；
 *   ② 仍自带「解析 + 兜底」的 safe 前缀实现逐条等于残差台账，台账外新增或多一条都判红。
 *   未进台账的同类写法（以 parse 前缀命名的响应解析等）不在本闸口径内，属已知未收口项。
 * sites 节：真实消费点（素材视图投影）的退回值 + 全部迁移点的 fallback 字面锚，
 *   使「某处退回值被改动」这类漂移能被看见——只测 helper 自身语义的用例对它是盲的。
 *
 * 隔离策略：isolatedEnv('json-column')；不建库、不发请求，纯读模型层。
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('json-column')

const SECTIONS = ['semantics', 'legacy', 'sites'] as const

/** 递归取目录下的全部 .ts（依赖目录与构建产物跳过） */
function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...tsFilesUnder(p))
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/**
 * 同族探测器：顶层 `function safeXxx(` 或 `const safeXxx = (` 声明，且函数体内同时出现
 * JSON.parse( 与 catch —— 也就是「自己带了一份解析加兜底」的私有读法。
 * 函数体按仓库排版口径定界：声明行起，到第一行内容恰好是 "}" 为止；不做括号配对，
 * 因为返回类型写成 `): { views: number } {` 时，先闭合的是类型字面量而不是函数体。
 */
function safeFamilyFns(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const names: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue
    const m = /^(?:export\s+)?(?:function\s+([A-Za-z0-9_]+)\s*\(|const\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\()/.exec(line)
    const name = m?.[1] ?? m?.[2] ?? ''
    if (!name.startsWith('safe')) continue
    let body = ''
    let closed = false
    for (let j = i; j < lines.length; j++) {
      body += (lines[j] ?? '') + '\n'
      if (lines[j] === '}') {
        closed = true
        break
      }
    }
    if (closed && body.includes('JSON.parse(') && /catch\s*[({]/.test(body)) names.push(name)
  }
  return names
}

/** 探测器自证样例：两种写法各一份同族实现、外加一份不该命中的普通实现 */
const FIXTURE_SAFE_FUNCTION = 'function safeDemoJson(raw: string): string[] {\n  try {\n    return JSON.parse(raw) as string[]\n  } catch {\n    return []\n  }\n}\n'
const FIXTURE_SAFE_CONST = 'const safeDemoArrow = (raw: string): string[] => {\n  try {\n    return JSON.parse(raw) as string[]\n  } catch {\n    return []\n  }\n}\n'
const FIXTURE_NOT_FAMILY = 'function safeDemoTrim(raw: string): string {\n  return raw.trim()\n}\n'

/** 值的可比较编码：区分字符串与同形 JSON，且让 undefined 可见 */
function enc(v: unknown): string {
  if (v === undefined) return '<undef>'
  if (typeof v === 'string') return `S:${v}`
  if (Number.isNaN(v as number)) return 'NaN'
  try {
    return `${typeof v}:${JSON.stringify(v)}`
  } catch {
    return `<unserializable:${typeof v}>`
  }
}

const CORPUS: Array<string | null | undefined> = [
  null,
  undefined,
  '',
  '   ',
  '{"a":1}',
  '{"a":null}',
  '[1,2]',
  '[]',
  '{}',
  '0',
  '-1',
  '0.0',
  '-0',
  '1e999',
  'true',
  'false',
  'null',
  '""',
  '"abc"',
  'not json',
  '{bad',
  '{"a":',
  '"',
  'nan',
]

/** —— 迁移前的私有实现（逐字抄自改动前的源码） —— */
const legacy = {
  /** api-configs / projects / vendor-credentials：带调用点默认值的两参版 */
  safeJsonFb(s: string | null, fallback: unknown): unknown {
    if (!s) return fallback
    try {
      return JSON.parse(s)
    } catch {
      return fallback
    }
  },
  /** batches / exports / publications / runs / batch / canvas / canvas-overview / export：坏值退回原文 */
  orText(s: string | null): unknown {
    if (!s) return null
    try {
      return JSON.parse(s)
    } catch {
      return s
    }
  },
  /** system / quality-gates / repairs：非空列，坏值退回原文（无空值前置判断） */
  rawOrSelf(s: string): unknown {
    try {
      return JSON.parse(s)
    } catch {
      return s
    }
  },
  /** creation/doc：坏值退回 null */
  jsonOrNull(s: string): unknown {
    try {
      return JSON.parse(s)
    } catch {
      return null
    }
  },
  /** smart-bgm：params 形状（不做对象收窄，数组照抄） */
  paramsRecord(raw: string | null | undefined): Record<string, unknown> {
    try {
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  },
  /** run-prefill：只认普通对象 */
  jsonObject(raw: string | null): Record<string, unknown> | null {
    if (!raw) return null
    try {
      const v = JSON.parse(raw)
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
    } catch {
      return null
    }
  },
}

const METRIC_KEYS = ['views', 'likes', 'comments', 'favorites', 'shares'] as const
type LegacyMetrics = Record<(typeof METRIC_KEYS)[number], number>

/** 迁移前发布导入侧的私有读法（原样抄回，作为等价对照的旧边） */
function legacyMetricsImport(raw: string | null): LegacyMetrics {
  const out: LegacyMetrics = { views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 }
  try {
    const m = JSON.parse(raw ?? '{}') as Record<string, unknown>
    for (const k of METRIC_KEYS) {
      const n = Number(m[k] ?? 0)
      if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n)
    }
  } catch {
    /* 损坏 JSON 按全零 */
  }
  return out
}

/** 迁移前发布入库动作里的私有读法（与上面那份同列同规则，写法各自独立） */
function legacyMetricsIngest(raw: string | null): LegacyMetrics {
  const zero: LegacyMetrics = { views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 }
  if (!raw) return zero
  try {
    const m = JSON.parse(raw) as Record<string, unknown>
    const num = (k: string): number => {
      const n = Number(m[k] ?? 0)
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    }
    return { views: num('views'), likes: num('likes'), comments: num('comments'), favorites: num('favorites'), shares: num('shares') }
  } catch {
    return zero
  }
}

/** 迁移后两处共用的读法：解析交给统一读法，逐字段清洗规则原样保留（parseObject 由调用侧注入） */
function metricsViaHelper(
  raw: string | null,
  parseObject: (raw: string | null | undefined, fallback: Record<string, unknown>) => Record<string, unknown>,
): LegacyMetrics {
  const out: LegacyMetrics = { views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 }
  const m = parseObject(raw, {})
  for (const k of METRIC_KEYS) {
    const n = Number(m[k] ?? 0)
    if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n)
  }
  return out
}

/** 指标列语料：合法五字段、缺字段、非对象、坏 JSON、空列、数组、标量、边界数值各占一组 */
const METRIC_CORPUS: Array<string | null | undefined> = [
  null,
  undefined,
  '',
  '{}',
  '{"views":1,"likes":2,"comments":3,"favorites":4,"shares":5}',
  '{"views":1}',
  '{"views":12.9,"likes":-3,"comments":"7","favorites":true,"shares":null}',
  '{"views":1e999,"likes":0,"comments":0.4,"favorites":"x","shares":[]}',
  '{"views":{"n":1},"likes":[2]}',
  'bad',
  '{bad',
  '   ',
  'null',
  '[]',
  '[1,2]',
  '"abc"',
  '0',
  'false',
  '{"views":1e-322,"likes":Number.MAX_SAFE_INTEGER}',
]

async function runSemanticsSection(checker: Checker): Promise<void> {
  const check = checker.check
  const { parseJsonColumn, parseJsonColumnOrText, parseJsonObjectColumn } = await import('../src/services/json-column')

  // ① 空值三种写法都退回调用点给的 fallback，而不是造一个默认值
  const FB: unknown = { shape: 'fb' }
  check(parseJsonColumn(null, FB) === FB, 'null 列返回调用点 fallback（同一引用）')
  check(parseJsonColumn(undefined, FB) === FB, '缺字段（undefined）返回调用点 fallback')
  check(parseJsonColumn('', FB) === FB, '空串列返回调用点 fallback')
  check(parseJsonColumn('   ', FB) === FB, '纯空白列返回调用点 fallback')

  // ② 非法 JSON 退回 fallback；rawOnInvalid 时退回原文
  check(parseJsonColumn('{bad', FB) === FB, '非法 JSON 返回 fallback')
  check(parseJsonColumn('{bad', FB, { rawOnInvalid: true }) === '{bad', '非法 JSON 在 rawOnInvalid 下返回原文')
  check(parseJsonColumn('', FB, { rawOnInvalid: true }) === FB, '空串即使 rawOnInvalid 也走 fallback（不产生空文本假象）')

  // ③ 合法标量必须原样返回——0 / false / 空串字面量 / null 字面量不能被当成「没有值」
  check(parseJsonColumn('0', FB) === 0, '合法数字 0 不被 fallback 吞掉')
  check(parseJsonColumn('-0', FB) === 0 && Object.is(parseJsonColumn('-0', FB), -0), '合法 -0 保持负零')
  check(parseJsonColumn('1e999', FB) === Infinity, '合法 Infinity 原样返回')
  check(parseJsonColumn('false', FB) === false, '合法布尔 false 不被 fallback 吞掉')
  check(parseJsonColumn('""', FB) === '', '合法空字符串字面量返回空串而非 fallback')
  check(parseJsonColumn('null', FB) === null, 'JSON null 字面量返回 null 而非 fallback')
  check(enc(parseJsonColumn('[1,2]', FB)) === enc([1, 2]), '数组列按解析结果返回')
  check(enc(parseJsonColumn('{"a":null}', FB)) === enc({ a: null }), '对象列按解析结果返回且保留内部 null')

  // ④ 或文本读法
  check(parseJsonColumnOrText(null) === null, '或文本读法：空列给 null')
  check(parseJsonColumnOrText('') === null, '或文本读法：空串给 null')
  check(parseJsonColumnOrText('坏文本') === '坏文本', '或文本读法：坏值给原文')
  check(parseJsonColumnOrText('0') === 0, '或文本读法：合法标量仍按 JSON 结果')

  // ⑤ 对象收窄
  check(enc(parseJsonObjectColumn('{"a":1}', null)) === enc({ a: 1 }), '对象收窄：普通对象放行')
  check(parseJsonObjectColumn('[1,2]', null) === null, '对象收窄：数组按非法处理给 fallback')
  check(parseJsonObjectColumn('7', null) === null, '对象收窄：标量按非法处理给 fallback')
  check(parseJsonObjectColumn('null', null) === null, '对象收窄：JSON null 给 fallback')
  check(parseJsonObjectColumn('坏', null, { rawOnInvalid: true }) === '坏', '对象收窄：rawOnInvalid 时坏值仍给原文')
  check(parseJsonObjectColumn('', { k: 1 }) !== null, '对象收窄：空列走 fallback')

  // ⑥ warn 开关：默认静默，开启后留一条可定位的告警
  const warns: string[] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]): void => {
    warns.push(args.map((a) => String(a)).join(' '))
  }
  try {
    const { parseJsonColumn } = await import('../src/services/json-column')
    parseJsonColumn('{bad', null)
    check(warns.length === 0, '默认不打日志（纯读路径不新增日志面）')
    parseJsonColumn('{bad', null, { warn: true })
    const hit = warns.find((w) => w.includes('json-column'))
    check(!!hit, 'warn 开关下留一条带来源的告警')
    check(!!hit && hit.includes('fallback'), '告警写明退回策略 fallback')
    parseJsonColumn('{bad', null, { warn: true, rawOnInvalid: true })
    const hit2 = warns.filter((w) => w.includes('json-column')).pop()
    check(!!hit2 && hit2.includes('raw'), 'rawOnInvalid 的告警写明策略 raw')
    parseJsonColumn('{"a":1}', null, { warn: true })
    check(warns.filter((w) => w.includes('json-column')).length === 2, '合法值不产生告警（累计仍 2 条）')
  } finally {
    console.warn = origWarn
  }
}

async function runLegacySection(checker: Checker): Promise<void> {
  const check = checker.check
  const { parseJsonColumn, parseJsonColumnOrText, parseJsonObjectColumn } = await import('../src/services/json-column')

  const compare = (
    label: string,
    inputs: Array<string | null | undefined>,
    old: (v: string | null | undefined) => unknown,
    next: (v: string | null | undefined) => unknown,
  ): { diffs: string[]; n: number } => {
    const diffs: string[] = []
    for (const v of inputs) {
      const a = enc(old(v))
      const b = enc(next(v))
      if (a !== b) diffs.push(`${JSON.stringify(v)}: 旧 ${a} ≠ 新 ${b}`)
    }
    if (diffs.length) check(false, `${label} 与迁移前不一致（${diffs.length} 处，前 2 条：${diffs.slice(0, 2).join(' ;; ')}）`)
    return { diffs, n: inputs.length }
  }

  const textCols = CORPUS.filter((v): v is string => typeof v === 'string')
  let total = 0

  // 两参带调用点默认值的旧读法：api-configs / projects / vendor-credentials（fallback 各自取 {} / [] / null）
  for (const fb of [{}, [], null, '', 0]) {
    const r = compare(`两参读法 fallback=${enc(fb)}`, CORPUS, (v) => legacy.safeJsonFb(v ?? null, fb), (v) =>
      parseJsonColumn(v ?? null, fb),
    )
    total += r.n
  }

  // 坏值退原文的旧读法（列可空）：batches / exports / publications / runs / batch / canvas / canvas-overview / export
  const r2 = compare('坏值退原文（可空列）', CORPUS, (v) => legacy.orText(v ?? null), (v) => parseJsonColumnOrText(v))
  total += r2.n

  // 坏值退原文的旧读法（列非空，空串也要过 parse）：system.settings.value / quality-gates.evidence / repairs（列 notNull，空串是合法输入）
  const r3 = compare(
    '坏值退原文（非空列）',
    textCols,
    (v) => legacy.rawOrSelf(v as string),
    (v) => parseJsonColumn<unknown>(v as string, '', { rawOnInvalid: true }),
  )
  total += r3.n

  // 坏值退 null 的旧读法：creation/doc 的 viewport
  const r4 = compare('坏值退 null', textCols, (v) => legacy.jsonOrNull(v as string), (v) =>
    parseJsonColumn<unknown>(v as string, null),
  )
  total += r4.n

  // 配乐参数旧读法（不做对象收窄）：smart-bgm（数组/标量旧实现不做收窄，新实现同样原样交出）
  const r5 = compare('params 记录', CORPUS, (v) => legacy.paramsRecord(v), (v) =>
    parseJsonColumn<Record<string, unknown>>(v, {}),
  )
  total += r5.n

  // 素材视图两处旧读法：params 退 null、tags 退 []（旧写法先判真值再 parse）
  const r6a = compare('素材 params', CORPUS, (v) => legacy.safeJsonFb(v ?? null, null), (v) =>
    parseJsonColumn<unknown>(v, null),
  )
  const r6b = compare('素材 tags', CORPUS, (v) => legacy.safeJsonFb(v ?? null, []), (v) =>
    parseJsonColumn<unknown>(v, []),
  )
  total += r6a.n + r6b.n

  // 实体 meta 旧读法（notNull，default '{}'）：坏值退 {}
  const r7 = compare('实体 meta', textCols, (v) => legacy.safeJsonFb(v as string, {}), (v) =>
    parseJsonColumn<unknown>(v as string, {}),
  )
  total += r7.n

  // 预填输入旧读法：只认普通对象
  const r8 = compare('预填输入对象', CORPUS, (v) => legacy.jsonObject(v ?? null), (v) =>
    parseJsonObjectColumn<Record<string, unknown> | null>(v, null),
  )
  total += r8.n

  // 发布指标列的两份同列旧读法（导入装配侧 / 入库动作侧）对统一读法逐输入等价
  const mA = compare('发布指标（导入装配旧读法）', METRIC_CORPUS, (v) => legacyMetricsImport(v ?? null), (v) =>
    metricsViaHelper(v ?? null, parseJsonObjectColumn),
  )
  const mB = compare('发布指标（入库动作旧读法）', METRIC_CORPUS, (v) => legacyMetricsIngest(v ?? null), (v) =>
    metricsViaHelper(v ?? null, parseJsonObjectColumn),
  )
  total += mA.n + mB.n
  check(
    mA.diffs.length === 0 && mB.diffs.length === 0,
    `发布指标列新旧读法逐输入等价（${METRIC_CORPUS.length} 组输入 × 两份旧实现）`,
  )

  check(total >= 200, `等价对照覆盖的输入组合数（${total} 次）`)

  // —— 收口闸 ——
  // 面：本包 src/ 递归的全部 .ts（routes/services 各子目录、pipeline、app.ts 都在面内）。
  //     便携版快照 dist-portable/ 与 workspace 数据目录不在面内，本闸不对它们下结论。
  // 判据一：迁移前那些私有实现的函数名，面内不再出现其定义。串前带 function 是有意的——
  //         校验库的同名方法调用（schema.safeParse(...)）不属于「又写了一份解析」。
  // 判据二：仍自带「解析 + 兜底」的 safe 前缀实现逐条等于残差台账。台账里是明确登记的例外，
  //         逐字钉相对路径 + 函数名（不钉行号，行号会随无关改动漂移）。
  // 未纳入本闸的同类写法：以 parse 前缀命名的响应解析函数（多数解析的是模型输出而非数据库列），
  //         它们仍是第二份实现，收口范围不外推到它们。
  const srcRoot = join(process.cwd(), 'src')
  const files = existsSync(srcRoot) ? tsFilesUnder(srcRoot) : []
  const rel = (p: string): string => relative(process.cwd(), p).replace(/\\/g, '/')
  const nested = files.filter((f) => rel(f).split('/').length >= 4).length
  check(
    files.length >= 300 && nested > 0,
    `收口面为 src 递归（实扫 ${files.length} 个 .ts，其中 ${nested} 个位于三层及以上子目录）`,
  )
  check(
    safeFamilyFns(FIXTURE_SAFE_FUNCTION).length === 1 &&
      safeFamilyFns(FIXTURE_SAFE_CONST).length === 1 &&
      safeFamilyFns(FIXTURE_NOT_FAMILY).length === 0,
    '同族探测器对两种写法样例都看得见、对无解析样例不误报（探测器空转时下面两条判据就没有意义）',
  )

  const legacyNames = [
    'function safeJson(',
    'function safeParse(',
    'function safeParseJson(',
    'function safeJsonObject(',
    'function safeParseParams(',
    'function safeMetrics(',
  ]
  const LEDGER: Array<[string, string]> = [
    // run.input 快照列按动态键取标量，不是整列解析
    ['src/pipeline/actions/ai-video.ts', 'safeGet'],
    // 入参可能是已解析对象、也可能是 JSON 文本，形状判定先于解析，不是纯列读法
    ['src/services/edit-exchange/timeline-source.ts', 'safeObj'],
    // 实体 aliases 列，与角色路由里已迁移的那份同形
    ['src/services/entity-polish.ts', 'safeStrArr'],
    // 实体 refAssetIds 列，与角色路由里已迁移的那份同形
    ['src/services/entity-refgen.ts', 'safeNums'],
    // 返修台账 resultJson 列（存任务状态快照，字段按可选读取）
    ['src/services/rework/parse.ts', 'safeObj'],
    // 返修台账 changesJson 列（字幕改动数组，调用侧还要断言元素形状）
    ['src/services/rework/parse.ts', 'safeArr'],
  ]

  const nameHits: string[] = []
  const famHits: string[] = []
  for (const file of files) {
    const src = readFileSync(file, 'utf8')
    for (const n of legacyNames) if (src.includes(n)) nameHits.push(`${rel(file)} 仍定义 ${n}`)
    for (const n of safeFamilyFns(src)) famHits.push(`${rel(file)} ${n}`)
  }
  check(
    nameHits.length === 0,
    `名单内私有实现在 src 全面内已无定义（命中 ${nameHits.length} 处：${nameHits.slice(0, 3).join(' ;; ') || '无'}）`,
  )
  const ledger = LEDGER.map(([f, n]) => `${f} ${n}`).sort()
  const measured = famHits.sort()
  const extra = measured.filter((x) => !ledger.includes(x))
  const stale = ledger.filter((x) => !measured.includes(x))
  check(
    extra.length === 0 && stale.length === 0 && measured.length === ledger.length,
    `未收口的同族实现与残差台账逐条一致（实测 ${measured.length} / 台账 ${ledger.length}；台账外新增 ${extra.length} 条：${extra.slice(0, 3).join(' ;; ') || '无'}；台账内已消失 ${stale.length} 条：${stale.slice(0, 3).join(' ;; ') || '无'}）`,
  )
}

/**
 * 迁移点退回值钉子：逐处「文件 + 源码片段」字面锚。
 * 这些串就是迁移账本本身——把某处的 fallback 从 [] 改成 {}（或改回旧的私有实现）会直接失配，
 * 只比对 helper 自身语义的用例看不见这种漂移。
 */
const PINS: Array<[string, string]> = [
  ['src/routes/api-configs.ts', 'extra: parseJsonColumn(r.extra, {})'],
  ['src/routes/api-configs.ts', 'pricing: parseJsonColumn(r.pricing, {})'],
  ['src/routes/api-configs.ts', 'presetModels: parseJsonColumn(p.presetModels, [])'],
  ['src/routes/api-configs.ts', 'parseJsonColumn(provider.presetModels, []) as unknown[]'],
  ['src/routes/api-configs.ts', 'parseJsonColumn(cfg.extra, {}) as Record<string, unknown>'],
  ['src/routes/api-configs.ts', "parseJsonColumn(provRows[0]?.preset ?? null, []) as unknown[]"],
  ['src/routes/assets.ts', 'parseJsonColumn<unknown>(a.params, null)'],
  ['src/routes/assets.ts', 'parseJsonColumn<unknown>(a.tags, [])'],
  ['src/routes/batches.ts', 'input: parseJsonColumnOrText(r.input)'],
  ['src/routes/characters.ts', 'parseJsonColumn<unknown>(r.meta, {})'],
  // 本批迁移点：指标列两份、实体数组列两份，退回值与清洗规则都按迁移前钉住
  ['src/services/publication-import.ts', 'parseJsonObjectColumn<Record<string, unknown>>(raw, {})'],
  ['src/pipeline/actions/publication-ingest.ts', 'parseJsonObjectColumn<Record<string, unknown>>(raw, {})'],
  ['src/routes/characters.ts', 'const v = parseJsonColumn<unknown>(s, null)'],
  ['src/services/character.ts', 'const v = parseJsonColumn<unknown>(s, null)'],
  ['src/routes/exports.ts', 'tags: parseJsonColumnOrText(a.tags)'],
  ['src/routes/projects.ts', 'tags: parseJsonColumn(p.tags, [])'],
  ['src/routes/projects.ts', 'settings: parseJsonColumn(p.settings, {})'],
  ['src/routes/publications.ts', 'metrics: parseJsonColumnOrText(r.metrics)'],
  ['src/routes/quality-gates.ts', "parseJsonColumn<unknown>(row.evidence, '', { rawOnInvalid: true })"],
  ['src/routes/repairs.ts', "parseJsonColumn<unknown>(r.issues, '', { rawOnInvalid: true })"],
  ['src/routes/repairs.ts', "parseJsonColumn<unknown>(r.impactScope, '', { rawOnInvalid: true })"],
  ['src/routes/runs.ts', 'input: parseJsonColumnOrText(s.input)'],
  ['src/routes/runs.ts', 'output: parseJsonColumnOrText(s.output)'],
  ['src/routes/runs.ts', 'const output = parseJsonColumnOrText(step.output)'],
  ['src/routes/runs.ts', 'const root = parseJsonColumnOrText(run.input)'],
  // run 视图投影（input/summary 两列）随 toRunView 迁至 services/run-view.ts，字面锚同址跟移、读法不变
  ['src/services/run-view.ts', 'input: parseJsonColumnOrText(r.input)'],
  ['src/services/run-view.ts', 'summary: parseJsonColumnOrText(r.summary)'],
  ['src/routes/system.ts', "parseJsonColumn<unknown>(r.value, '', { rawOnInvalid: true })"],
  ['src/routes/vendor-credentials.ts', 'extra: parseJsonColumn(r.extra, {})'],
  ['src/services/batch.ts', 'schedule: parseJsonColumnOrText(b.schedule) ?? { max_concurrent: 1 }'],
  ['src/services/canvas-overview.ts', 'input: parseJsonColumnOrText(r.input)'],
  ['src/services/canvas.ts', 'const runInput = asRecord(parseJsonColumnOrText(run.input))'],
  ['src/services/canvas.ts', 'const output = asRecord(parseJsonColumnOrText(row?.output ?? null))'],
  ['src/services/canvas.ts', 'input: row ? parseJsonColumnOrText(row.input) : null'],
  ['src/services/creation/doc.ts', 'parseJsonColumn<unknown>(canvas.viewport, null)'],
  ['src/services/export.ts', 'input: parseJsonColumnOrText(run.input) ?? {}'],
  ['src/services/run-prefill.ts', 'parseJsonObjectColumn<Record<string, unknown> | null>(r.input, null)'],
  ['src/services/run-prefill.ts', 'parseJsonObjectColumn<Record<string, unknown> | null>(proj.settings, null)'],
  ['src/services/smart-bgm.ts', "parseJsonColumn<Record<string, unknown>>(existing[0].params, {})"],
  ['src/services/smart-bgm.ts', "parseJsonColumn<Record<string, unknown>>(a.params, {})['moodEmbedding']"],
  ['src/services/smart-bgm.ts', "parseJsonColumn<Record<string, unknown>>(a.params, {})['has_license']"],
]

async function runCallSitesSection(checker: Checker): Promise<void> {
  const check = checker.check
  // 真实消费点：素材视图投影直接吃 DB 行形状的 JSON 列
  const { toAssetView } = await import('../src/routes/assets')
  type Row = Parameters<typeof toAssetView>[0]
  const mk = (params: string, tags: string): Row =>
    ({
      id: 1,
      projectId: 1,
      stepId: null,
      taskId: null,
      kind: 'text',
      purpose: 'probe',
      name: 'p.txt',
      mime: 'text/plain',
      ext: 'txt',
      fileSize: 1,
      width: null,
      height: null,
      duration: null,
      prompt: '',
      params,
      tags,
      isFavorite: 0,
      deletedAt: null,
      createdAt: 1,
      updatedAt: 1,
    }) as unknown as Row
  const broken = toAssetView(mk('坏值', '坏值'))
  check(broken.params === null, `素材视图：坏 params 退回 null（实得 ${enc(broken.params)}）`)
  check(enc(broken.tags) === enc([]), `素材视图：坏 tags 退回空数组（实得 ${enc(broken.tags)}）`)
  const empty = toAssetView(mk('', ''))
  check(empty.params === null && enc(empty.tags) === enc([]), '素材视图：空列与坏值同退回值')
  const zero = toAssetView(mk('0', '0'))
  check(zero.params === 0 && zero.tags === 0, `素材视图：合法 0 不被当成空列（实得 ${enc(zero.params)}/${enc(zero.tags)}）`)
  const good = toAssetView(mk('{"a":1}', '[1,2]'))
  check(enc(good.params) === enc({ a: 1 }) && enc(good.tags) === enc([1, 2]), '素材视图：合法 JSON 原样交出')

  // 逐处退回值钉子
  const missed: string[] = []
  for (const [file, pin] of PINS) {
    let src = ''
    try {
      src = readFileSync(join(process.cwd(), file), 'utf8')
    } catch {
      missed.push(`${file} 读不到`)
      continue
    }
    if (!src.includes(pin)) missed.push(`${file} 缺 ${pin}`)
  }
  check(PINS.length >= 35, `迁移点账本条数（${PINS.length} 处）`)
  check(missed.length === 0, `迁移点退回值逐处对得上（失配 ${missed.length} 处：${missed.slice(0, 3).join(' ;; ')}）`)
  const routed = ['src/routes/assets.ts', 'src/routes/projects.ts', 'src/routes/runs.ts', 'src/routes/system.ts']
  let routedMiss = 0
  for (const f of routed) {
    const src = readFileSync(join(process.cwd(), f), 'utf8')
    if (!src.includes("from '../services/json-column'")) routedMiss += 1
  }
  check(routedMiss === 0, `路由层统一从单一模块取读法（未接入 ${routedMiss} 个文件）`)
  // 服务层与流水线动作里的迁移点同理：相对路径写法随目录深度不同，逐个钉
  const converged: Array<[string, string]> = [
    ['src/services/publication-import.ts', "from './json-column'"],
    ['src/services/character.ts', "from './json-column'"],
    ['src/pipeline/actions/publication-ingest.ts', "from '../../services/json-column'"],
    ['src/routes/characters.ts', "from '../services/json-column'"],
  ]
  let convergedMiss = 0
  for (const [f, spec] of converged) {
    const src = readFileSync(join(process.cwd(), f), 'utf8')
    if (!src.includes(spec)) convergedMiss += 1
  }
  check(convergedMiss === 0, `新迁移点也从单一模块取读法（未接入 ${convergedMiss} 个文件）`)
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-json-column')
  const checker: Checker = makeChecker(log)
  const runners: Record<string, () => Promise<void>> = {
    semantics: () => runSemanticsSection(checker),
    legacy: () => runLegacySection(checker),
    sites: () => runCallSitesSection(checker),
  }
  await runSections({ log, title: 'Json-Column', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
