/**
 * 合规词库增删改查探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-compliance-rules.ts [--section=doc|add|edit|remove|scan|http]
 *
 * 各节钉住的契约：
 *   doc    ：词库文件按行分类（注释 / 空行 / 规则）并保留原始文本，编辑层的行号与磁盘行号逐一对应。
 *   add    ：新规则插进同类别分组末尾；未知类别新建分组头；重复只计 skipped 且文件逐字节不变；
 *             文件缺失时自动建目录与文件。
 *   edit   ：只重写目标那一行，其余行逐字不动；行内容与被改前的 (类别,词) 不符 → 冲突拒绝且文件零改动；
 *             改出重复 (类别,词) 同样拒绝；配额 0 省略第四段（旧行格式逐字兼容）。
 *   remove ：删行保留分组注释头；删空后词库仍是「文件在位但为空」，不冒充内置兜底。
 *   scan   ：改级别 / 改词 / 删词 / 加配额后，扫描命中当场变化——证明「编辑保存即生效」没被缓存吃掉。
 *   http   ：端点面的入参校验、过滤面、错误码与错误体形状。
 *
 * 隔离：CSTUDIO_WORKSPACE 指向一次性临时目录，词库夹具由本探针自写，零写入出厂 workspace/compliance/words.txt。
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'
import type { RulePatch } from '../src/services/compliance-rules'

const { tmp, cleanup } = isolatedEnv('compliance-rules')

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-compliance-rules')
const checker = makeChecker(log)
const check = checker.check

const COMPLIANCE = join(tmp, 'workspace', 'compliance')
const WORDS = join(COMPLIANCE, 'words.txt')

/** 夹具：两个分组 + 注释头 + 空行 + 一条带配额的规则，覆盖编辑层要保留的全部行形态 */
const FIXTURE = [
  '# 合规审核本地词库',
  '# 行格式：类别|词|级别[|允许次数]',
  '',
  '# ── 广告·极限词 ──',
  '广告|最好|block',
  '广告|行业领先|warn',
  '',
  '# ── 医疗·虚假承诺 ──',
  '医疗|无效退款|block',
  '风险提示|门槛|warn|2',
  '',
].join('\n')

const FIXTURE_LINES = FIXTURE.split('\n')

function resetFixture(): void {
  mkdirSync(COMPLIANCE, { recursive: true })
  writeFileSync(WORDS, FIXTURE, 'utf8')
}

function removeFixture(): void {
  try {
    rmSync(WORDS, { force: true })
  } catch {
    /* 删不掉则由后续断言自行暴露现场 */
  }
}

/** 磁盘上的规则行文本（跳过注释与空行），用于「只改一行、其余逐字不变」类比对 */
function ruleLines(): string[] {
  return readFileSync(WORDS, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
}

function fileBytes(): string {
  return readFileSync(WORDS, 'utf8')
}

/** 捕获异常上的成因码（编辑层用 ComplianceRulesError.code 表达拒绝原因） */
function errCode(fn: () => unknown): string {
  try {
    fn()
    return ''
  } catch (e) {
    return (e as { code?: string }).code ?? ''
  }
}

await runSections({
  log,
  title: 'COMPLIANCE-RULES',
  checker,
  cleanup,
  sections: ['doc', 'add', 'edit', 'remove', 'scan', 'http'],
  runners: {
    doc: async () => {
      const { readRulesDoc } = await import('../src/services/compliance-rules')
      resetFixture()

      const doc = readRulesDoc()
      check(doc.exists && doc.source === 'file', '夹具在位 → exists 且 source=file')
      check(doc.lines.length === FIXTURE_LINES.length, `行数与磁盘逐行对齐（${doc.lines.length} 行）`)
      check(doc.lines.filter((l) => l.kind === 'comment').length === 4, '注释行计 4（两行文件头 + 两个分组头）')
      check(doc.lines.filter((l) => l.kind === 'blank').length === 3, '空行计 3')
      check(doc.lines.filter((l) => l.kind === 'rule').length === 4, '规则行计 4')
      const quota = doc.lines.find((l) => l.kind === 'rule' && l.rule?.word === '门槛')
      check(quota?.rule?.maxCount === 2 && quota.rule?.level === 'warn', '第 4 列配额经编辑层读出（warn|2）')
      check(
        doc.lines.every((l) => l.raw === FIXTURE_LINES[l.lineNo]),
        '每行 raw = 磁盘该行原文（注释与缩进零改写）',
      )
      check(
        doc.lines.filter((l) => l.kind === 'rule').every((l) => l.rule !== undefined),
        '规则行都带解析结果，注释/空行不带',
      )

      const missing = readRulesDoc(join(tmp, 'nope'))
      check(!missing.exists && missing.lines.length === 0, '目录不存在 → exists=false 且零行（不抛）')
    },

    add: async () => {
      const { addRules, readRulesDoc } = await import('../src/services/compliance-rules')

      resetFixture()
      const r1 = addRules([{ category: '广告', word: '顶级', level: 'block', maxCount: 0 }])
      check(r1.added === 1 && r1.skipped === 0, '新增一条 → added=1 / skipped=0')
      check(r1.total === 5, '规则总数 4 → 5')
      const after1 = ruleLines()
      check(after1[2] === '广告|顶级|block', '同类别新词落在「广告」分组末尾（行业领先之后），不是文件尾巴')
      check(after1[3] === '医疗|无效退款|block', '后续分组顺序未被新行打乱')

      const r2 = addRules([{ category: '体育', word: '假球', level: 'warn', maxCount: 0 }])
      check(r2.added === 1 && r2.total === 6, '未知类别新增成功')
      check(fileBytes().includes('# ── 体育 ──\n体育|假球|warn'), '未知类别新建分组头并紧随其规则行')

      const before = fileBytes()
      const r3 = addRules([{ category: '广告', word: '最好', level: 'warn', maxCount: 0 }])
      check(r3.added === 0 && r3.skipped === 1 && r3.total === 6, '同 (类别,词) 重复 → 只计 skipped')
      check(fileBytes() === before, '重复新增后文件逐字节不变（级别差异不静默覆盖既有行）')

      const r4 = addRules([
        { category: '引流', word: '加微信', level: 'warn', maxCount: 0 },
        { category: '引流', word: '加微信', level: 'block', maxCount: 0 },
      ])
      check(r4.added === 1 && r4.skipped === 1, '同批内重复只写首见一条')

      const beforeEmptyWord = fileBytes()
      const r5 = addRules([{ category: '医疗', word: '   ', level: 'warn', maxCount: 0 }])
      check(r5.added === 0 && r5.skipped === 1 && fileBytes() === beforeEmptyWord, '清洗后为空的词 → skipped（不写坏行、不动文件）')

      const r6 = addRules([{ category: '医疗', word: '包 治|断|根\n复发', level: 'block', maxCount: 0 }])
      check(r6.added === 1, '含分隔符与换行的词被清洗后写入')
      const segs = ruleLines().find((l) => l.includes('包 治'))?.split('|')
      check(segs?.[1] === '包 治 断 根 复发' && segs?.length === 3, '词内的 | 与换行清洗成空格（行格式不被破坏）')

      removeFixture()
      const r7 = addRules([{ category: '广告', word: '绝对第一', level: 'block', maxCount: 0 }])
      check(r7.added === 1 && existsSync(WORDS), '词库文件缺失 → 自动建目录与文件')
      check(fileBytes().startsWith('#'), '新建文件带说明头（不裸写规则）')

      resetFixture()
      addRules([
        { category: '体育', word: '假球', level: 'warn', maxCount: 0 },
        { category: '引流', word: '加微信', level: 'warn', maxCount: 0 },
      ])
      check((fileBytes().match(/\n{3,}/g) ?? []).length === 0, '连续新建分组不堆积空行')
      check(errCode(() => addRules(Array.from({ length: 501 }, (_, i) => ({ category: '批量', word: `词${i}`, level: 'warn', maxCount: 0 }))) ) === 'too_many', '单批超上限 → too_many')

      const empty = addRules([])
      check(empty.added === 0 && empty.total === ruleLines().length, '空批 → 零新增且 total 为生效条数')
      check(readRulesDoc().lines.filter((l) => l.kind === 'rule').length === ruleLines().length, '编辑层读出的规则行数与磁盘一致')
    },

    edit: async () => {
      const { readRulesDoc, updateRule } = await import('../src/services/compliance-rules')
      resetFixture()
      const lineOf = (word: string): number => readRulesDoc().lines.find((l) => l.kind === 'rule' && l.rule?.word === word)!.lineNo

      const before = fileBytes().split(/\r?\n/)
      const res = updateRule(lineOf('最好'), { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })
      check(res.ok && res.total === 4, '改级别 block→warn 返回 ok 且总数不变')
      const after = fileBytes().split(/\r?\n/)
      check(after.length === before.length, '改行不增删行数')
      check(
        after.every((l, i) => i === lineOf('最好') || l === before[i]),
        '除目标行外其余行逐字不变（注释头与空行零改写）',
      )
      check(after[lineOf('最好')] === '广告|最好|warn', '配额 0 渲染省略第四段（与旧行格式逐字兼容）')

      updateRule(lineOf('门槛'), { category: '风险提示', word: '门槛', level: 'warn', maxCount: 3 }, { category: '风险提示', word: '门槛' })
      check(ruleLines().includes('风险提示|门槛|warn|3'), '配额 3 → 写第四段')

      const snapshot = fileBytes()
      check(errCode(() => updateRule(lineOf('最好'), { category: '广告', word: '最好', level: 'block', maxCount: 0 }, { category: '广告', word: '已被手改的词' })) === 'rule_conflict', 'expect 与磁盘行内容不符 → rule_conflict（并发/手改漂移不静默覆盖）')
      check(fileBytes() === snapshot, '冲突拒绝后文件逐字节不变')

      check(errCode(() => updateRule(lineOf('最好'), { category: '医疗', word: '无效退款', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })) === 'rule_exists', '改出与另一条重复的 (类别,词) → rule_exists')
      check(fileBytes() === snapshot, '重复拒绝后文件逐字节不变')

      const badPatches: Array<{ code: string; patch: RulePatch }> = [
        { code: 'bad_level', patch: { category: '广告', word: '最好', level: 'fatal', maxCount: 0 } },
        { code: 'bad_quota', patch: { category: '广告', word: '最好', level: 'warn', maxCount: -1 } },
        { code: 'bad_quota', patch: { category: '广告', word: '最好', level: 'warn', maxCount: 1.5 } },
        { code: 'bad_word', patch: { category: '广告', word: '   ', level: 'warn', maxCount: 0 } },
        { code: 'bad_word', patch: { category: '广告', word: '超'.repeat(41), level: 'warn', maxCount: 0 } },
      ]
      for (const { code, patch } of badPatches) {
        check(errCode(() => updateRule(lineOf('最好'), patch, { category: '广告', word: '最好' })) === code, `写入侧严格校验拒绝 ${code}（读取侧宽容、写入侧不吞坏值）`)
      }
      check(fileBytes() === snapshot, '五组非法入参全部拒绝后文件逐字节不变')

      check(errCode(() => updateRule(readRulesDoc().lines.find((l) => l.kind === 'comment')!.lineNo, { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })) === 'rule_not_found', '行号指向注释行 → 拒绝（不按位置硬写）')
      check(errCode(() => updateRule(9999, { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })) === 'rule_not_found', '行号越界 → 拒绝')
      check(fileBytes() === snapshot, '定位失败后文件逐字节不变')

      check(errCode(() => updateRule(lineOf('最好'), { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, undefined)) === 'bad_expect', '缺 expect → bad_expect（不接受无身份的行写）')

      removeFixture()
      check(errCode(() => updateRule(0, { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })) === 'rules_builtin_readonly', '文件缺失时生效的是内置基准词 → 不可按行改（改代码级地板会误导为已生效）')
    },

    remove: async () => {
      const { readRulesDoc, deleteRule } = await import('../src/services/compliance-rules')
      resetFixture()
      const lineOf = (word: string): number => readRulesDoc().lines.find((l) => l.kind === 'rule' && l.rule?.word === word)!.lineNo

      const res = deleteRule(lineOf('最好'), { category: '广告', word: '最好' })
      check(res.ok && res.total === 3, '删一条 → 总数 4→3')
      check(!ruleLines().some((l) => l.includes('最好')), '目标行已从磁盘消失')
      check(fileBytes().includes('# ── 广告·极限词 ──'), '分组注释头保留（不替用户猜「空分组该删」）')
      check(fileBytes().includes('广告|行业领先|warn'), '同组其余规则未受牵连')

      const snapshot = fileBytes()
      check(errCode(() => deleteRule(lineOf('行业领先'), { category: '广告', word: '已被改过的词' })) === 'rule_conflict', 'expect 不符的删除 → rule_conflict')
      check(fileBytes() === snapshot, '冲突拒绝后文件逐字节不变')
      check(errCode(() => deleteRule(9999, { category: '广告', word: '行业领先' })) === 'rule_not_found', '删不存在的行号 → rule_not_found')
      check(fileBytes() === snapshot, '定位失败后文件逐字节不变')

      // 逐条删空：每次都重新解析行号，顺带证明「删一行后其余行号自动收敛」没有悬挂引用
      for (;;) {
        const row = readRulesDoc().lines.find((l) => l.kind === 'rule' && l.rule)
        if (!row) break
        deleteRule(row.lineNo, { category: row.rule!.category, word: row.rule!.word })
      }
      const { rulesView } = await import('../src/services/compliance')
      const empty = rulesView()
      check(empty.total === 0, '删空全部规则 → total=0')
      check(empty.source === 'file', '删空后仍是「文件在位但为空」，不冒充内置兜底（空词库必须被界面显式暴露）')
      check(existsSync(WORDS) && fileBytes().includes('#'), '删空只清规则行，说明头保留')
    },

    scan: async () => {
      const { loadRules, scanText, overallStatus } = await import('../src/services/compliance')
      const { readRulesDoc, updateRule, deleteRule, addRules } = await import('../src/services/compliance-rules')
      resetFixture()
      const lineOf = (word: string): number => readRulesDoc().lines.find((l) => l.kind === 'rule' && l.rule?.word === word)!.lineNo
      const ruleOf = (word: string) => loadRules().rules.find((r) => r.word === word)!

      check(overallStatus(scanText('这个最好', loadRules().rules), null) === 'block', '夹具原态：命中「最好」= block')

      updateRule(lineOf('最好'), { category: '广告', word: '最好', level: 'warn', maxCount: 0 }, { category: '广告', word: '最好' })
      check(overallStatus(scanText('这个最好', loadRules().rules), null) === 'warn', '级别改成 warn 后现读即降级（无缓存残留）')

      updateRule(lineOf('最好'), { category: '广告', word: '最优', level: 'block', maxCount: 0 }, { category: '广告', word: '最好' })
      check(scanText('这个最好', loadRules().rules).length === 0, '改词后旧词不再命中')
      check(scanText('这个最优', loadRules().rules).some((h) => h.level === 'block'), '改词后新词命中且级别为 block')

      updateRule(lineOf('门槛'), { category: '风险提示', word: '门槛', level: 'warn', maxCount: 2 }, { category: '风险提示', word: '门槛' })
      check(scanText('门槛门槛', loadRules().rules).length === 0, '配额改成 2 后 ≤2 次放行')
      check(scanText('门槛门槛门槛', loadRules().rules).length === 1, '配额改成 2 后第 3 次命中')

      deleteRule(lineOf('最优'), { category: '广告', word: '最优' })
      check(scanText('这个最优', loadRules().rules).length === 0, '删词后现读即不命中')

      addRules([{ category: '广告', word: '绝对', level: 'block', maxCount: 0 }])
      check(overallStatus(scanText('绝对好用', loadRules().rules), null) === 'block', '新增词后现读即拦截')
      check(ruleOf('绝对').maxCount === 0, '新增词无配额（第四段省略读出为 0）')
    },

    http: async () => {
      const { app } = await import('../src/app')
      const { BASE_RULES, parseRules } = await import('../src/services/compliance')
      resetFixture()
      const get = async (path: string) => {
        const res = await app.request(`/api/v1${path}`)
        return { status: res.status, body: (await res.json()) as Record<string, any> }
      }
      type Row = { lineNo: number; category: string; word: string; level: string; maxCount: number; editable: boolean }

      const list = await get('/compliance/rules/list')
      check(list.status === 200, 'GET rules/list → 200')
      const items = list.body.items as Row[]
      check(Array.isArray(items) && items.length === 4, `列表返回 4 条规则（实得 ${items?.length}）`)
      check(items.every((i) => Number.isInteger(i.lineNo) && i.lineNo >= 0 && i.editable), '每条带磁盘行号与可编辑标记')
      check(list.body.total === 4 && list.body.matched === 4 && list.body.source === 'file', 'total / matched / source 随列表返回')
      const facets = list.body.byCategory as Record<string, number>
      check(facets['广告'] === 2 && facets['医疗'] === 1 && facets['风险提示'] === 1, 'byCategory 分面计数')
      const levels = list.body.byLevel as Record<string, number>
      check(levels.block === 2 && levels.warn === 2, 'byLevel 分面计数')

      const q = await get('/compliance/rules/list?q=退')
      check(q.body.total === 4 && (q.body.items as unknown[]).length === 1 && q.body.matched === 1, 'q 命中词面：total 恒为过滤前条数')
      const byCat = await get('/compliance/rules/list?category=广告')
      check((byCat.body.items as unknown[]).length === 2, 'category 过滤')
      const byLevel = await get('/compliance/rules/list?level=block')
      check((byLevel.body.items as unknown[]).length === 2, 'level 过滤')
      const none = await get('/compliance/rules/list?q=不存在的词')
      check((none.body.items as unknown[]).length === 0 && none.body.total === 4, '零命中 → 空 items 而非 404')

      const post = await app.request('/api/v1/compliance/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: [{ category: '广告', word: '独家首发', level: 'warn', maxCount: 1 }] }),
      })
      check(post.status === 200, 'POST 新增 → 200')
      const posted = (await post.json()) as Record<string, number>
      check(posted.added === 1 && posted.total === 5, 'POST 回执带 added/total')
      check(ruleLines().includes('广告|独家首发|warn|1'), 'POST 的 maxCount 进文件（第四段）')

      const badPost = await app.request('/api/v1/compliance/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: [{ category: '广告', word: '独家首发', level: 'fatal' }] }),
      })
      check(badPost.status === 400, '非法级别 → 400')
      const errBody = (await badPost.json()) as { error?: { code?: string; message?: string } }
      check(errBody.error?.code === 'bad_level' && !!errBody.error?.message, '错误体形状 { error: { code, message } }')

      const rows = (await get('/compliance/rules/list')).body.items as Row[]
      const row = rows.find((i) => i.word === '独家首发')!
      const put = await app.request(`/api/v1/compliance/rules/${row.lineNo}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: row.category, word: row.word, level: 'block', maxCount: 0, expect: { category: row.category, word: row.word } }),
      })
      check(put.status === 200 && ruleLines().includes('广告|独家首发|block'), 'PUT 改级别生效且配额 0 省略第四段')

      const putConflict = await app.request(`/api/v1/compliance/rules/${row.lineNo}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: row.category, word: row.word, level: 'warn', maxCount: 0, expect: { category: row.category, word: '漂移了' } }),
      })
      check(putConflict.status === 409, 'PUT expect 不符 → 409')

      const putNoExpect = await app.request(`/api/v1/compliance/rules/${row.lineNo}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: row.category, word: row.word, level: 'warn', maxCount: 0 }),
      })
      check(putNoExpect.status === 400 && ((await putNoExpect.json()) as { error?: { code?: string } }).error?.code === 'bad_expect', 'PUT 缺 expect → 400 bad_expect')

      const del = await app.request(`/api/v1/compliance/rules/${row.lineNo}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expect: { category: row.category, word: row.word } }),
      })
      check(del.status === 200 && !ruleLines().some((l) => l.includes('独家首发')), 'DELETE 删行生效')

      const delMissing = await app.request('/api/v1/compliance/rules/9999', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expect: { category: '广告', word: '最好' } }),
      })
      check(delMissing.status === 404, 'DELETE 行不存在 → 404')

      const badLine = await app.request('/api/v1/compliance/rules/abc', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expect: { category: '广告', word: '最好' } }) })
      check(badLine.status === 400, '行号非整数 → 400')

      const reset = await app.request('/api/v1/compliance/rules/reset-builtin', { method: 'POST' })
      check(reset.status === 200, 'reset-builtin → 200')
      const afterReset = (await reset.json()) as Record<string, number>
      check(afterReset.total === BASE_RULES.length, `恢复出厂写入内置地板 ${BASE_RULES.length} 条`)
      const roundTrip = parseRules(fileBytes())
      check(
        roundTrip.length === BASE_RULES.length && roundTrip.every((r, i) => r.word === BASE_RULES[i]?.word && r.level === BASE_RULES[i]?.level && r.category === BASE_RULES[i]?.category),
        '恢复出厂写出的文件读回 = 内置地板逐条同序（写入层与扫描层同一份真源）',
      )
      const afterList = await get('/compliance/rules/list')
      check(afterList.body.total === BASE_RULES.length && afterList.body.source === 'file' && (afterList.body.items as Row[]).every((i) => i.editable), '恢复出厂后来源转 file 且逐行可编辑')

      removeFixture()
      const missing = await get('/compliance/rules/list')
      check(missing.body.source === 'builtin' && (missing.body.items as Row[]).length === BASE_RULES.length, '文件缺失 → 列表回落内置地板条数并标注 builtin')
      check((missing.body.items as Row[]).every((i) => !i.editable), '内置兜底行标 editable=false（界面据此禁用改删）')
      const putBuiltin = await app.request('/api/v1/compliance/rules/0', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: '广告', word: '最好', level: 'warn', maxCount: 0, expect: { category: '广告', word: '最好' } }),
      })
      check(putBuiltin.status === 409, '内置兜底行 PUT → 409（不可按行编辑代码级地板）')
    },
  },
})
