/**
 * 探针统一 runner——手动执行：
 *   cd apps/server && npx tsx scripts/run-probes.ts [--jobs=N] [--fail-fast] [--only=m19,m25] [--strict-skip]
 *
 * 功能：发现全部 scripts/probe-*.ts → 按里程碑自然序排列 → 并行子进程执行
 * （各探针用独立临时库 acs-probe-mXX-*，互不冲突可安全并行）→ 解析 PASS/FAIL/SKIP
 * 断言数 + 计时 → 末尾打印对齐汇总表。
 *
 * 绿态判定只有一处谓词（probe-lib 的 probeIsGreen），分级入口只有一处纯函数（classifyProbe）：
 * 退出码 0 且零失败断言且**断言数大于 0** 才是绿。逐行标记、--fail-fast 中断、最终退出码、
 * 汇总表状态列与总计行全部走它，不允许各自另算一份——
 * 零断言且零跳过的行（入口其实是夹具模块、分节名打错、断言被意外清空）判红，且判红行会写明原因
 * （零断言 / 纯跳过 / 失败 N / 退出码 N），避免「看不出为什么红」。
 * 纯 SKIP 行（一个断言没跑、只登记了跳过项）分两档：默认档不算红也不算绿，只在汇总里单列
 * 「⚠️ 纯 SKIP N 枚」警示行并以退出码 0 收尾（本机缺字体/缺模型时前序探针没跑，不是被测缺陷）；
 * --strict-skip 档判红并以退出码 1 收尾——门禁链里前置静默缺失必须挡下来。门禁脚本 probe:ci 带该旗标。
 * 「已跑出的断言零失败却非零退出码」先按 probe-lib 的 isExitNoise 认成退码噪声自动复跑一次（与嵌套子探针层
 * 共用同一谓词，判据不分家）；复跑次数与首次退出码写进该行与汇总表，二次仍非零才判红。
 * --fail-fast 同样复跑：它是快速定位工具，一次噪声停机会把真红推迟到下一轮才暴露。
 * --fail-fast 是串行快速定位模式（并发强制为 1，遇到第一枚判红即中止；纯 SKIP 不算判红），
 * 日常门禁走默认并行。
 *
 * 说明：本 runner 只编排既有探针，不改动任何探针断言逻辑；权威门禁 = 子进程退出码 + 分级判定，
 * PASS/FAIL/SKIP 计数仅供展示汇总（parseProbeOutput 词元计数已核验精确）。
 */
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import cpus from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyProbe, formatSummary, isExitNoise, parseProbeOutput, probeFailReasons, type ProbeResult } from './probe-lib'

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER_DIR = resolve(HERE, '..') // apps/server

function milestoneSortKey(id: string): number {
  const m = id.match(/^m(\d+)/)
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}

function discover(): Array<{ id: string; file: string }> {
  return readdirSync(HERE)
    .filter((f) => /^probe-.+\.ts$/.test(f) && f !== 'probe-lib.ts')
    .map((f) => ({ id: f.replace(/^probe-/, '').replace(/\.ts$/, ''), file: join(HERE, f) }))
    .sort((a, b) => milestoneSortKey(a.id) - milestoneSortKey(b.id) || a.id.localeCompare(b.id))
}

function argvFlag(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`))
  return a ? a.slice(name.length + 3) : undefined
}
const hasFlag = (name: string): boolean => process.argv.includes(`--${name}`)
// strict 档在进程入口定型（argv 全程不变），逐行标记、回显、汇总表与退出码共用同一份判定输入。
const STRICT_SKIP = hasFlag('strict-skip')

/** 执行一次子探针并把合并输出带出来（不回显；回显由最终判定决定）。 */
function spawnOnce(id: string, file: string): Promise<ProbeResult & { out: string }> {
  const t0 = Date.now()
  return new Promise((res) => {
    // 复用仓库既有 `node --import tsx` 启动式（见 package.json dev/start）；cwd=apps/server 使 tsx 可解析
    const child = spawn(process.execPath, ['--import', 'tsx', file], { cwd: SERVER_DIR })
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (out += d.toString()))
    child.on('close', (code) => {
      const { pass, fail, skip } = parseProbeOutput(out)
      res({ id, pass, fail, skip, ms: Date.now() - t0, code: code ?? 1, out })
    })
  })
}

/**
 * 跑一枚探针，退码噪声自动复跑一次（判据是 probe-lib 的 isExitNoise，与嵌套子探针层同一份实现）。
 * Why: 已跑出的断言零失败、退出码却非零（进程崩在中段时后半段断言并未跑过，不能写成「全部通过」；
 * Windows 下 libsql 句柄未散、收尾崩溃，实弹值 3221225477）在顶层
 * 也会被当成缺陷报出去。嵌套层早已复跑，顶层不复跑就是同一现象两层口径分家——实测已各撞一次。
 * 二次结果记账：最终以第二次执行为准，并把复跑次数与首次退出码写进行标记与汇总表，绿也不是「无声的绿」。
 * fail-fast 模式同样复跑：它是定位工具，一次噪声停机会把真红推迟到下一轮才暴露，与快速定位的目的相反。
 */
async function runOne(id: string, file: string): Promise<ProbeResult> {
  const first = await spawnOnce(id, file)
  if (!isExitNoise(first)) return echoIfNeeded(first, first.out)
  console.log(`  ⟳ ${id} 退码噪声（exit=${first.code}，已跑出的 ${first.pass} 条断言零失败；后半段可能未跑完）→ 自动复跑一次`)
  const second = await spawnOnce(id, file)
  return echoIfNeeded({ ...second, reruns: 1, firstCode: first.code }, second.out)
}

/**
 * 判红线索回显：凡不判绿就回显完整输出（非零退出码 / 有失败断言 / 零断言 / 纯 SKIP）。
 * 只看退出码与断言数会把「有 FAIL 但退出码 0」的行留成一个孤零零的 ❌，读者无从定位。
 */
function echoIfNeeded(result: ProbeResult, out: string): ProbeResult {
  if (process.env.PROBE_VERBOSE === '1' || classifyProbe(result, STRICT_SKIP) !== 'green') process.stdout.write(out)
  return result
}

async function main(): Promise<void> {
  const all = discover()
  const only = argvFlag('only')
  const targets = only ? all.filter((p) => only.split(',').includes(p.id)) : all
  if (targets.length === 0) {
    console.error(`无匹配探针（--only=${only}）；可用：${all.map((p) => p.id).join(', ')}`)
    process.exitCode = 1
    return
  }
  const failFast = hasFlag('fail-fast')
  const jobsArg = argvFlag('jobs')
  const requestedJobs = jobsArg === undefined ? Math.min(4, Math.max(1, cpus.cpus().length - 1)) : Number(jobsArg)
  // 非法并发数必须显式失败：旧实现把 NaN 传给 Math.max → 创建 0 个 worker → 零探针执行却退出 0（假绿）
  if (!Number.isInteger(requestedJobs) || requestedJobs < 1) {
    console.error(`非法 --jobs=${jobsArg ?? ''}：需为正整数`)
    process.exitCode = 1
    return
  }
  const jobs = failFast ? 1 : requestedJobs
  console.log(`▶ 运行 ${targets.length} 枚探针（并发=${jobs}${failFast ? '，fail-fast' : ''}${STRICT_SKIP ? '，strict-skip' : ''}）…`)

  const results: ProbeResult[] = []
  let idx = 0
  let aborted = false

  const worker = async (): Promise<void> => {
    while (idx < targets.length && !aborted) {
      const t = targets[idx++]!
      const r = await runOne(t.id, t.file)
      results.push(r)
      const verdict = classifyProbe(r, STRICT_SKIP)
      const reasons = verdict === 'red' ? probeFailReasons(r) : []
      console.log(`  ${verdict === 'green' ? '✅' : verdict === 'skipped' ? '⏭️' : '❌'} ${t.id.padEnd(6)} ${String(r.pass + r.fail).padStart(4)} 断言${r.skip ? ` / ${r.skip} 跳过` : ''}  ${(r.ms / 1000).toFixed(1)}s${(r.reruns ?? 0) > 0 ? `  复跑 ${r.reruns} 次（首次退出码 ${r.firstCode ?? '?'}）` : ''}${reasons.length ? `  ${reasons.join(' / ')}` : ''}`)
      if (failFast && verdict === 'red') {
        aborted = true
        break
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(jobs, targets.length) }, worker))

  results.sort((a, b) => milestoneSortKey(a.id) - milestoneSortKey(b.id) || a.id.localeCompare(b.id))
  console.log(formatSummary(results, STRICT_SKIP))
  process.exitCode = results.some((r) => classifyProbe(r, STRICT_SKIP) === 'red') ? 1 : 0
}

void main()
