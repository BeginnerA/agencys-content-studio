/**
 * 探针公共库——被大探针拆分后的薄入口复用。
 *
 * 提供三件套：
 *   - isolatedEnv(tag, opts)：临时目录隔离（必须在任何 src 模块加载前调用）
 *   - makeChecker(log)：PASS/FAIL 断言计数闭包（与原各探针 check 语义逐字一致）
 *   - runSections(cfg)：--section 派发 + 汇总 + 退出码 + 临时目录清理
 *
 * 另外导出探针绿态谓词 probeIsGreen / 判红原因 probeFailReasons / 退码噪声谓词 isExitNoise：统一
 * runner 的逐行标记、fail-fast、最终退出码与本库汇总表的总计行共用同一判定（零断言与非零退出码都算判红）；
 * 「已跑出的断言零失败却非零退出码」是否算噪声也只由 isExitNoise 定义，顶层 runner 与嵌套 helper 各自都不重写一份。
 * 嵌套子探针（大探针里跑前序探针）用 runSubProbeWithRerun，退码噪声的复跑规则也只有一处实现。
 *
 * 设计约束：本库只做「与断言内容无关」的机械部分。各探针入口先 makeChecker 得到
 * 贯穿 registry 与全部分节的唯一 checker，节模块 runner 闭包捕获同一 checker.check，
 * 因此拆分前后 PASS/FAIL 文案与总数逐字不变、退出码语义不变。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Logger } from '../src/logger'
import { lexSource } from './lex-source'

const LIB_HERE = dirname(fileURLToPath(import.meta.url))
/** apps/server/scripts -> 仓库根 */
export const REPO_ROOT = resolve(LIB_HERE, '..', '..', '..')

/**
 * 引号无关的字面量正则片段：来源形态扫描共用这一份，不各自另贴。
 *
 * 为什么需要：按 `'…'` 写死的字面量正则在一次格式化（单引号 → 双引号）后静默落空，
 * 台账类探针会把已识别的条目掉回未覆盖而不报错；引号种类属于写法，不是判定语义。
 * 本片段让 `'…'`、`"…"`、`` `…` `` 三种写法等价，本体按参数再收窄。
 *
 * 用法：拼进 RegExp 源串，恰贡献 1 个捕获组（字面量本体，不含引号）。
 * @param body 本体正则源；默认匹配不含任何引号字符的非空串
 */
export function quotedSource(body = `[^'"\`]+`): string {
  return `['"\`](${body})['"\`]`
}

/**
 * 对抗针夹具：把源码里单/双引号字符串的定界符换成另一种引号（模板字面量、含目标引号、
 * 反斜杠或模板插值的条目不翻），用于证明源码形态扫描对引号写法不敏感。
 * 返回翻转后的源码与实际翻转条数（0 条时应判针无效）。
 */
export function flipStringQuotes(src: string, to: '"' | '`' = '"'): { src: string; flipped: number } {
  const chars = src.split('')
  const tokens = lexSource(src).strings
  const ranges = tokens.map((t) => [t.start, t.start + t.content.length + 1] as const)
  let flipped = 0
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    // 模板字面量不翻：其 content 含 ${} 插值代码，翻转定界符会把插值里的真实字符串一起改坏；
    // 请求/声明扫描本就认模板字面量，翻面针只需覆盖单/双引号之间的互换。
    if (src[token.start] === '`') continue
    // 与其它 token 范围重叠（嵌套模板/插值内的字符串）的条目不翻：词典把嵌套模板的收尾引号
    // 误当字符串边界时，翻它会改坏外层结构。顶层普通字面量从不重叠，跳过它们不失针。
    const [start, end] = ranges[i]!
    if (ranges.some(([s, e], j) => j !== i && s < end && start < e)) continue
    if (token.content.includes(to) || token.content.includes('\\')) continue
    if (to === '`' && token.content.includes('${')) continue
    chars[start] = to
    chars[end] = to
    flipped += 1
  }
  return { src: chars.join(''), flipped }
}

export interface IsolatedEnvResult {
  /** 本次运行的一次性临时根目录 */
  tmp: string
  /** 收尾清理（Windows libsql 句柄占用时静默跳过，下次运行自动收敛） */
  cleanup: () => void
}

export const PROBE_PID_SENTINEL = '.acs-probe.pid'
const PID_SENTINEL = PROBE_PID_SENTINEL

/** 在本探针临时根目录写入 PID 哨兵，供并行扫描判定「该目录是否属于存活探针进程」。写失败不致命（退化为 mtime 保护）。 */
export function writeProbePidSentinel(dir: string): void {
  try {
    writeFileSync(join(dir, PID_SENTINEL), String(process.pid), 'utf8')
  } catch {
    /* 哨兵写失败 → 由 probeDirIsLive 的 mtime 宽限兜底 */
  }
}

export interface ProbeScratchDir {
  dir: string
  release: () => void
}

/**
 * 探针二级 scratch 目录工厂：目录名复用 PROBE_TMP_PREFIX 落入既有 sweep 命名空间，
 * 建后立即写 PID 哨兵（并行清扫据此判活，不依赖 mtime 宽限）；release 失败静默留待既有 sweep 收敛。
 */
export function createProbeScratchDir(tag: string, opts?: { maxRetries?: number; retryDelay?: number }): ProbeScratchDir {
  const safeTag = tag.trim().replace(/[^A-Za-z0-9_-]+/g, '-') || 'scratch'
  const dir = mkdtempSync(join(tmpdir(), `${PROBE_TMP_PREFIX}scratch-${safeTag}-`))
  writeProbePidSentinel(dir)
  return {
    dir,
    release: () => {
      try {
        rmSync(dir, {
          recursive: true,
          force: true,
          ...(opts?.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
          ...(opts?.retryDelay !== undefined ? { retryDelay: opts.retryDelay } : {}),
        })
      } catch {
        /* 句柄占用（Windows）→ 留在探针命名空间，下次 sweep 自动收敛 */
      }
    },
  }
}

/** 判定某 acs-probe-* 目录是否正被存活探针进程使用：优先读 PID 哨兵（进程存活→true）；
 *  无哨兵（迁移前历史残留）→ 5 分钟 mtime 宽限避开「刚建尚未写哨兵」竞态，逾期视为孤儿可清；读异常→保守 true。 */
function probeDirIsLive(dir: string): boolean {
  const pidFile = join(dir, PID_SENTINEL)
  try {
    if (existsSync(pidFile)) {
      const pid = parseInt(readFileSync(pidFile, 'utf8').trim(), 10)
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        } // 信号 0 仅探活；已退出 → 可清
      }
      return false
    }
  } catch {
    return true
  }
  try {
    return Date.now() - statSync(dir).mtimeMs < 5 * 60 * 1000
  } catch {
    return true
  }
}

/**
 * 迁移目录内全部 drizzle 产物（SQL 与 meta 记账）的仓库相对路径，以磁盘为准。
 * Why: 探针夹具用 `git ls-files` 复制迁移，而 `_journal.json` 会登记最新一条迁移；
 * 新生成的迁移在提交前尚未被 git 跟踪，只复制已跟踪文件会让 migrate 在临时目录里
 * 找不到 journal 指向的 SQL 文件而整体失败（提交后同一函数结果不变，无需再逐里程碑补文件名）。
 */
export function localMigrationPaths(): string[] {
  const prefix = 'apps/server/drizzle'
  const dir = join(REPO_ROOT, prefix)
  const paths: string[] = []
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.sql')) paths.push(`${prefix}/${name}`)
  }
  const metaDir = join(dir, 'meta')
  if (existsSync(metaDir)) {
    for (const name of readdirSync(metaDir)) paths.push(`${prefix}/meta/${name}`)
  }
  return paths
}

/** 全部探针临时目录共用的命名空间前缀；isolatedEnv 在其后追加本次运行的标签。 */
export const PROBE_TMP_PREFIX = 'acs-probe-'

/**
 * 清理历史残留的探针临时目录：扫描范围是整个 `acs-probe-` 命名空间，而不是调用方自己的标签前缀。
 * 只按同名前缀清扫会留下永久垃圾——探针改名或换标签之后，旧标签目录再没有任何调用会去清它。
 * 扩大范围的安全性完全由活性判定承担：目录内带存活 PID 哨兵的保留（并行/嵌套子探针各自建目录、
 * 各自写哨兵），无哨兵的历史目录有 5 分钟 mtime 宽限（避开「刚建尚未写哨兵」的竞态）后才视为孤儿，
 * 读异常一律保守保留；Windows 下句柄占用导致删除失败也只是留到下次。
 * @param callerPrefix 调用方本次使用的目录前缀，必须落在探针命名空间内——不在其中说明它清的不是
 *   探针目录，本函数不接受替它做全局清扫。
 */
export function sweepStaleProbeTempDirs(callerPrefix: string): void {
  if (!callerPrefix.startsWith(PROBE_TMP_PREFIX)) return
  const root = tmpdir()
  for (const name of readdirSync(root)) {
    if (!name.startsWith(PROBE_TMP_PREFIX)) continue
    const dir = join(root, name)
    if (probeDirIsLive(dir)) continue // 存活并行探针 → 跳过
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 句柄占用（Windows libsql）→ 下次运行自动收敛 */
    }
  }
}

/**
 * 设置隔离环境：CSTUDIO_DATA / CSTUDIO_WORKSPACE 指向一次性临时目录（独立 studio.db + workspace）。
 * CSTUDIO_ROOT 仍指向仓库根 —— 模板/提示词解析依赖它，且 src/env.ts 会从仓库根加载 `.env`
 * （既有变量不覆盖）。因此隔离的是「数据与工作区」，不是整个仓库：探针必须自带全部外部输入，
 * 不得读取仓库内真实配置/密钥，也不得写入真实 workspace。
 * ⚠ 必须在任何 src 模块动态 import 之前调用（env 单例在首次加载时固化）。
 * @param tag 临时目录前缀标签（如 'm19' → `acs-probe-m19-`），保持与各探针历史前缀一致
 * @param opts.bridge 需要复用真实 workspace 子目录时的 junction 桥接（零拷贝，失败回退递归拷贝）。
 *   注意：junction 不是只读视图，写入会直接落到真实 workspace；桥接子目录只能读。
 */
/**
 * 清扫真仓 workspace/templates/ 下的桥接模板残渣：junction 桥接的探针经真实入口注册的自建模板
 * 直接落在真仓；进程被 kill/崩溃时 runSections 的 finally 清理不会执行，残渣留在出厂目录里
 * 污染 validate:templates 计数。残渣文件名统一由 bridgedResidueTemplateKey 生成，内嵌写入进程 PID：
 * 只回收 PID 已不存活的件——并行起跑的探针不会互删彼此仍在用的模板；普通模板（含用户自起名
 * probe- 开头的件）不带该前缀，永不匹配。幂等：目录缺失、无残渣、句柄占用均静默收敛。
 */
export const BRIDGED_RESIDUE_PREFIX = 'acs-probe-residue-'
export const RESIDUE_FILE_RE = /^acs-probe-residue-(\d+)-[\w-]+\.ya?ml$/

/** 桥接模板残渣的统一命名：探针注册到真仓的自建模板必须用本函数产出的 key，入口清扫才收得回 */
export function bridgedResidueTemplateKey(tag: string): string {
  return `${BRIDGED_RESIDUE_PREFIX}${process.pid}-${tag}`
}

export function sweepBridgedTemplateResidue(): void {
  const dir = join(REPO_ROOT, 'workspace', 'templates')
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const m = RESIDUE_FILE_RE.exec(name)
    if (!m) continue
    try {
      process.kill(Number(m[1]), 0) // 信号 0 仅探活：写入进程仍在跑 → 这不是残渣，放行
      continue
    } catch {
      /* 已退出 → 上次被杀/崩溃的遗留，回收 */
    }
    try {
      rmSync(join(dir, name), { force: true })
    } catch {
      /* Windows 句柄占用 → 下次入口清扫再收敛 */
    }
  }
}

export function isolatedEnv(tag: string, opts?: { bridge?: Array<'templates' | 'prompts'> }): IsolatedEnvResult {
  const prefix = `${PROBE_TMP_PREFIX}${tag}-`
  // 清理命名空间内的历史残留（跳过存活并行探针目录，避免并行下互删 SQLite 库）
  sweepStaleProbeTempDirs(prefix)
  // 真仓桥接模板残渣的入口清扫：只收已死进程留下的 acs-probe-residue- 件，存活并行探针的模板不碰
  sweepBridgedTemplateResidue()
  const tmp = mkdtempSync(join(tmpdir(), prefix))
  writeProbePidSentinel(tmp)
  process.env.CSTUDIO_ROOT = REPO_ROOT
  process.env.CSTUDIO_DATA = join(tmp, 'data')
  process.env.CSTUDIO_WORKSPACE = join(tmp, 'workspace')
  mkdirSync(process.env.CSTUDIO_DATA, { recursive: true })
  mkdirSync(process.env.CSTUDIO_WORKSPACE, { recursive: true })
  for (const sub of opts?.bridge ?? []) {
    const real = join(REPO_ROOT, 'workspace', sub)
    const link = join(process.env.CSTUDIO_WORKSPACE, sub)
    if (existsSync(link) || !existsSync(real)) continue
    try {
      symlinkSync(real, link, 'junction')
    } catch {
      cpSync(real, link, { recursive: true })
    }
  }
  return {
    tmp,
    cleanup: () => {
      try {
        rmSync(tmp, { recursive: true, force: true })
      } catch {
        console.log(`临时目录未完全清理（Windows libsql 句柄；下次运行自动清理）: ${tmp}`)
      }
    },
  }
}

export interface Checker {
  check: (cond: boolean, msg: string) => void
  /** 显式跳过：既不计通过也不计失败，只在输出里留一条 SKIP 行 */
  skip: (msg: string) => void
  readonly failed: number
  readonly passed: number
  readonly skipped: number
}

/**
 * PASS/FAIL/SKIP 三态断言计数闭包（PASS 走 info，FAIL 走 error 并计数，语义与原探针逐字一致）。
 * Why 要有 skip：前置缺失（缺字体、缺 git、模型未就绪）早先写成 `check(true, '…跳过')`，
 * 在汇总里与真断言同形——读者看不出这一节其实什么都没验。SKIP 走独立词元与独立计数，
 * 不混进 PASS/FAIL，跳过面就能被 runner 与门禁看见。
 */
export function makeChecker(log: Logger): Checker {
  let failed = 0
  let passed = 0
  let skipped = 0
  return {
    check: (cond: boolean, msg: string): void => {
      if (cond) {
        passed += 1
        log.info(`  PASS  ${msg}`)
      } else {
        failed += 1
        log.error(`  FAIL  ${msg}`)
      }
    },
    skip: (msg: string): void => {
      skipped += 1
      log.info(`  SKIP  ${msg}`)
    },
    get failed() {
      return failed
    },
    get passed() {
      return passed
    },
    get skipped() {
      return skipped
    },
  }
}

export interface RunSectionsConfig {
  log: Logger
  /** 探针标题（汇总行前缀，示例 'M19' 即为真实取值格式） pointer-ok 示例值本身就是数据 */
  title: string
  /** 贯穿 registry 与全部分节的唯一 checker（由入口 makeChecker 创建后传入） */
  checker: Checker
  sections: readonly string[]
  runners: Record<string, () => Promise<void>>
  /** 分节之前先跑的注册面/前置断言（可选，all 与单节都覆盖一次；须复用 checker.check） */
  registry?: () => Promise<void> | void
  /** 临时目录清理回调（isolatedEnv().cleanup） */
  cleanup?: () => void
}

/**
 * 统一分节派发：解析 `--section=` → 前置 registry → 逐节 run → 汇总 + 退出码 + 清理。
 * 异常统一计一次 FAIL（与原探针 try/catch/finally 语义一致）。
 */
export async function runSections(cfg: RunSectionsConfig): Promise<void> {
  const { log, title, checker, sections, runners, registry, cleanup } = cfg
  const arg = process.argv.find((a) => a.startsWith('--section='))
  const wanted = arg ? arg.slice('--section='.length) : 'all'
  if (wanted !== 'all' && !sections.includes(wanted)) {
    log.error(`未知 section：${wanted}（已实现：${sections.join(' / ')}；all = 全部）`)
    process.exitCode = 1
    // 清理抛错（Windows 句柄占用）不改写已定的退出码，也不让它冒成未捕获异常
    try {
      cleanup?.()
    } catch {
      /* 清理失败由下次入口清扫收敛 */
    }
    return
  }
  try {
    if (registry) {
      console.log(`\n──── section: registry ────`)
      await registry()
    }
    for (const name of wanted === 'all' ? sections : [wanted]) {
      console.log(`\n──── section: ${name} ────`)
      const run = runners[name]
      if (!run) throw new Error(`分节 ${name} 未注册 runner`)
      await run()
    }
  } catch (err) {
    checker.check(false, `探针异常终止: ${(err as Error).stack ?? String(err)}`)
  } finally {
    console.log(`\n==== ${title} 探针结果: ${checker.passed} 通过 / ${checker.failed} 失败 / ${checker.skipped} 跳过 ====`)
    // finally 里的清理抛错（Windows 句柄占用常见）会顶掉退出码赋值并冒成未捕获异常——断言已汇总完毕，清理失败不该污染退出码
    try {
      cleanup?.()
    } catch {
      console.log('退场清理未完全落定（句柄占用等）：临时面由后续探针入口清扫收敛')
    }
    process.exitCode = checker.failed > 0 ? 1 : 0
  }
}

/* ------------------------------------------------------------------ */
/* 统一 runner（run-probes.ts）消费的纯函数：输出解析 + 汇总格式化      */
/* ------------------------------------------------------------------ */

export interface ProbeResult {
  /** 探针 id（如 m19 / m2a） */
  id: string
  pass: number
  fail: number
  /** 显式跳过条数（SKIP 词元）；不计入 pass/fail，只用于分级判定与展示 */
  skip: number
  /** 墙钟耗时（ms） */
  ms: number
  /** 子进程退出码（0 = 全绿）；判绿看最后一次执行 */
  code: number
  /** 因退码噪声自动复跑的次数（0 = 未复跑）；只在展示层出现，不参与绿态判定 */
  reruns?: number
  /** 首次执行的退出码：复跑过才有值，用于把「首次崩在哪」写进汇总行 */
  firstCode?: number
}

/**
 * 从探针 stdout 统计断言数：逐行计 `PASS` / `FAIL` / `SKIP` 词元（logger 每断言一行 JSON，
 * 唯一 ASCII 词元即 check/skip 标记；已核验断言文案不内嵌这三个词元——跳过类文案一律用中文
 * 「跳过」描述，只有 makeChecker.skip 产 ASCII SKIP，故计数精确）。
 */
export function parseProbeOutput(stdout: string): {
  pass: number
  fail: number
  skip: number
} {
  let pass = 0
  let fail = 0
  let skip = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (/\bPASS\b/.test(line)) pass += 1
    if (/\bFAIL\b/.test(line)) fail += 1
    if (/\bSKIP\b/.test(line)) skip += 1
  }
  return { pass, fail, skip }
}

/**
 * 一枚探针是否算绿：子进程退出码为 0、断言零失败，**并且确实跑出过断言**。
 * 零断言必须判红：入口文件其实是夹具模块、`--section=` 打错、断言集合被意外清空，产出的都是
 * 「0 通过 0 失败 + 退出码 0」的空转行；只看退出码与失败数会把它放行成全绿，套件规模随之虚高。
 * 逐行标记、fail-fast 中断、最终退出码、汇总表状态列与总计行共用本谓词，避免同一判定分家成两套口径。
 */
export function probeIsGreen(r: ProbeResult): boolean {
  return r.code === 0 && r.fail === 0 && r.pass > 0
}

/**
 * 纯 SKIP 终态：一枚断言都没跑（pass+fail 为零），但显式登记了跳过项，且进程正常收尾。
 * 与「零断言空转」的区别就在 skip 行——前者是前置缺失的诚实申报，后者是探针其实没执行。
 * 退出码非零的纯跳过不算：那是崩在收尾，交给判红而不是分级放行。
 */
export function isPureSkip(r: Pick<ProbeResult, 'pass' | 'fail' | 'skip' | 'code'>): boolean {
  return r.pass === 0 && r.fail === 0 && r.skip > 0 && r.code === 0
}

export type ProbeVerdict = 'green' | 'skipped' | 'red'

/**
 * 三档判定（唯一的运行态分级处）：判绿走 probeIsGreen，纯 SKIP 按档位分流，其余判红。
 * 默认档（手动全量跑）把纯 SKIP 记成「不算红也不算绿」——本机缺字体/缺模型时前序探针没跑，
 * 不该被当成缺陷；strict 档（门禁链）把它判红——门禁里不允许前置静默缺失冒充一轮干净跑完。
 * 「有 PASS 也有 SKIP」在两档都是绿：跳过项由行内跳过数暴露，不影响该节确实跑过断言。
 */
export function classifyProbe(r: ProbeResult, strictSkip = false): ProbeVerdict {
  if (probeIsGreen(r)) return 'green'
  if (isPureSkip(r)) return strictSkip ? 'red' : 'skipped'
  return 'red'
}

/** 判红原因清单（零断言 / 纯跳过 / 失败断言数 / 非零退出码），供逐行标记与汇总表共用。 */
export function probeFailReasons(r: ProbeResult): string[] {
  const reasons: string[] = []
  if (r.pass === 0) reasons.push(r.skip > 0 ? `纯跳过 ${r.skip}` : '零断言')
  if (r.fail > 0) reasons.push(`失败 ${r.fail}`)
  if (r.code !== 0) reasons.push(`退出码 ${r.code}`)
  return reasons
}

/**
 * 退码噪声：已跑出的断言零失败（进程崩在中段时后半段断言并未跑过，不能写成「全部通过」）且确实跑出过断言，退出码却非零。
 * 这是环境层失真而非被测语义失真——Windows 下 libsql 句柄未散、断言跑完之后进程收尾崩溃
 * （实弹值如 3221225477）都属此类，直接判红会给验收席一条不存在的缺陷。
 * 触发条件刻意收得很窄：真正的功能失败一定先体现为 FAIL 行，因此复跑不会掩盖它；
 * 「零断言 + 非零退出码」是直接崩在启动段，复跑只会重现同一个崩点，也不掩盖。
 * **本谓词是退码噪声的唯一判定处**：统一 runner（顶层）与嵌套子探针 helper 都吃它，
 * 否则同一现象在两层各写一份口径，就会出现「嵌套层复跑过、顶层判红」的假缺陷。
 */
export function isExitNoise(r: Pick<ProbeResult, 'pass' | 'fail' | 'code'>): boolean {
  return r.code !== 0 && r.fail === 0 && r.pass > 0
}

/** 一次子探针执行的原样回执（spawnSync 结果的最小投影）。 */
export interface SubProbeRun {
  status: number | null
  stdout?: string | null
  stderr?: string | null
}

export interface SubProbeOutcome {
  /** 最后一次执行是否绿（走 probeIsGreen：退出码 0 且零失败断言且断言数大于 0） */
  green: boolean
  /** 实际执行次数：2 表示触发过复跑，断言文案要据此注明 */
  attempts: number
  /** 最后一次执行的合并输出，判红时供 tail 诊断 */
  output: string
  /** 最后一次执行的退出码 */
  status: number | null
}

/**
 * 跑「前序探针子进程」这类嵌套断言，并为退码噪声留一次自动复跑。
 * 判绿与复跑触发都不在这里另算一套：绿态走 probeIsGreen（退出码 0 且零失败且断言数大于 0），
 * 复跑触发走 isExitNoise（与统一 runner 顶层同一谓词）。因此「退出码 0 却零断言」这类空转行
 * 在嵌套层同样判红，不再出现「只看退码」的第五处口径分家。
 * 复跑复用调用方传入的同一个 spawn 闭包，隔离环境（独立临时目录、删掉的 env 变量、超时）逐字不变。
 */
export function runSubProbeWithRerun(spawn: () => SubProbeRun): SubProbeOutcome {
  const attempt = (r: SubProbeRun): { probe: ProbeResult; outcome: SubProbeOutcome } => {
    const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
    const { pass, fail, skip } = parseProbeOutput(output)
    // status 为 null 表示子进程被信号杀掉，等同非零退出码
    const probe: ProbeResult = {
      id: '',
      pass,
      fail,
      skip,
      ms: 0,
      code: r.status ?? 1,
    }
    return {
      probe,
      outcome: {
        green: probeIsGreen(probe),
        attempts: 0,
        output,
        status: r.status,
      },
    }
  }
  const first = attempt(spawn())
  if (!isExitNoise(first.probe)) return { ...first.outcome, attempts: 1 }
  const second = attempt(spawn())
  return { ...second.outcome, attempts: 2 }
}

/**
 * 对齐汇总表（id / 断言数 / 耗时 / 状态 + 总计行 + 纯 SKIP 警示行）。
 * `strictSkip` 只影响纯 SKIP 行的显示档位（红或警示），判定本身走 classifyProbe。
 */
export function formatSummary(rows: ProbeResult[], strictSkip = false): string {
  const idw = Math.max(4, ...rows.map((r) => r.id.length))
  const line = (r: { id: string; n: string; ms: string; st: string }): string => `  ${r.id.padEnd(idw)}  ${r.n.padStart(7)}  ${r.ms.padStart(9)}  ${r.st}`
  const out: string[] = ['\n' + '═'.repeat(idw + 32), line({ id: 'probe', n: 'assert', ms: 'time', st: 'status' }), '  ' + '-'.repeat(idw + 28)]
  let tp = 0
  let tf = 0
  let tsk = 0
  let tms = 0
  let tr = 0
  for (const r of rows) {
    tp += r.pass
    tf += r.fail
    tsk += r.skip
    tms += r.ms
    tr += r.reruns ?? 0
    const verdict = classifyProbe(r, strictSkip)
    // 复跑事实必须出现在状态列：一行「绿」如果是靠复跑才绿的，读者需要知道崩点存在过，
    // 否则同一枚探针下一轮直接判红时会被当成新缺陷。
    const mark = (r.reruns ?? 0) > 0 ? `（复跑 ${r.reruns} 次，首次退出码 ${r.firstCode ?? '?'}）` : ''
    // 跳过数与状态同列出现：绿行也要露出「这一节有几项没验」，否则跳过面只剩文件里一行注释。
    const skipMark = verdict === 'green' && r.skip > 0 ? `（跳过 ${r.skip}）` : ''
    const st = verdict === 'green' ? '✅ PASS' : verdict === 'skipped' ? `⏭️ SKIP(${r.skip})` : `❌ FAIL(${probeFailReasons(r).join('、')})`
    out.push(
      line({
        id: r.id,
        n: String(r.pass + r.fail),
        ms: `${(r.ms / 1000).toFixed(1)}s`,
        st: `${st}${skipMark}${mark}`,
      }),
    )
  }
  const badIds = rows.filter((r) => classifyProbe(r, strictSkip) === 'red').map((r) => r.id)
  const skipIds = rows.filter((r) => classifyProbe(r, strictSkip) === 'skipped').map((r) => r.id)
  const rerunIds = rows.filter((r) => (r.reruns ?? 0) > 0).map((r) => r.id)
  out.push('  ' + '-'.repeat(idw + 28))
  // 总计行必须与逐行同一谓词：只看失败断言数会把「非零退出码但零失败」或「零断言」的行算成全绿。
  const rerunNote = rerunIds.length ? ` / 退码噪声复跑 ${rerunIds.length} 枚(${rerunIds.join(',')})` : ''
  const skipNote = tsk > 0 ? ` / 跳过 ${tsk}` : ''
  out.push(
    line({
      id: 'TOTAL',
      n: String(tp + tf),
      ms: `${(tms / 1000).toFixed(1)}s`,
      st: badIds.length === 0 ? `✅ ${tp} 断言全绿${skipIds.length ? ` + 纯跳过 ${skipIds.length} 枚（不计绿）` : ''} / ${rows.length} 探针${skipNote}${rerunNote}` : `❌ ${badIds.length} 枚判红(${badIds.join(',')}) / ${tf} 失败 / ${tp} 通过${skipNote}${rerunNote}`,
    }),
  )
  // 纯 SKIP 单列一行：它既不进判红清单也不进全绿计数，不写明就会被读成「这枚探针跑过了」。
  if (skipIds.length) out.push(`  ⚠️ 纯 SKIP ${skipIds.length} 枚(${skipIds.join(',')}) —— 未产出断言，仅登记跳过项${strictSkip ? '（strict 档已判红）' : '（默认档不计红；门禁链跑 --strict-skip）'}`)
  out.push('═'.repeat(idw + 32))
  return out.join('\n')
}
