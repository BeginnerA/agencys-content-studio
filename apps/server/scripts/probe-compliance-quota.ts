/**
 * 合规词库配额探针（「出现即违规」之外的频次放行）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-compliance-quota.ts
 *
 * 判据：
 *   ① 词库第 4 列为「允许出现次数」：`类别|词|级别|次数`。缺省（三列旧行）= 0，
 *      即出现一次就命中——旧词库的命中集必须逐词不变；
 *   ② 超配额才产生命中，命中次数记实际出现数（报告要能分辨「超配额」与「出现即违规」）；
 *   ③ 配额对 block 级同样放行（配额内 → pass，不是仅降噪为 warn）；
 *   ④ 第 4 列走真实读取路径（loadRules 现读文件），非只在解析函数里成立。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup, tmp } = isolatedEnv('quota')

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-compliance-quota')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'QUOTA',
  checker,
  cleanup,
  sections: ['parse', 'scan', 'report'],
  runners: {
    parse: async () => {
      const { parseRules, loadRules } = await import('../src/services/compliance')

      const legacy = parseRules('广告|最好|block\n风险|门槛|warn')
      check(legacy.length === 2 && legacy.every((r) => r.maxCount === 0), '三列旧行 → 配额 0（出现即命中，旧语义不变）')

      const quota = parseRules('风险|门槛|warn|2')
      check(quota[0]?.maxCount === 2, '第 4 列 2 → 允许出现 2 次')
      const noLevel = parseRules('风险|门槛||2')
      check(noLevel[0]?.level === 'warn' && noLevel[0]?.maxCount === 2, '级别留空 + 配额 → warn 兜底且配额生效')

      check(parseRules('风险|门槛|warn|abc')[0]?.maxCount === 0, '配额非数字 → 按 0（严格：不因坏值放行）')
      check(parseRules('风险|门槛|warn|-3')[0]?.maxCount === 0, '配额负数 → 按 0')
      check(parseRules('风险|门槛|warn|1.5')[0]?.maxCount === 0, '配额小数 → 按 0')

      const dup = parseRules('风险|门槛|warn|2\n风险|门槛|warn|9')
      check(dup.length === 1 && dup[0]?.maxCount === 2, '同 (类别,词) 重复 → 保留首见（含首见的配额）')

      const dir = mkdtempSync(join(tmp, 'words-'))
      writeFileSync(join(dir, 'words.txt'), '风险|门槛|warn|2\n', 'utf8')
      const loaded = loadRules(dir)
      check(loaded.source === 'file' && loaded.rules[0]?.maxCount === 2, 'loadRules 现读文件 → 第 4 列进规则（真实读取路径）')
    },
    scan: async () => {
      const { parseRules, scanText, overallStatus, BASE_RULES } = await import('../src/services/compliance')
      const rules = parseRules('风险|门槛|warn|2')

      check(scanText('门槛门槛', rules).length === 0, '配额内（×2）→ 不命中')
      const over = scanText('门槛门槛门槛', rules)
      check(over.length === 1 && over[0]?.count === 3 && over[0]?.maxCount === 2, '超配额（×3）→ 命中并带实际次数与配额')
      check(scanText('门槛', parseRules('风险|门槛|warn')).length === 1, '无配额列 → 首次出现即命中')

      const blockRules = parseRules('广告|第一|block|1')
      check(overallStatus(scanText('第一名', blockRules), null) === 'pass', 'block 词在配额内 → pass（配额是真放行）')
      check(overallStatus(scanText('第一名第一名', blockRules), null) === 'block', 'block 词超配额 → block')

      const text = '全球最佳，绝对第一，独家配方，还有国家级背书'
      const hits = scanText(text, BASE_RULES)
      const expected = BASE_RULES.filter((r) => text.includes(r.word)).map((r) => r.word).sort()
      check(hits.every((h) => h.maxCount === 0), '内置地板全部无配额（不引入放行）')
      check(JSON.stringify(hits.map((h) => h.word).sort()) === JSON.stringify(expected), `地板命中集 = 出现词集合（${expected.length} 条，与旧语义逐词等价）`)
    },
    report: async () => {
      const { parseRules, scanText, renderComplianceReport } = await import('../src/services/compliance')
      const hit = scanText('门槛门槛门槛', parseRules('风险|门槛|warn|2'))[0]!
      const report = renderComplianceReport(9, { status: 'warn', hits: [hit], llm: null, checkedAt: 0 })
      check(report.includes('配额'), `报告标注配额（读者可分辨超配额与出现即违规）`)
      check(/2/.test(report) && /3/.test(report), '报告同时出现配额值与实际次数')
      const plain = renderComplianceReport(4, { status: 'warn', hits: scanText('门槛', parseRules('风险|门槛|warn')), llm: null, checkedAt: 0 })
      check(!plain.includes('配额'), '无配额命中 → 报告不凭空出现配额字样')
    },
  },
})
