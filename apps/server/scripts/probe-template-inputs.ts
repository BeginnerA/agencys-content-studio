/**
 * 模板输入探针（条件显隐 / 自动取值 / 回写保真）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-template-inputs.ts
 *
 * 判据：
 *   ① 加载期校验：visible_when 必须是可解析的 input.* 表达式且引用已声明输入；auto 只认两个枚举；
 *   ② 启动校验：不可见输入不参与必填/类型校验，并从启动输入里剔除（隐藏字段不得漏进运行）；
 *   ③ 自动取值：date_compact 优先取发布日期、缺省取当天；timestamp 取 epoch 秒；显式值不覆盖；
 *   ④ YAML 回写：visible_when / auto / options / option_labels 经序列化后仍在（模板编辑不得静默丢字段）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('tmplinputs')

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-template-inputs')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 最小合法模板 YAML（inputs 可替换） */
const yamlWith = (inputs: string): string => `key: probe-t
version: 1
name: 探针模板
genre: other
inputs:
${inputs}
steps:
  - key: s1
    action: literal
    title: 单步
    inputs: {}
    params:
      payload: 占位
`

await runSections({
  log,
  title: 'TMPL-INPUTS',
  checker,
  cleanup,
  sections: ['schema', 'runinput', 'serialize'],
  runners: {
    schema: async () => {
      const { validateTemplateText } = await import('../src/pipeline/loader')
      const base = `  - key: mode
    label: 模式
    kind: select
    required: false
    options: [manual, auto]
    default: manual
`
      const ok = validateTemplateText(
        yamlWith(base + `  - key: materials
    kind: files
    required: true
    visible_when: input.mode == manual
`),
      )
      check(ok.ok, `合法 visible_when 通过加载校验（${ok.errors.join('；') || '无错'}）`)

      const unknown = validateTemplateText(
        yamlWith(base + `  - key: materials
    kind: files
    required: true
    visible_when: input.nope == x
`),
      )
      check(!unknown.ok && unknown.errors.some((e) => e.includes('nope')), 'visible_when 引用未声明输入 → 报错点名该键')

      const badExpr = validateTemplateText(
        yamlWith(base + `  - key: materials
    kind: files
    required: false
    visible_when: mode == manual
`),
      )
      check(!badExpr.ok, 'visible_when 表达式不可解析（缺 input. 前缀）→ 报错')

      const stepExpr = validateTemplateText(
        yamlWith(base + `  - key: materials
    kind: files
    required: false
    visible_when: steps.s1.count == 1
`),
      )
      check(!stepExpr.ok && stepExpr.errors.some((e) => e.includes('visible_when')), 'visible_when 不支持步骤计数表达式')

      const autoOk = validateTemplateText(
        yamlWith(`  - key: ep
    kind: int
    required: false
    auto: date_compact
`),
      )
      check(autoOk.ok, 'auto: date_compact 通过加载校验')
      const autoBad = validateTemplateText(
        yamlWith(`  - key: ep
    kind: int
    required: false
    auto: now
`),
      )
      check(!autoBad.ok && autoBad.errors.some((e) => e.includes('auto')), 'auto 非法枚举 → 报错')
    },
    runinput: async () => {
      const { validateRunInput } = await import('../src/pipeline/refs')
      const tpl = {
        key: 'probe-t',
        version: 1,
        name: '探针模板',
        genre: 'other',
        inputs: [
          { key: 'mode', kind: 'select' as const, required: false, options: ['manual', 'auto'], default: 'manual' },
          { key: 'publish_date', kind: 'date' as const, required: false },
          { key: 'materials', kind: 'files' as const, required: true, visible_when: 'input.mode == manual' },
          { key: 'match', kind: 'text' as const, required: true, visible_when: 'input.mode == auto' },
          { key: 'ep', kind: 'int' as const, required: false, auto: 'date_compact' as const },
        ],
        steps: [{ key: 's1', action: 'literal', title: '单步', inputs: {} }],
      } as unknown as import('../src/pipeline/types').Template

      let manualMissing = false
      try {
        validateRunInput(tpl, { mode: 'manual' })
      } catch (e) {
        manualMissing = String((e as Error).message).includes('赛事素材表') || String((e as Error).message).includes('materials')
      }
      check(manualMissing, '手动模式缺素材 → 触发必填（可见必填照常生效）')

      const manual = { mode: 'manual', materials: [1], match: '残留值', publish_date: '2026-12-09' } as Record<string, unknown>
      validateRunInput(tpl, manual)
      check(!('match' in manual), '手动模式：自动模式的必填项（隐藏）不强制，且残留值被剔除')
      check(manual['ep'] === 20261209, 'date_compact 取发布日期（2026-12-09 → 20261209）')
      check(Array.isArray(manual['materials']), '可见字段保留')

      let autoMissing = false
      try {
        validateRunInput(tpl, { mode: 'auto', materials: [1] })
      } catch (e) {
        autoMissing = String((e as Error).message).includes('match') || String((e as Error).message).includes('赛事')
      }
      check(autoMissing, '自动模式缺赛事 → 触发必填')

      const auto = { mode: 'auto', match: '意甲 A vs B', materials: [1] } as Record<string, unknown>
      validateRunInput(tpl, auto)
      check(!('materials' in auto), '自动模式：手动素材键被剔除（不参与运行）')

      const explicit = { mode: 'manual', materials: [1], ep: 7 } as Record<string, unknown>
      validateRunInput(tpl, explicit)
      check(explicit['ep'] === 7, '显式期号不被自动值覆盖')

      const today = new Date()
      const expectedToday = Number(`${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`)
      const noDate = { mode: 'manual', materials: [1] } as Record<string, unknown>
      validateRunInput(tpl, noDate)
      check(noDate['ep'] === expectedToday, `无发布日期 → 取当天（${expectedToday}）`)

      const tsTpl = { ...tpl, inputs: [...tpl.inputs.slice(0, 4), { key: 'ep', kind: 'int' as const, required: false, auto: 'timestamp' as const }] }
      const ts = { mode: 'manual', materials: [1] } as Record<string, unknown>
      validateRunInput(tsTpl, ts)
      const nowSec = Math.floor(Date.now() / 1000)
      check(typeof ts['ep'] === 'number' && Math.abs((ts['ep'] as number) - nowSec) <= 60, 'timestamp 取 epoch 秒')
    },
    serialize: async () => {
      const { serializeTemplate } = await import('../src/pipeline/template-edit')
      const tpl = {
        key: 'probe-t',
        version: 1,
        name: '探针模板',
        genre: 'other',
        inputs: [
          { key: 'mode', label: '模式', kind: 'select' as const, required: false, options: ['manual', 'auto'], option_labels: ['手动', '自动'], default: 'manual' },
          { key: 'materials', kind: 'files' as const, required: true, visible_when: 'input.mode == manual', accept: ['.md', '.txt'] },
          { key: 'ep', kind: 'int' as const, required: false, auto: 'date_compact' as const },
        ],
        steps: [{ key: 's1', action: 'literal', title: '单步', inputs: {} }],
      } as unknown as import('../src/pipeline/types').Template
      const text = serializeTemplate(tpl)
      check(text.includes('visible_when: input.mode == manual'), '回写保留 visible_when')
      check(text.includes('auto: date_compact'), '回写保留 auto')
      check(text.includes('options:') && text.includes('option_labels:'), '回写保留 select 候选项与中文显示名')

      // 缺省字段不凭空出现（既有模板回写零增键）
      const plain = {
        key: 'p2',
        version: 1,
        name: 'x',
        genre: 'other',
        inputs: [{ key: 'a', kind: 'text' as const, required: false }],
        steps: [{ key: 's1', action: 'literal', title: 't', inputs: {} }],
      } as unknown as import('../src/pipeline/types').Template
      const plainText = serializeTemplate(plain)
      check(!plainText.includes('visible_when') && !plainText.includes('auto:'), '未声明新字段 → 回写不新增键（零漂移）')
      const { validateTemplateText } = await import('../src/pipeline/loader')
      check(validateTemplateText(text.replace('key: probe-t', 'key: probe-t2')).ok, '回写产物可被加载器重新接受（可逆）')
    },
  },
})