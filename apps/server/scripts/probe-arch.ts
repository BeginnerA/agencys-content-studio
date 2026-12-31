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
 *   规则八 canvas-chain-boundary 画布节点执行必须经 run 创建与引擎调度：能力矩阵声明引擎为 pipeline_run；
 *          单节点与批量执行入口都只经 createCanvasRun（写入 pipeline_run / 步骤 / 变体任务行并 engine.startRun）
 *          进入调度，步骤动作经 run 级解析器注册；入口不得自行直连执行器或独立落任务行。
 *          合成参数由基座 buildComposeArgs 单点产出，画布侧不再另设 buildCanvasComposeArgs。
 *
 *   规则九 gate-derivation-single-source 阶段门禁状态只允许一处推导（services/gate-eval.ts 的 reevaluateGate），
 *          阶段重跑收尾必须调它，不得另算一份「有阻断即失败」；重跑清理必须按主键集合圈定本轮被替换的
 *          测量行，不得按阶段裸删——同阶段里别的检查器（含跨阶段产出）的既有发现必须保留。
 *
 *   规则十 gate-assembly 门禁的装配面必须自洽：推送前钩子实际执行的六环命令、统一 runner 的探针发现面
 *          不含夹具模块、注释门禁的扫描面非空哨兵、文档里写给读者的命令清单，四者必须互相一致——
 *          文档与钩子说的是两套命令时，读者照文档执行会以为已经跑过门禁；夹具混进发现面时，
 *          它占着「全绿」名额却什么都没验证。
 *          环清单按「能被哪条命令命中」判定，token 因此必须是可区分的完整写法：格式两枚各带包名
 *          （@acs/web / @acs/server），泛写成一枚 format:check 时双端任一命令都能顶替另一枚，
 *          整行删掉服务端格式环后缺环与顺序两枚断言仍判绿（实测复现过）；另以「钩子命令条数 == 环枚数」
 *          的等式钉住集合大小——少一环或多一环都能藏在包含式判据里，扩环从此必须两侧同步改。
 *          判定类规则（绿态谓词、扫描面下限、退码噪声复跑的顶层与嵌套两层）喂合成输入做行为断言，
 *          并对已删除的旧判定形态做负向钉：文本存在性只证明代码在，证明不了判定成立。
 *
 *   规则十一 base-dependency 基座溯源服务不得依赖创作画布产品目录：services/provenance.ts 的直接 import
 *          与静态 import 图的传递闭包都不得出现 services/creation/ 段。节点规格契约（生成类型枚举、NodeSpec
 *          类型、parseNodeSpec 与 safeParseSpec）的定义点必须住在中立模块 services/canvas-spec.ts，产品目录
 *          侧只允许再导出同一实现——解析规则一旦有两份，建节点时的结构校验与溯源回读会对同一份 spec
 *          给出不同结论。另以全仓 import 图的强连通分量集合做循环依赖棘轮：当前环必须逐项落在冻结基线内，
 *          新增环即红。断言体住在 probes/arch/dependency.ts，基线数据住在 probes/arch/dependency-cycles.ts。
 *
 * 除按冻结基线做「只减不增」棘轮的两条外，全部规则都不维护手工豁免清单：违规集合由扫描/实跑断言
 * 算出，期望值是空集。棘轮条目不是豁免——基线内超原值、基线外新命中都判红，能判的只有「变好」。
 *
 *   规则十二 event-surface WebSocket 事件面闭环：services/events.ts 联合分支名与 apps/web
 *          lib/socket.ts 的 StudioEventMap 键集合必须互为子集（双向差集判空）。推送面加事件而前端表
 *          漏项时消费方拿不到 payload 类型、事件静默丢弃；前端多出的事件对应不存在的推送，属死钩子。
 *
 *   规则十三 fixture-chain-identity 探针造数必须显式声明运行链身份：启动期存量回填后全表无 chain_kind=NULL，
 *          而链身份判定对缺值与 easy|route 之外的值一律抛错（该抛错是被在册探针钉死的契约，不是缺陷），
 *          所以缺声明的夹具等于造出生产形态里不存在的 run——按链身份判定的写面闸先在它身上抛错，
 *          一次 PATCH 或一次门禁触发得到 400，被测功能本身没坏；抛错落在探针正文时整节中止、断言归零。
 *          本节扫 apps/server/scripts 下所有插入 pipelineRuns 的 values，按顶层对象逐条分合法/缺键/非法/
 *          静态不可判四档：非法字面量恒判红，缺键与不可判按逐文件冻结基线做只减不增棘轮（存量 78 条 / 46 件
 *          与 5 条 / 4 件，本轮已修的 5 件夹具另立不回退清单），并以合成样例钉住判定式自身——含折行不变量
 *          （识别窗口按字符距离取）与「注释里的链身份不算声明」。判定式与基线表住在
 *          probes/arch/fixture-chain-identity.ts。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { REPO_ROOT, isolatedEnv, makeChecker, quotedSource, runSections, type Checker } from './probe-lib'
// 词法扫描件在独立模块里：本入口顶层就启动 main（副作用），复用方只能引 scripts/lex-source.ts。
import { lexSource } from './lex-source'

// 桥接真实 templates（只读）：templateFlags 经 env 的 WORKSPACE_DIR 解析模板路径，
// 隔离环境若不桥接，出厂 YAML 全部「不存在」→ conversationOnly 恒 false，归属规则会 vacuously 绿。
const { cleanup } = isolatedEnv('arch', { bridge: ['templates'] })

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const SERVER_SCRIPTS = join(REPO_ROOT, 'apps', 'server', 'scripts')
const PIPELINE_DIR = join(SERVER_SRC, 'pipeline')
const TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')

export interface Violation {
  file: string
  line: number
  specifier: string
}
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
      slot = chainToken && /^\s*,\s*$/.test(between) ? (chainToken.content === 'easy' || chainToken.content === 'pro' ? chainToken.content : 'unknown') : 'unknown'
    }
    sites.push({
      key: token.content,
      slot,
      file,
      line: code.slice(0, token.start).split('\n').length,
    })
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
      } catch {
        /* 目录不可读 → bridgedYamls 保持空，下面的断言显式 FAIL */
      }
      check(yamlFiles.length > 0 && yamlFiles.every((f) => bridgedYamls.includes(f)), `templates 桥接生效：隔离 workspace 可读且含全部出厂 YAML（出厂 ${yamlFiles.length} / 桥接 ${bridgedYamls.length}）`)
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
        JSON.stringify(scanFixture.map(({ key, slot }) => [key, slot])) ===
          JSON.stringify([
            ['tts', 'default'],
            ['tts', 'easy'],
            ['tts', 'pro'],
            ['tts', 'unknown'],
            ['tts', 'unknown'],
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
      const substrateKeys = new Set(walkTs(join(PIPELINE_DIR, 'actions')).map((abs) => basename(abs).replace(/\.ts$/, '').replace(/-/g, '_')))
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
      check([...reg].every((k) => known.has(k)) && [...known].every((k) => reg.has(k)), `bootstrap 后注册实现与声明清单集合相等（registry ${reg.size} / KNOWN ${known.size}）`)
      // 组合根已无产品专属实现可注册：清单为空，但接回点仍是唯一那处（改在基座注册表里接产品实现即判红）
      const productActionsSrc = readFileSync(join(SERVER_SRC, 'services/creation-chat/actions/index.ts'), 'utf8')
      const bootstrapSrc = readFileSync(join(SERVER_SRC, 'bootstrap-actions.ts'), 'utf8')
      check(!/\bregister(Chain)?Action\s*\(/.test(productActionsSrc), '组合根的专属 action 注册清单已清空（退场动作没有被重新接回）')
      check(/registerCreationChatActions\s*\(\s*\)/.test(bootstrapSrc), '组合根仍在调用唯一的专属 action 注册入口（接回点没收敛成两处即判红）')
      check(typeof getAction('ai_video') === 'function', '基座通用 action 仍可取得')
      // 退场动作的三重事实：不在声明清单、不在任何注册槽位、按链槽取实现一律抛「未注册」。
      check(!known.has('dialogue_subtitle'), '退场动作已离开声明清单（新模板声明它在加载期即失败）')
      check(!reg.has('dialogue_subtitle'), '退场动作不在任何注册槽位（listActionKeys 取不到它）')
      for (const slot of ['default', 'pro'] as const) {
        let missing = ''
        try {
          getAction('dialogue_subtitle', slot === 'default' ? undefined : 'pro')
        } catch (err) {
          missing = (err as Error).message
        }
        check(missing.includes('未注册'), `退场动作在 ${slot} 槽取不到实现即抛「未注册」（实际 ${missing || '未抛错'}）`)
      }
      let threw = false
      try {
        getAction('definitely_not_an_action')
      } catch {
        threw = true
      }
      check(threw, '未注册 key 仍抛错')
      const before = listActionKeys().length
      // Map.set 语义下 key 数恒不膨胀，单比数量是同义反复；抽样比函数身份才能钉住「实现未被替换」。
      // 抽样对象取仍在位的基座通用 action：产品专属 action 已全部退场，没有可抽样的组合根实现。
      const sampled = getAction('ai_video')
      bootstrapActions()
      check(listActionKeys().length === before && getAction('ai_video') === sampled, 'bootstrap 幂等：key 数不膨胀且已注册实现不被替换')
      check(!known.has('dialogue_subtitle') && listActionKeys().length === before, '退场动作的声明与注册两侧同时缺席（不因 bootstrap 而复出）')
      // 退场动作在两份校验口径上的分界：写侧（保存 / 发布 / Agent 合成模板 / CI 对账）拒绝，
      // 只读重建（历史 run 模板回退、探针冻结夹具）仍按原样读回步骤形状。
      const { validateTemplateText, validateRetiredTemplateText } = await import('../src/pipeline/loader')
      const retiredText = 'key: probe-retired-action\nname: 探针退场动作\nsteps:\n  - { key: captions, action: dialogue_subtitle, inputs: {} }\n'
      const writeSide = validateTemplateText(retiredText, 'probe-retired-action')
      const writeErr = writeSide.errors.join('；')
      const knownEcho = writeErr.includes('已知:') ? writeErr.slice(writeErr.indexOf('已知:') + 3) : ''
      check(!writeSide.ok && writeErr.includes('未注册'), `写侧校验拒绝声明退场动作的模板文本（errors=${writeErr || '空'}）`)
      check(!!knownEcho && !knownEcho.includes('dialogue_subtitle'), `拒绝理由回显的已知 action 清单不含退场动作名（实得 ${knownEcho || '未回显清单'}）`)
      const legacySide = validateRetiredTemplateText(retiredText, 'probe-retired-action')
      check(legacySide.ok && legacySide.template?.steps[0]?.action === 'dialogue_subtitle', '同一文本按只读历史口径仍能原样重建（读侧不因退场而塌）')
      // 历史口径是探针专用出口：生产代码引用它等于把退场动作重新接回写侧
      const legacyRefs = walkTs(SERVER_SRC)
        .filter((abs) => !abs.endsWith(join('pipeline', 'loader.ts')))
        .filter((abs) => readFileSync(abs, 'utf8').includes('validateRetiredTemplateText('))
        .map((abs) => relative(SERVER_SRC, abs))
      check(legacyRefs.length === 0, `生产代码不得引用退场动作的历史重建出口（当前引用：${legacyRefs.join('、') || '无'}）`)
      const registrySrc = readFileSync(join(SERVER_SRC, 'pipeline/actions/index.ts'), 'utf8')
      check(!/services\/creation/.test(registrySrc), '基座注册表不再 import 任何产品目录')
      const invertedFiles = ['pipeline/context.ts', 'pipeline/actions/tts.ts', 'pipeline/actions/subtitle.ts', 'pipeline/actions/ai-image.ts', 'pipeline/actions/ai-video.ts', 'pipeline/actions/ffmpeg-merge/align.ts', 'pipeline/actions/ffmpeg-merge/segments.ts', 'pipeline/actions/ffmpeg-merge/index.ts', 'pipeline/action-registry.ts', 'pipeline/chain.ts', 'pipeline/run-settings.ts']
      const productImports = invertedFiles.filter((file) => readFileSync(join(SERVER_SRC, file), 'utf8').includes('services/creation-chat'))
      check(productImports.length === 0, `已反转基座文件不得 import 轻松创作产品（当前 ${productImports.join('、') || '无'}）`)
      check(!existsSync(join(SERVER_SRC, 'pipeline/actions/strict-tts.ts')), '严格配音实现已迁出基座 actions 目录')
      // 批准链专属动作实现随链一起删除（历史上它们从基座迁到产品侧目录，退场时没有留下第二份）：出现即回潮。
      // 前四枚是基座同名 action 的产品侧副本（专业侧走基座通用 action）；后两枚只在批准链里存在
      // （对白分轨字幕与严格对白配音），复活它们等于把对白合成机器接回 easy 链。
      for (const gone of ['strict-subtitle.ts', 'creation-image.ts', 'creation-video.ts', 'creation-merge.ts', 'dialogue-subtitle.ts', 'strict-tts.ts']) {
        check(!existsSync(join(SERVER_SRC, 'services/creation-chat/actions', gone)), `批准链专属动作实现 ${gone} 不在盘上（专业侧走基座通用 action）`)
      }
      // 会话侧写入口的服务体已整批删除，拒绝只剩路由层 retiredWrite 一处：
      // 任何一份复活都意味着有人绕过 410 把旧批准链重新接回，而不只是留下无用文件。
      for (const [gone, role] of [
        ['chain-advance.ts', '确认后的链推进'],
        ['gate.ts', '会话侧审阅闸委派'],
        ['graduate.ts', '毕业通道起专业 run'],
        ['music-bind.ts', '配乐档位改档'],
        ['ref-bind.ts', '参考图绑定'],
        ['rework.ts', '会话侧精确返修'],
        ['strict-merge.ts', '严格对白合成'],
      ] as const) {
        check(!existsSync(join(SERVER_SRC, 'services/creation-chat', `${gone}`)), `旧版会话写入口实现 ${gone} 不在盘上（${role}已退场）`)
      }
      // 选片 / 重合成的服务符号同批删除：候选模块只剩读侧穿透与分镜看板两个出口，
      // 符号复活即「路由已 410 但服务层又被接回」的形状。
      const candidatesSrc = readFileSync(join(SERVER_SRC, 'services/creation-chat/candidates.ts'), 'utf8')
      for (const sym of ['selectCreationShots', 'recomposeCreation', 'assertDialogueCandidates']) {
        check(!candidatesSrc.includes(sym), `读侧候选模块不再出现已退场写符号 ${sym}`)
      }
      check(!existsSync(join(SERVER_SRC, 'pipeline/actions/ffmpeg-merge/strict.ts')), '严格合成校验已迁出基座')
      for (const file of ['pipeline/actions/ai-image.ts', 'pipeline/actions/ai-video.ts', 'pipeline/actions/ffmpeg-merge/align.ts', 'pipeline/actions/ffmpeg-merge/segments.ts']) {
        const lex = lexSource(readFileSync(join(SERVER_SRC, file), 'utf8'))
        const shotBarrelImports = lex.strings.filter((token) => (token.content === '../../services/shot' || token.content === '../../../services/shot') && IMPORT_CONTEXT.test(lex.code.slice(0, token.start).replace(/\s+$/, '')))
        check(shotBarrelImports.length === 0, `${file} 不得经 services/shot barrel 传递依赖创作产品（当前 ${shotBarrelImports.length} 处）`)
      }
    },

    // 规则八 画布节点执行必须经 run 创建与引擎调度：画布执行 = pipeline_run（动态模板 canvas-exec），
    // 入口不得绕开 createCanvasRun 直写任务行或直连执行器；合成参数由基座 buildComposeArgs 单点产出。
    'canvas-chain-boundary': async () => {
      const { CANVAS_CHAIN_CAPABILITIES } = await import('../src/services/creation/capabilities')
      const caps = CANVAS_CHAIN_CAPABILITIES as Record<string, unknown>
      check(caps.engine === 'pipeline_run', `画布执行能力矩阵声明引擎为 pipeline_run（当前 ${String(caps.engine)}）`)
      check(!('frozenSubset' in caps) && !('omitted' in caps), '冻结子集标记与 omitted 能力清单已退场')
      const supported = Array.isArray(caps.supported) ? (caps.supported as readonly string[]) : []
      for (const cap of ['pipeline_run_aggregation', 'run_resume_in_place', 'pipeline_gate', 'quality_gate_stage', 'workflow_chain']) {
        check(supported.includes(cap), `能力矩阵必须登记画布已接回 run 基座的能力：${cap}`)
      }
      // run 创建点：一次画布执行 = 一个 run + 步骤行 + 变体任务行，然后交给引擎调度
      const runCreateCode = lexSource(readFileSync(join(SERVER_SRC, 'services/creation/gen/canvas-run.ts'), 'utf8')).code
      check(/\.insert\s*\(\s*pipelineRuns\s*\)/.test(runCreateCode), '画布 run 创建点必须写入 pipeline_runs')
      check(/\.insert\s*\(\s*pipelineSteps\s*\)/.test(runCreateCode), '画布 run 创建点必须写入步骤行（节点 = step）')
      check(/\bmakeCreateTask\s*\(/.test(runCreateCode) && /\bcreateTask\s*\(/.test(runCreateCode), '画布 run 创建点经任务登记单点预建变体任务行')
      check(/templateKey\s*:\s*CANVAS_EXEC_TEMPLATE_KEY/.test(runCreateCode), '画布 run 使用内置动态模板 canvas-exec')
      check(/\bengine\.startRun\s*\(/.test(runCreateCode), '画布 run 创建后必须交引擎调度')
      const queueSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/queue.ts'), 'utf8')
      const queueCode = lexSource(queueSrc).code
      const queueEntryEnd = queueCode.indexOf('async function executeCanvasStepAction')
      check(queueEntryEnd > 0, '画布执行入口段可定位（executeCanvasStepAction 起点）')
      const queueEntryCode = queueEntryEnd > 0 ? queueCode.slice(0, queueEntryEnd) : ''
      const runStartViolations = (code: string): string[] => {
        const out: string[] = []
        if (!/createCanvasRun\s*\(/.test(code)) out.push('未调用 createCanvasRun')
        if (/\.insert\s*\(/.test(code)) out.push('直接写库（insert）')
        if (/\b(?:executeOnce|runCanvasTask|runOneTask)\s*\(/.test(code)) out.push('直接调用执行器')
        return out
      }
      const entryViolations = runStartViolations(queueEntryCode)
      check(entryViolations.length === 0, `单节点/批量执行准备段必须只经 createCanvasRun 进入调度（当前：${entryViolations.join('、') || '合规'}）`)
      const opsCode = lexSource(readFileSync(join(SERVER_SRC, 'services/creation/ops.ts'), 'utf8')).code
      check(/createCanvasRun\s*\(/.test(opsCode), '批量执行入口必须经 createCanvasRun 创建 run')
      check(!/\.insert\s*\(\s*genTasks\s*\)/.test(opsCode), '批量执行入口不得独立落任务行')
      const routeCode = lexSource(readFileSync(join(SERVER_SRC, 'routes/creation.ts'), 'utf8')).code
      check(/startCanvasNodeRun\s*\(/.test(routeCode) && /runCanvasNodes\s*\(/.test(routeCode), '画布执行路由必须委派给 run 基座入口')
      check(!/\.insert\s*\(/.test(routeCode) && !/\bexecuteOnce\s*\(/.test(routeCode), '画布执行路由不得直接写任务行或调执行器')
      check(/registerRunActionResolver\s*\(/.test(queueCode) && /CANVAS_EXEC_TEMPLATE_KEY/.test(queueCode), '画布步骤动作必须经 run 级动作解析器注册（仅 canvas-exec run 命中）')
      // 变异自证：入口绕开 run 直写任务行 / 直调执行器时判定式必须命中
      const mutatedEntry = queueEntryCode.replace('await createCanvasRun([entry])', 'await db.insert(genTasks); await runCanvasTask(1)')
      check(mutatedEntry !== queueEntryCode && runStartViolations(mutatedEntry).length >= 2, '变异样本：入口绕开 createCanvasRun 直写/直调时判定式判红')
      // 合成参数单点：画布侧不得再定义/导出 buildCanvasComposeArgs，执行器直接消费基座 buildComposeArgs
      const canvasArgsSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/compose-args.ts'), 'utf8')
      check(!/buildCanvasComposeArgs/.test(canvasArgsSrc), '画布合成参数模块不再定义 buildCanvasComposeArgs')
      const pipelineArgsSrc = readFileSync(join(SERVER_SRC, 'pipeline/actions/ffmpeg-merge/args.ts'), 'utf8')
      check(/export function buildComposeArgs\s*\(/.test(pipelineArgsSrc), '基座合成参数入口 buildComposeArgs 必须保留')
      const genIndexSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/index.ts'), 'utf8')
      check(!genIndexSrc.includes('buildCanvasComposeArgs') && !genIndexSrc.includes('export { buildComposeArgs }'), '画布公共面不得再导出合成参数入口')
      const executeSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/execute.ts'), 'utf8')
      const executeCode = lexSource(executeSrc).code
      check(executeCode.includes('executeComposeOnce('), '画布执行分派到合成执行器')
      const composeSrc = readFileSync(join(SERVER_SRC, 'services/creation/gen/compose-execute.ts'), 'utf8')
      const composeCode = lexSource(composeSrc).code
      const composeStrings = lexSource(composeSrc).strings.map((s) => s.content)
      check(composeCode.includes('buildComposeArgs(') && composeStrings.some((s) => s.includes('pipeline/actions/ffmpeg-merge/args')), '画布合成执行器直接消费基座 buildComposeArgs 单点')
      // 烧录字幕必须喂显式 PlayRes 的 ASS，不能喂原始 SRT：SRT 不带 PlayRes，libass 按默认小 PlayResY
      // 解释 force_style 的 FontSize 再整体放大到输出高（实测 720p 单字 40×50，同式 ASS 为 16×20），
      // 有效字号 ∝ 高度² → 字幕过大且长句横向冲出画面。基座模板链已走这条路，画布链漏接过。
      check(composeCode.includes('buildAssBurnPaths(') && composeStrings.some((s) => s.includes('ffmpeg-merge/subtitle-ass')), '画布烧录字幕复用基座 SRT→ASS 单点（显式 PlayRes）')
      // 判定只看 buildComposeArgs 调用点：变量声明处也写着 subtitlePaths，全文匹配会让摘掉传参仍判绿
      const composeCall = composeCode.slice(composeCode.indexOf('buildComposeArgs({'))
      const assCleanup = /finally\s*\{\s*dropAssTemps\s*\(\s*\)\s*\}/
      check(composeCall.length > 0 && /subtitlePaths\s*[,:]/.test(composeCall), '画布合成把生成的 ASS 路径交给 buildComposeArgs（回落原始 SRT 即判红）')
      check(assCleanup.test(composeCode), '烧录用临时 ASS 在合成后清理（失败路径也清）')
      // 变异自证：摘掉调用点传参 / 摘掉 finally 清理时判定式必须翻红
      const mutatedAssWire = composeCall.replace('subtitlePaths,', '')
      check(mutatedAssWire !== composeCall && !/subtitlePaths\s*[,:]/.test(mutatedAssWire), '变异样本：摘掉 subtitlePaths 传参 → 传参判定判红')
      const mutatedAssCleanup = composeCode.replace(assCleanup, '')
      check(mutatedAssCleanup !== composeCode && !assCleanup.test(mutatedAssCleanup), '变异样本：摘掉 finally 清理 → 清理判定判红')
    },

    // 规则九 门禁状态推导只有一处实现，重跑清理只按本轮替换的行圈定：
    // 阶段重跑与豁免/取消豁免端点必须共用 gate-eval 的推导，否则重跑会把已豁免阶段写回失败，
    // 两套口径也会随豁免规则演进漂移；清理若按阶段裸删，同阶段里别的检查器（含按检查键落到别阶段的产出）
    // 的既有发现会被连带清除，界面与门禁同时少掉真实存在的失败项。
    // 行为侧（豁免后重跑仍为已豁免、跨阶段行由其所属阶段门禁计入）由 m74 gate-rerun 节实跑钉住。
    'gate-derivation-single-source': async () => {
      const stageCheck = lexSource(readFileSync(join(SERVER_SRC, 'services/stage-check.ts'), 'utf8')).code
      const gateEval = lexSource(readFileSync(join(SERVER_SRC, 'services/gate-eval.ts'), 'utf8')).code
      check(/import\s*\{[^}]*reevaluateGate[^}]*\}\s*from\s*'\.\/gate-eval\.js'/.test(stageCheck), '重跑收尾必须调用豁免侧的同一推导，而不是另算一份')
      check(!/const\s+exemptCount\s*=\s*0/.test(stageCheck), '重跑路径不再把豁免计数硬编码为零')
      check(!stageCheck.includes("blockingCount > 0 ? 'fail' : 'pass'"), '重跑路径不再自带「有阻断即失败」的第二套状态判定')
      check(gateEval.includes("status: GateStatus['status']"), '状态推导仍住在豁免侧实现里')
      check(/eq\(\s*qualityIssues\.lifecycle\s*,\s*'measurement'\s*\)/.test(stageCheck), '重跑只读写本轮测量行——跨重跑的结论行不得进入清理与豁免接回范围')
      const clears = qualityIssueClearScopes(stageCheck)
      check(clears.length > 0, '重跑路径存在清理被替换旧行的语句')
      const keyed = clears.filter((scope) => /inArray\(\s*qualityIssues\.id\s*,/.test(scope))
      check(keyed.length === clears.length, `每处清理都按主键集合圈定本轮替换的行（${keyed.length}/${clears.length}）`)
      const byStage = clears.filter((scope) => /qualityIssues\.stage/.test(scope))
      check(byStage.length === 0, `清理不得按阶段裸删（命中 ${byStage.length} 处：${byStage[0]?.slice(0, 80) ?? '无'}）`)
    },

    // 规则十的断言体住在 probes/arch/gate-assembly.ts（按文件长度红线做的泄压拆分，判定与断言顺序零变更），
    // 入口保留同名 runner 注册：分节清单与单跑入口仍由本文件持有，读者在此能找到规则与实现的对应关系。
    'gate-assembly': async () => (await import('./probes/arch/gate-assembly')).runGateAssembly(checker),

    // 规则十一的建图、闭包判定与环棘轮住在 probes/arch/dependency.ts（按文件长度红线做的泄压拆分），
    // 入口保留同名 runner 注册，读者在此能找到规则与实现的对应关系。
    'base-dependency': async () => (await import('./probes/arch/dependency')).runBaseDependency(checker),

    // 规则十二 WebSocket 事件面必须前后端闭环：服务端事件总线 union 的分支名是完整推送面，
    // 前端分发表逐一对齐。服务端加了分支而前端表漏项时，订阅方拿不到类型、事件按未登记形态
    // 静默丢弃；前端凭空造事件则是给不存在的推送留钩子。两侧都判才算闭环。
    'event-surface': async () => {
      const serverSrc = readFileSync(join(SERVER_SRC, 'services/events.ts'), 'utf8')
      const webSrc = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'lib', 'socket.ts'), 'utf8')
      const serverEvents = [...serverSrc.matchAll(new RegExp(String.raw`\{\s*type:\s*${quotedSource('[\\w.]+')}`, 'g'))].map((m) => m[1]!)
      const webEvents = [...webSrc.matchAll(new RegExp(String.raw`^\s*${quotedSource('[\\w.]+')}\s*:`, 'gm'))].map((m) => m[1]!)
      check(serverEvents.length >= 16 && webEvents.length >= 16, `两侧事件面均非空且达规模下限（server ${serverEvents.length} / web ${webEvents.length}）`)
      // 总线内分支（SSE 端点重新投影下发，浏览器侧看不到事件名）登记在 probes/event-surface.ts，
      // 同一份登记也被 probe-realtime-events 的订阅面与房间面消费，避免两处各写一套豁免名单。
      const { BUS_ONLY_EVENTS } = await import('./probes/event-surface')
      const missing = serverEvents.filter((e) => !webEvents.includes(e) && !Object.prototype.hasOwnProperty.call(BUS_ONLY_EVENTS, e))
      check(missing.length === 0, `前端事件表覆盖服务端全部分支（缺 ${missing.length}：${missing.join('、') || '无'}）`)
      const extra = webEvents.filter((e) => !serverEvents.includes(e))
      check(extra.length === 0, `前端事件表不得凭空多出服务端不推的事件（多 ${extra.length}：${extra.join('、') || '无'}）`)
    },

    // 规则十三的判定式、基线表与合成样例自证住在 probes/arch/fixture-chain-identity.ts（按文件长度红线做的
    // 泄压拆分），入口保留同名 runner 注册：夹具链身份一旦缺声明，写面闸会先在探针身上抛错，
    // 表现是被测功能没坏而 PATCH/门禁触发得到 400，节内断言归零——覆盖塌方被读成「少跑了几行」。
    'fixture-chain-identity': async () => (await import('./probes/arch/fixture-chain-identity')).runFixtureChainIdentity(checker),
  }

  await runSections({
    log,
    title: 'ARCH',
    checker,
    sections: ['dependency-direction', 'product-action-ownership', 'utility-ownership', 'provider-error-ownership', 'srt-ownership', 'frame-ownership', 'registry-inversion', 'canvas-chain-boundary', 'gate-derivation-single-source', 'gate-assembly', 'base-dependency', 'event-surface', 'fixture-chain-identity'] as const,
    runners,
    cleanup,
  })
}

void main()
