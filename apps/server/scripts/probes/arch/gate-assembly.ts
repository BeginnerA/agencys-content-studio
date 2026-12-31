/**
 * 门禁装配一致性节——由 probe-arch.ts 的规则十整节搬出，断言逐条保留、顺序不变。
 *
 * 钉住门禁「装配面」的四处互相对账：推送前钩子实际执行的七环命令、条数等式与顺序、统一 runner 的探针发现面
 * 与夹具隔离、绿态谓词与汇总表判红原因、注释门禁的扫描面下限，以及 package.json / README / AGENTS.md
 * 写给读者的命令清单。文档与钩子说的是两套命令时，读者照文档执行会以为已经跑过门禁；夹具混进发现面时，
 * 它占着「全绿」名额却什么都没验证。
 *
 * 环清单按「token 能被哪条命令命中」判定，token 因此必须写成可区分的完整写法：格式两枚各带包名。
 * 泛写成一枚无包名的 token 时，双端任一命令都能顶替另一枚，整行删掉服务端格式环后缺环与顺序两枚断言仍判绿；
 * 集合大小另由「钩子命令条数 == 环枚数」的等式钉住，扩环必须清单与钩子两侧同步改。
 *
 * 退码噪声复跑分顶层 runner 与嵌套 helper 两层：判定类断言喂合成输入直接跑判定本身，并对已删除的旧判定
 * 形态做负向钉——文本存在性只证明代码在，证明不了判定成立。子进程站点靠枚举全脚本目录得到，不写死清单。
 *
 * 入口 scripts/probe-arch.ts 按 `--section=gate-assembly` 动态导入本文件的 runGateAssembly。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  REPO_ROOT,
  classifyProbe,
  formatSummary,
  isExitNoise,
  parseProbeOutput,
  probeFailReasons,
  probeIsGreen,
  runSubProbeWithRerun,
  type Checker,
  type SubProbeRun,
} from '../../probe-lib'
import { scanFloorViolations } from '../../scan-floor'
import { lexSource } from '../../lex-source'

// 本节全部被检对象都在服务端脚本目录与仓库根的装配声明文件里，路径在本文件重算，不依赖入口常量。
const SERVER_SCRIPTS = join(REPO_ROOT, 'apps', 'server', 'scripts')

export async function runGateAssembly(checker: Checker): Promise<void> {
  const { check } = checker
  // 断言对象说明：本节两种断言并存——一类是文本/文件存在性断言（被检对象本身就是装配声明：shell 脚本、
  // 文件名集合、package.json 脚本、文档命令清单）；一类是纯函数行为断言，喂合成输入直接跑判定本身
  // （绿态谓词、判红原因、扫描面下限、退码复跑触发）。退码复跑的**触发语义**由本节的假 spawn 闭包覆盖
  // （执行次数 / 判绿结果），真实子进程崩在收尾段的端到端形态只到嵌套层与顶层 runner 各一处，
  // 由套件自身运行实证，本节不假装能替代它。
  // 格式两枚环必须写成带包名的完整 token。写成泛写 'format:check' 时双端任一命令都能命中同一枚 token，
  // 整行删掉服务端格式环后「缺环」与「顺序」两枚断言都仍判绿（实测复现过），钩子少跑一环无人守。
  const GATE_RINGS = ['-r typecheck', 'check:schema', '@acs/web format:check', '@acs/server format:check', 'check:scrollbars', 'check:comments', 'validate:templates']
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
  check(missingRings.length === 0, `pre-push 执行推送前静态七环（缺：${missingRings.join('、') || '无'}）`)
  // 条数等式：缺环断言按「每枚 token 是否被任一命令命中」判定，同一命令被两枚 token 共用、或多出一条
  // 不在清单里的环时它仍可判绿。等式把两侧集合的大小也钉上，扩环必须两侧同步改；回显两侧实际内容，
  // 让下一次加环的人不必先读实现就知道对账的是哪两张清单。
  check(hookCommands.length === GATE_RINGS.length, `pre-push 的 pnpm 命令条数与环清单逐枚对应（钩子 ${hookCommands.length} 条：${hookCommands.join(' ｜ ') || '无'} ／ 清单 ${GATE_RINGS.length} 枚：${GATE_RINGS.join('、')}）`)
  check(inOrder(hookCommands.join('\n'), GATE_RINGS), `pre-push 七环顺序为「类型 → schema → 前端格式 → 服务端格式 → 滚动条契约 → 注释 → 模板」（实得 ${hookCommands.length} 条命令）`)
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
  // 识别窗口按字符距离取（触点前后各一段）：前序探针名、tsx 旗标、内联 --eval 都写在同一条启动语句里，
  // 而这条语句会被格式化折成任意行数——按行数取窗时证据会随折行落出窗外。
  // 两处灵敏度缺口都是实测复现过的：只看 spawnSync 会让异步 spawn 站点整站漏检；
  // 窗口贴着文件头时不得回绕到别处取证据（按字符切即无此形状，文件首行站点另有夹具）。
  // 入口 probe-arch.ts 不 spawn 子探针，此处按文件名排除只保留一条前置守卫：它一旦真的写出启动式，
  // 下方前提即失效转红并要求接入复跑 helper（本文件自身不在排除名单，和其余脚本一样受枚举约束）。
  const SELF_REF = 'probe-arch.ts'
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
  // 窗口按字符距离取，不按行数取：启动式的证据（tsx 旗标、目标脚本名、内联 --eval）散在同一语句里，
  // 而一条 spawn 会被格式化折成任意行数。按行数取窗时，'--eval' 只要被挤出行窗，
  // 一枚仍然内联自检的站点就会被读成「前序探针启动式」，判据随格式化翻转。
  const SPAWN_WINDOW_CHARS = 700
  const spawnWindows = (src: string): string[] => {
    const wins: string[] = []
    for (const m of src.matchAll(new RegExp(SPAWN_TRIG.source, 'g'))) {
      const at = m.index ?? 0
      wins.push(src.slice(Math.max(0, at - SPAWN_WINDOW_CHARS), at + SPAWN_WINDOW_CHARS))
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
    [SELF_REF]: (src) => !isProbeSpawn(src),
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

  // 窗口形状对格式化不敏感：同一条启动语句折成几行是格式化的自由，判据不能跟着翻。
  // 三例分别钉住「内联自检不被误读成前序探针启动式」「折行不造成静默漏检」「文件首行站点照常枚举」。
  const fillArgs = (n: number): string => Array.from({ length: n }, (_, i) => `  'arg${i}'`).join(',\n')
  const inlineEvalSite = (gap: number): string => `spawnSync(process.execPath, [\n  '--import', 'tsx',\n${fillArgs(gap)},\n  '--input-type=module', '--eval', 'void 0'\n])`
  check([1, 10, 30].every((g) => !isProbeSpawn(inlineEvalSite(g))), `内联 --eval 的证据被折到第 ${[1, 10, 30].join('/')} 行之后仍判为自检站点（按行数取窗口时此处会翻转）`)
  const probeSite = (gap: number, head: string): string => `${head}spawnSync(process.execPath, [\n  '--import', 'tsx',\n${fillArgs(gap)},\n  'probe-synth.ts'\n])`
  check([1, 10].every((g) => isProbeSpawn(probeSite(g, ''))), '折成多行的真实前序探针启动式仍被枚举到（窗口按行数取时会静默漏检）')
  check(isProbeSpawn(`spawnSync(process.execPath, ['--import', 'tsx', 'probe-synth.ts'])`), '紧贴文件首行的站点照常枚举（窗口起点按字符下界取，不取到别处）')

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

  // 与钩子同理：格式两枚环在 ci:check 里也是两条独立命令，泛写一枚 token 会被任一侧命中。
  const CI_RING = ['typecheck', 'check:schema', 'web:build', 'check:comments', '@acs/web format:check', '@acs/server format:check', 'check:scrollbars', 'validate:templates', 'probe:ci']
  const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const ciCmd = rootPkg.scripts?.['ci:check'] ?? ''
  check(!!rootPkg.scripts?.['ci:check'], '根 package.json 定义了 ci:check（README 的描述才有真源可对账）')
  const absentCiCmdRings = CI_RING.filter((ring) => !ciCmd.includes(ring))
  const ciSegments = ciCmd.split('&&').length
  check(ciSegments === CI_RING.length, `ci:check 的命令条数与环节清单逐枚对应（实得 ${ciSegments} 条 ／ 清单 ${CI_RING.length} 枚）`)
  check(absentCiCmdRings.length === 0 && inOrder(ciCmd, CI_RING), `ci:check 实际执行九个环节且顺序固定（缺：${absentCiCmdRings.join('、') || '无'}）`)

  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8')
  const ciLine = readme.split(/\r?\n/).find((l) => l.trim().startsWith('pnpm ci:check')) ?? ''
  const absentCiDocRings = CI_RING.filter((ring) => !ciLine.includes(ring))
  check(ciLine.length > 0 && absentCiDocRings.length === 0 && inOrder(ciLine, CI_RING), `README 的一键门禁描述与 ci:check 逐项对账（缺：${absentCiDocRings.join('、') || '无'}）`)

  const agents = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8')
  const commitSection = agents.split(/\n#{2,3} /).find((s) => s.startsWith('提交前必须跑')) ?? ''
  const absentDocRings = GATE_RINGS.filter((ring) => !commitSection.includes(ring))
  check(commitSection.length > 0 && absentDocRings.length === 0, `AGENTS.md「提交前必须跑」列出钩子七环（缺：${absentDocRings.join('、') || '无'}）`)
  check(inOrder(commitSection, GATE_RINGS), 'AGENTS.md「提交前必须跑」的命令顺序与钩子一致（读者照抄即等价于跑过钩子）')

  // 运行态三态契约：前置缺失必须显式成行，既不得伪装成通过，也不得改由退出码表达。
  // 冒充形态由全量枚举判定（含 probes/ 子目录），不吃写死的文件清单——写死清单时新增一处冒充会静默落在闸外。
  // 判定先过词法扫描取代码视图（注释原位抹成空格、换行保留）：早先按「整行是否为注释形态」排除，
  // 行尾注释会被误判成冒充点（`check(true, '字体缺失') // 早期写法 check(true, '已跳过')` 这类说明文字），
  // 反过来把不带星号前缀的多行块注释里的旧写法也当成代码。词法视图两种都判绿，且真代码行仍判红。
  const FAKE_PASS_FORM = /check\(\s*true\s*,[^\n]*(跳过|SKIP)/
  const fakePassHit = (src: string): boolean => FAKE_PASS_FORM.test(lexSource(src).code)
  const scriptTsFiles = walkTs(SERVER_SCRIPTS, [])
  const stillFakePass = scriptTsFiles
    .filter((abs) => fakePassHit(readFileSync(abs, 'utf8')))
    .map((abs) => relative(SERVER_SCRIPTS, abs).replace(/\\/g, '/'))
  check(stillFakePass.length === 0, `全量枚举 ${scriptTsFiles.length} 个脚本后不再有真值断言冒充软跳过（仍在冒充：${stillFakePass.join('、') || '无'}）`)
  // 枚举面空转（判定式被改坏、目录解析为空）同样表现为「零命中即绿」，故喂合成源正反各验一次判定本身。
  // 合成串按片段拼接：本文件也在被枚举的脚本面里，写成整行字面量会让闸把自己这一行当成冒充点。
  const synthFakeLine = ['check(', 'true, ', "'字体缺失，已跳过')"].join('')
  const synthDocBlock = ['/*', ' * 早期写法 check(', 'true, ', "'前置缺失，已跳过'", ') 已废弃', '*/'].join('\n')
  const synthTrailingComment = ['const legacy = 1; // 早期写法 check(', 'true, ', "'前置缺失，已跳过')"].join('')
  check(
    fakePassHit(synthFakeLine) && !fakePassHit(synthDocBlock) && !fakePassHit(synthTrailingComment),
    '假通过判定吃代码视图：真代码行判红、整段文档串与行尾注释判绿（枚举非空转，且不被注释骗过）',
  )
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
}
