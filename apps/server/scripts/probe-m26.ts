/**
 * 工程基建与平台化探针（工程基建与平台化）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m26.ts [--section=runner|probe-lib|existence-gates|split-audit|ollama-seed|stress]
 *
 * 零网络零计费，隔离临时库（acs-probe-m26-*）。验证交付的机械正确性：
 *   runner       —— run-probes 的纯函数 parseProbeOutput（PASS/FAIL/SKIP 逐行计数）+ formatSummary（对齐表）
 *   probe-lib     —— makeChecker 计数语义 + isolatedEnv 目录前缀隔离与清理
 *   existence-gates —— 模板校验器的两道存在性闸：清空模板目录必须判红（旧实现 0 份 0 错误判绿）、
 *                      review_variant 与 next 指向缺失模板必须判红、非出厂工作区必须打印跳过
 *   split-audit   —— 单文件行数红线扫描器在位（应用码 server/src + web/src ≤800、scripts 探针与夹具 ≤1200）；
 *                    基建脚本自身合规；两档红线存量归零门禁；registry 与 KNOWN_ACTIONS 集合相等防漂移
 *   ollama-seed   —— initDb 后 api_providers 查得 ollama_llm（vendor=ollama/service_type=llm/11434）+ 幂等重放不重复插
 *   stress        —— percentile 数学对拍 + 小样本 projects/assets 落隔离库（bench-stress 种子原语背书）
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。断言与跳过文案内不嵌 PASS/FAIL/SKIP 词元（保 parseProbeOutput 精确）。
 */
import { existsSync, readdirSync, readFileSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { REPO_ROOT, formatSummary, isolatedEnv, makeChecker, parseProbeOutput, runSections, type Checker, type ProbeResult } from './probe-lib'
import { stageEasyFixtures } from './probes/easy-fixture'
import { percentile, seedDataset } from './bench-stress'
import type { Logger } from '../src/logger'

// ---- 隔离环境：必须先于任何 src/env 加载（logger 首次 import 会固化 env 单例） ----
const { cleanup } = isolatedEnv('m26')

const SECTIONS = ['runner', 'probe-lib', 'existence-gates', 'split-audit', 'ollama-seed', 'stress'] as const

const SERVER_DIR = join(REPO_ROOT, 'apps', 'server')
const SCRIPTS_DIR = join(SERVER_DIR, 'scripts')
const WEB_SRC_DIR = join(REPO_ROOT, 'apps', 'web', 'src')
const SRC_DIR = join(SERVER_DIR, 'src')
const APP_LINE_LIMIT = 800
const SCRIPTS_LINE_LIMIT = 1200

/**
 * 物理行数：先剥掉结尾换行再切，否则结尾那记空行会被算成一行——
 * 带结尾换行的 800 行文件按 split 计为 801，贴线文件的真实余量比账面少一行。
 */
function lineCount(file: string): number {
  try {
    const text = readFileSync(file, 'utf8').replace(/\r?\n$/, '')
    return text === '' ? 0 : text.split(/\r?\n/).length
  } catch {
    return 0
  }
}

/**
 * 以当前进程 env 指向的独立工作区跑一遍模板校验器。
 * 判据只取退出码与输出文本（存在性闸的语义就是「该在的资产在不在」，在本探针里重算等于自证）。
 */
function runValidator(): { code: number; out: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(SCRIPTS_DIR, 'validate-templates.ts')], {
    cwd: SERVER_DIR,
    encoding: 'utf8',
    timeout: 240000,
  })
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

/** 递归收集 .ts/.vue 文件（跳过 node_modules 与点目录） */
function walk(dir: string, out: string[] = []): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      walk(p, out)
    } else if (/\.(ts|vue)$/.test(e.name)) {
      out.push(p)
    }
  }
  return out
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m26')
  const checker: Checker = makeChecker(log)
  const { check, skip } = checker

  const runners: Record<string, () => Promise<void>> = {
    // ============ runner：run-probes 纯函数矩阵 ============
    runner: async () => {
      // 真实 logger 流形：每断言一行 JSON，唯一 PASS/FAIL 词元即 check 标记
      const sample = [
        '{"level":"info","msg":"  PASS  断言一"}',
        '{"level":"error","msg":"  FAIL  断言二"}',
        '{"level":"info","msg":"  PASS  断言三"}',
        '{"level":"info","msg":"  SKIP  前置缺失项"}',
        '{"level":"info","msg":"==== M99 探针结果: 全部通过 ===="}',
        '',
      ].join('\n')
      const parsed = parseProbeOutput(sample)
      check(parsed.pass === 2, `parseProbeOutput 计通过=2（实得 ${parsed.pass}）`)
      check(parsed.fail === 1, `parseProbeOutput 计失败=1（实得 ${parsed.fail}）`)
      check(parsed.skip === 1, `parseProbeOutput 计跳过=1 且不污染通过/失败计数（实得 ${parsed.skip}）`)
      const empty = parseProbeOutput('')
      check(empty.pass === 0 && empty.fail === 0, 'parseProbeOutput 空流零计数')
      const noise = parseProbeOutput('random text without markers\nanother plain line')
      check(noise.pass === 0 && noise.fail === 0, 'parseProbeOutput 无标记噪声零计数')

      const rows: ProbeResult[] = [
        { id: 'm26', pass: 10, fail: 0, skip: 0, ms: 1234, code: 0 },
        { id: 'm3', pass: 5, fail: 1, skip: 0, ms: 99, code: 1 },
      ]
      const summary = formatSummary(rows)
      check(summary.includes('m26') && summary.includes('m3'), 'formatSummary 含各探针行')
      check(summary.includes('TOTAL'), 'formatSummary 含总计行')
      check(summary.includes('16'), 'formatSummary 总计断言数正确（10+5+1=16）')
      check(summary.includes('FAIL'), 'formatSummary 标注失败态')
    },

    // ============ probe-lib：makeChecker + isolatedEnv ============
    'probe-lib': async () => {
      const rec: Array<{ level: string; msg: string }> = []
      const fake: Logger = {
        debug: () => {},
        info: (m) => rec.push({ level: 'info', msg: m }),
        warn: () => {},
        error: (m) => rec.push({ level: 'error', msg: m }),
        child: () => fake,
      }
      const c = makeChecker(fake)
      c.check(true, '真值断言')
      c.check(false, '假值断言')
      c.skip('前置缺失断言')
      check(c.passed === 1 && c.failed === 1 && c.skipped === 1, `makeChecker 计数 passed=1/failed=1/skipped=1（实得 ${c.passed}/${c.failed}/${c.skipped}）`)
      check(rec.some((r) => r.level === 'info' && r.msg.includes('PASS')), 'makeChecker 通过标记走 info')
      check(rec.some((r) => r.level === 'error' && r.msg.includes('FAIL')), 'makeChecker 失败标记走 error')
      check(rec.some((r) => r.level === 'info' && r.msg.includes('SKIP')), 'makeChecker 跳过标记走 info 并留独立跳过词元（不计通过也不计失败）')

      // isolatedEnv：新建隔离目录 + 设 env 三件套 + 清理；测毕还原主临时 env 不污染后续节
      const before = {
        R: process.env.CSTUDIO_ROOT,
        D: process.env.CSTUDIO_DATA,
        W: process.env.CSTUDIO_WORKSPACE,
      }
      const env2 = isolatedEnv('m26lib')
      try {
        check(env2.tmp.includes('acs-probe-m26lib-'), 'isolatedEnv 前缀标签正确')
        check(existsSync(env2.tmp), 'isolatedEnv 临时根目录已创建')
        check(process.env.CSTUDIO_DATA === join(env2.tmp, 'data'), 'isolatedEnv 指向独立 CSTUDIO_DATA')
        check(process.env.CSTUDIO_WORKSPACE === join(env2.tmp, 'workspace'), 'isolatedEnv 指向独立 CSTUDIO_WORKSPACE')
      } finally {
        process.env.CSTUDIO_ROOT = before.R
        process.env.CSTUDIO_DATA = before.D
        process.env.CSTUDIO_WORKSPACE = before.W
        env2.cleanup()
      }
      check(!existsSync(env2.tmp), 'isolatedEnv cleanup 移除临时目录')
    },

    // ============ existence-gates：模板存在性双闸（整批缺失不得判绿） ============
    'existence-gates': async () => {
      const factoryTplDir = join(REPO_ROOT, 'workspace', 'templates')
      const factoryPromptDir = join(REPO_ROOT, 'workspace', 'prompts')
      const factoryYamls = readdirSync(factoryTplDir).filter((f) => f.endsWith('.yaml'))
      check(factoryYamls.length > 0, `出厂模板目录可读（${factoryYamls.length} 份）`)

      const before = {
        R: process.env.CSTUDIO_ROOT,
        D: process.env.CSTUDIO_DATA,
        W: process.env.CSTUDIO_WORKSPACE,
      }
      const env3 = isolatedEnv('m26gate')
      try {
        const ws = join(env3.tmp, 'workspace')
        const tplDir = join(ws, 'templates')
        // 独立工作区里按需铺设出厂资产：keep 为 undefined 铺全部，传数组则只铺列出的文件名
        const fill = (keep?: string[]): void => {
          rmSync(tplDir, { recursive: true, force: true })
          mkdirSync(tplDir, { recursive: true })
          mkdirSync(join(ws, 'prompts'), { recursive: true })
          cpSync(factoryPromptDir, join(ws, 'prompts'), { recursive: true })
          for (const f of keep ?? factoryYamls) cpSync(join(factoryTplDir, f), join(tplDir, f))
        }

        // 基线：同一套出厂资产在独立工作区必须判绿，否则下面的红灯无法归因到「缺失」
        fill()
        const base = runValidator()
        check(base.code === 0, `出厂资产整批拷入独立工作区判绿（退出码 ${base.code}）`)
        check(base.out.includes('本闸跳过'), '非出厂 workspace 副本时出厂对账闸显式打印跳过，不静默计入通过')

        // 缺陷本体：目录在而内容空——逐份校验无文件可校，旧实现据此判绿
        fill([])
        const empty = runValidator()
        const m = empty.out.match(/代码引用 (\d+) 个模板 key，悬空 (\d+) 个/)
        check(empty.code !== 0, '模板目录被清空 → 退出码非零（旧实现在这里返回 0）')
        check(
          !!m && Number(m[1]) > 0 && Number(m[2]) === Number(m[1]),
          `引用闭包闸把被代码引用的模板逐一点名缺失（悬空 ${m?.[2] ?? '?'}/${m?.[1] ?? '?'}）`,
        )

        // 审阅变体目标：代码从不直接命名它，只有模板间的 review_variant 指针看得见。
        // easy 三份已退场出厂盘：场景改把带指针的退场基模板从冻结夹具铺进隔离工作区、不铺变体，指针同样悬空
        fill()
        stageEasyFixtures(tplDir, ['easy-video'])
        const noVariant = runValidator()
        check(noVariant.code !== 0 && /review_variant/.test(noVariant.out), 'review_variant 指向缺失模板被判红')

        // next 指针目标：编辑期放行是给用户草稿的，出厂资产引用断裂必须按致命定级
        fill(factoryYamls.filter((f) => f !== 'note-clip.yaml'))
        const noNext = runValidator()
        check(
          noNext.code !== 0 && /next 引用的模板不存在/.test(noNext.out),
          'next 指针指向缺失模板被判红（不再只记 warning）',
        )

        // 出厂对账闸的红灯只能在真 git 工作树里演，且不能碰本仓库：临时目录自建仓、提交出厂资产、删一份不 git rm
        const gitProbe = spawnSync('git', ['--version'], { encoding: 'utf8' })
        if (gitProbe.status === 0) {
          const repoDir = join(env3.tmp, 'gitrepo')
          // data 目录必须预先存在：src/env 之外的导入链会打开 studio.db，目录缺失时校验器子进程直接被打挂
          mkdirSync(join(repoDir, 'data'), { recursive: true })
          mkdirSync(join(repoDir, 'workspace', 'templates'), { recursive: true })
          mkdirSync(join(repoDir, 'workspace', 'prompts'), { recursive: true })
          for (const f of factoryYamls) cpSync(join(factoryTplDir, f), join(repoDir, 'workspace/templates', f))
          cpSync(factoryPromptDir, join(repoDir, 'workspace/prompts'), { recursive: true })
          const g = (args: string[]) =>
            spawnSync('git', ['-c', 'user.email=probe@local', '-c', 'user.name=probe', '-C', repoDir, ...args], { encoding: 'utf8' })
          g(['init', '-q'])
          g(['add', '.'])
          g(['commit', '-q', '-m', 'factory assets'])
          const tracked = g(['ls-files', '--', 'workspace/templates']).stdout.split(/\r?\n/).filter(Boolean).length
          check(tracked === factoryYamls.length, `临时仓已把出厂模板纳入索引（期望 ${factoryYamls.length}，实得 ${tracked}）`)
          const saved = { R: process.env.CSTUDIO_ROOT, W: process.env.CSTUDIO_WORKSPACE, D: process.env.CSTUDIO_DATA }
          try {
            process.env.CSTUDIO_ROOT = repoDir
            process.env.CSTUDIO_WORKSPACE = join(repoDir, 'workspace')
            process.env.CSTUDIO_DATA = join(repoDir, 'data')
            const intact = runValidator()
            check(intact.code === 0 && !intact.out.includes('本闸跳过'), `真 git 工作树且资产齐备时对账闸生效并判绿（退出码 ${intact.code}）`)
            rmSync(join(repoDir, 'workspace/templates', 'quick-video.yaml'))
            const deleted = runValidator()
            check(
              deleted.code !== 0 && /git 索引里有登记/.test(deleted.out),
              `工作区删了出厂模板但未 git rm → 出厂对账闸判红（退出码 ${deleted.code}）`,
            )
          } finally {
            process.env.CSTUDIO_ROOT = saved.R
            process.env.CSTUDIO_WORKSPACE = saved.W
            process.env.CSTUDIO_DATA = saved.D
          }
        } else {
          skip('本机无 git：出厂对账闸的红灯场景未跑（该闸在无版本库环境下本就打印跳过）')
        }
      } finally {
        process.env.CSTUDIO_ROOT = before.R
        process.env.CSTUDIO_DATA = before.D
        process.env.CSTUDIO_WORKSPACE = before.W
        env3.cleanup()
      }
    },

    // ============ split-audit：分档行数红线扫描 ============
    'split-audit': async () => {
      // 新基建脚本自身纪律：入口与库文件必须 ≤800
      for (const f of ['probe-lib.ts', 'run-probes.ts', 'validate-templates.ts', 'probe-m26.ts', 'probe-arch.ts']) {
        const p = join(SCRIPTS_DIR, f)
        check(lineCount(p) <= APP_LINE_LIMIT, `M26 基建脚本 ≤${APP_LINE_LIMIT}: ${f}（${lineCount(p)} 行）`)
      }
      // 红线按面分档：应用码（server/src + web/src）≤800，探针与夹具脚本 ≤1200。
      // 探针的断言表与种子数据天然长，为过 800 把它切成 modules 只是把可读性换成绕路，认知负担不降。
      const overOf = (dirs: string[], limit: number) =>
        dirs
          .flatMap((d) => walk(d))
          .map((f) => ({ f, n: lineCount(f) }))
          .filter((x) => x.n > limit)
          .sort((a, b) => b.n - a.n)
      const label = (items: Array<{ f: string; n: number }>) =>
        items.map((o) => `${basename(o.f)}(${o.n})`).join(' ') || '（无）'
      // 撞线文件的合规出路是按职责拆分收敛（探针拆夹具、页面拆 composable、视图拆样式），行为零变更。
      const overApp = overOf([SRC_DIR, WEB_SRC_DIR], APP_LINE_LIMIT)
      const overScripts = overOf([SCRIPTS_DIR], SCRIPTS_LINE_LIMIT)
      log.warn(`[split-audit] 应用码 >${APP_LINE_LIMIT} 行文件 ${overApp.length} 个：${label(overApp)}`)
      log.warn(`[split-audit] 脚本 >${SCRIPTS_LINE_LIMIT} 行文件 ${overScripts.length} 个：${label(overScripts)}`)
      // 收口门禁：两档红线存量都必须归零（本门禁是常红约束，任何文件撞线即红，无豁免清单）
      check(
        overApp.length === 0 && overScripts.length === 0,
        `split-audit 红线存量归零（应用码 >${APP_LINE_LIMIT}：${label(overApp)}；脚本 >${SCRIPTS_LINE_LIMIT}：${label(overScripts)}）`,
      )
      // [L1 防漂移] action 真源双份：引擎执行经 action-registry 注册表派发（通用实现随 pipeline/actions 注册、
      //   产品专属实现由组合根 bootstrap-actions 注入）、模板加载期校验用 loader.KNOWN_ACTIONS 静态放行；
      //   两处靠注释人工同步，任一侧漏加 → 模板能过校验但运行期 getAction 抛「未注册」（或反之）。断言二者集合相等。
      const { bootstrapActions } = await import('../src/bootstrap-actions')
      bootstrapActions()
      const { listActionKeys } = await import('../src/pipeline/actions')
      const { KNOWN_ACTIONS } = await import('../src/pipeline/loader')
      const regSet = new Set(listActionKeys())
      const knownSet = new Set<string>(KNOWN_ACTIONS)
      const onlyReg = [...regSet].filter((k) => !knownSet.has(k))
      const onlyKnown = [...knownSet].filter((k) => !regSet.has(k))
      check(
        onlyReg.length === 0 && onlyKnown.length === 0,
        `registry 与 KNOWN_ACTIONS 集合相等（registry 独有：${onlyReg.join('/') || '无'}；KNOWN 独有：${onlyKnown.join('/') || '无'}；各 ${regSet.size}/${knownSet.size}）`,
      )
    },

    // ============ ollama-seed：一等 provider 种子 ============
    'ollama-seed': async () => {
      const { initDb, db } = await import('../src/db')
      const { apiProviders } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      await initDb()
      const rows = await db.select().from(apiProviders).where(eq(apiProviders.key, 'ollama_llm'))
      check(rows.length === 1, `ollama_llm 种子行唯一（实得 ${rows.length}）`)
      const r = rows[0]
      check(r?.serviceType === 'llm', 'ollama_llm service_type=llm')
      check(r?.vendor === 'ollama', 'ollama_llm vendor=ollama')
      check((r?.defaultUrl ?? '').includes('11434'), 'ollama_llm defaultUrl 指向本地 11434')
      // 幂等重放：再跑一次 initDb（内含 seedProviders upsert），ollama_llm 仍唯一
      await initDb()
      const replay = await db.select().from(apiProviders).where(eq(apiProviders.key, 'ollama_llm'))
      check(replay.length === 1, `幂等重放不重复插（实得 ${replay.length}）`)
    },

    // ============ stress：percentile 对拍 + seedDataset 小样本（背书 bench-stress 提炼原语）============
    stress: async () => {
      check(percentile([10, 20, 30, 40, 50], 50) === 30, 'percentile p50 中位数')
      check(percentile([10, 20, 30, 40, 50], 95) === 50, 'percentile p95 就近上整')
      check(percentile([10, 20, 30, 40, 50], 0) === 10, 'percentile p0 下界钳位')
      check(percentile([10, 20, 30, 40, 50], 100) === 50, 'percentile p100 上界钳位')
      check(Number.isNaN(percentile([], 50)), 'percentile 空集 NaN')

      const { initDb, db } = await import('../src/db')
      const T = await import('../src/db/schema')
      await initDb()
      const seeded = await seedDataset(db, T, { projects: 2, assetsPerProject: 2, chainLength: 3, canvasNodes: 4 })
      const ps = await db.select().from(T.projects)
      const rs = await db.select().from(T.pipelineRuns)
      const st = await db.select().from(T.pipelineSteps)
      const nd = await db.select().from(T.canvasNodes)
      check(ps.length >= 2 && seeded.counts.assets === 4, `seedDataset 小样本项目/资产落库（${ps.length} 项目 / ${seeded.counts.assets} 资产）`)
      check(rs.length >= 2 && st.length === rs.length * 3 && nd.length >= 4, `seedDataset run 长链 + 大画布种子（${rs.length} run / ${st.length} 步 / ${nd.length} 节点）`)
    },
  }

  await runSections({ log, title: 'M26', checker, sections: SECTIONS, runners, cleanup })
}

void main()
