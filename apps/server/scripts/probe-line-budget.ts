/**
 * 字幕行长预算探针（显示行宽度预算的贯通与一致性）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-line-budget.ts
 *
 * 判据：
 *   ① 行长预算有单一决策点 resolveLineBudget：缺省 18（既有运行的字幕产物逐字节不变），
 *      可被 params.max_chars_per_line 覆盖，字符串入参（输入桥直通串）可用，越界钳进 [4,60]；
 *   ② 预算真正改变 measured 产物（同样文本在 16 与 18 下切出的行数不同），且不改变总时长；
 *   ③ 与烧录侧宽度预算同源：竖屏 1080 宽、字号 62 的每行预算是 15，16 字的行在烧录时会被再折成两行
 *      —— 这是模板把 max_chars_per_line 钉成 15 的依据，不是凭手感取值；
 *   ④ 逐字稿规格（总字数区间 / 单行上限）为软校验：越界产警告文案，不抛错、不阻断流水线。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('linebudget')

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-line-budget')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 40 字长句（无句末分隔，逼出硬切路径） */
const LONG_40 = '意甲第十八轮佛罗伦萨主场迎战卡利亚里两队近六轮状态差异明显这场预测看点在于中场争夺谁更强'
const cpLen = (s: string) => Array.from(s).length

await runSections({
  log,
  title: 'LINE-BUDGET',
  checker,
  cleanup,
  sections: ['budget', 'measured', 'spec'],
  runners: {
    budget: async () => {
      const mod = await import('../src/pipeline/actions/subtitle')
      const resolveLineBudget = (mod as { resolveLineBudget?: (p: Record<string, unknown>) => number }).resolveLineBudget
      check(typeof resolveLineBudget === 'function', 'resolveLineBudget 已导出（行长预算单一决策点）')
      if (typeof resolveLineBudget !== 'function') return
      check(resolveLineBudget({}) === 18, '无参数 → 18（既有字幕产物零变更）')
      check(resolveLineBudget({ max_chars_per_line: 15 }) === 15, 'params=15 → 15')
      check(resolveLineBudget({ max_chars_per_line: '16' }) === 16, '字符串入参（输入桥直通串）→ 16')
      check(resolveLineBudget({ max_chars_per_line: 1 }) === 4, '过小 → 钳到下限 4')
      check(resolveLineBudget({ max_chars_per_line: 200 }) === 60, '过大 → 钳到上限 60')
      check(resolveLineBudget({ max_chars_per_line: 'abc' }) === 18, '非数字 → 回退缺省 18')
      check(resolveLineBudget({ max_chars_per_line: 0 }) === 18, '0 → 回退缺省（0 不等于关闭换行）')
      check(resolveLineBudget({ max_chars_per_line: -5 }) === 18, '负数 → 回退缺省')
    },
    measured: async () => {
      const { planMeasuredSrt } = await import('../src/pipeline/actions/subtitle')
      const lines = [{ id: 'L1', text: LONG_40 }]
      const tight = planMeasuredSrt(lines, [8000], { maxCharsPerLine: 15 })
      const loose = planMeasuredSrt(lines, [8000], { maxCharsPerLine: 18 })
      check(
        tight.every((c) => cpLen(c.text) <= 15),
        `预算 15 → 每条字幕行 ≤15 字（实际最多 ${Math.max(...tight.map((c) => cpLen(c.text)))}）`,
      )
      check(
        loose.some((c) => cpLen(c.text) > 15),
        `预算 18 → 存在超过 15 字的行（实际最多 ${Math.max(...loose.map((c) => cpLen(c.text)))}）`,
      )
      check(tight.map((c) => c.text).join('|') !== loose.map((c) => c.text).join('|'), '预算确实改变切分产物（不是被下游覆盖）')
      const span = (rows: Array<{ start_ms: number; end_ms: number }>) => rows.reduce((s, r) => s + (r.end_ms - r.start_ms), 0)
      check(span(tight) === 8000 && span(loose) === 8000, '换行预算不改变总时长（两档时长守恒）')

      const { estimateMaxCharsPerLine, wrapSingleLine } = await import('../src/pipeline/actions/ffmpeg-merge/subtitle-wrap')
      const burn = estimateMaxCharsPerLine(1080, 62)
      check(burn === 15, `竖屏 1080 宽 / 字号 62 的烧录每行预算 = 15（实测 ${burn}）`)
      check(
        loose.some((c) => cpLen(c.text) > burn),
        '缺省预算产出的行会被烧录侧再折行（两档预算原本不同源）',
      )
      check(
        tight.every((c) => cpLen(c.text) <= burn),
        `作者侧取 ${burn} 后不再被烧录侧二次折行`,
      )
      check(wrapSingleLine('一'.repeat(16), burn).length === 2, '16 字行在烧录时被折成两行')
      check(wrapSingleLine('一'.repeat(burn), burn).length === 1, `${burn} 字行烧录后仍单行`)

      const src = readFileSync(resolve('src/pipeline/actions/subtitle.ts'), 'utf8')
      check(/planMeasuredSrt\(source\.lines, durationsMs,\s*\{[^}]*maxCharsPerLine/.test(src), 'measured 调用点把行长预算透传给计时函数（防止预算决策点被绕过）')
    },
    spec: async () => {
      const mod = await import('../src/pipeline/actions/script-spec')
      const checkScriptSpec = (mod as { checkScriptSpec?: unknown }).checkScriptSpec
      check(typeof checkScriptSpec === 'function', 'checkScriptSpec 已导出（逐字稿规格软校验）')
      if (typeof checkScriptSpec !== 'function') return
      const fn = checkScriptSpec as (lines: Array<{ id: string; text: string }>, opts: Record<string, unknown>) => string[]

      const text = '佛罗伦萨这个赛季主场拿分效率很高，防守端的问题也在逐渐暴露出来。'
      const lines = [{ id: 'L1', text }]
      check(fn(lines, {}).length === 0, '未配置规格 → 零警告（既有模板不新增噪音）')
      const tooShort = fn(lines, { min_total_chars: 440, max_total_chars: 500 })
      check(tooShort.length === 1 && tooShort[0]!.includes(String(cpLen(text))), `总字数越下界 → 一条警告并带实测字数（${cpLen(text)} 字）`)
      check(fn([{ id: 'A', text: '甲'.repeat(500) }], { min_total_chars: 440, max_total_chars: 500 }).length === 0, '恰好达下界与上界端点 → 含端点放行')
      check(fn([{ id: 'A', text: '甲'.repeat(501) }], { min_total_chars: 440, max_total_chars: 500 }).length === 1, '超出上界 → 警告')
      const long = fn([{ id: 'S3-L2', text: '乙'.repeat(20) }], { max_line_chars: 16 })
      check(long.length === 1 && long[0]!.includes('S3-L2'), '单行超长 → 警告点名句 id（可直接回台词表定位）')
      check(fn([{ id: 'A', text: '丙'.repeat(16) }], { max_line_chars: 16 }).length === 0, '单行恰在上限 → 放行')
      check(fn([{ id: 'A', text: '   ' }], { max_line_chars: 2 }).length === 0, '纯空白行 trim 后不计行长')
      check(fn(lines, { min_total_chars: 'abc' }).length === 0, '规格值非法 → 忽略该项（不抛错）')
      check(fn(lines, { min_total_chars: 440 }).length === 1, '只配下界也生效')

      // 派生预算：显式上下限缺省时由 target_seconds × cps 推导（容差 ±8%），不再手抄字数常量
      const multi = (total: number) => {
        const rows: Array<{ id: string; text: string }> = []
        let left = total
        let i = 0
        while (left > 0) {
          const n = Math.min(15, left)
          rows.push({ id: `L${++i}`, text: '甲'.repeat(n) })
          left -= n
        }
        return rows
      }
      const budgetOpts = { target_seconds: 45, cps: 5, max_line_chars: 16 }
      check(fn(multi(225), budgetOpts).length === 0, '派生预算：45 秒 × 5 字/秒 = 225 字 → 零警告')
      const dLow = fn(multi(206), budgetOpts)
      check(dLow.length === 1 && dLow[0]!.includes('低于下限 207'), `派生预算下界 207 → 206 字报低于下限（${dLow[0] ?? '无'}）`)
      const dHigh = fn(multi(244), budgetOpts)
      check(dHigh.length === 1 && dHigh[0]!.includes('超上限 243'), `派生预算上界 243 → 244 字报超上限（${dHigh[0] ?? '无'}）`)
      check(fn(multi(207), budgetOpts).length === 0 && fn(multi(243), budgetOpts).length === 0, '派生预算端点含端点放行（207 / 243）')
      check(fn(multi(150), { ...budgetOpts, min_total_chars: 100, max_total_chars: 200 }).length === 0, '显式上下限优先于派生（150 字落在 [100,200] 内放行）')
      check(fn(multi(150), { cps: 5 }).length === 0, '缺 target_seconds 或 cps → 不推导（零警告）')

      const fromJson = (mod as { checkScriptSpecFromJson?: (c: string, o: Record<string, unknown>) => string[] }).checkScriptSpecFromJson
      check(typeof fromJson === 'function', 'checkScriptSpecFromJson 已导出（可直接吃 LLM 原文）')
      if (typeof fromJson === 'function') {
        const fenced = '```json\n{"lines":[{"id":"L1","text":"' + '甲'.repeat(30) + '"}]}\n```'
        const w = fromJson(fenced, { max_line_chars: 16 })
        check(w.length === 1 && w[0]!.includes('L1'), '围栏 JSON + 30 字单行 → 一条超长警告并点名句 id')
        check(fromJson('坏 JSON', { max_line_chars: 16 }).length === 0, 'JSON 不可解析 → 零警告（规格检查不抢在契约校验前面炸）')
      }

      const aiTextSrc = readFileSync(resolve('src/pipeline/actions/ai-text.ts'), 'utf8')
      check((aiTextSrc.match(/logScriptSpec\(/g) ?? []).length >= 2, 'ai_text 单次与批量两条产出路径都接了逐字稿规格')
    },
  },
})
