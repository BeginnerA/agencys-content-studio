/**
 * 夹具链身份节——由 probe-arch.ts 的规则十三调用，钉「探针造数必须显式声明运行链身份」。
 *
 * 要拦的漂移形状：夹具直接 insert 运行行时不写 chain_kind，或写了一个不在 easy|route 里的值
 * （本轮实拍到的就是一枚 `chainKind: 'declare'`）。运行时真源是「启动期存量回填之后全表无
 * chain_kind=NULL」，而链身份判定 actionChainOf 对缺值与非法值一律抛错——这条抛错是被在册探针
 * 钉死的契约（NULL 不得静默降级为通用链），不是缺陷。两者相叠的后果是夹具造出了生产形态里不可能
 * 存在的 run：任何按链身份判定的写面闸先在它身上抛错，于是一次 PATCH 得到 400、一次门禁触发得到 400，
 * 而被测功能本身没坏；更坏的一种是抛错发生在探针正文里，整节中止后该节断言数归零——
 * 全表看起来只是「少了几行」，实际是覆盖塌方。
 *
 * 判定域按源码文本取，本节不起数据库运行时：锚点 = insert(pipelineRuns) 或带限定名的
 * insert(schema.pipelineRuns)（漏掉限定写法就会漏掉本轮那处病灶），取锚点后第一个
 * .values(...) 平衡括号区间，再按顶层对象字面量逐个判——数组批量造数形态下，
 * 同批里另一条带了链身份不能替这条过关。识别窗口按字符距离推进，不按行数取：
 * 格式化会把一条语句折成任意行数，按行取窗时同一条夹具会在折行前后得到不同判定，判据随格式化翻转。
 *
 * 存量缺链身份的夹具按本仓棘轮形登记为「只减不增」的逐文件基线（见 MISSING_BASELINE）：
 * 基线外的文件出现命中即红，基线内超过原值也即红；非法字面量不给基线入口、恒判红。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT, type Checker } from '../../probe-lib'
import { lexSource } from '../../lex-source'

const SERVER_SCRIPTS = join(REPO_ROOT, 'apps', 'server', 'scripts')

/** 链身份的合法取值，与服务端 pipeline/chain.ts 的判定分支一一对应（route 在实现里叫 pro） */
const LEGAL_CHAIN_KINDS = new Set(['easy', 'route'])

/** 锚点到 .values( 的字符间距上限：实测最大 14，超窗说明两侧被拆开、判据已读不到造数点 */
const VALUES_GAP_LIMIT = 400

/**
 * 本节自身不入扫描域：文末「判定式自证」用的合成夹具写在源码里，它们喂的是判定式而非数据库，
 * 计入存量会把缺键档与非法档（恒零闸）先判红。排除按完整相对路径精确匹配，不用目录前缀；
 * 自身的合成读数由 SELF_SAMPLE 那枚针钉死，往本节里塞真实造数夹具同样会被那条判红。
 */
const SELF = 'probes/arch/fixture-chain-identity.ts'

/** 本轮已修好的夹具：它们的 values 必须始终带合法链身份，永不入基线（回退即红，不等棘轮发现增量） */
const MUST_DECLARE = ['probe-m10.ts', 'probe-m21.ts', 'probe-http-error.ts', 'probes/m74/bootstrap.ts', 'probes/merge-audio/live-audio-declare.ts'] as const

/** 存量缺 chainKind 的夹具基线（按文件计命中条数，只减不增；清空的条目可下调） */
const MISSING_BASELINE: Record<string, number> = {
  'autoheal-core.ts': 1,
  'bench-stress.ts': 1,
  'probe-action-dispatch.ts': 2,
  'probe-bgm-library.ts': 1,
  'probe-bgm-mood.ts': 1,
  'probe-bgm-slot.ts': 2,
  'probe-canvas-resume.ts': 1,
  'probe-continuity-doc-share.ts': 2,
  'probe-kit-resilience.ts': 1,
  'probe-m12.ts': 1,
  'probe-m17.ts': 1,
  'probe-m23.ts': 7,
  'probe-m24.ts': 2,
  'probe-m25.ts': 2,
  'probe-m27.ts': 4,
  'probe-m34.ts': 1,
  'probe-m35.ts': 1,
  'probe-m37.ts': 1,
  'probe-m4.ts': 2,
  'probe-m40.ts': 1,
  'probe-m48.ts': 1,
  'probe-m50.ts': 1,
  'probe-m51.ts': 7,
  'probe-m66.ts': 1,
  'probe-m67.ts': 1,
  'probe-m69.ts': 3,
  'probe-m79.ts': 5,
  'probe-m9.ts': 1,
  'probe-p1-fix.ts': 2,
  'probe-precision-rework.ts': 1,
  'probe-research-pack.ts': 2,
  'probe-run-recovery.ts': 1,
  'probe-stats-compare.ts': 2,
  'probes/m19/sfx.ts': 1,
  'probes/m42/review-api.ts': 1,
  'probes/m70/fixtures.ts': 2,
  'probes/m70/lifecycle.ts': 1,
  'probes/m70/resume.ts': 1,
  'probes/m70/run-binding.ts': 2,
  'probes/m70/sources.ts': 1,
  'probes/m71/bootstrap.ts': 1,
  'probes/m71/metadata.ts': 1,
  'probes/m72/bootstrap.ts': 1,
  'probes/m73/bootstrap.ts': 1,
  'probes/m73/endpoints.ts': 1,
  'probes/m73/service.ts': 1,
}

/** 链身份键在位但取值来自变量/三元（静态不可判）的存量条目，同样只减不增 */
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
}

/** 判定式：喂一段（已抹注释的）源码文本，返回其中运行行夹具的链身份形态分类 */
export function scanFixtureChainIdentity(code: string): FixtureScanResult {
  const out: FixtureScanResult = { anchors: 0, objects: 0, legal: 0, missing: 0, indirect: [], illegal: [], unreadable: [], maxGap: 0 }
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
    for (const obj of topLevelObjects(span)) {
      out.objects++
      if (!/(^|[{,\s])chainKind\s*:/.test(obj)) {
        out.missing++
        continue
      }
      const lit = /chainKind\s*:\s*(['"])([^'"]*)\1/.exec(obj)
      if (!lit) out.indirect.push(obj.replace(/\s+/g, ' ').slice(0, 60))
      else if (!LEGAL_CHAIN_KINDS.has(lit[2]!)) out.illegal.push(lit[2]!)
      else out.legal++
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

/** 取区间内的顶层对象字面量（数组批量造数会给出多枚，逐条判而不是整批判） */
function topLevelObjects(src: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = -1
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '{') {
      if (depth === 0) start = i
      depth++
    } else if (c === '}') {
      depth--
      if (depth === 0 && start >= 0) out.push(src.slice(start, i + 1))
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
  const result: FixtureScanResult = { anchors: 0, objects: 0, legal: 0, missing: 0, indirect: [], illegal: [], unreadable: [], maxGap: 0 }

  for (const abs of files) {
    const rel = relative(SERVER_SCRIPTS, abs).split('\\').join('/')
    if (rel === SELF) continue
    const one = scanFixtureChainIdentity(lexSource(readFileSync(abs, 'utf8')).code)
    result.anchors += one.anchors
    result.objects += one.objects
    result.legal += one.legal
    result.missing += one.missing
    result.maxGap = Math.max(result.maxGap, one.maxGap)
    for (let i = 0; i < one.missing; i++) bump(missing, rel)
    for (let i = 0; i < one.indirect.length; i++) bump(indirect, rel)
    for (const v of one.illegal) illegal.push(`${rel} = '${v}'`)
    for (const u of one.unreadable) unreadable.push(`${rel}: ${u}`)
  }

  /* 判定域非空：锚点、对象、已合法三类都要达到规模下限，否则下面的包含断言是空集自证 */
  check(result.anchors >= 120 && result.objects >= 120 && result.legal >= 60, `夹具判定域非空且已覆盖合法形态（锚点 ${result.anchors} / 造数对象 ${result.objects} / 带合法链身份 ${result.legal}）`)
  check(unreadable.length === 0, `每个锚点都读到了 .values(...) 造数点（读不到 ${unreadable.length}：${unreadable.slice(0, 3).join('、') || '无'}）`)
  check(result.maxGap <= VALUES_GAP_LIMIT, `锚点到 .values( 的字符间距在上限内，窗口没有随语句被折开而漏读（实测最大 ${result.maxGap} ≤ ${VALUES_GAP_LIMIT}）`)

  // 非法字面量恒判红，不给基线入口：缺键还能说「历史欠账」，写了 easy|route 之外的值说明作者
  // 以为这个字段是自由文本，而链身份判定对它一律抛错——本轮 5 枚判红里就有一枚是这个形状。
  check(illegal.length === 0, `夹具的链身份取值只能是 easy|route（非法 ${illegal.length}：${illegal.slice(0, 4).join('、') || '无'}）`)

  // 本轮修好的夹具：不得靠棘轮「增量」才发现回退，键缺失或值非法都直接判红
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
  if (freed > 0) console.log(`提示：缺链身份夹具已低于基线 ${freed} 条，可下调 MISSING_BASELINE（本提示不判红）`)

  /* 被排除的本节自身：合成夹具的分类读数钉死，排除面不变成自由通道——往本节源码里加真实造数夹具，
   * 或把合成样例改成别的形状，都会先在这里对不上账（合成样例现为 8 枚：合法 5 / 缺键 3 / 非法 1） */
  const self = scanFixtureChainIdentity(lexSource(readFileSync(join(SERVER_SCRIPTS, 'probes', 'arch', 'fixture-chain-identity.ts'), 'utf8')).code)
  check(self.anchors === 8 && self.legal === 5 && self.missing === 3 && self.illegal.length === 1 && self.unreadable.length === 0, `本节排除的合成夹具读数未变（锚点${self.anchors}/合法${self.legal}/缺键${self.missing}/非法${self.illegal.length}/读不到${self.unreadable.length}）`)

  /* 判定式自证：四类输入各判各的，且三种「换写法就换结论」的翻转都被钉住 */
  const clean = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ projectId: 1, templateKey: 'x', chainKind: 'route', status: 'running' })`)
  check(clean.anchors === 1 && clean.objects === 1 && clean.legal === 1 && clean.missing === 0 && clean.illegal.length === 0, `判定式对带合法链身份的夹具判为干净（实得 锚点${clean.anchors}/合法${clean.legal}/缺键${clean.missing}/非法${clean.illegal.length}）`)
  const noKey = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ projectId: 1, templateKey: 'x', status: 'running' })`)
  check(noKey.missing === 1 && noKey.legal === 0, `判定式对缺链身份的夹具计数（实得 缺键${noKey.missing}/合法${noKey.legal}）`)
  const badValue = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values({ templateKey: 'x', chainKind: 'declare' })`)
  check(badValue.illegal.length === 1 && badValue.illegal[0] === 'declare' && badValue.missing === 0, `判定式把非法链身份值单独计数，不混进缺键档（实得 ${badValue.illegal.join('/') || '无'}）`)
  const mixedArray = scanFixtureChainIdentity(`await db.insert(pipelineRuns).values([{ templateKey: 'a', chainKind: 'route' }, { templateKey: 'b' }])`)
  check(mixedArray.objects === 2 && mixedArray.legal === 1 && mixedArray.missing === 1, `数组批量造数按对象逐条判，同批另一条带链身份不能顶替（实得 对象${mixedArray.objects}/合法${mixedArray.legal}/缺键${mixedArray.missing}）`)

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

  // 限定写法必须在域内：本轮病灶就写在 insert(schema.pipelineRuns) 上
  const qualified = scanFixtureChainIdentity(`db.insert(schema.pipelineRuns).values({ templateKey: 'x', chainKind: 'route' })`)
  check(qualified.anchors === 1 && qualified.legal === 1, `带限定名写法的插入夹具同样入判定域（实得 锚点${qualified.anchors}/合法${qualified.legal}）`)

  // 域外负例：链身份只在内存对象上出现的用例（在册的非法值抛错针）不得被本节误读成夹具
  const inMemory = scanFixtureChainIdentity(`const r = actionChainOf({ templateKey: 'easy-video', chainKind: 'broken' })`)
  check(inMemory.anchors === 0 && inMemory.objects === 0 && inMemory.illegal.length === 0, `非插入形态的 chainKind 不入判定域（实得 锚点${inMemory.anchors}/非法${inMemory.illegal.length}）`)
}
