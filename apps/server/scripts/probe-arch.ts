/**
 * 架构结构闸——手动执行：
 *   cd apps/server && npx tsx scripts/probe-arch.ts
 *
 * 钉住下列结构规则（不是代码卫生，是依赖方向与职责归属），每条对应一个同名 runner：
 *   规则一 dependency-direction 通用基座不得反向依赖画布产品链：src/pipeline/** 不得 import services/creation/。
 *          基座是被全部产品链复用的执行substrate，一旦它 import 某个产品的目录，
 *          「模板 + 可插拔 action」的扩展点就名存实亡——新增体裁必须改核心文件。
 *          扫描覆盖全部 import 形态：静态 import/export…from（单引号、双引号、跨行）、
 *          副作用 import '…'、动态 import('…')（含模板字符串）、裸 services/creation 目录。
 *          匹配前先做词法扫描剔除注释与正则字面量，注释/数据字符串里的路径文本不构成违规。
 *          注意：services/creation-chat/ 不在本规则扫描范围内，基座对它的反向依赖是已知未解决项。
 *   规则二 product-action-ownership 只服务单一产品链的 action 不得住在基座里：若某 action 的全部消费者模板
 *          都是 conversationOnly（产品专属可见性），它的实现必须归产品所有，
 *          由组合根注册进基座注册表，而不是被基座直接 import。
 *          共享 key 按链槽判归属：default 可留基座，但由轻松创作模板消费的 easy 槽必须归产品。
 *          判定以注册点为准：词法扫描 pipeline/** 的 registerAction('key', …) 与
 *          registerChainAction('key', chain, …) 调用，产品专属 key 或共享 key 的 easy 槽出现在基座即 FAIL——
 *          改名、藏进子目录都绕不过；文件名映射仅作补充。
 *          带三道非空转哨兵：templates 桥接必须生效、action 消费者映射必须非空、注册点扫描必须非空，
 *          任一失效都显式 FAIL，不允许「空集合恒绿」。
 *   规则三 utility-ownership 通用指纹 hashJson 的定义点必须中立（src/hash.ts），不得住在产品契约模块里；
 *          并以黄金向量钉死 sha256(JSON.stringify 原文) 的序列化方式，防止改写悄悄作废存量冻结指纹。
 *   规则四 provider-error-ownership 供应商错误格式化（mediaFailure，含凭证脱敏与余额分支路由）与端点钉（pinOf）
 *          必须住在中立模块 services/provider-error.ts、services/endpoint-pin.ts，不得住在产品 recipe 里。
 *   规则五 srt-ownership SRT 工具族（段级/双语生成、轻量解析、按段重钉）必须住在中立模块
 *          services/subtitle/srt.ts，不得住在画布产品目录 services/creation/gen/。
 *   规则六 frame-ownership ffmpeg 抽帧原语簇必须住在中立模块 services/video-frame.ts，不得住在画布产品目录；
 *          本机有 ffmpeg 时实跑钉住「请求时刻无帧可取 → 寻址降级取最近可用帧」而非抛错。
 *   规则七 registry-inversion 基座只持有注册机制（pipeline/action-registry.ts）与通用实现，
 *          产品专属实现由组合根 bootstrapActions 注册；bootstrap 后注册实现与静态声明清单
 *          loader.KNOWN_ACTIONS 必须集合相等（一侧声明、一侧实现，防漂移闸不得退化为自证），
 *          重复 bootstrap 不得替换已注册实现。
 *
 *   规则八 canvas-chain-boundary 画布节点执行不创建 pipelineRun，不得静默接入 run 链的续跑/门禁/阶段 QC 能力；
 *          合成参数入口按链分开命名，画布侧不得再导出同名 buildComposeArgs。
 *
 *   规则九 gate-derivation-single-source 阶段门禁状态只允许一处推导（services/gate-eval.ts 的 reevaluateGate），
 *          阶段重跑收尾必须调它，不得另算一份「有阻断即失败」；重跑清理必须按主键集合圈定本轮被替换的
 *          测量行，不得按阶段裸删——同阶段里别的检查器（含跨阶段产出）的既有发现必须保留。
 *
 *   规则十 gate-assembly 门禁的装配面必须自洽：推送前钩子实际执行的五环命令、统一 runner 的探针发现面
 *          不含夹具模块、注释门禁的扫描面非空哨兵、文档里写给读者的命令清单，四者必须互相一致——
 *          文档与钩子说的是两套命令时，读者照文档执行会以为已经跑过门禁；夹具混进发现面时，
 *          它占着「全绿」名额却什么都没验证。
 *          判定类规则（绿态谓词、扫描面下限、退码噪声复跑的顶层与嵌套两层）喂合成输入做行为断言，
 *          并对已删除的旧判定形态做负向钉：文本存在性只证明代码在，证明不了判定成立。
 *
 * 全部规则都不维护手工豁免清单：违规集合由扫描/实跑断言算出，期望值是空集。
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { REPO_ROOT, classifyProbe, formatSummary, isExitNoise, isolatedEnv, makeChecker, parseProbeOutput, probeFailReasons, probeIsGreen, runSections, runSubProbeWithRerun, type Checker, type SubProbeRun } from './probe-lib'
import { scanFloorViolations } from './scan-floor'

// 桥接真实 templates（只读）：templateFlags 经 env 的 WORKSPACE_DIR 解析模板路径，
// 隔离环境若不桥接，出厂 YAML 全部「不存在」→ conversationOnly 恒 false，归属规则会 vacuously 绿。
const { cleanup } = isolatedEnv('arch', { bridge: ['templates'] })

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const SERVER_SCRIPTS = join(REPO_ROOT, 'apps', 'server', 'scripts')
const PIPELINE_DIR = join(SERVER_SRC, 'pipeline')
const TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')

export interface Violation { file: string; line: number; specifier: string }
export interface RegistrationSite {
  key: string
  slot: 'default' | 'easy' | 'pro' | 'unknown'
  file: string
  line: number
}

export function collectRegistrationSites(src: string, file = 'fixture.ts'): RegistrationSite[] {
  const { code, strings } = lexSource(src)
  const sites: RegistrationSite[] = []
  for (let i = 0; i < strings.length; i++) {
    const token = strings[i]!
    const before = code.slice(0, token.start).replace(/\s+$/, '')
    const call = /\b(registerAction|registerChainAction)\s*\($/.exec(before)
    if (!call) continue
    let slot: RegistrationSite['slot'] = 'default'
    if (call[1] === 'registerChainAction') {
      const keyEnd = token.start + token.content.length + 2
      const chainToken = strings[i + 1]
      const between = code.slice(keyEnd, chainToken?.start ?? code.length)
      slot = chainToken && /^\s*,\s*$/.test(between)
        ? chainToken.content === 'easy' || chainToken.content === 'pro' ? chainToken.content : 'unknown'
        : 'unknown'
    }
    sites.push({ key: token.content, slot, file, line: code.slice(0, token.start).split('\n').length })
  }
  return sites
}

export function collectSubstrateRegistrations(serverSrcDir: string): RegistrationSite[] {
  const out: RegistrationSite[] = []
  for (const abs of walkTs(join(serverSrcDir, 'pipeline'))) {
    const rel = relative(serverSrcDir, abs).replace(/\\/g, '/')
    out.push(...collectRegistrationSites(readFileSync(abs, 'utf8'), rel))
  }
  return out
}

function walkTs(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walkTs(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/**
 * 取出源码里每一处 `delete(qualityIssues).where(…)` 语句（含括号配平的完整条件），
 * 供门禁清理范围的结构性断言使用——按行匹配会被换行的条件绕过，括号配平才钉得住语义。
 */
function qualityIssueClearScopes(code: string): string[] {
  const scopes: string[] = []
  const opener = /delete\(\s*qualityIssues\s*\)\s*\.\s*where\s*\(/g
  let match: RegExpExecArray | null
  while ((match = opener.exec(code)) !== null) {
    let depth = 0
    let end = code.length - 1
    for (let i = match.index + match[0].length - 1; i < code.length; i++) {
      if (code[i] === '(') depth += 1
      else if (code[i] === ')') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    scopes.push(code.slice(match.index, end + 1))
  }
  return scopes
}

/** 字符串字面量 token：start = 开引号在源文件中的偏移（用于换算真实行号），content = 引号内原文 */
interface StringToken { start: number; content: string }

/** 出现在这些关键字之后的 `/` 是正则字面量开头，而不是除号 */
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'case', 'do', 'else', 'yield', 'await', 'void', 'delete', 'throw', 'new'])

/**
 * 轻量词法扫描（非完整 parser，只区分代码 / 注释 / 字符串 / 模板字符串 / 正则字面量）：
 * - 注释在返回的 code 视图里原位替换为空格（保留换行），注释文本不参与匹配、行号不漂移；
 * - 字符串与模板字符串整体提取为 token，字符串内部嵌套的引号不会被误当作新的字符串边界；
 * - 正则字面量整体跳过（按前一显著字符区分正则与除号），正则里的引号不会破坏字符串边界；
 * - 模板字符串的 ${} 插值按花括号深度回到代码态处理，支持嵌套模板。
 * code 视图与源文件等长、换行位置一致，token.start 可直接换算源文件行号。
 */
function lexSource(src: string): { code: string; strings: StringToken[] } {
  const out = src.split('')
  const strings: StringToken[] = []
  type Mode = 'code' | 'line-comment' | 'block-comment' | 'sq' | 'dq' | 'tpl' | 'regex'
  let mode: Mode = 'code'
  let tokenStart = 0
  let prev = '' // 代码态最后一个显著字符；'x' 代表「刚结束一个字面量」（其后只能是除号）
  const tplBraces: number[] = [] // 模板字符串 ${} 插值的花括号深度栈
  let inClass = false // 正则 [...] 字符类内部（类内的 / 不结束正则）
  const blank = (i: number): void => {
    if (src[i] !== '\n' && src[i] !== '\r') out[i] = ' '
  }
  // 前一显著字符是表达式前缀（或行首/关键字）时，`/` 开启正则；否则视为除号
  const regexAllowed = (i: number): boolean => {
    if (prev === '') return true
    if (/[=(,:[!&|?{};+\-*%<>~^]/.test(prev)) return true
    let j = i - 1
    while (j >= 0 && /\s/.test(out[j]!)) j--
    const end = j + 1
    while (j >= 0 && /[A-Za-z0-9_$]/.test(out[j]!)) j--
    return REGEX_PREFIX_KEYWORDS.has(out.slice(j + 1, end).join(''))
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const next = src[i + 1]
    switch (mode) {
      case 'line-comment':
        blank(i)
        if (c === '\n') mode = 'code'
        break
      case 'block-comment':
        blank(i)
        if (c === '*' && next === '/') { blank(i + 1); i++; mode = 'code' }
        break
      case 'sq':
      case 'dq': {
        const q = mode === 'sq' ? "'" : '"'
        if (c === '\\') { i++; break } // 转义：下一字符原样保留
        if (c === q || c === '\n') {
          // 闭引号正常结束；遇换行视为未终结字符串，就地结算（换行保留在代码视图）
          strings.push({ start: tokenStart, content: src.slice(tokenStart + 1, i) })
          mode = 'code'
          prev = 'x'
        }
        break
      }
      case 'tpl':
        if (c === '\\') { i++; break }
        if (c === '`') {
          strings.push({ start: tokenStart, content: src.slice(tokenStart + 1, i) })
          mode = 'code'
          prev = 'x'
        } else if (c === '$' && next === '{') {
          tplBraces.push(0)
          i++
          mode = 'code'
          prev = '{'
        }
        break
      case 'regex':
        if (c === '\\') { i++; break }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          while (i + 1 < src.length && /[a-z]/.test(src[i + 1]!)) i++ // 跳过 g/i/m 等标志位
          mode = 'code'
          prev = 'x'
        } else if (c === '\n') mode = 'code' // 未终结正则（合法代码不会出现）：按除号退场
        break
      case 'code':
        if (c === '/' && next === '/') { blank(i); blank(i + 1); i++; mode = 'line-comment'; break }
        if (c === '/' && next === '*') { blank(i); blank(i + 1); i++; mode = 'block-comment'; break }
        if (c === '/' && regexAllowed(i)) { mode = 'regex'; inClass = false; break }
        if (c === "'" || c === '"') { tokenStart = i; mode = c === "'" ? 'sq' : 'dq'; break }
        if (c === '`') { tokenStart = i; mode = 'tpl'; break }
        if (tplBraces.length > 0) {
          const top = tplBraces.length - 1
          if (c === '{') tplBraces[top] = tplBraces[top]! + 1
          else if (c === '}') {
            if (tplBraces[top] === 0) { tplBraces.pop(); mode = 'tpl'; break } // 插值结束，回到模板态
            tplBraces[top] = tplBraces[top]! - 1
          }
        }
        if (!/\s/.test(c)) prev = c
        break
    }
  }
  return { code: out.join(''), strings }
}

/** 命中产品链目录的 specifier：services/creation 本身或其子路径；services/creation-chat 不命中 */
const CREATION_SPEC = /(^|\/)services\/creation(\/|$)/
/** specifier 之前的代码必须以 from / import / import( 收尾，才认定这是一条 import 依赖 */
const IMPORT_CONTEXT = /(?:\bfrom|\bimport\s*\(|\bimport)$/

/** 规则一：基座 → 画布产品链的 import（含 type-only import，类型依赖同样是方向依赖） */
export function collectSubstrateViolations(serverSrcDir: string): Violation[] {
  const out: Violation[] = []
  const dir = join(serverSrcDir, 'pipeline')
  for (const abs of walkTs(dir)) {
    const rel = relative(serverSrcDir, abs).replace(/\\/g, '/')
    const { code, strings } = lexSource(readFileSync(abs, 'utf8'))
    for (const t of strings) {
      if (!CREATION_SPEC.test(t.content)) continue
      const before = code.slice(0, t.start).replace(/\s+$/, '')
      if (!IMPORT_CONTEXT.test(before)) continue
      // 行号 = specifier 开引号所在行（跨行 import 报 specifier 行，仍是真实源码行）
      const line = code.slice(0, t.start).split('\n').length
      out.push({ file: rel, line, specifier: t.content })
    }
  }
  return out
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-arch')
  const checker: Checker = makeChecker(log)
  const { check } = checker

  const runners: Record<string, () => Promise<void>> = {
    'dependency-direction': async () => {
      const v = collectSubstrateViolations(SERVER_SRC)
      for (const x of v) log.error(`基座反向依赖画布产品链：${x.file}:${x.line} → ${x.specifier}`)
      check(v.length === 0, `src/pipeline 不得 import services/creation/（当前 ${v.length} 处）`)
    },

    'product-action-ownership': async () => {
      const { templateFlags } = await import('../src/pipeline/loader')
      const yamlFiles = readdirSync(TEMPLATES_DIR).filter((x) => /\.ya?ml$/.test(x))
      // 非空转哨兵一：桥接必须实际生效——隔离 workspace 的 templates 可读且覆盖全部出厂 YAML。
      // probe-lib 在真实目录缺失时会静默跳过桥接；没有这条断言，templateFlags 恒 false、规则永久绿。
      const isolatedTemplates = join(process.env.CSTUDIO_WORKSPACE ?? '', 'templates')
      let bridgedYamls: string[] = []
      try {
        bridgedYamls = readdirSync(isolatedTemplates).filter((x) => /\.ya?ml$/.test(x))
      } catch { /* 目录不可读 → bridgedYamls 保持空，下面的断言显式 FAIL */ }
      check(
        yamlFiles.length > 0 && yamlFiles.every((f) => bridgedYamls.includes(f)),
        `templates 桥接生效：隔离 workspace 可读且含全部出厂 YAML（出厂 ${yamlFiles.length} / 桥接 ${bridgedYamls.length}）`,
      )
      // action → 各链消费者模板集合（从出厂 YAML 的 action 与 visibility 字段算出，不维护第二份清单）
      const consumers = new Map<string, string[]>()
      const easyConsumers = new Set<string>()
      const proConsumers = new Set<string>()
      for (const f of yamlFiles) {
        const key = f.replace(/\.ya?ml$/, '')
        const chain = templateFlags(key).conversationOnly ? 'easy' : 'pro'
        const text = readFileSync(join(TEMPLATES_DIR, f), 'utf8')
        for (const m of text.matchAll(/^\s*-?\s*action:\s*([a-z_]+)\s*$/gm)) {
          const list = consumers.get(m[1]!) ?? []
          list.push(key)
          consumers.set(m[1]!, list)
          const chainConsumers = chain === 'easy' ? easyConsumers : proConsumers
          chainConsumers.add(m[1]!)
        }
      }
      // 非空转哨兵二：消费者映射必须非空——action: 语法变化导致正则拒收全部取值时在此 FAIL，而非空集恒绿。
      check(consumers.size > 0, `action 消费者映射非空转：出厂 YAML 的 action: 字段可解析（当前 ${consumers.size} 个 action）`)
      const scanFixture = collectRegistrationSites(`
        registerAction('tts', tts)
        registerChainAction('tts', 'easy', easyTts)
        registerChainAction("tts", "pro", proTts)
        registerChainAction('tts', 'other', otherTts)
        registerChainAction('tts', chain, dynamicTts)
        // registerAction('commented', tts)
        const text = "registerAction('nested', tts)"
      `)
      check(
        JSON.stringify(scanFixture.map(({ key, slot }) => [key, slot])) === JSON.stringify([
          ['tts', 'default'], ['tts', 'easy'], ['tts', 'pro'], ['tts', 'unknown'], ['tts', 'unknown'],
        ]),
        '注册点扫描器识别 default/easy/pro/unknown 槽，并剔除注释与字符串中的伪调用',
      )
      // 产品专属 key：全部消费者都在轻松创作链；无出厂消费者的 key 无法从模板侧判定归属。
      const productOnly = new Set<string>()
      for (const [action, keys] of consumers) {
        if (keys.every((k) => templateFlags(k).conversationOnly)) productOnly.add(action)
      }
      // 主判据：产品专属 key 的任何槽、共享 key 的 easy/unknown 槽都不得注册在基座。
      const regSites = collectSubstrateRegistrations(SERVER_SRC)
      // 非空转哨兵三：注册点扫描必须非空——registerAction 改名或调用形态变化导致扫描拒收全部调用时在此 FAIL，而非空集恒绿。
      check(regSites.length > 0, `基座注册点扫描非空转：pipeline/** 可解析出 registerAction / registerChainAction 调用（当前 ${regSites.length} 处）`)
      const misplaced: string[] = []
      for (const s of regSites) {
        const productScoped = productOnly.has(s.key)
        const easyScoped = easyConsumers.has(s.key) && (s.slot === 'easy' || s.slot === 'unknown')
        if (productScoped || easyScoped) {
          misplaced.push(`${s.key}/${s.slot} 注册点在基座：${s.file}:${s.line}（消费者：${consumers.get(s.key)!.join('/')}）`)
        }
      }
      // 补充判据：文件名精确映射（basename 去 .ts、连字符转下划线后等于 action key），
      // 钉住「产品专属实现文件本体住在基座 actions/ 目录」的形态；不做全文 includes（注释/字符串会误报）。
      const substrateKeys = new Set(
        walkTs(join(PIPELINE_DIR, 'actions')).map((abs) => basename(abs).replace(/\.ts$/, '').replace(/-/g, '_')),
      )
      for (const action of productOnly) {
        if (substrateKeys.has(action)) misplaced.push(`${action}（消费者：${consumers.get(action)!.join('/')}）`)
      }
      for (const x of misplaced) log.error(`产品专属 action 住在基座里：${x}`)
      check(misplaced.length === 0, `产品专属 action 必须归产品所有（当前 ${misplaced.length} 个）`)
    },

    // 规则三 通用工具的定义点必须中立：hashJson 是 sha256(JSON.stringify) 的通用指纹，
    // 与任何产品领域无关，必须住在 src/hash.ts，而不是产品契约模块里（否则基座为哈希而 import 产品目录）。
    'utility-ownership': async () => {
      const { hashJson } = await import('../src/hash')
      check(hashJson({ a: 1 }) === hashJson({ a: 1 }), 'hashJson 同值同哈希')
      check(hashJson({ a: 1 }) !== hashJson({ a: 2 }), 'hashJson 异值异哈希')
      check(/^[0-9a-f]{64}$/.test(hashJson(null)), 'hashJson 输出 64 位十六进制')
      // 黄金向量：sha256('{"a":1}')。planHash 随批准冻结落库，若改用稳定排序序列化，
      // 键序不同的对象会算出新指纹、存量冻结全部失效——同值同哈希断言测不出这种改写，必须钉死字节级输入。
      check(hashJson({ a: 1 }) === '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862', 'hashJson 黄金向量：sha256(JSON.stringify 原文)，序列化方式不得改写')
      const contract = readFileSync(join(SERVER_SRC, 'services/creation-chat/contract.ts'), 'utf8')
      check(!/export function hashJson/.test(contract), 'hashJson 定义点已迁出产品契约模块')
    },

    // 规则四 供应商错误格式化与端点钉是通用能力：mediaFailure（含凭证脱敏）与 pinOf
    // 必须住在中立模块 services/provider-error.ts、services/endpoint-pin.ts，
    // 而不是轻松创作产品的 recipe.ts（否则基座 action 为格式化错误而 import 产品目录）。
    'provider-error-ownership': async () => {
      const { mediaFailure } = await import('../src/services/provider-error')
      const { pinOf } = await import('../src/services/endpoint-pin')
      check(mediaFailure(new Error('boom'), false) === 'boom', '未钉配置时原样返回错误文本')
      // 「402」在余额分支与通用分支都会出现，单断状态码钉不住路由；「请充值」只在余额分支文案里。
      const billing = mediaFailure(new Error('HTTP 402: insufficient balance'), true)
      check(billing.includes('402') && billing.includes('请充值'), '钉配置时余额类失败保留状态码且路由到充值文案')
      check(!mediaFailure(new Error('HTTP 401: Authorization: Bearer sk-secret123456'), true).includes('sk-secret123456'), '钉配置失败文案不回显 Bearer 凭证')
      check(pinOf(undefined) === undefined, '无 settings → 无端点钉')
      check(pinOf({ configId: 7, configHash: 'abc' })?.configId === 7, '端点钉取 configId')
      check(pinOf({ configId: 7 })?.configHash === '', '缺 configHash 回落空串')
      check(pinOf({ configId: 'x' }) === undefined, 'configId 非 number → 无端点钉')
      const recipe = readFileSync(join(SERVER_SRC, 'services/creation-chat/recipe.ts'), 'utf8')
      check(!/export function mediaFailure/.test(recipe), 'mediaFailure 定义点已迁出产品 recipe')
      check(!/export function pinOf/.test(recipe), 'pinOf 定义点已迁出产品 recipe')
    },

    // 规则五 SRT 工具族（段级/双语生成、轻量解析、按段重钉）是通用字幕能力，
    // 必须住在中立模块 services/subtitle/srt.ts，而不是画布产品目录 services/creation/gen/
    // （否则基座 action 为构造字幕而 import 产品目录）。
    'srt-ownership': async () => {
      const { buildBilingualSrt, parseSrtCues, buildSegmentSrt } = await import('../src/services/subtitle/srt')
      const segs = [{ id: 'a', text: '你好', startMs: 0, endMs: 1000 }]
      const both = buildBilingualSrt(segs, new Map([['a', 'Hello']]), 'both')
      check(both.bilingual?.includes('你好') === true && both.bilingual?.includes('Hello') === true, '双语 cue 含原文与译文')
      check(both.target?.includes('Hello') === true && both.target?.includes('你好') === false, '纯目标语轨不含原文')
      check(buildBilingualSrt(segs, new Map(), 'merged').target === null, 'merged 档不产出纯目标语轨')
      const empty = buildBilingualSrt([], new Map(), 'both')
      check(empty.bilingual === null && empty.target === null, '空段列表 → 双 null')
      check(buildBilingualSrt(segs, new Map(), 'both').bilingual === buildSegmentSrt([{ startSec: 0, voiceDur: 1, segDur: 1, text: '你好' }]), '无译文时双语轨回落原文')
      const cues = parseSrtCues('1\n00:00:00,000 --> 00:00:01,000\n你好\n')
      check(cues.length === 1 && cues[0]!.text === '你好', 'SRT 解析出单 cue')
      // 旧定义点允许两种收口：整文件随迁移删除（目录清单中不存在按空文本处理），或保留画布专属部分但不再定义工具族
      const oldGenDir = join(SERVER_SRC, 'services/creation/gen')
      const old = readdirSync(oldGenDir).includes('subtitle.ts') ? readFileSync(join(oldGenDir, 'subtitle.ts'), 'utf8') : ''
      check(!/export function buildBilingualSrt/.test(old), 'buildBilingualSrt 定义点已迁出画布目录')
    },

    // 规则六 ffmpeg 抽帧原语簇（argv 构造、寻址降级梯度、可重试错误、单次执行、降级重试入口）
    // 是通用视频能力，必须住在中立模块 services/video-frame.ts，而不是画布产品目录
    // services/creation/gen/（否则基座 action 为抽帧而 import 产品目录）。
    // 降级语义由 FRAME_SEEK_BACKOFFS + FrameExtractError.retryable + runFrameExtractOnce 共同构成，
    // 实跑断言钉住「请求时刻无帧可取 → 回退取最近可用帧」而不是抛错。
    'frame-ownership': async () => {
      const mod = await import('../src/services/video-frame')
      check(JSON.stringify(mod.FRAME_SEEK_BACKOFFS) === JSON.stringify([0, 0.1, 0.3, 0.7, 1.5]), '寻址降级档位逐字不变')
      check(typeof mod.extractVideoFrame === 'function', '抽帧原语可从中立模块取得')
      check(typeof mod.buildFrameExtractArgs === 'function', '抽帧 argv 构造可从中立模块取得')
      const { resolveFfmpeg } = await import('../src/services/ffmpeg')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        log.warn('本机无可用 ffmpeg：抽帧实跑断言跳过（不计入通过）')
      } else {
        const { mkdirSync, existsSync, rmSync } = await import('node:fs')
        const dir = join(REPO_ROOT, '.superpowers', 'tmp-audit', 'frame-probe')
        mkdirSync(dir, { recursive: true })
        const src = join(dir, 'src.mp4')
        const out = join(dir, 'out.jpg')
        try {
          const { spawnSync } = await import('node:child_process')
          // 2s / 10fps 测试视频：末帧 PTS≈1.9。请求 1.95s 无帧可取，回退 0.1s → 1.85s 命中末帧，
          // 必然触发寻址降级（请求 99s 则全部回退档仍越界，只会抛错，测不到降级）。
          const gen = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=64x64:rate=10', '-y', src], { encoding: 'utf8' })
          check(gen.status === 0 && existsSync(src), `测试视频生成成功（exit=${gen.status}）`)
          await mod.extractVideoFrame(src, out, 1.0)
          check(existsSync(out), '抽帧产出目标文件')
          rmSync(out, { force: true })
          // 超出末帧 PTS → 必须走寻址降级而不是抛错（抛错会终止 runner 计 FAIL）
          await mod.extractVideoFrame(src, out, 1.95)
          check(existsSync(out), '请求时刻无帧可取时降级成功而非抛错')
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      const old = readFileSync(join(SERVER_SRC, 'services/creation/gen/frame.ts'), 'utf8')
      check(!/export async function extractVideoFrame/.test(old), '抽帧原语定义点已迁出画布目录')
      check(!/export function buildFrameExtractArgs/.test(old), '抽帧 argv 构造定义点已迁出画布目录')
      check(!/export const FRAME_SEEK_BACKOFFS/.test(old), '寻址降级梯度定义点已迁出画布目录')
    },

    // 规则七 注册表反转：基座只持有注册机制（pipeline/action-registry.ts）与通用实现，
    // 产品专属实现由组合根 bootstrap-actions 注册，基座注册表不得 import 任何产品目录。
    // bootstrap 后「已注册实现」与「静态声明清单 loader.KNOWN_ACTIONS」必须集合相等——
    // 一侧是声明、一侧是实现，防漂移闸不得退化为自证；重复 bootstrap 不得重复注册。
    'registry-inversion': async () => {
      const { bootstrapActions } = await import('../src/bootstrap-actions')
      bootstrapActions()
      const { listActionKeys, getAction } = await import('../src/pipeline/action-registry')
      const { KNOWN_ACTIONS } = await import('../src/pipeline/loader')
      const reg = new Set(listActionKeys())
      const known = new Set<string>(KNOWN_ACTIONS)
      check([...reg].every((k) => known.has(k)) && [...known].every((k) => reg.has(k)),
        `bootstrap 后注册实现与声明清单集合相等（registry ${reg.size} / KNOWN ${known.size}）`)
      check(typeof getAction('dialogue_subtitle') === 'function', '产品专属 action 经组合根注册后可取得')
      check(typeof getAction('ai_video') === 'function', '基座通用 action 仍可取得')
      let threw = false
      try { getAction('definitely_not_an_action') } catch { threw = true }
      check(threw, '未注册 key 仍抛错')
      const before = listActionKeys().length
      // Map.set 语义下 key 数恒不膨胀，单比数量是同义反复；抽样比函数身份才能钉住「实现未被替换」。
      const sampled = getAction('dialogue_subtitle')
      bootstrapActions()
      check(listActionKeys().length === before && getAction('dialogue_subtitle') === sampled, 'bootstrap 幂等：key 数不膨胀且已注册实现不被替换')
      const registrySrc = readFileSync(join(SERVER_SRC, 'pipeline/actions/index.ts'), 'utf8')
      check(!/services\/creation/.test(registrySrc), '基座注册表不再 import 任何产品目录')
      const invertedFiles = [
        'pipeline/context.ts',
        'pipeline/actions/tts.ts',
        'pipeline/actions/subtitle.ts',
        'pipeline/actions/ai-image.ts',
        'pipeline/actions/ai-video.ts',
        'pipeline/actions/ffmpeg-merge/align.ts',
        'pipeline/actions/ffmpeg-merge/segments.ts',
        'pipeline/actions/ffmpeg-merge/index.ts',
        'pipeline/action-registry.ts',
        'pipeline/chain.ts',
        'pipeline/run-settings.ts',
      ]
      const productImports = invertedFiles.filter((file) =>
        readFileSync(join(SERVER_SRC, file), 'utf8').includes('services/creation-chat'))
      check(productImports.length === 0, `已反转基座文件不得 import 轻松创作产品（当前 ${productImports.join('、') || '无'}）`)
      check(!existsSync(join(SERVER_SRC, 'pipeline/actions/strict-tts.ts')), '严格配音实现已迁出基座 actions 目录')
      check(existsSync(join(SERVER_SRC, 'services/creation-chat/actions/strict-subtitle.ts')), '严格字幕实现已迁到轻松创作产品侧')
      check(
        existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-image.ts')),
        '轻松创作批准图像实现已迁到产品侧',
      )
      check(
        existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-video.ts')),
        '轻松创作批准视频实现已迁到产品侧',
      )
      check(
        existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-merge.ts')),
        '轻松创作批准合成实现已迁到产品侧',
      )
      check(
        !existsSync(join(SERVER_SRC, 'pipeline/actions/ffmpeg-merge/strict.ts')),
        '严格合成校验已迁出基座',
      )
      for (const file of [
        'pipeline/actions/ai-image.ts',
        'pipeline/actions/ai-video.ts',
        'pipeline/actions/ffmpeg-merge/align.ts',
        'pipeline/actions/ffmpeg-merge/segments.ts',
      ]) {
        const lex = lexSource(readFileSync(join(SERVER_SRC, file), 'utf8'))
        const shotBarrelImports = lex.strings.filter((token) =>
          (token.content === '../../services/shot' || token.content === '../../../services/shot')
          && IMPORT_CONTEXT.test(lex.code.slice(0, token.start).replace(/\s+$/, '')),
        )
        check(
          shotBarrelImports.length === 0,
          `${file} 不得经 services/shot barrel 传递依赖创作产品（当前 ${shotBarrelImports.length} 处）`,
        )
      }
    },

    // 规则八 画布链冻结子集：画布节点执行不创建 pipelineRun，不能静默冒充 run 链的续跑/门禁/阶段 QC 能力。
    // 合成参数入口唯一命名：基座 buildComposeArgs 只服务 pipeline，画布只用 buildCanvasComposeArgs。
    'canvas-chain-boundary': async () => {
      const { CANVAS_CHAIN_CAPABILITIES } = await import('../src/services/creation/capabilities')
      check(CANVAS_CHAIN_CAPABILITIES.frozenSubset, '画布链必须显式声明为冻结子集')
      for (const omitted of ['pipeline_run_aggregation', 'run_resume_in_place', 'pipeline_gate', 'quality_gate_stage', 'workflow_chain']) {
        check((CANVAS_CHAIN_CAPABILITIES.omitted as readonly string[]).includes(omitted), `能力矩阵必须登记画布未支持能力：${omitted}`)
      }
      const executeSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/execute.ts'), 'utf8')
      const executeCode = lexSource(executeSrc).code
      const forbidden = ['pipelineRuns', 'run-create', 'run-resume', 'pipeline/engine']
      const hits = forbidden.filter((token) => executeCode.includes(token))
      check(hits.length === 0, `画布执行器不得静默接入 run 基座能力（当前 ${hits.join('、') || '无'}）`)
      const canvasArgsSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/compose-args.ts'), 'utf8')
      check(
        /export function buildCanvasComposeArgs\s*\(/.test(canvasArgsSrc) && !/export function buildComposeArgs\s*\(/.test(canvasArgsSrc),
        '画布合成参数入口必须唯一命名为 buildCanvasComposeArgs',
      )
      const pipelineArgsSrc = readFileSync(join(SERVER_SRC, 'pipeline/actions/ffmpeg-merge/args.ts'), 'utf8')
      check(/export function buildComposeArgs\s*\(/.test(pipelineArgsSrc), '基座合成参数入口 buildComposeArgs 必须保留')
      const genIndexSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/index.ts'), 'utf8')
      check(genIndexSrc.includes('buildCanvasComposeArgs') && !genIndexSrc.includes('export { buildComposeArgs }'), '画布公共面不得再导出同名 buildComposeArgs')
    },

    // 规则九 门禁状态推导只有一处实现，重跑清理只按本轮替换的行圈定：
    // 阶段重跑与豁免/取消豁免端点必须共用 gate-eval 的推导，否则重跑会把已豁免阶段写回失败，
    // 两套口径也会随豁免规则演进漂移；清理若按阶段裸删，同阶段里别的检查器（含按检查键落到别阶段的产出）
    // 的既有发现会被连带清除，界面与门禁同时少掉真实存在的失败项。
    // 行为侧（豁免后重跑仍为已豁免、跨阶段行由其所属阶段门禁计入）由 m74 gate-rerun 节实跑钉住。
    'gate-derivation-single-source': async () => {
      const stageCheck = lexSource(readFileSync(join(SERVER_SRC, 'services/stage-check.ts'), 'utf8')).code
      const gateEval = lexSource(readFileSync(join(SERVER_SRC, 'services/gate-eval.ts'), 'utf8')).code
      check(
        /import\s*\{[^}]*reevaluateGate[^}]*\}\s*from\s*'\.\/gate-eval\.js'/.test(stageCheck),
        '重跑收尾必须调用豁免侧的同一推导，而不是另算一份',
      )
      check(!/const\s+exemptCount\s*=\s*0/.test(stageCheck), '重跑路径不再把豁免计数硬编码为零')
      check(!stageCheck.includes("blockingCount > 0 ? 'fail' : 'pass'"), '重跑路径不再自带「有阻断即失败」的第二套状态判定')
      check(gateEval.includes("status: GateStatus['status']"), '状态推导仍住在豁免侧实现里')
      check(
        /eq\(\s*qualityIssues\.lifecycle\s*,\s*'measurement'\s*\)/.test(stageCheck),
        '重跑只读写本轮测量行——跨重跑的结论行不得进入清理与豁免接回范围',
      )
      const clears = qualityIssueClearScopes(stageCheck)
      check(clears.length > 0, '重跑路径存在清理被替换旧行的语句')
      const keyed = clears.filter((scope) => /inArray\(\s*qualityIssues\.id\s*,/.test(scope))
      check(keyed.length === clears.length, `每处清理都按主键集合圈定本轮替换的行（${keyed.length}/${clears.length}）`)
      const byStage = clears.filter((scope) => /qualityIssues\.stage/.test(scope))
      check(byStage.length === 0, `清理不得按阶段裸删（命中 ${byStage.length} 处：${byStage[0]?.slice(0, 80) ?? '无'}）`)
    },

    // 规则十 门禁装配一致性：钩子实际执行的命令、统一 runner 的绿态判定与发现面、注释门禁的扫描面
    // 哨兵、以及文档写给读者的命令清单，必须互相对得上。文档与钩子说的是两套命令时，读者照文档执行
    // 会以为已经跑过门禁；夹具混进探针发现面时，它占着「全绿」名额却零验证。
    // 断言对象说明：本节两种断言并存——一类是文本/文件存在性断言（被检对象本身就是装配声明：shell 脚本、
    // 文件名集合、package.json 脚本、文档命令清单）；一类是纯函数行为断言，喂合成输入直接跑判定本身
    // （绿态谓词、判红原因、扫描面下限、退码复跑触发）。退码复跑的**触发语义**由本节的假 spawn 闭包覆盖
    // （执行次数 / 判绿结果），真实子进程崩在收尾段的端到端形态只到嵌套层与顶层 runner 各一处，
    // 由套件自身运行实证，本节不假装能替代它。
    'gate-assembly': async () => {
      const GATE_RINGS = ['-r typecheck', 'check:schema', 'format:check', 'check:comments', 'validate:templates']
      const inOrder = (text: string, tokens: string[]): boolean => {
        let prev = -1
        for (const token of tokens) {
          const at = text.indexOf(token, prev + 1)
          if (at < 0) return false
          prev = at
        }
        return true
      }

      const hook = readFileSync(join(REPO_ROOT, '.githooks', 'pre-push'), 'utf8')
      const hookCommands = hook.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('pnpm '))
      const missingRings = GATE_RINGS.filter((ring) => !hookCommands.some((cmd) => cmd.includes(ring)))
      check(missingRings.length === 0, `pre-push 执行推送前静态五环（缺：${missingRings.join('、') || '无'}）`)
      check(inOrder(hookCommands.join('\n'), GATE_RINGS), `pre-push 五环顺序为「类型 → schema → 格式 → 注释 → 模板」（实得 ${hookCommands.length} 条命令）`)
      check(!hookCommands.some((cmd) => cmd.includes('probe:') || cmd.includes('build')), 'pre-push 保持轻量：不跑前端构建与全量探针')

      const runnerSrc = readFileSync(join(SERVER_SCRIPTS, 'run-probes.ts'), 'utf8')
      const libSrc = readFileSync(join(SERVER_SCRIPTS, 'probe-lib.ts'), 'utf8')
      check(/r\.code === 0 && r\.fail === 0 && r\.pass > 0/.test(libSrc), '绿态谓词把「零断言」计为判红，空转行不得占全绿名额')
      check(runnerSrc.includes('classifyProbe(') && !/const\s+mark\s*=/.test(runnerSrc), '统一 runner 的逐行标记、fail-fast 与退出码共用同一分级谓词（其判绿分支仍是绿态谓词）')
      check(!/tf === 0 \?/.test(libSrc) && !/st:\s*r\.code === 0/.test(libSrc), '汇总表不再按单条件标绿（旧形态「失败数为零」或「退出码为零」即 PASS 不得重现）')

      check(runnerSrc.includes('/^probe-.+\\.ts$/'), '统一 runner 仍按 probe- 前缀发现探针（本节镜像同一模式，改发现面需同步）')
      const probeShaped = readdirSync(SERVER_SCRIPTS).filter((f) => /^probe-.+\.ts$/.test(f) && f !== 'probe-lib.ts')
      check(probeShaped.length > 0, `探针发现面非空（当前 ${probeShaped.length} 枚）`)
      const fixtureShaped = probeShaped.filter((f) => /fixtures/i.test(f))
      check(fixtureShaped.length === 0, `夹具不得以探针名存在（命中：${fixtureShaped.join('、') || '无'}）`)
      check(
        existsSync(join(SERVER_SCRIPTS, 'fixtures-m66.ts')) && existsSync(join(SERVER_SCRIPTS, 'fixtures-m67.ts')),
        '夹具模块以 fixtures- 前缀在位（防退化为直接删除）',
      )
      for (const pair of [['probe-m66.ts', './fixtures-m66'], ['probe-m67.ts', './fixtures-m67']] as const) {
        const src = readFileSync(join(SERVER_SCRIPTS, pair[0]), 'utf8')
        check(src.includes(pair[1]) && !/\.\/probe-m6[67]-fixtures/.test(src), `${pair[0]} 引用改名后的夹具模块`)
      }

      // 绿态谓词与汇总表的行为断言：文本存在性只证明代码在，证明不了判定成立，故直接喂合成行取实判
      const synthetic = [
        { id: 'noop', pass: 0, fail: 0, skip: 0, code: 0, ms: 1 },
        { id: 'crash', pass: 1, fail: 0, skip: 0, code: 3, ms: 1 },
        { id: 'bad', pass: 1, fail: 1, skip: 0, code: 0, ms: 1 },
      ]
      const synthReasons = synthetic.map((r) => probeFailReasons(r).join('、') || '绿')
      check(synthetic.every((r) => !probeIsGreen(r)), `零断言 / 非零退出码 / 有失败断言三枚合成行都不被认作绿（实得：${synthReasons.join(' | ')}）`)
      const synthTable = formatSummary(synthetic)
      check(/零断言/.test(synthTable) && /退出码 3/.test(synthTable) && /失败 1/.test(synthTable), '汇总表逐行写明三种判红原因')
      check(!/TOTAL[^\n]*全绿/.test(synthTable) && /TOTAL[^\n]*3 枚判红\(noop,crash,bad\)/.test(synthTable), '汇总表总计行不写「全绿」，逐个列出判红行 id')

      // 扫描面下限的行为断言：证明「单目录失联」不再被总量掩盖（评审发现的原始缺口）
      const blind = scanFloorViolations({ 'apps/server/src': 1, 'apps/server/scripts': 1, 'apps/web/src': 0 }, 500)
      check(blind.some((v) => v.includes('apps/web/src')), `逐目录闸识别单目录失联（合成计数 1/1/0 → ${blind.length} 条判据）`)
      check(scanFloorViolations({ 'apps/server/src': 300, 'apps/server/scripts': 300 }, 500).length === 0, '健康扫描面不被误判（无零命中目录、总量达标 → 无判据）')
      check(scanFloorViolations({ 'apps/server/src': 100, 'apps/server/scripts': 100 }, 500).some((v) => v.includes('命中总数 200')), '总量断崖单独判红（各目录非空也不放行）')
      check(scanFloorViolations({}, 500).length > 0, '扫描清单为空时判红而不是恒绿')

      // 前序探针子进程（大探针跑前序探针）与顶层 runner 的退码噪声复跑共用 probe-lib 一处判据。
      // 站点靠枚举得到而不是写死文件名清单：写死清单时，新增第五处 spawn 会静默落在断言之外。
      // 识别窗口取触发行前 4 后 4 行——前序探针名通常在紧邻的 script 构造行里出现。
      // 两处灵敏度缺口都是实测复现过的：只看 spawnSync 会让异步 spawn 站点整站漏检；
      // slice(i - 4) 在 i < 4 时按数组尾部解析，紧贴文件头的部署静默漏过。
      const SELF_REF = 'probe-arch.ts' // 本节把启动式串当检测文本引用，按文件名排除，前提由下方断言核验
      const SPAWN_TRIG = /\b(?:spawn|spawnSync|execFileSync)\(process\.execPath/
      const NESTED_EXEMPT: Record<string, string> = {
        'probe-m26.ts': '子进程目标是 validate-templates.ts，不产 PASS/FAIL 断言流，复跑触发条件永不成立',
        'probe-action-dispatch.ts': 'bootstrap 自检走 --eval 内联脚本，不是前序探针子进程',
        'run-probes.ts': '顶层 runner 自带同一谓词的复跑实现，不走嵌套 helper',
      }
      const walkTs = (dir: string, out: string[]): string[] => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name)
          if (e.isDirectory()) walkTs(p, out)
          else if (e.name.endsWith('.ts')) out.push(p)
        }
        return out
      }
      const spawnWindows = (src: string): string[] => {
        const lines = src.split(/\r?\n/)
        const wins: string[] = []
        for (let i = 0; i < lines.length; i += 1) {
          if (!SPAWN_TRIG.test(lines[i] ?? '')) continue
          wins.push(lines.slice(Math.max(0, i - 4), i + 5).join('\n'))
        }
        return wins
      }
      // 识别式：tsx 启动 + 窗口内目标指向 probe- 脚本（字面文件名或由 probe: 前缀构造）；排除 --eval 内联
      const isProbeSpawn = (src: string): boolean =>
        spawnWindows(src).some((w) => w.includes(`'--import', 'tsx'`) && !w.includes(`'--eval'`) && (/probe-[a-z0-9-]*\.ts/.test(w) || w.includes(`.replace('probe:', 'probe-')`)))
      // 每条豁免自带成立前提：前提一旦不再成立（目标换成前序探针、内联脚本被替换、复跑实现被删），
      // 该文件立即回到「必须接入」面。豁免清单因此不留裸名额。
      const EXEMPT_HOLD: Record<string, (src: string) => boolean> = {
        'probe-m26.ts': (src) => !isProbeSpawn(src) && spawnWindows(src).join('\n').includes('validate-templates.ts'),
        'probe-action-dispatch.ts': (src) => !isProbeSpawn(src) && spawnWindows(src).join('\n').includes(`'--eval'`),
        'run-probes.ts': (src) => src.includes('isExitNoise(') && src.includes('reruns:'),
        [SELF_REF]: (src) => src.split(/\r?\n/).filter((l) => SPAWN_TRIG.test(l)).every((l) => l.includes('includes(')),
      }
      const nestedSites: string[] = []
      const nestedBad: string[] = []
      const nestedWordingBad: string[] = []
      for (const abs of walkTs(SERVER_SCRIPTS, [])) {
        const rel = relative(SERVER_SCRIPTS, abs).replace(/\\/g, '/')
        if (rel === SELF_REF || rel in NESTED_EXEMPT) continue
        const src = readFileSync(abs, 'utf8')
        if (!isProbeSpawn(src)) continue
        nestedSites.push(rel)
        // 认「调用形态」而不是提及：只在注释里写过 helper 名字不算接入（实测会被注释骗过）
        if (!src.includes('runSubProbeWithRerun(') || /check\(r\.status === 0/.test(src)) nestedBad.push(rel)
        // 展示层口径：attempts 是「执行了几次」，复跑次数要减一次；直接打印 attempts 会把跑 2 次写成「复跑 2 次」
        if (/复跑 \$\{/.test(src) && !src.includes('attempts - 1')) nestedWordingBad.push(rel)
      }
      check(nestedSites.length >= 4 && nestedBad.length === 0, `枚举到的 ${nestedSites.length} 处前序探针子进程站点全部接入退码复跑 helper（站点：${nestedSites.join('、')}；未接入：${nestedBad.join('、') || '无'}）`)
      check(nestedWordingBad.length === 0, `站点回显的复跑次数按「额外次数」计（按执行次数计：${nestedWordingBad.join('、') || '无'}）`)
      // 豁免与自指必须逐条前提仍然成立，否则「豁免清单」会变成漏检口子：目标改成前序探针、
      // 内联脚本被替换、顶层复跑实现被删，或本节真的开始 spawn 子探针，都要转红。
      const exemptBroken = Object.keys({ ...NESTED_EXEMPT, [SELF_REF]: '' }).filter((rel) => {
        const abs = join(SERVER_SCRIPTS, rel)
        if (!existsSync(abs)) return true
        const hold = EXEMPT_HOLD[rel]
        if (!hold) return true
        return !hold(readFileSync(abs, 'utf8'))
      })
      check(exemptBroken.length === 0, `豁免与自指逐条前提仍然成立（已失效需接入：${exemptBroken.join('、') || '无'}）`)
      check(Object.keys(NESTED_EXEMPT).every((rel) => typeof EXEMPT_HOLD[rel] === 'function'), `退码复跑豁免逐条带前提函数（缺前提即视为裸豁免：${Object.keys(NESTED_EXEMPT).filter((rel) => typeof EXEMPT_HOLD[rel] !== 'function').join('、') || '无'}）`)
      check(Object.values(NESTED_EXEMPT).every((why) => why.trim().length >= 10), `退码复跑豁免逐条登记理由（理由过短即视为裸豁免：${Object.values(NESTED_EXEMPT).filter((w) => w.trim().length < 10).join('、') || '无'}）`)

      // 复跑触发语义：假 spawn 闭包逐场景喂 runSubProbeWithRerun，断言「执行了几次 / 最终判绿与否」
      const mkRun = (status: number | null, pass: number, fail: number): SubProbeRun => ({
        status,
        stdout: [...Array.from({ length: pass }, (_, i) => `  PASS  合成通过 ${i}`), ...Array.from({ length: fail }, (_, i) => `  FAIL  合成失败 ${i}`)].join('\n'),
      })
      const scenario = (runs: SubProbeRun[]) => {
        let i = 0
        const out = runSubProbeWithRerun(() => {
          const r = runs[Math.min(i, runs.length - 1)]!
          i += 1
          return r
        })
        return { spawns: i, green: out.green, attempts: out.attempts }
      }
      const sGreen = scenario([mkRun(0, 2, 0)])
      check(sGreen.green && sGreen.spawns === 1, `退码 0 且断言全过 → 判绿且不复跑（实得 spawns=${sGreen.spawns}）`)
      const sRealFail = scenario([mkRun(3, 2, 1)])
      check(!sRealFail.green && sRealFail.spawns === 1, `有失败断言 → 判红且不复跑（真缺陷不被复跑掩盖；spawns=${sRealFail.spawns}）`)
      const sZero = scenario([mkRun(3, 0, 0)])
      check(!sZero.green && sZero.spawns === 1, `零断言 + 非零退码 → 判红且不复跑（崩在启动段，复跑只会重现崩点；spawns=${sZero.spawns}）`)
      const sNoiseHeal = scenario([mkRun(3, 2, 0), mkRun(0, 2, 0)])
      check(sNoiseHeal.green && sNoiseHeal.spawns === 2 && sNoiseHeal.attempts === 2, `退码噪声首跑非零 → 复跑一次转绿（spawns=${sNoiseHeal.spawns} attempts=${sNoiseHeal.attempts}）`)
      const sNoiseTwice = scenario([mkRun(3, 2, 0), mkRun(3, 2, 0)])
      check(!sNoiseTwice.green && sNoiseTwice.spawns === 2, `两次都非零 → 判红（复跑只给一次机会；spawns=${sNoiseTwice.spawns}）`)
      const sSignal = scenario([mkRun(null, 2, 0), mkRun(null, 2, 0)])
      check(!sSignal.green && sSignal.spawns === 2, `退出码为 null（被信号杀）按非零处理，同样只复跑一次（spawns=${sSignal.spawns}）`)
      check(isExitNoise({ pass: 2, fail: 0, code: 3 }) && !isExitNoise({ pass: 2, fail: 1, code: 3 }) && !isExitNoise({ pass: 0, fail: 0, code: 3 }) && !isExitNoise({ pass: 2, fail: 0, code: 0 }), '退码噪声谓词四例真值表（噪声 / 真失败 / 零断言 / 正常）')

      // 复用本节开头已读取的 runnerSrc / libSrc（同一文件不重复读第二份）
      check(runnerSrc.includes('isExitNoise(') && !/code\s*!==\s*0\s*&&[^\n]*fail\s*===\s*0/.test(runnerSrc), '顶层 runner 的复跑判据吃共享谓词，不得内联退码噪声条件')
      check(libSrc.includes('green: probeIsGreen(') && runnerSrc.includes('classifyProbe(') && !/green:\s*r?\.status === 0/.test(libSrc), '嵌套 helper 与统一 runner 的判绿都走共享谓词（不再只看退出码）')
      check((libSrc.match(/export function isExitNoise/g) || []).length === 1, '退码噪声判据全仓只有一处定义')

      const commentGate = readFileSync(join(SERVER_SCRIPTS, 'check-comment-pointers.ts'), 'utf8')
      const floorGate = readFileSync(join(SERVER_SCRIPTS, 'scan-floor.ts'), 'utf8')
      check(commentGate.includes('./scan-floor') && /ACS_COMMENTS_MIN/.test(commentGate), '注释门禁把扫描面判据交给单一实现，并保留环境变量调参入口')
      check(/scanFloorViolations\(/.test(commentGate) && /process\.exit\(1\)/.test(commentGate), '注释门禁按判据打印各目录命中数并非零退出')
      check(/DEFAULT_SCAN_FLOOR\s*=\s*500/.test(floorGate) && /Math\.max\(parsed, DEFAULT_SCAN_FLOOR\)/.test(commentGate), '阈值默认值只有一处定义，环境变量只允许调高（无关闭旁路）')

      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'server', 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
      check(!/--fail-fast/.test(pkg.scripts?.['probe:ci'] ?? ''), '全量门禁脚本走默认并发，不再串行 fail-fast')
      check((pkg.scripts?.['probe:ci'] ?? '').includes('run-probes'), `apps/server 的 probe:ci 指向统一 runner（实得：${pkg.scripts?.['probe:ci'] ?? '缺失'}）`)

      const CI_RING = ['typecheck', 'check:schema', 'web:build', 'check:comments', 'format:check', 'validate:templates', 'probe:ci']
      const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
      const ciCmd = rootPkg.scripts?.['ci:check'] ?? ''
      check(!!rootPkg.scripts?.['ci:check'], '根 package.json 定义了 ci:check（README 的描述才有真源可对账）')
      const absentCiCmdRings = CI_RING.filter((ring) => !ciCmd.includes(ring))
      check(absentCiCmdRings.length === 0 && inOrder(ciCmd, CI_RING), `ci:check 实际执行七个环节且顺序固定（缺：${absentCiCmdRings.join('、') || '无'}）`)

      const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8')
      const ciLine = readme.split(/\r?\n/).find((l) => l.trim().startsWith('pnpm ci:check')) ?? ''
      const absentCiDocRings = CI_RING.filter((ring) => !ciLine.includes(ring))
      check(ciLine.length > 0 && absentCiDocRings.length === 0 && inOrder(ciLine, CI_RING), `README 的一键门禁描述与 ci:check 逐项对账（缺：${absentCiDocRings.join('、') || '无'}）`)

      const agents = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8')
      const commitSection = agents.split(/\n#{2,3} /).find((s) => s.startsWith('提交前必须跑')) ?? ''
      const absentDocRings = GATE_RINGS.filter((ring) => !commitSection.includes(ring))
      check(commitSection.length > 0 && absentDocRings.length === 0, `AGENTS.md「提交前必须跑」列出钩子五环（缺：${absentDocRings.join('、') || '无'}）`)
      check(inOrder(commitSection, GATE_RINGS), 'AGENTS.md「提交前必须跑」的命令顺序与钩子一致（读者照抄即等价于跑过钩子）')

      // 运行态三态契约：前置缺失必须显式成行，既不得伪装成通过，也不得改由退出码表达。
      const fakePassFiles = ['probe-m26.ts', 'probe-m61.ts', 'probe-m66.ts', 'probe-m3.ts']
      const stillFakePass = fakePassFiles.filter((f) => /check\(\s*true\s*,[^\n]*(跳过|SKIP)/.test(readFileSync(join(SERVER_SCRIPTS, f), 'utf8')))
      check(stillFakePass.length === 0, `指定软跳过点不再以真值断言冒充通过（仍在冒充：${stillFakePass.join('、') || '无'}）`)
      const m3Src = readFileSync(join(SERVER_SCRIPTS, 'probe-m3.ts'), 'utf8')
      check(!/skipReason\s*\?\s*2/.test(m3Src), '前序探针不再用退出码表达跳过（旧三元退出码形态不得重现）')
      check(readFileSync(join(SERVER_SCRIPTS, 'validate-templates.ts'), 'utf8').includes('GATE1='), '模板门禁闸一打印机器可读判定行（生效与跳过可被上游解析，不再只有一行人读提示）')
      check(runnerSrc.includes("hasFlag('strict-skip')") && (pkg.scripts?.['probe:ci'] ?? '').includes('--strict-skip'), '纯跳过分级旗标在 runner 读取处生效，且门禁脚本确实带上它')
      const todoGap = (f: string): number => (readFileSync(join(SERVER_SCRIPTS, f), 'utf8').match(/待补：/g) || []).length
      check(todoGap('probe-m24.ts') >= 12 && todoGap('probe-m25.ts') >= 4, `待补清单逐项落成跳过行（实得 m24=${todoGap('probe-m24.ts')} m25=${todoGap('probe-m25.ts')}）`)
      const triState = parseProbeOutput(["  PASS  一", "  SKIP  二", "  SKIP  三", "  FAIL  四"].join('\n'))
      check(triState.pass === 1 && triState.fail === 1 && triState.skip === 2, `输出解析按三态计数且互不污染（实得 ${JSON.stringify(triState)}）`)
      const pureRow = { id: 'pure', pass: 0, fail: 0, skip: 3, ms: 1, code: 0 }
      check(classifyProbe(pureRow) === 'skipped' && classifyProbe(pureRow, true) === 'red', '纯跳过两档分级：默认档不计红，strict 档判红')
      check(classifyProbe({ ...pureRow, pass: 1 }) === 'green' && classifyProbe({ ...pureRow, skip: 0 }) === 'red' && /纯 SKIP/.test(formatSummary([pureRow])), '跑出过断言仍判绿；零断言且零跳过仍判红；纯跳过在汇总里单列警示行')
    },
  }

  await runSections({ log, title: 'ARCH', checker, sections: ['dependency-direction', 'product-action-ownership', 'utility-ownership', 'provider-error-ownership', 'srt-ownership', 'frame-ownership', 'registry-inversion', 'canvas-chain-boundary', 'gate-derivation-single-source', 'gate-assembly'] as const, runners, cleanup })
}

void main()
