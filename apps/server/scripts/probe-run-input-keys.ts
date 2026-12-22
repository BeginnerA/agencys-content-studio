/**
 * run.input 内部键门禁（静态，无数据库、无供应商请求）：
 * 服务端会向 run.input 追加若干 `_` 前缀键。除执行参数外，这些键都不是用户输入，
 * 必须全部进入连续性 inputHash 的排除清单，否则同一次承接包会被续跑审计/自愈留痕
 * 污染成来源漂移（continuity_context_changed）。
 *
 * 断言：登记清单与排除清单同源；源码里实际写入的内部键不超出「排除清单 + 执行参数白名单」；
 * 清单中的键确实有写入方（防止登记表变成死配置）；自愈留痕的每一处写入都经同一个裁剪落点
 * 且不自带窗口裁剪（否则被裁掉的重投证据会让「至多自动重投一次」的付费闸重现）。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT, flipStringQuotes, quotedSource } from './probe-lib'
import { lexSource } from './lex-source'

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const REGISTRY = join(SERVER_SRC, 'services', 'internal-run-keys.ts')
const TARGETS = join(SERVER_SRC, 'services', 'continuity', 'targets.ts')
const AUTO_HEAL_SERVICE = join(SERVER_SRC, 'services', 'run-autoheal.ts')
const WEB_AUTO_HEAL = join(REPO_ROOT, 'apps', 'web', 'src', 'lib', 'auto-heal.ts')

/** 同名字面量导出表（AUTO_HEAL_LOG_KEY = '_autoHeal' 形态）；跨包核对两侧取值用 */
function exportedStringKeys(text: string): Map<string, string> {
  return new Map([...text.matchAll(new RegExp(String.raw`export const ([A-Z_]+)\s*=\s*${quotedSource('_[A-Za-z0-9_]+')}`, 'g'))].map((m) => [m[1]!, m[2]!]))
}

/** 登记表里的键名清单（'…' / "…" / \`…\` 三种写法同义；引号种类不是判定语义） */
function listedKeys(text: string): string[] {
  return [...text.matchAll(new RegExp(String.raw`export const [A-Z_]+\s*=\s*${quotedSource('_[A-Za-z0-9_]+')}`, 'g'))].map((m) => m[1]!)
}

/** 联合类型（export type X = 'a' | 'b'）的字符串成员（引号种类无关） */
function unionMembers(text: string, typeName: string): string[] {
  const line = new RegExp(String.raw`export type ${typeName}\s*=\s*([^\n]+)`).exec(text)
  if (!line) return []
  return [...line[1]!.matchAll(new RegExp(quotedSource('[A-Za-z_][A-Za-z0-9_]*'), 'g'))].map((m) => m[1]!)
}

/** web 侧 DECISION_LABEL 表：决策键 → 中文标签 */
function decisionLabels(text: string): Map<string, string> {
  const block = /const DECISION_LABEL[^=]*=\s*\{([\s\S]*?)\n\}/.exec(text)?.[1] ?? ''
  const out = new Map<string, string>()
  for (const m of block.matchAll(new RegExp(String.raw`([A-Za-z_][A-Za-z0-9_]*)\s*:\s*${quotedSource()}`, 'g'))) out.set(m[1]!, m[2]!)
  return out
}

/** 决策枚举跨包对账：两侧联合类型集合一致，服务端每项都有 web 中文标签，且无孤立标签/原词回显 */
function autoHealDecisionIssues(serverText: string, webText: string): string[] {
  const issues: string[] = []
  const serverDecisions = unionMembers(serverText, 'AutoHealDecision')
  const webDecisions = unionMembers(webText, 'AutoHealDecision')
  if (!serverDecisions.length) issues.push('服务端 AutoHealDecision 联合类型解析为空')
  if (!webDecisions.length) issues.push('web AutoHealDecision 联合类型解析为空')
  const missingUnion = serverDecisions.filter((d) => !webDecisions.includes(d))
  const orphanUnion = webDecisions.filter((d) => !serverDecisions.includes(d))
  if (missingUnion.length) issues.push(`web 联合类型缺少：${missingUnion.join('、')}`)
  if (orphanUnion.length) issues.push(`web 联合类型孤立项：${orphanUnion.join('、')}`)
  const labels = decisionLabels(webText)
  if (!labels.size) issues.push('web DECISION_LABEL 表解析为空')
  const missingLabels = serverDecisions.filter((d) => !labels.get(d))
  const orphanLabels = [...labels.keys()].filter((k) => !serverDecisions.includes(k))
  if (missingLabels.length) issues.push(`服务端决策缺少 web 标签：${missingLabels.join('、')}`)
  if (orphanLabels.length) issues.push(`web 标签孤立项：${orphanLabels.join('、')}`)
  const rawLabels = serverDecisions.filter((d) => labels.get(d) === d)
  if (rawLabels.length) issues.push(`web 标签直接回显原词：${rawLabels.join('、')}`)
  return issues
}

/** 执行参数类的 `_` 键：参与执行语义与哈希，故意不在排除清单里。 */
const EXECUTION_INPUT_KEYS = new Map([
  ['_params', '参数热调：动作执行期读取，变更即执行语义变化'],
  ['_compose', '合成开关：ffmpeg-merge 读取，变更即成片语义变化'],
])

/** 引擎写入「步骤输入」而非 run.input 的内部键：不在连续性哈希面上，扫描时单列。 */
const STEP_INPUT_ONLY_KEYS = new Map([['_review', '人工驳回意见由引擎注入下一步骤输入，不落 run.input']])

let failed = 0
let passed = 0
function check(cond: boolean, msg: string): void {
  if (cond) {
    passed += 1
    console.log(`PASS  ${msg}`)
  } else {
    failed += 1
    console.log(`FAIL  ${msg}`)
  }
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

const rel = (file: string): string => relative(REPO_ROOT, file).replace(/\\/g, '/')

/** 正则字面量转义：登记表取值理论上只有下划线与字母，仍按元字符处理，免得将来改名时把扫描式拆坏。 */
const esc = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 内部键写入落点的扫描式：具名常量写法（`[AUTO_HEAL_LOG_KEY]:` / `[KEY] =`）与登记表取值的字面量写法
 * （`['_autoHeal']:` / `['_autoHeal'] =`）各一条，键名与取值都从键真源现读现拼——把某枚键名字符串硬编进
 * 扫描式，改名本身就成了新的静默盲区。`==` 与箭头函数不算写入；三元里的读取（`c ? a['_k'] : b`）会被当成
 * 落点，方向是响亮误报而非静默漏检，现测该形状在 `src` 面为 0 处。
 */
function keyWriteProbes(registryText: string): { re: RegExp; nameOf: (token: string) => string }[] {
  const pairs = [...exportedStringKeys(registryText)]
  if (!pairs.length) return []
  const valueToName = new Map<string, string>()
  for (const [name, value] of pairs) valueToName.set(value, name)
  const names = pairs.map(([name]) => name)
  const values = [...new Set(pairs.map(([, value]) => value))]
  const assign = String.raw`\s*(?::|=(?!=))`
  return [
    { re: new RegExp(String.raw`\[\s*(${names.map(esc).join('|')})\s*\]${assign}`, 'g'), nameOf: (token) => token },
    { re: new RegExp(String.raw`\[\s*['"\`](${values.map(esc).join('|')})['"\`]\s*\]${assign}`, 'g'), nameOf: (token) => valueToName.get(token) ?? token },
  ]
}

/** 尾部裁剪：`.slice(-N)` / `.slice(-常量)`，即「只留最近若干条」的窗口写法。`slice(0, -1)` 是去尾不算。 */
const TAIL_SLICE = /\.slice\(\s*-/

/** 跳到未转义的同类引号之后；模板串里的 `${}` 不当嵌套处理——写点表达式里出现时值区间会提前收尾，由下方清单输出可见。 */
function skipQuoted(text: string, at: number): number {
  const quote = text[at]!
  let i = at + 1
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === quote) return i + 1
    i += 1
  }
  return i
}

/**
 * 写点的值表达式区间：从冒号/等号后第一个非空白起，到成员结束（嵌套括号归零后遇到 `,` `;` 或闭合括号）。
 * 自愈留痕的写入是多行对象字面量，只按整行取值会漏掉续行里的裁剪。
 */
function valueExprRange(text: string, from: number): { start: number; end: number; expr: string } {
  let i = from
  while (i < text.length && /\s/.test(text[i]!)) i += 1
  const start = i
  let depth = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuoted(text, i)
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break
      depth -= 1
    } else if (depth === 0 && (ch === ',' || ch === ';')) break
    i += 1
  }
  return { start, end: i, expr: text.slice(start, i) }
}

/** 该键的全部写入落点（文件内），带值表达式区间，供判定与变异对照复用；两种键写法都算落点。 */
function autoHealWriteSites(text: string, probes: { re: RegExp; nameOf: (token: string) => string }[]): { line: number; expr: string; exprEnd: number }[] {
  const out: { line: number; expr: string; exprEnd: number }[] = []
  for (const { re, nameOf } of probes) {
    for (const m of text.matchAll(new RegExp(re.source, 'g'))) {
      if (nameOf(m[1]!) !== 'AUTO_HEAL_LOG_KEY') continue
      const at = m.index! + m[0]!.length
      const { expr, end } = valueExprRange(text, at)
      out.push({ line: text.slice(0, m.index!).split('\n').length, expr, exprEnd: end })
    }
  }
  return out
}

/**
 * 内联的「派发与重投同计」组合判定：同一行里 retry 与 dispatch 两侧比较同现，两种书写顺序都算，
 * 变量名 / 可选链 / 引号种类都不限。匹配走注释抹平的代码视图，所以注释与文档串里的同形措辞
 * 不会被当成违规（真源那条注释就是这种写法）。
 *
 * 该判定在仓内有两种读法：额度侧读全量历史、尾部侧读最后一条。语义不同却长得一样，
 * 消费方各抄一份内联比较就会抄错读取范围——把停止痕漏计会重新放行付费再入，把停止痕算进尾部
 * 会把回滚痕标成重投成功——所以只许真源一处出现这个形状。
 *
 * 量具分工边界（刻意不穷举同义写法，那是无底洞）：本式认「同行 `===` 组合」与「集合字面量
 * `includes` / `Set.has`」两族形状；把两条比较拆成两个 `if`／两次 `return`、或把 `||` 落在行尾的写法
 * 扫不出来，那类改法由运行时额度针兜（`autoheal-agent-loop.ts` 的 `agent-loop-ledger` 与
 * `agent-loop-revert-quota` 分节直接调真源谓词复算条数，抄错语义就会判红）。
 */
function inlineReentryCombos(text: string): { line: number; snippet: string }[] {
  const code = lexSource(text).code
  // 属性访问两种写法都要认：点号（含可选链）与下标字面量，本仓自愈留痕的读取两侧都在用。
  const member = `(?:\\?\\s*\\.\\s*)?(?:\\.\\s*decision\\s*|\\[\\s*${quotedSource('decision')}\\s*\\])`
  const access = `${member}\\s*===`
  // 集合字面量写法：['retry','dispatch'].includes(x.decision) 与 new Set([...]).has(x['decision'])，元素顺序两种都算；
  // 三元素以上（把 stop 等一并列进去）问的已不是「派发与重投同计」，不算该形状。
  const setShape = (first: string, second: string): RegExp => new RegExp(`(?:new\\s+Set\\(\\s*)?\\[\\s*${quotedSource(first)}\\s*,\\s*${quotedSource(second)}\\s*\\]\\s*(?:\\)\\s*)?\\.\\s*(?:includes|has)\\s*\\([^)]{0,48}${member}`, 'g')
  const patterns = [new RegExp(`${access}\\s*${quotedSource('retry')}\\s*\\|\\|[^\\n]*?${access}\\s*${quotedSource('dispatch')}`, 'g'), new RegExp(`${access}\\s*${quotedSource('dispatch')}\\s*\\|\\|[^\\n]*?${access}\\s*${quotedSource('retry')}`, 'g'), setShape('retry', 'dispatch'), setShape('dispatch', 'retry')]
  const byLine = new Map<number, string>()
  for (const pattern of patterns) {
    for (const m of code.matchAll(pattern)) {
      const line = code.slice(0, m.index!).split('\n').length
      if (!byLine.has(line)) byLine.set(line, m[0]!.trim())
    }
  }
  return [...byLine.entries()].map(([line, snippet]) => ({ line, snippet }))
}

function main(): void {
  const registryText = readFileSync(REGISTRY, 'utf8')
  const listed = listedKeys(registryText)
  const arrayBlock = /NON_EXECUTION_INPUT_KEYS\s*=\s*\[([^\]]*)\]/.exec(registryText)?.[1] ?? ''
  const members = [...arrayBlock.matchAll(/\b([A-Z_]+)\b/g)].map((m) => m[1]!)
  check(listed.length > 0, `内部键登记表非空（实际 ${JSON.stringify(listed)}）`)
  check(new Set(listed).size === listed.length, '内部键登记表无重复')
  check(
    listed.every((key) => /^_[A-Za-z][A-Za-z0-9_]*$/.test(key)),
    `内部键均为下划线前缀标识符（${listed.join('、')}）`,
  )
  const unresolved = members.filter((name) => !new RegExp(String.raw`export const ${name}\s*=\s*${quotedSource('_[A-Za-z0-9_]+')}`).test(registryText))
  check(unresolved.length === 0, `排除清单成员全部有字面定义（未解析：${unresolved.join('、') || '无'}）`)
  check(members.length === listed.length, `排除清单覆盖登记表全部键（清单 ${members.length} / 登记 ${listed.length}）`)
  // 对抗针：登记表整份翻成双引号/反引号后，键提取必须逐项不变——否则一次格式化就会让
  // 下方所有「有定义/有写入方」的判定静默失真。
  const flippedSq = flipStringQuotes(registryText, '"')
  const flippedBq = flipStringQuotes(registryText, '`')
  const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i])
  check(flippedSq.flipped > 0 && flippedBq.flipped > 0 && sameList(listedKeys(flippedSq.src), listed) && sameList(listedKeys(flippedBq.src), listed), `登记表引号翻面后键提取逐项相同（${listed.length} 键，双引号翻 ${flippedSq.flipped} 条 / 反引号翻 ${flippedBq.flipped} 条）`)

  const targetsText = readFileSync(TARGETS, 'utf8')
  const start = targetsText.indexOf('export function effectiveInput')
  const end = targetsText.indexOf('\n}', start)
  const body = start >= 0 && end > start ? targetsText.slice(start, end) : ''
  check(!!body, '找到 effectiveInput 函数体（定位失败时判红，避免空集假绿）')
  check(body.includes('NON_EXECUTION_INPUT_KEYS'), 'effectiveInput 的排除清单引自同一登记表（不各持一份字面量）')
  const deleted = [...body.matchAll(new RegExp(String.raw`delete input(?:\[\s*${quotedSource('_[A-Za-z0-9_]+')}\s*\]|\[[^\]]*\])`, 'g'))]
  check(deleted.length > 0, 'effectiveInput 确实执行删除（未找到任何 delete input）')

  // 源码侧写入面：登记表具名常量与取值字面量两种写法（含 `:` 与 `=`）+ 未登记的 `_` 键字面量赋值。
  // 具名常量清单同样取自真源，新登记一枚键就自动进入扫描面。
  const probes = keyWriteProbes(registryText)
  const writePatterns = [{ re: new RegExp(String.raw`\[\s*${quotedSource('_[A-Za-z][A-Za-z0-9_]*')}\s*\]\s*=`, 'g'), nameOf: (token: string) => token }, ...probes]
  const written = new Set<string>()
  const constantToKey = new Map<string, string>()
  for (const [name, key] of exportedStringKeys(registryText)) constantToKey.set(name, key)
  for (const file of walk(SERVER_SRC)) {
    const text = readFileSync(file, 'utf8')
    for (const { re } of writePatterns) {
      for (const m of text.matchAll(re)) {
        const token = m[1]!
        written.add(token.startsWith('_') ? token : (constantToKey.get(token) ?? token))
      }
    }
  }
  check(probes.length === 2, `内部键写入扫描式含具名常量与字面量两族（实际 ${probes.length} 条，登记表 ${new Set([...exportedStringKeys(registryText)].map(([n]) => n)).size} 个常量名）`)
  check(written.size > 0, `源码写入面非空（实际 ${JSON.stringify([...written])}）`)
  const allowed = new Set([...listed, ...EXECUTION_INPUT_KEYS.keys(), ...STEP_INPUT_ONLY_KEYS.keys()])
  const offenders = [...written].filter((key) => !allowed.has(key))
  check(offenders.length === 0, `所有写入的内部键要么在排除清单、要么在显式执行参数白名单（越界：${offenders.join('、') || '无'}）`)
  const missingWriters = listed.filter((key) => !written.has(key))
  check(missingWriters.length === 0, `登记表每个键都有实际写入方（无写入：${missingWriters.join('、') || '无'}）`)

  const definitionsByFile = walk(SERVER_SRC)
    .filter((file) => file !== REGISTRY)
    .filter((file) => {
      const text = readFileSync(file, 'utf8')
      return listed.some((key) => new RegExp(String.raw`export const [A-Z_]+\s*=\s*${quotedSource(key)}`).test(text))
    })
  check(definitionsByFile.length === 0, `内部键字面量只在登记表定义（其它定义处：${definitionsByFile.map(rel).join('、') || '无'}）`)

  // ---- 跨包对账：web 读写的内部键必须与服务端字面量逐一相等 ----
  // 两包各持一份字面量（服务端写入、web 读取留痕/开关），改名只改一侧会静默断链，故在此钉住。
  const autoHealText = readFileSync(AUTO_HEAL_SERVICE, 'utf8')
  const webAutoHealText = readFileSync(WEB_AUTO_HEAL, 'utf8')
  const serverKeys = new Map([...exportedStringKeys(registryText), ...exportedStringKeys(autoHealText)])
  const webKeys = exportedStringKeys(webAutoHealText)
  check(webKeys.size > 0, `web 侧内部键表非空（实际 ${JSON.stringify([...webKeys])}）`)
  for (const name of ['AUTO_HEAL_LOG_KEY', 'AUTO_HEAL_SETTING_KEY'] as const) {
    const server = serverKeys.get(name)
    const web = webKeys.get(name)
    check(!!server && !!web && server === web, `跨包内部键 ${name} 两侧字面量相等（服务端 ${server ?? '无'} / web ${web ?? '无'}）`)
  }
  const orphanWebKeys = [...webKeys.entries()].filter(([, value]) => ![...serverKeys.values()].includes(value))
  check(orphanWebKeys.length === 0, `web 内部键均有服务端同名取值对应（孤立：${orphanWebKeys.map(([name]) => name).join('、') || '无'}）`)
  const settingsKeys = exportedStringKeys(readFileSync(join(SERVER_SRC, 'services', 'project-settings.ts'), 'utf8'))
  check(!!settingsKeys.get('AUTO_HEAL_SETTING_KEY') && settingsKeys.get('AUTO_HEAL_SETTING_KEY') === serverKeys.get('AUTO_HEAL_SETTING_KEY'), `项目设置校验白名单的失败自愈开关键与服务端真源相等（settings ${settingsKeys.get('AUTO_HEAL_SETTING_KEY') ?? '无'} / 服务端 ${serverKeys.get('AUTO_HEAL_SETTING_KEY') ?? '无'}）`)
  const decisionIssues = autoHealDecisionIssues(autoHealText, webAutoHealText)
  check(decisionIssues.length === 0, `跨包决策枚举与中文标签逐项对账（问题：${decisionIssues.join('；') || '无'}）`)
  const brokenWeb = webAutoHealText.replace(/^\s*dispatch:\s*[^\n]*\n/m, '')
  const brokenIssues = autoHealDecisionIssues(autoHealText, brokenWeb)
  check(brokenWeb !== webAutoHealText && brokenIssues.some((issue) => issue.includes('dispatch')), `负例：删掉 dispatch 标签后对账判红（${brokenIssues.join('；') || '未判红'}）`)

  // ---- 自愈留痕写点：裁剪唯一落点，写点不得自带窗口 ----
  // 重投次数判定读的是全量额度类留痕；任何写点在表达式里自己 `.slice(-N)` 都会把早期证据丢掉，
  // 让「同一 run 至多自动重投一次」只在窗口内成立（付费再入闸门从这条路重现），故按写点逐个钉。
  const trimDefs = walk(SERVER_SRC).filter((file) => /(?:^|\n)\s*(?:export\s+)?function\s+trimAutoHealLog\b/.test(readFileSync(file, 'utf8')))
  check(trimDefs.length === 1 && trimDefs[0] === REGISTRY, `留痕裁剪实现仓内唯一且落在键真源（定义处：${trimDefs.map(rel).join('、') || '无'}）`)
  const sites: { file: string; line: number; expr: string; exprEnd: number }[] = []
  for (const file of walk(SERVER_SRC)) {
    for (const site of autoHealWriteSites(readFileSync(file, 'utf8'), probes)) sites.push({ file, ...site })
  }
  check(sites.length > 0, `枚举到该键的写入落点（${sites.length} 处：${sites.map((s) => `${rel(s.file)}:${s.line}`).join('、')}）`)
  const emptyExpr = sites.filter((s) => !s.expr.trim())
  check(emptyExpr.length === 0, `每个落点都取到非空值表达式（空表达式：${emptyExpr.map((s) => `${rel(s.file)}:${s.line}`).join('、') || '无'}）`)
  const bypass = sites.filter((s) => !s.expr.includes('trimAutoHealLog(') && !s.expr.includes('withAutoHealEntry('))
  check(bypass.length === 0, `写点全部经裁剪唯一落点（绕过：${bypass.map((s) => `${rel(s.file)}:${s.line} ${s.expr.trim().slice(0, 48)}`).join('、') || '无'}）`)
  // 放行 withAutoHealEntry 这条间接通道，就必须证明它自己落到唯一落点：条数窗口与错误原文体积钳制
  // 都只在 trimAutoHealLog 里做，间接通道一旦改道，两条钳制会同时静默失效。
  const helperStart = autoHealText.indexOf('export function withAutoHealEntry')
  const helperBody = helperStart >= 0 ? autoHealText.slice(helperStart, autoHealText.indexOf('\n}', helperStart)) : ''
  check(!!helperBody && helperBody.includes('trimAutoHealLog('), `自愈环的写入口 withAutoHealEntry 自身经裁剪唯一落点（函数体${helperBody ? '已定位' : '定位失败'}）`)
  const helperMutated = autoHealText.replace('trimAutoHealLog([...parseAutoHealLog(input), entry])', '[...parseAutoHealLog(input), entry]')
  const mutatedHelperBody = helperMutated.slice(helperMutated.indexOf('export function withAutoHealEntry'), helperMutated.indexOf('\n}', helperMutated.indexOf('export function withAutoHealEntry')))
  check(helperMutated !== autoHealText && !mutatedHelperBody.includes('trimAutoHealLog('), `负例：该写入口一旦改道即判红（变异后仍命中＝${String(mutatedHelperBody.includes('trimAutoHealLog('))}，锚点替换生效＝${String(helperMutated !== autoHealText)}）`)
  const selfTrim = sites.filter((s) => TAIL_SLICE.test(s.expr))
  check(selfTrim.length === 0, `写点表达式内无自带尾部裁剪（自带：${selfTrim.map((s) => `${rel(s.file)}:${s.line} ${s.expr.trim().slice(0, 48)}`).join('、') || '无'}）`)
  // 负例（内存变异、不落盘）：在真实写点的值表达式尾部插一段窗口裁剪，重扫必须恰好点名这一处。
  const target = sites.find((s) => s.expr.includes('trimAutoHealLog('))
  const targetText = target ? readFileSync(target.file, 'utf8') : ''
  const mutatedText = target ? targetText.slice(0, target.exprEnd) + '.slice(-20)' + targetText.slice(target.exprEnd) : ''
  const mutatedHits = target ? autoHealWriteSites(mutatedText, probes).filter((s) => TAIL_SLICE.test(s.expr)).length : 0
  check(mutatedHits === 1, `负例：写点一旦自带窗口裁剪本判据即点名该处（变异后红点数 ${mutatedHits}，目标 ${target ? `${rel(target.file)}:${target.line}` : '未定位'}）`)
  // 负例：字面量键写法（`legacy['_autoHeal'] = ….slice(-2)`）也必须被当成写点扫出来——
  // 只认具名常量的扫描式对这种写法恒绿，绕过上面两条判据。两种引号各注入一行，重扫各恰好点名一处。
  const literalProbes = [`legacy['_autoHeal'] = [1, 2, 3, 4, 5].slice(-2)`, `legacy["_autoHeal"] = [1, 2, 3, 4, 5].slice(-2)`]
  const literalBaseline = autoHealWriteSites(targetText, probes).length
  const literalHits = literalProbes.map((line) => {
    const injected = `${targetText}\nconst legacy: any = {}\n${line}\n`
    const found = autoHealWriteSites(injected, probes)
    return { sites: found.length - literalBaseline, trimmed: found.filter((s) => TAIL_SLICE.test(s.expr)).length }
  })
  check(literalBaseline > 0 && literalHits.every((h) => h.sites === 1 && h.trimmed === 1), `负例：字面量键写法的落点与自带裁剪同样被点名（单/双引号注入后各新增落点 ${literalHits.map((h) => h.sites).join('/')} 处、点名自带裁剪 ${literalHits.map((h) => h.trimmed).join('/')} 处）`)
  // 留痕文本体积预算只许真源一处数字：两处各写一份，钳制档位就会随改版分叉。
  const limitDefs = walk(SERVER_SRC)
    .filter((file) => file !== REGISTRY)
    .filter((file) => new RegExp(String.raw`\b(?:DETAIL_LIMIT|AUTO_HEAL_TEXT_LIMIT)\s*=\s*\d`).test(readFileSync(file, 'utf8')))
  check(limitDefs.length === 0, `留痕文本体积预算只在键真源取数字（另写数字处：${limitDefs.map(rel).join('、') || '无'}）`)

  // ---- 判定谓词本身也只许真源一处 ----
  // 额度侧（读全量历史）与尾部侧（读最后一条）长得一样、语义不同。消费方内联复刻一份比较，
  // 就会在两种读取范围之间抄错：漏计回滚停止痕等于把付费再入闸门重新打开，
  // 把停止痕算进尾部则会让回滚后的运行转完成时被标成重投成功。故按行钉住形状。
  const comboSites: { file: string; line: number; snippet: string }[] = []
  for (const file of walk(SERVER_SRC)) {
    if (file === REGISTRY) continue
    for (const hit of inlineReentryCombos(readFileSync(file, 'utf8'))) comboSites.push({ file, ...hit })
  }
  check(comboSites.length === 0, `派发/重投同计的内联组合判定只在键真源出现（真源之外：${comboSites.map((s) => `${rel(s.file)}:${s.line} ${s.snippet.slice(0, 56)}`).join('、') || '无'}）`)
  // 有牙自证（内存注入、不落盘）：每族形状各插一行，重扫必须恰好点名一处。
  // 下面这些内联字面量是**量具的注入载荷**，不是本仓的记账判定：它们必须保持复刻形状，
  // 换成调用真源谓词就等于把负例撤掉，扫描式坏掉时再没有东西会判红。
  const consumerText = readFileSync(AUTO_HEAL_SERVICE, 'utf8')
  const injectedShapes = [
    ['同行 || 组合、点号访问', String.raw`if (entry.decision === 'retry' || entry?.decision === 'dispatch') return null`],
    ['同行 || 组合、反序加下标与双引号', String.raw`const used = rows.filter((row) => row['decision'] === "dispatch" || row.decision === "retry").length`],
    ['集合字面量 includes', String.raw`if (['retry', 'dispatch'].includes(entry.decision)) return null`],
    ['集合字面量 includes、反序加双引号', String.raw`const used = rows.filter((row) => ["dispatch", 'retry'].includes(row['decision'])).length`],
    ['Set.has 集合字面量', String.raw`const blocked = new Set(['dispatch', 'retry']).has(entry?.decision)`],
  ] as const
  const injectedCounts = injectedShapes.map(([, shape]) => inlineReentryCombos(`${consumerText}\n${shape}\n`).length)
  check(
    injectedCounts.every((n) => n === 1),
    `负例：组合判定的每族写法（换顺序／换引号／换下标／集合字面量）都逐条点名（注入后命中 ${injectedCounts.join('/')} 处）`,
  )
  // 注入载荷的负例也要负例：只列一枚决策值的集合写法问的不是「派发与重投同计」，不得被当成违规形状。
  const singleMember = inlineReentryCombos(`${consumerText}\n${String.raw`const pending = ['retry'].includes(entry.decision)`}\n`).length
  check(singleMember === 0, `负例的负例：单元素集合写法不误伤（命中 ${singleMember} 处）`)
  const truthSourceHits = inlineReentryCombos(registryText).length
  check(truthSourceHits > 0, `扫描式确实咬得住该形状（键真源自身命中 ${truthSourceHits} 处，仅作量具自证）`)

  // ---- 消费方必须真的**用上**真源谓词，而不是在注释里提一句 ----
  // 判据走注释抹平的代码视图，并把导入语句本身剔掉后再数引用：只数原文出现次数的写法会被
  // 「导入行 1 次 + 一行提及该名的注释 1 次」撑满——把实际使用换回内联判定、留一行注释，计数式判据仍读成绿。
  // 引用形态两种都算：直接调用 `NAME(...)` 与按引用传参 `.filter(NAME)`（自愈环就是后者）。
  // 绑定形态也认两种：`import { … } from '…/internal-run-keys'` 与 `const { … } = await import('…/internal-run-keys')`，
  // 只认静态那一种会把合法的动态装载重构判红。
  const consumerCode = lexSource(consumerText).code
  const consumerCodeNoImport = consumerCode.replace(/import\s*\{[\s\S]*?\}\s*from\s*['"`][^'"`]*internal-run-keys['"`]/g, '')
  const consumerNames = ['usesAutoHealReentryQuota', 'isAutoHealReentryPending'] as const
  const consumerCalls = consumerNames.map((name) => ({
    name,
    uses: (consumerCodeNoImport.match(new RegExp(String.raw`\b${name}\b`, 'g')) ?? []).length,
    mentions: (consumerText.match(new RegExp(String.raw`\b${name}\b`, 'g')) ?? []).length,
    bound: new RegExp(String.raw`import\s*\{[^}]*\b${name}\b[^}]*\}\s*from\s*${quotedSource('[^\'"`]*internal-run-keys')}`).test(consumerText) || new RegExp(String.raw`\{\s*[^}]*\b${name}\b[^}]*\}\s*=\s*await\s+import\s*\(\s*${quotedSource('[^\'"`]*internal-run-keys')}`).test(consumerText),
  }))
  check(
    consumerCalls.every((c) => c.uses >= 1 && c.bound),
    `自愈环消费方从键真源绑定并在代码视图里用上两侧谓词（${consumerCalls.map((c) => `${c.name} 使用 ${c.uses} 处／绑定 ${c.bound ? '认得' : '认不出'}`).join('／')}）`,
  )
  // 变异对照：把额度侧谓词的实际使用换回内联判定、保留导入行、再补一行提到谓词名的注释——
  // 代码视图引用数必须归零（判红），而旧的原文计数式在这种情况下仍被撑满（证明旧判据确实假绿）。
  const swappedBack = consumerText.replace('entries.filter(usesAutoHealReentryQuota)', "/* 语义见 usesAutoHealReentryQuota */ entries.filter((entry) => entry.decision === 'retry' || entry.decision === 'dispatch')")
  const swappedNoImport = lexSource(swappedBack).code.replace(/import\s*\{[\s\S]*?\}\s*from\s*['"`][^'"`]*internal-run-keys['"`]/g, '')
  const swappedUses = (swappedNoImport.match(/\busesAutoHealReentryQuota\b/g) ?? []).length
  const swappedMentions = (swappedBack.match(/\busesAutoHealReentryQuota\b/g) ?? []).length
  check(swappedBack !== consumerText && swappedUses === 0 && swappedMentions >= 2, `负例：换回内联判定后代码视图引用归零、原文计数式仍被撑满（代码视图 ${swappedUses} 处／原文提及 ${swappedMentions} 次，锚点替换生效＝${String(swappedBack !== consumerText)}）`)
  // 动态装载形态自证：把静态导入换成 await import 解构，绑定判据必须仍认得（否则误伤合法重构）。
  const dynamicBound = consumerText.replace(new RegExp(String.raw`import\s*\{([^}]*)\}\s*from\s*${quotedSource('./internal-run-keys')}`), "const { $1 } = await import('./internal-run-keys')")
  const dynamicCalls = consumerNames.filter((name) => new RegExp(String.raw`\{\s*[^}]*\b${name}\b[^}]*\}\s*=\s*await\s+import\s*\(\s*${quotedSource('[^\'"`]*internal-run-keys')}`).test(dynamicBound))
  check(dynamicBound !== consumerText && dynamicCalls.length === consumerNames.length, `负例的负例：绑定判据同时认静态导入与 await import（改写后仍认得 ${dynamicCalls.length}/${consumerNames.length} 枚）`)

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  console.log(`排除清单：${listed.join('、')}；执行参数白名单：${[...EXECUTION_INPUT_KEYS.keys()].join('、')}；步骤输入键：${[...STEP_INPUT_ONLY_KEYS.keys()].join('、')}`)
  process.exit(failed ? 1 : 0)
}

main()
