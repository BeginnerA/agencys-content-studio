/**
 * 夹具链身份节——由 probe-arch.ts 的规则十三调用，钉「探针造数必须显式声明运行链身份」。
 *
 * 要拦的漂移形状：夹具直接 insert 运行行时不写 chain_kind，或写了一个不在 easy|route 里的值
 * （实拍到过一枚 `chainKind: 'declare'`）。运行时真源是「启动期存量回填之后全表无
 * chain_kind=NULL」，而链身份判定 actionChainOf 对缺值与非法值一律抛错——这条抛错是被在册探针
 * 钉死的契约（NULL 不得静默降级为通用链），不是缺陷。两者相叠的后果是夹具造出了生产形态里不可能
 * 存在的 run：任何按链身份判定的写面闸先在它身上抛错，于是一次 PATCH 得到 400、一次门禁触发得到 400，
 * 而被测功能本身没坏；更坏的一种是抛错发生在探针正文里，整节中止后该节断言数归零——
 * 全表看起来只是「少了几行」，实际是覆盖塌方。
 *
 * 漏钉的坏处按可核事实说，不承诺动作实现按链分叉：action-registry.ts 的 getAction(key, chain)
 * 取实现顺序是「本链槽 → default 槽」，链槽缺失时不报错、静默落 default 槽；而产品侧目前零个链槽注册
 * （registerChainAction 在 apps/server/src 里只有定义、没有调用站点，全仓仅探针在调），本仓链也只有
 * easy 与 route 两种身份。所以本闸只保证「链身份」这一维不靠默认值与兜底成立，取到哪个实现不由本节背书；
 * 将来若真有按链注册的动作接进来，这条事实会变，届时的措辞要以 registry 实态重取。
 *
 * 判定域按源码文本取，本节不起数据库运行时：锚点 = insert(pipelineRuns) 或带限定名的
 * insert(schema.pipelineRuns)（漏掉限定写法就会漏判 `insert(schema.pipelineRuns)` 这种写法），取锚点后第一个
 * .values(...) 平衡括号区间，再按顶层对象字面量逐个判——数组批量造数形态下，
 * 同批里另一条带了链身份不能替这条过关。识别窗口按字符距离推进，不按行数取：
 * 格式化会把一条语句折成任意行数，按行取窗时同一条夹具会在折行前后得到不同判定，判据随格式化翻转。
 *
 * 三条读不到的形状必须写清，否则读者会把「本节绿」误读成「全仓夹具都带链身份」：
 * - 造数点写在别的文件的辅助函数里（如 probes/m42/lib.ts 的 makeEasyRun 在函数体内 insert 并自带
 *   chainKind: 'easy'）：锚点落在被调文件，调用点本身没有 insert(pipelineRuns) 字样，本节看不到它。
 *   这类目前靠辅助函数自己过闸（函数体在域内，缺键会当场判红），不构成漏判，但覆盖度按函数计不按调用点计。
 * - 简写 `chainKind,`（值取自同名变量）只认 `chainKind:` 冒号写法，所以它落 missing 档而不是 indirect 档：
 *   判红方向是保守的（缺键档比不可判档管得严），但措辞上把「值来自变量」说成了「没声明」，属措辞不合、不是漏判。
 * - 窗口里一个顶层对象字面量都没有的锚点（如 .values(rows) 传整个变量）不进任何档：实测全域 0 处，
 *   出现时锚点会计数而对象数不涨，靠「判定域非空」那条规模下限间接暴露，本节不为它另设闸。
 *
 * 模板 key 的在册链归属必须与声明的链身份同构（同构闸只判字面量，不猜测、不加第二处基线）。
 * 在册归属取两处真源：退场 easy 名单 RETIRED_EASY_TEMPLATE_KEYS，与 workspace/templates/ 下的出厂模板文件名。
 * 这里不用「route- 前缀」判定——实测本仓 17 份出厂模板无一份以 route- 开头，全仓 route- 字面量只有 6 处
 * 且分别是请求键、tag 值和文案；凭空发明前缀约定只会让 route 侧恒零命中（闸空转），还会误导后来者
 * 以为模板名必须带链前缀。tpl- / probe- / m42- 这类不在册的夹具名一律不判，key 取自变量或写成简写的
 * 对象也一律不判——静态读不出值的东西只能靠人工，本闸不外推。
 * 值得锁的理由是真实存在的洗白路径，不是「会取到另一条链的实现」：退场名单里的 easy-* 键一旦被标成 route，
 * 启动期 convergeRetiredEasyRuns 会按 templateKey 无条件把该行改回 'easy'，于是夹具作者读到的是一个
 * 自己没写过的链身份——声明值与存活值不一致。本节锁的就是「链身份这一维不靠兜底和默认值成立」。
 *
 * 存量缺链身份的夹具按本仓棘轮形登记为「只减不增」的逐文件基线（见 MISSING_BASELINE）：
 * 基线外的文件出现命中即红，基线内超过原值也即红；非法字面量不给基线入口、恒判红。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT, type Checker } from '../../probe-lib'
import { lexSource } from '../../lex-source'

const SERVER_SCRIPTS = join(REPO_ROOT, 'apps', 'server', 'scripts')

/** 链身份的合法取值，与服务端 pipeline/chain.ts 的判定分支一一对应（action 槽名把 route 叫 pro，该槽目前只有类型、没有产品侧注册） */
const LEGAL_CHAIN_KINDS = new Set(['easy', 'route'])

/** 锚点到 .values( 的字符间距上限：实测最大 14，超窗说明两侧被拆开、判据已读不到造数点 */
const VALUES_GAP_LIMIT = 400

/**
 * 本节自身不入扫描域：文末「判定式自证」用的合成夹具写在源码里，它们喂的是判定式而非数据库，
 * 计入存量会把缺键档与非法档（恒零闸）先判红。排除按完整相对路径精确匹配，不用目录前缀；
 * 自身那批合成夹具的读数由末尾「本节排除的合成夹具读数未变」那枚针钉死，往本节里塞真实造数夹具同样会被那条判红。
 */
const SELF = 'probes/arch/fixture-chain-identity.ts'

/** 已补齐链身份的夹具：它们的 values 必须始终带合法链身份，永不入基线（回退即红，不等棘轮发现增量） */
const MUST_DECLARE = ['probe-m10.ts', 'probe-m21.ts', 'probe-http-error.ts', 'probes/m74/bootstrap.ts', 'probes/merge-audio/live-audio-declare.ts'] as const

/**
 * 存量缺 chainKind 的夹具基线（按文件计命中条数，只减不增；某件清零就删掉那一行，别留着当下限）。
 * 逐件按实测成因登记——下列两类不是同一种东西，别统一写成「缺键本身是被测形态」：
 * - probe-action-dispatch.ts 两条都是 `chainKind,` 简写（一条值取自形参、一条取自 ['easy','route',null]
 *   三档循环）。取值域含 null 就是被测形态：null 档正是启动期存量回填的入口形态，字面量化会把它测没。
 *   这也是上面「简写落 missing 档」那条盲区的实际受害者——真缺的只有 null 档，另外两档本可字面量化。
 * - probes/m42/review-api.ts 那条 run 故意不写链身份，钉的是「归属校验先于链闸，未回填链身份的 run
 *   不被误判为退场」；它的 templateKey 是 'm42-gate-probe'，不属退场名单，回填不会来盖它。
 *
 * 除「被测形态 / 静态不可判」两类之外还有第三类：另一条线正在同一写面上改这件夹具，
 * 由该线自己收口，这里不整片代改。这类是交接不是裁定，登记时必须写明，且判据可核：
 * `git status --porcelain -- apps/server/scripts/<文件>` 有输出才算。
 * - probes/m70/lifecycle.ts 是本类成员，且欠的不是代码而是提交：工作树里该件已补上 chainKind（缺键档 0），
 *   HEAD 侧同一个造数点仍缺链身份（缺键档 1），同一文件另有未提交的注释改动，所以该件不与本闸同批落地。
 *   两侧读数可一步复核：把 `git show HEAD:apps/server/scripts/probes/m70/lifecycle.ts` 与工作树原文分别喂
 *   `scanFixtureChainIdentity`，HEAD 侧 missing=1、工作树侧 missing=0。删掉这行的条件就是前者归零——
 *   该件落地进 HEAD 之后，这条立即下调为零。不登记它，干净检出的 HEAD 会因「基线外出现命中」当场判红；
 *   登记它是为了让「谁先提交」都不破 HEAD 自洽，不是给这处开口子长期挂账。
 */
const MISSING_BASELINE: Record<string, number> = {
  'probe-action-dispatch.ts': 2,
  'probes/m42/review-api.ts': 1,
  'probes/m70/lifecycle.ts': 1,
}

/**
 * 预留位名单：条目登记进基线的原因是「补齐内容在别线工作树、还没落进 HEAD」，不是「作者漏写」。
 * 它只影响下面那条下调提示的分流措辞，不参与任何判定，更不是豁免通道——缺键命中照常计入实得数，
 * 超基线照常判红，只是这一格富余不该被每个读者读成一笔待办欠账。
 * 名单里那件落进 HEAD 之后，删掉 MISSING_BASELINE 的行的同时删掉这里的名字。
 */
const RESERVED_BASELINE = ['probes/m70/lifecycle.ts']

/**
 * 链身份键在位但取值来自变量/三元（静态不可判）的存量条目，同样只减不增。
 * 实测形态：probe-m15 与 probe-easy-readside-nodisk 各一条写 `chainKind: opts.chainKind ?? 'route'|'easy'`
 * 兜底表达式、cascade.ts 两条写 `templateKey === 'easy-video' ? 'easy' : 'route'` 三元、
 * creation-diagnosis 一条原样透传参数。
 * 三元那两条是「链身份由 templateKey 推导」的写法——两侧同构由构造保证，不会自己打脸；
 * 但也正因为静态读不出值，同构闸对它不判。它属覆盖盲区，不是风险点，别把它当成绕过同构的通道。
 */
const INDIRECT_BASELINE: Record<string, number> = {
  'probe-creation-diagnosis.ts': 1,
  'probe-easy-readside-nodisk.ts': 1,
  'probe-m15.ts': 1,
  'probes/m11/modules/cascade.ts': 2,
}

export interface FixtureScanResult {
  anchors: number
  objects: number
  legal: number
  missing: number
  indirect: string[]
  illegal: string[]
  /** 锚点后取不到 .values(...) 平衡块的形态：判据读不到造数点，必须响亮失败而不是静默放过 */
  unreadable: string[]
  maxGap: number
  /** 在册链归属一致站点数：templateKey 与 chainKind 都是字面量，且键的在册链归属与声明值对得上 */
  chainOk: number
  /** 一致站点里判为 route 侧的枚数——单列是让「route 侧到底有没有真实站点」可核，不被总数掩盖 */
  chainOkRoute: number
  /** 在册链归属违规站点，回显 文件:行 / key 字面量 / 在册链 / 声明链 */
  chainMismatch: string[]
  /** 已判 legal 但 templateKey 不是字符串字面量（取自变量、简写、或压根没这个键）→ 同构闸不判 */
  chainBlind: number
  /** templateKey 是字面量但两侧在册真源都没有它（tpl- / probe- / m42- 等合成夹具名）→ 同构闸不判 */
  unlistedKey: number
}

/** 模板键 → 链归属的在册真源索引（两侧分开：名单判 easy，出厂模板名判 route） */
export type TemplateChainIndex = { easy: ReadonlySet<string>; pro: ReadonlySet<string> }

/**
 * 在册真源装载，单一入口（扫描函数直接取用，不做成入参——调用方漏传会让同构判定静默空转，
 * 读者却看到「零违规」，那比判红更坏）：
 * - easy 侧 = `services/creation-chat/retired-easy-templates.ts` 里那份 `RETIRED_EASY_TEMPLATE_KEYS`，
 *   与启动期回填 `convergeRetiredEasyRuns` 读的是同一个数组，按源文件文本取（本节是静态扫描，不拉起运行期模块）。
 * - route 侧 = `workspace/templates/` 下实际存在的出厂模板名（去扩展名）。
 * 本仓**没有** route- 模板命名约定（17 份出厂模板无一以此开头，全仓 route- 字面量只有请求键/探针标签/
 * 文案），所以这里按名单判定而非猜前缀：凭空发明的约定会让后来者误以为模板名必须带链前缀。
 * 名单解析失败或模板目录读空一律由「真源可用」那枚闸响亮判红，不允许退化成不判。
 */
function loadTemplateChainIndex(): TemplateChainIndex {
  const src = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/retired-easy-templates.ts'), 'utf8')
  const body = /RETIRED_EASY_TEMPLATE_KEYS\s*=\s*\[([^\]]*)\]/.exec(src)?.[1] ?? ''
  // 引号写法无关：只认单引号时，上游改成双引号会让 easy 侧静默解析成空集（虽然下面的真源可用闸会兜成响亮红，
  // 但触发条件本身该消除，不该留给一枚兜底闸去发现）
  const easy = new Set([...body.matchAll(/(['"])([^'"]+)\1/g)].map((m) => m[2]!))
  const pro = new Set(
    readdirSync(join(REPO_ROOT, 'workspace', 'templates'))
      .filter((n) => /\.ya?ml$/.test(n))
      .map((n) => n.replace(/\.ya?ml$/, '')),
  )
  return { easy, pro }
}

const CHAIN_INDEX = loadTemplateChainIndex()

/** 模板键 → 该键唯一合法的链身份；两侧名单都不含它时返回 null（不判，不做任何猜测） */
function chainOfTemplate(key: string): 'easy' | 'route' | null {
  if (CHAIN_INDEX.easy.has(key)) return 'easy'
  if (CHAIN_INDEX.pro.has(key)) return 'route'
  return null
}

/** 判定式：喂一段（已抹注释的）源码文本，返回其中运行行夹具的链身份形态分类 */
export function scanFixtureChainIdentity(code: string, fileTag = ''): FixtureScanResult {
  const out: FixtureScanResult = {
    anchors: 0,
    objects: 0,
    legal: 0,
    missing: 0,
    indirect: [],
    illegal: [],
    unreadable: [],
    maxGap: 0,
    chainOk: 0,
    chainOkRoute: 0,
    chainMismatch: [],
    chainBlind: 0,
    unlistedKey: 0,
  }
  const anchor = /insert\(\s*(?:[A-Za-z_$][\w$]*\.)?pipelineRuns\s*\)/g
  for (const m of code.matchAll(anchor)) {
    out.anchors++
    const at = code.indexOf('.values(', m.index + m[0].length)
    const span = at < 0 ? null : balancedValues(code, at)
    if (span === null) {
      out.unreadable.push(`锚点后 ${at < 0 ? '无 .values( 调用' : '.values( 括号未闭合'}`)
      continue
    }
    if (at - (m.index + m[0].length) > out.maxGap) out.maxGap = at - (m.index + m[0].length)
    const spanStart = at + '.values('.length
    for (const { text: obj, start } of topLevelObjects(span)) {
      out.objects++
      if (!/(^|[{,\s])chainKind\s*:/.test(obj)) {
        out.missing++
        continue
      }
      const lit = /chainKind\s*:\s*(['"])([^'"]*)\1/.exec(obj)
      if (!lit) out.indirect.push(obj.replace(/\s+/g, ' ').slice(0, 60))
      else if (!LEGAL_CHAIN_KINDS.has(lit[2]!)) out.illegal.push(lit[2]!)
      else {
        out.legal++
        const tk = /(^|[{,\s])templateKey\s*:\s*(['"])([^'"]*)\2/.exec(obj)
        if (!tk) out.chainBlind++
        else {
          const want = chainOfTemplate(tk[3]!)
          if (want === null) out.unlistedKey++
          else if (want === lit[2]!) {
            out.chainOk++
            if (want === 'route') out.chainOkRoute++
          } else out.chainMismatch.push(`${fileTag}:${code.slice(0, spanStart + start).split('\n').length} 键='${tk[3]}' 在册链='${want}' 声明链='${lit[2]}'`)
        }
      }
    }
  }
  return out
}

/** 从 .values( 起点按平衡括号扫到闭合，返回括号内的原文（纯字符推进，与折行无关） */
function balancedValues(code: string, at: number): string | null {
  let i = at + '.values('.length
  let depth = 1
  while (i < code.length) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    i++
    if (depth === 0) return code.slice(at + '.values('.length, i - 1)
  }
  return null
}

/** 取区间内的顶层对象字面量（数组批量造数会给出多枚，逐条判而不是整批判）；带区间内起点偏移，供行号回显用 */
function topLevelObjects(src: string): Array<{ text: string; start: number }> {
  const out: Array<{ text: string; start: number }> = []
  let depth = 0
  let start = -1
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '{') {
      if (depth === 0) start = i
      depth++
    } else if (c === '}') {
      depth--
      if (depth === 0 && start >= 0) out.push({ text: src.slice(start, i + 1), start })
    }
  }
  return out
}

function walkTs(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const abs = join(dir, e)
    if (statSync(abs).isDirectory()) walkTs(abs, acc)
    else if (e.endsWith('.ts')) acc.push(abs)
  }
  return acc
}

const bump = (m: Record<string, number>, k: string): void => {
  m[k] = (m[k] ?? 0) + 1
}
const sum = (m: Record<string, number>): number => Object.values(m).reduce((a, b) => a + b, 0)

/** 「夹具链身份」分节 */
export async function runFixtureChainIdentity(checker: Checker): Promise<void> {
  const { check } = checker
  const files = walkTs(SERVER_SCRIPTS)
  const missing: Record<string, number> = {}
  const indirect: Record<string, number> = {}
  const illegal: string[] = []
  const unreadable: string[] = []
  const result: FixtureScanResult = {
    anchors: 0,
    objects: 0,
    legal: 0,
    missing: 0,
    indirect: [],
    illegal: [],
    unreadable: [],
    maxGap: 0,
    chainOk: 0,
    chainOkRoute: 0,
    chainMismatch: [],
    chainBlind: 0,
    unlistedKey: 0,
  }

  for (const abs of files) {
    const rel = relative(SERVER_SCRIPTS, abs).split('\\').join('/')
    if (rel === SELF) continue
    const one = scanFixtureChainIdentity(lexSource(readFileSync(abs, 'utf8')).code, rel)
    result.anchors += one.anchors
    result.objects += one.objects
    result.legal += one.legal
    result.missing += one.missing
    result.chainOk += one.chainOk
    result.chainOkRoute += one.chainOkRoute
    result.chainBlind += one.chainBlind
    result.unlistedKey += one.unlistedKey
    result.maxGap = Math.max(result.maxGap, one.maxGap)
    for (let i = 0; i < one.missing; i++) bump(missing, rel)
    for (let i = 0; i < one.indirect.length; i++) bump(indirect, rel)
    for (const v of one.illegal) illegal.push(`${rel} = '${v}'`)
    for (const u of one.unreadable) unreadable.push(`${rel}: ${u}`)
    for (const p of one.chainMismatch) result.chainMismatch.push(p)
  }

  /* 判定域非空：锚点、对象、已合法三类都要达到规模下限，否则下面的包含断言是空集自证 */
  check(result.anchors >= 120 && result.objects >= 120 && result.legal >= 60, `夹具判定域非空且已覆盖合法形态（锚点 ${result.anchors} / 造数对象 ${result.objects} / 带合法链身份 ${result.legal}）`)
  check(unreadable.length === 0, `每个锚点都读到了 .values(...) 造数点（读不到 ${unreadable.length}：${unreadable.slice(0, 3).join('、') || '无'}）`)
  check(result.maxGap <= VALUES_GAP_LIMIT, `锚点到 .values( 的字符间距在上限内，窗口没有随语句被折开而漏读（实测最大 ${result.maxGap} ≤ ${VALUES_GAP_LIMIT}）`)

  // 非法字面量恒判红，不给基线入口：缺键还能说「历史欠账」，写了 easy|route 之外的值说明作者
  // 以为这个字段是自由文本，而链身份判定对它一律抛错（'declare' 就是这个形状，实拍到过）。
  check(illegal.length === 0, `夹具的链身份取值只能是 easy|route（非法 ${illegal.length}：${illegal.slice(0, 4).join('、') || '无'}）`)

  /* 真源可用闸：名单解析失败或模板目录读空，会让下面那枚同构判定静默退化成「什么都不判」——
   * 读者看到的是零违规，实际是闸空转，比判红更坏。两侧成员数当场回显并各设下限，任一侧塌掉即红。
   * easy 侧硬钉 3 条：退场名单增删必须同步这里，漏改就是把「清单与探针各说一套」留在树里。 */
  check(CHAIN_INDEX.easy.size === 3 && CHAIN_INDEX.pro.size >= 12, `在册链归属的模板键真源可用（退场名单 ${CHAIN_INDEX.easy.size} 条 / 出厂专业模板 ${CHAIN_INDEX.pro.size} 份）`)

  /* 同构闸：键的在册链归属必须等于声明的链身份，两侧都得是字面量才判。
   * 规模下限不是装饰：全域若退化成「没有一枚双字面量站点」，这条会空转成真。route 侧单独设下限，
   * 是因为专业模板名（quick-video / mengbao-episode / video-plan…）本身不带链前缀，只按前缀判会整族落进
   * 「不判」档、闸实际只覆盖 easy 侧；按在册名单判之后，route 侧才有真实站点可咬。 */
  check(result.chainMismatch.length === 0 && result.chainOk >= 60 && result.chainOkRoute >= 40, `模板键的在册链归属与声明的链身份同构（一致 ${result.chainOk} ≥ 60，其中 route 侧 ${result.chainOkRoute} ≥ 40 · 违规 ${result.chainMismatch.length}：${result.chainMismatch.slice(0, 3).join('、') || '无'}；不判面 = 键非字面量 ${result.chainBlind} + 不在册夹具名 ${result.unlistedKey}）`)

  // 已补齐的夹具：不得靠棘轮「增量」才发现回退，键缺失或值非法都直接判红
  const regressed = MUST_DECLARE.filter((rel) => (missing[rel] ?? 0) > 0 || files.some((abs) => relative(SERVER_SCRIPTS, abs).split('\\').join('/') === rel && scanFixtureChainIdentity(lexSource(readFileSync(abs, 'utf8')).code).illegal.length > 0))
  check(regressed.length === 0, `已修的夹具始终带合法链身份（回退：${regressed.join('、') || '无'}；清单 ${MUST_DECLARE.length} 件）`)

  /* 棘轮：逐文件超基线即红，基线外新命中同样红（新增夹具必须显式声明链身份） */
  const grown = Object.entries(missing)
    .filter(([f, n]) => n > (MISSING_BASELINE[f] ?? 0))
    .map(([f, n]) => `${f} ${n}>${MISSING_BASELINE[f] ?? 0}`)
  check(grown.length === 0, `缺链身份的夹具不超过逐文件基线（超出 ${grown.length}：${grown.slice(0, 4).join('、') || '无'}；实得 ${result.missing} 条 / 基线 ${sum(MISSING_BASELINE)} 条）`)
  const indGrown = Object.entries(indirect)
    .filter(([f, n]) => n > (INDIRECT_BASELINE[f] ?? 0))
    .map(([f, n]) => `${f} ${n}>${INDIRECT_BASELINE[f] ?? 0}`)
  check(indGrown.length === 0, `链身份取自变量/三元的静态不可判条目不超基线（超出 ${indGrown.length}：${indGrown.join('、') || '无'}；实得 ${sum(indirect)} 条）`)
  const freed = sum(MISSING_BASELINE) - result.missing
  /* 预留位（成因见 MISSING_BASELINE 上方注释）会长期占掉一格富余，混在下调提示里就会被读成「有活没干完」。
   * 这里按净值分流：真欠账被清才提示下调；差额全属预留位就说明成因，措辞里带上它该随哪件事一起消失。 */
  const reservedSlack = RESERVED_BASELINE.reduce((a, f) => a + (MISSING_BASELINE[f] ?? 0) - (missing[f] ?? 0), 0)
  if (freed - reservedSlack > 0) console.log(`提示：缺链身份夹具已低于基线 ${freed - reservedSlack} 条（不计预留位），可下调 MISSING_BASELINE（本提示不判红）`)
  else if (reservedSlack > 0) console.log(`说明：基线富余 ${reservedSlack} 条全部来自预留位（${RESERVED_BASELINE.join('、')}）——那件的链身份已在别线工作树里补齐、尚未落进 HEAD，成因与删除条件见 MISSING_BASELINE 上方注释（本说明不判红）`)

  /* 被排除的本节自身：合成夹具的分类读数钉死，排除面不变成自由通道——往本节源码里加真实造数夹具，
   * 或把合成样例改成别的形状，都会先在这里对不上账
   * （合成样例现为 13 枚：合法 10 / 缺键 3 / 非法 1；同构面 一致 1（route 侧） / 违规 2 / 键不判 1 / 不在册 6） */
  const self = scanFixtureChainIdentity(lexSource(readFileSync(join(SERVER_SCRIPTS, 'probes', 'arch', 'fixture-chain-identity.ts'), 'utf8')).code)
  check(self.anchors === 13 && self.legal === 10 && self.missing === 3 && self.illegal.length === 1 && self.unreadable.length === 0 && self.chainOk === 1 && self.chainOkRoute === 1 && self.chainMismatch.length === 2 && self.chainBlind === 1 && self.unlistedKey === 6, `本节排除的合成夹具读数未变（锚点${self.anchors}/合法${self.legal}/缺键${self.missing}/非法${self.illegal.length}/读不到${self.unreadable.length}；同构 一致${self.chainOk}（route 侧${self.chainOkRoute}）/违规${self.chainMismatch.length}/键不判${self.chainBlind}/不在册${self.unlistedKey}）`)

  /* 判定式自证：四类输入各判各的，且三种「换写法就换结论」的翻转都被钉住 */
  const clean = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ projectId: 1, templateKey: 'x', chainKind: 'route', status: 'running' })`)
  check(clean.anchors === 1 && clean.objects === 1 && clean.legal === 1 && clean.missing === 0 && clean.illegal.length === 0, `判定式对带合法链身份的夹具判为干净（实得 锚点${clean.anchors}/合法${clean.legal}/缺键${clean.missing}/非法${clean.illegal.length}）`)
  const noKey = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ projectId: 1, templateKey: 'x', status: 'running' })`)
  check(noKey.missing === 1 && noKey.legal === 0, `判定式对缺链身份的夹具计数（实得 缺键${noKey.missing}/合法${noKey.legal}）`)
  const badValue = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ templateKey: 'x', chainKind: 'declare' })`)
  check(badValue.illegal.length === 1 && badValue.illegal[0] === 'declare' && badValue.missing === 0, `判定式把非法链身份值单独计数，不混进缺键档（实得 ${badValue.illegal.join('/') || '无'}）`)
  const mixedArray = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values([{ templateKey: 'a', chainKind: 'route' }, { templateKey: 'b' }])`)
  check(mixedArray.objects === 2 && mixedArray.legal === 1 && mixedArray.missing === 1, `数组批量造数按对象逐条判，同批另一条带链身份不能顶替（实得 对象${mixedArray.objects}/合法${mixedArray.legal}/缺键${mixedArray.missing}）`)

  /* 同构判定自证：两个方向都要咬、两类不判面都不许咬、违规必须回显到站点行（折行写法顺带钉住行号取法与窗口一致）。
   * 样例键全部取在册真源里的真实模板名，不用不在册的名字凑——自证走的必须是产品实际生效的那份判定。 */
  const flipEasy = scanFixtureChainIdentity(`await db\n  .insert(pipelineRuns)\n  .values({\n    projectId: 1,\n    templateKey: 'easy-dialogue',\n    chainKind: 'route',\n  })`, 'probe-x.ts')
  const flipRoute = scanFixtureChainIdentity(`db.insert(pipelineRuns).values({ templateKey: 'quick-video', chainKind: 'easy' })`, 'probe-y.ts')
  const okRoute = scanFixtureChainIdentity(`db.insert(pipelineRuns).values({ templateKey: 'mengbao-episode', chainKind: 'route' })`)
  const keyIndirect = scanFixtureChainIdentity(`db.insert(pipelineRuns).values({ projectId, templateKey, chainKind: 'easy' })`)
  const synthKey = scanFixtureChainIdentity(`db.insert(pipelineRuns).values({ templateKey: 'tpl-mixed', chainKind: 'route' })`)
  check(
    flipEasy.chainMismatch.length === 1 && (flipEasy.chainMismatch[0] ?? '').includes('probe-x.ts:3') && (flipEasy.chainMismatch[0] ?? '').includes("键='easy-dialogue'") && (flipEasy.chainMismatch[0] ?? '').includes("在册链='easy'") && (flipEasy.chainMismatch[0] ?? '').includes("声明链='route'") && flipEasy.chainOk === 0 && flipRoute.chainMismatch.length === 1 && (flipRoute.chainMismatch[0] ?? '').includes('probe-y.ts:1') && (flipRoute.chainMismatch[0] ?? '').includes("键='quick-video'") && (flipRoute.chainMismatch[0] ?? '').includes("在册链='route'") && (flipRoute.chainMismatch[0] ?? '').includes("声明链='easy'") && flipRoute.chainOkRoute === 0 && okRoute.chainOk === 1 && okRoute.chainOkRoute === 1 && okRoute.chainMismatch.length === 0 && keyIndirect.chainBlind === 1 && keyIndirect.chainMismatch.length === 0 && keyIndirect.chainOk === 0 && synthKey.unlistedKey === 1 && synthKey.chainMismatch.length === 0,
    `在册链归属判定双向都咬、不判面不误伤、违规回显指到站点行（退场名单键配 route → ${flipEasy.chainMismatch[0] ?? '未判红'}；专业模板键配 easy → ${flipRoute.chainMismatch[0] ?? '未判红'}；专业键配 route 一致 ${okRoute.chainOkRoute}；键取自变量不判 ${keyIndirect.chainBlind}；不在册夹具名不判 ${synthKey.unlistedKey}）`,
  )

  // 折行不变量：同一夹具单行写与折成 22 行写，判定必须一模一样（窗口按字符距离取）
  const oneLine = `await db\n  .insert(pipelineRuns)\n  .values({ projectId: 1, templateKey: 'x', chainKind: 'route', status: 'running', input: '{}' })\n  .returning()`
  const folded = `await db\n  .insert(pipelineRuns)\n  .values({\n${Array.from({ length: 22 }, (_, i) => `    k${i}: ${i},`).join('\n')}\n    projectId: 1,\n    templateKey: 'x',\n    chainKind: 'route',\n    status: 'running',\n    input: '{}',\n  })\n  .returning()`
  const a = scanFixtureChainIdentity(oneLine)
  const b = scanFixtureChainIdentity(folded)
  check(a.objects === 1 && a.legal === 1 && b.objects === 1 && b.legal === 1 && b.maxGap === a.maxGap, `同一条夹具折行后判定不翻转（单行 合法${a.legal}/缺键${a.missing} vs 折行 合法${b.legal}/缺键${b.missing}）`)
  const foldedMissing = scanFixtureChainIdentity(folded.replace("    chainKind: 'route',\n", ''))
  check(foldedMissing.missing === 1 && foldedMissing.legal === 0, `缺键判定同样不随折行翻转（实得 缺键${foldedMissing.missing}/合法${foldedMissing.legal}）`)

  // 注释不是契约：values 里没有链身份，注释里写得再满也判缺
  const commentOnly = scanFixtureChainIdentity(lexSource(`// chainKind: 'route'\ndb.insert(pipelineRuns).values({ projectId: 1, templateKey: 'x' })`).code)
  check(commentOnly.missing === 1, `注释里的链身份不算声明（实得 缺键${commentOnly.missing}/合法${commentOnly.legal}）`)

  // 限定写法必须在域内：病灶就写在 insert(schema.pipelineRuns) 上
  const qualified = scanFixtureChainIdentity(`db.insert(schema.pipelineRuns).values({ templateKey: 'x', chainKind: 'route' })`)
  check(qualified.anchors === 1 && qualified.legal === 1, `带限定名写法的插入夹具同样入判定域（实得 锚点${qualified.anchors}/合法${qualified.legal}）`)

  // 域外负例：链身份只在内存对象上出现的用例（在册的非法值抛错针）不得被本节误读成夹具
  const inMemory = scanFixtureChainIdentity(`const r = actionChainOf({ templateKey: 'easy-video', chainKind: 'broken' })`)
  check(inMemory.anchors === 0 && inMemory.objects === 0 && inMemory.illegal.length === 0, `非插入形态的 chainKind 不入判定域（实得 锚点${inMemory.anchors}/非法${inMemory.illegal.length}）`)
}
