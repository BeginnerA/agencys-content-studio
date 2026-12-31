/**
 * 模板输入探针（条件显隐 / 自动取值 / 回写保真）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-template-inputs.ts
 *
 * 判据：
 *   ① 加载期校验：visible_when 必须是可解析的 input.* 表达式且引用已声明输入；auto 只认两个枚举；
 *   ② 启动校验：不可见输入不参与必填/类型校验，并从启动输入里剔除（隐藏字段不得漏进运行）；
 *   ③ 自动取值：date_compact 优先取发布日期、缺省取当天；timestamp 取 epoch 秒；显式值不覆盖；
 *   ④ YAML 回写：visible_when / auto / options / option_labels / range 经序列化后仍在（模板编辑不得静默丢字段）；
 *   ⑤ 值域：加载期拒绝畸形 range 与越界 default；启动前越界即拒（不夹取）；模板目录与一句话解析把值域带给模型；
 *   ⑥ params 引用解析：与 inputs 同一套引用形态（加载期校验声明/前置；执行期 engine 经 resolveParams 解析），
 *      无引用 params 逐字等价；三份模板的派生常量改由引用输入表达（字数预算由 target_seconds×cps 推导）。
 *   ⑦ defaults 引用解析：设置轴的登记位（video.duration/duration_per_shot/fps、audio.speed）可写整串
 *      `input.<key>`，由 mergeRunSettings 在三层叠加前换成运行输入实值；写侧闸门拒未登记位/非 input 形态/
 *      未声明或非数字输入，以及 defaults 顶层旧键上的引用（那条读侧按字面量取用）；引用串经
 *      serializeTemplate 往返不变；运行期闸门外的引用与取到非数字抛错，输入未填则整位消失回落上层；
 *      无引用 defaults 逐字等价。
 *   ⑧ 跨字段必填 require_any：加载期拒畸形形态（非数组 / 不足两项 / 重复 / 引用未声明键），启动期组内
 *      全空即拒、只给一边照常放行；「没填」按取值形状判定（缺值 / 纯空白串 / 空数组），单键 required
 *      用同一把尺；多处填错一次全部报出，不再让用户来回改好几轮。
 *   ⑨ 花钱上界：出厂模板的 int / float 输入都带 range.max——这些取值直接决定付费调用的条数与时长；
 *      确实不参与放大的序号字段进豁免台账并写理由，台账里指向不存在的模板/输入或已收口的行判红。
 *      付费出图步之前设有停止型闸门（闸门挂在动作之后，所以拦的是它后面那一步）。
 *   ⑩ 受控写面零丢字段：类型里声明的每一项都必须被序列化器写出——require_any / after_skipped /
 *      gate.reject 都曾漏写，编辑副本因此悄悄改语义且不报错。
 *   ⑪ 说明书↔消费面：inputs 声明的每个键都得真有人读——没人读的键就是「填了不生效」的表单字段。
 *      九种引用写法（步骤输入/参数整串引用、参数与闸门文案内插、when / when_any / gate.when /
 *      visible_when 条件、defaults 引用位）任一不被认成消费点即判红；二选一（require_any）里混进
 *      没人读的键按错误拒保存（只填那一侧照样过启动校验，跑到需要值的步骤才炸，可能已烧一次付费调用）；
 *      闸门只写在文本校验侧、不写进加载器主校验（存量模板必须仍可加载）；代码直读名单双向对账
 *      （陈名判红、出厂模板漏登记判红）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGED_RESIDUE_PREFIX, isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup } = isolatedEnv('tmplinputs', { bridge: ['templates'] })

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-template-inputs')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 「不该抛」的针：异常要落成一条带针名的 FAIL。裸调用抛错会打断整节，节级 FAIL 行里没有判据名，变异自证时无从归因 */
function noThrow<T>(label: string, fn: () => T): T | undefined {
  let err = ''
  let out: T | undefined
  try {
    out = fn()
  } catch (e) {
    err = String((e as Error).message)
  }
  check(!err, `${label}（${err ? '实得抛错：' + err : '未抛错'}）`)
  return out
}

/** 最小合法模板 YAML（inputs 与单步输入引用面可替换；默认那一步谁都不读） */
const yamlWith = (inputs: string, stepInputs = '{}'): string => `key: probe-t
version: 1
name: 探针模板
genre: other
inputs:
${inputs}
steps:
  - key: s1
    action: literal
    title: 单步
    inputs: ${stepInputs}
    params:
      payload: 占位
`

await runSections({
  log,
  title: 'TMPL-INPUTS',
  checker,
  cleanup,
  sections: ['schema', 'runinput', 'serialize', 'range', 'costcap', 'paramsref', 'defaultsref', 'layers', 'usage'],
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
        yamlWith(
          base +
            `  - key: materials
    kind: files
    required: true
    visible_when: input.mode == manual
`,
        ),
      )
      check(ok.ok, `合法 visible_when 通过加载校验（${ok.errors.join('；') || '无错'}）`)

      const unknown = validateTemplateText(
        yamlWith(
          base +
            `  - key: materials
    kind: files
    required: true
    visible_when: input.nope == x
`,
        ),
      )
      check(!unknown.ok && unknown.errors.some((e) => e.includes('nope')), 'visible_when 引用未声明输入 → 报错点名该键')

      const badExpr = validateTemplateText(
        yamlWith(
          base +
            `  - key: materials
    kind: files
    required: false
    visible_when: mode == manual
`,
        ),
      )
      check(!badExpr.ok, 'visible_when 表达式不可解析（缺 input. 前缀）→ 报错')

      const stepExpr = validateTemplateText(
        yamlWith(
          base +
            `  - key: materials
    kind: files
    required: false
    visible_when: steps.s1.count == 1
`,
        ),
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

      // 跨字段「至少填一项」的加载期形状：形态错了必须在保存模板时就拒，否则到启动校验才发现（甚至根本不触发）。
      // 夹具把两个键都接进步骤输入：require_any 里放没人读的键本身是另一条判据管的缺陷（见消费面分节）。
      const twoInputs = `  - key: photos\n    kind: files\n    required: false\n  - key: clips\n    kind: files\n    required: false\n`
      const ra = (list: string, inputs: string = twoInputs): ReturnType<typeof validateTemplateText> => validateTemplateText(yamlWith(inputs, '{ photos: input.photos, clips: input.clips }').replace(/^steps:/m, `require_any: ${list}\nsteps:`))
      const raOk = ra('[photos, clips]')
      check(raOk.ok && JSON.stringify(raOk.template?.require_any) === JSON.stringify(['photos', 'clips']), `合法 require_any 通过并保留（${raOk.errors.join('；') || '无错'}）`)
      check(!ra('photos, clips').ok, 'require_any 写成裸串（非数组）→ 报错')
      check(!ra('[photos]').ok, 'require_any 只有一项 → 报错（单项该写 required）')
      check(!ra('[photos, photos]').ok, 'require_any 重复键 → 报错')
      check(!ra('[photos, nope]').ok, 'require_any 引用未声明输入 → 报错')
      check(!ra('[]').ok, 'require_any 写成空数组 → 报错（等价于没写，却是拼错的信号）')
      const raNoField = validateTemplateText(yamlWith(twoInputs))
      check(raNoField.ok && raNoField.template?.require_any === undefined, '未声明 require_any → 加载产物不凭空长字段（零漂移）')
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
      noThrow('手动模式合法输入照常放行', () => validateRunInput(tpl, manual))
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
      noThrow('自动模式合法输入照常放行', () => validateRunInput(tpl, auto))
      check(!('materials' in auto), '自动模式：手动素材键被剔除（不参与运行）')

      const explicit = { mode: 'manual', materials: [1], ep: 7 } as Record<string, unknown>
      noThrow('显式期号输入照常放行', () => validateRunInput(tpl, explicit))
      check(explicit['ep'] === 7, '显式期号不被自动值覆盖')

      const today = new Date()
      const expectedToday = Number(`${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`)
      const noDate = { mode: 'manual', materials: [1] } as Record<string, unknown>
      noThrow('缺发布日期输入照常放行', () => validateRunInput(tpl, noDate))
      check(noDate['ep'] === expectedToday, `无发布日期 → 取当天（${expectedToday}）`)

      const tsTpl = { ...tpl, inputs: [...tpl.inputs.slice(0, 4), { key: 'ep', kind: 'int' as const, required: false, auto: 'timestamp' as const }] }
      const ts = { mode: 'manual', materials: [1] } as Record<string, unknown>
      noThrow('timestamp 取值输入照常放行', () => validateRunInput(tsTpl, ts))
      const nowSec = Math.floor(Date.now() / 1000)
      check(typeof ts['ep'] === 'number' && Math.abs((ts['ep'] as number) - nowSec) <= 60, 'timestamp 取 epoch 秒')

      /* 一次报全：只报第一条时，用户要来回改好几轮才知道表单错了几处 */
      let multiErr = ''
      try {
        validateRunInput(tpl, { mode: 'manual', publish_date: '2026/12/30', extra_key: 1 })
      } catch (e) {
        multiErr = String((e as Error).message)
      }
      const parts = multiErr
        .split('；')
        .map((p) => p.trim())
        .filter(Boolean)
      check(parts.length >= 3 && multiErr.includes('需为日期') && multiErr.includes('为必填') && multiErr.includes('未知输入键'), `日期格式错 + 必填缺失 + 未知键一次全部报出（读到 ${parts.length} 条：${multiErr || '未拒'}）`)

      /* 跨字段「至少填一项」：单边放行、全空拒绝，且「没填」按取值形状判定 */
      const eitherTpl = {
        key: 'probe-either',
        version: 1,
        name: '二选一',
        genre: 'other',
        inputs: [
          { key: 'photos', label: '照片', kind: 'files' as const, required: false },
          { key: 'clips', label: '视频片段', kind: 'files' as const, required: false },
        ],
        require_any: ['photos', 'clips'],
        steps: [{ key: 's1', action: 'literal', title: '单步', inputs: {} }],
      } as unknown as import('../src/pipeline/types').Template
      let eitherErr = ''
      try {
        validateRunInput(eitherTpl, {})
      } catch (e) {
        eitherErr = String((e as Error).message)
      }
      check(eitherErr.includes('至少需填一项') && eitherErr.includes('照片 / 视频片段'), `两组皆空被拒且点名两个标签（${eitherErr || '未拒'}）`)
      const onlyPhotos = { photos: [11], clips: [] } as Record<string, unknown>
      noThrow('二选一：只给照片即放行', () => validateRunInput(eitherTpl, onlyPhotos))
      check((onlyPhotos['photos'] as number[]).length === 1, '只给照片照常放行（二选一不得把单边用法挡死）')
      for (const [shape, payload] of [
        ['空数组', { photos: [], clips: [] }],
        ['纯空白串', { photos: '   ', clips: '' }],
      ] as Array<[string, Record<string, unknown>]>) {
        let unfilledErr = ''
        try {
          validateRunInput(eitherTpl, payload)
        } catch (e) {
          unfilledErr = String((e as Error).message)
        }
        check(unfilledErr.includes('至少需填一项'), `组内两项都是${shape} → 按没填处理（${unfilledErr || '未拒'}）`)
      }
      let emptyRequiredErr = ''
      try {
        validateRunInput(tpl, { mode: 'manual', materials: [] })
      } catch (e) {
        emptyRequiredErr = String((e as Error).message)
      }
      check(emptyRequiredErr.includes('为必填'), `单键 required 与组内必填同一把尺：必填 files 传空数组也判没给（${emptyRequiredErr || '未拒'}）`)
      const eitherHidden = {
        ...eitherTpl,
        inputs: [
          { key: 'mode', kind: 'select' as const, required: false, options: ['a', 'b'] },
          { key: 'photos', label: '照片', kind: 'files' as const, required: false, visible_when: 'input.mode == a' },
          { key: 'clips', label: '视频片段', kind: 'files' as const, required: false, visible_when: 'input.mode == b' },
        ],
      } as unknown as import('../src/pipeline/types').Template
      let hiddenErr = ''
      try {
        validateRunInput(eitherHidden, { mode: 'a', clips: [3] })
      } catch (e) {
        hiddenErr = String((e as Error).message)
      }
      check(hiddenErr.includes('至少需填一项'), '隐藏输入被剔除后不参与组内必填（只传隐藏的 clips 仍算全空）')
      let visiblePass = ''
      try {
        validateRunInput(eitherHidden, { mode: 'a', photos: [1] })
      } catch (e) {
        visiblePass = String((e as Error).message)
      }
      check(!visiblePass, `可见项填了即放行（组内判定跟随可见性；实得「${visiblePass || '未拒'}」）`)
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

      /* 全字段回写：受控写面漏一个字段，编辑副本就悄悄换语义（且不报错） */
      const full = {
        key: 'probe-full',
        version: 1,
        name: '全字段',
        description: '覆盖式回写夹具',
        genre: 'other',
        scene: 'produce',
        next: ['review-restock'],
        require_any: ['a', 'b'],
        inputs: [
          { key: 'a', label: '甲', kind: 'files' as const, required: false, accept: ['.png'] },
          { key: 'b', label: '乙', kind: 'files' as const, required: false },
          { key: 'n', kind: 'int' as const, required: false, default: 3, range: { min: 1, max: 9 }, visible_when: 'input.a exists' },
        ],
        defaults: { llm: { temperature: 0.5 } },
        steps: [
          // 停止型闸门与「免审跳过」互斥（同时出现加载器判非法），两种闸门字段拆到两步各自覆盖
          { key: 's1', action: 'literal', title: 't1', inputs: {}, gate: { mode: 'required' as const, message: 'm', skip_label: 'sk', when: 'input.a exists' } },
          {
            key: 's2',
            action: 'literal',
            title: 't2',
            inputs: { clips: 'input.b' },
            after: ['s1'],
            after_skipped: 'continue' as const,
            gate: { mode: 'required' as const, message: 'm2', reject: 'stop' as const },
          },
        ],
      } as unknown as import('../src/pipeline/types').Template
      const fullText = serializeTemplate(full)
      const reparsed = validateTemplateText(fullText, 'probe-full')
      check(reparsed.ok, `全字段模板回写后仍可加载（${reparsed.errors.join('；') || '无错'}）`)
      check(JSON.stringify(reparsed.template?.require_any) === JSON.stringify(['a', 'b']), '回写保留 require_any（丢了等于悄悄放宽启动闸）')
      check(reparsed.template?.steps[1]?.after_skipped === 'continue', '回写保留 after_skipped（丢了会让可选上游全跳过时整链判跳过）')
      check(reparsed.template?.steps[1]?.gate?.reject === 'stop', '回写保留 gate.reject（丢了停止型闸门就降级成可重跑、可免审跳过）')
      check(reparsed.template?.steps[0]?.gate?.skip_label === 'sk', '回写保留 gate.skip_label（丢了驳回侧按钮回落默认文案）')
      check(reparsed.template?.steps[0]?.gate?.when === 'input.a exists', '回写保留 gate.when（丢了闸门从按条件挂起变成每轮必挂）')

      /* 自动覆盖网：类型里声明的字段名必须出现在序列化器里——新加字段忘了回写时，这条先判红，
         不必等有人恰好把它写进上面的夹具 */
      const typesSrc = lexSource(readFileSync(join(REPO_ROOT, 'apps/server/src/pipeline/types.ts'), 'utf8')).code
      const editSrc = lexSource(readFileSync(join(REPO_ROOT, 'apps/server/src/pipeline/template-edit.ts'), 'utf8')).code
      const ifaceFields = (name: string): string[] => {
        const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(typesSrc)?.[1] ?? ''
        return [...body.matchAll(/^ {2}([A-Za-z_]\w*)\??:/gm)].map((m) => m[1]!)
      }
      // 只看序列化器函数体：整文件扫会把编辑白名单里的同名字段（after / title）也算成「已写出」，针就空了
      const serStart = editSrc.indexOf('export function serializeTemplate')
      const serEnd = editSrc.indexOf('export interface TemplateStepEdit', serStart)
      const serBody = serStart > 0 && serEnd > serStart ? editSrc.slice(serStart, serEnd) : ''
      check(serBody.length >= 800, `序列化器函数体可定位（起点 ${serStart} / 终点 ${serEnd} / 切片 ${serBody.length} 字符）`)
      const emitted = new Set([...serBody.matchAll(/\[\s*['"]([A-Za-z_]\w*)['"]\s*\]|([A-Za-z_]\w*)\s*:/g)].map((m) => m[1] ?? m[2]!))
      for (const [iface, fields] of [
        ['Template', ifaceFields('Template')],
        ['TemplateInputDef', ifaceFields('TemplateInputDef')],
        ['TemplateStepDef', ifaceFields('TemplateStepDef')],
        ['TemplateGate', ifaceFields('TemplateGate')],
      ] as Array<[string, string[]]>) {
        const dropped = fields.filter((f) => !emitted.has(f))
        check(fields.length >= 4 && dropped.length === 0, `${iface} 每个字段都被序列化器写出（字段 ${fields.length} 个；漏写：${dropped.join('/') || '无'}）`)
      }
    },
    range: async () => {
      const { validateTemplateText, loadTemplate } = await import('../src/pipeline/loader')
      const { validateRunInput } = await import('../src/pipeline/refs')
      const { prepareRunInput } = await import('../src/services/run-create')

      const okRange = validateTemplateText(
        yamlWith(`  - key: seg
    kind: int
    required: false
    default: 14
    range: { min: 1, max: 45 }
`),
      )
      check(okRange.ok, `合法 range 通过加载校验（${okRange.errors.join('；') || '无错'}）`)
      check(okRange.template?.inputs[0]?.range?.min === 1 && okRange.template?.inputs[0]?.range?.max === 45, '加载产物保留 range（min/max 原样）')

      const reject = (label: string, inputs: string, needle: string): void => {
        const r = validateTemplateText(yamlWith(inputs))
        check(!r.ok && r.errors.some((e) => e.includes(needle)), `${label} → 报错含「${needle}」（${r.errors.join('；') || '未报错'}）`)
      }
      reject('range 用在 text kind', `  - key: t\n    kind: text\n    range: { min: 1 }\n`, '仅 int/float')
      reject('range 下限大于上限', `  - key: n\n    kind: int\n    range: { min: 5, max: 1 }\n`, '下限')
      reject('range 边界非数字', `  - key: n\n    kind: int\n    range: { min: abc }\n`, 'range.min')
      reject('int 的 range 边界非整数', `  - key: n\n    kind: int\n    range: { min: 1.5 }\n`, '需为整数')
      reject('range 空对象', `  - key: n\n    kind: int\n    range: {}\n`, '至少需声明')
      reject('range 含未知键', `  - key: n\n    kind: float\n    range: { max: 1, step: 0.1 }\n`, 'step')
      reject('default 超出值域', `  - key: n\n    kind: int\n    default: 99\n    range: { min: 1, max: 45 }\n`, '超出值域')
      const oneSided = validateTemplateText(
        yamlWith(`  - key: pace
    kind: float
    required: false
    default: 5.1
    range: { min: 1 }
`),
      )
      check(oneSided.ok, '单端值域（只写 min）合法')

      const tpl = {
        key: 'probe-range',
        version: 1,
        name: '探针模板',
        genre: 'other',
        inputs: [
          { key: 'seg', kind: 'int' as const, required: false, default: 14, range: { min: 1, max: 45 } },
          { key: 'pace', kind: 'float' as const, required: false, default: 5.1, range: { min: 1.5, max: 10 } },
        ],
        steps: [{ key: 's1', action: 'literal', title: '单步', inputs: {} }],
      } as unknown as import('../src/pipeline/types').Template
      const boundary = { seg: 45, pace: 1.5 } as Record<string, unknown>
      noThrow('闭区间边界值放行', () => validateRunInput(tpl, boundary))
      check(boundary['seg'] === 45 && boundary['pace'] === 1.5, '闭区间边界值放行（max=45 / min=1.5）')
      let tooHigh = ''
      try {
        validateRunInput(tpl, { seg: 46 })
      } catch (e) {
        tooHigh = (e as Error).message
      }
      check(tooHigh.includes('超出值域') && tooHigh.includes('1~45') && tooHigh.includes('46'), `越上界被拒且文案含值域与实得值（${tooHigh || '未拒'}）`)
      let tooLow = ''
      try {
        validateRunInput(tpl, { pace: 1.4 })
      } catch (e) {
        tooLow = (e as Error).message
      }
      check(tooLow.includes('超出值域') && tooLow.includes('1.5~10'), `浮点越下界被拒（${tooLow || '未拒'}）`)
      const filled = {} as Record<string, unknown>
      noThrow('未填回落默认值放行', () => validateRunInput(tpl, filled))
      check(filled['seg'] === 14 && filled['pace'] === 5.1, '未填走模板默认值（默认值在值域内照常回填）')

      // 真实模板 + 真实建 run 前校验：越界在创建 run 前抛 bad_input
      const real = loadTemplate('match-day-brief')
      const base = { materials: [1], publish_date: '2026-12-30' } as Record<string, unknown>
      const okReal = prepareRunInput(real, { ...base, target_seconds: 45 })
      check(okReal['target_seconds'] === 45, '真实模板（match-day-brief）合法 target_seconds 通过 prepareRunInput')
      let realErr = ''
      try {
        prepareRunInput(real, { ...base, max_sec_per_segment: 46 })
      } catch (e) {
        realErr = `${(e as { code?: string }).code ?? ''}:${(e as Error).message}`
      }
      check(realErr.includes('bad_input') && realErr.includes('超出值域') && realErr.includes('1~45'), `真实模板越上界在 prepareRunInput 被拒为 bad_input（${realErr || '未拒'}）`)
      let zeroErr = ''
      try {
        prepareRunInput(real, { ...base, target_seconds: 0 })
      } catch (e) {
        zeroErr = (e as Error).message
      }
      check(zeroErr.includes('超出值域'), `真实模板 target_seconds=0 被拒（${zeroErr || '未拒'}）`)

      const { buildTemplateCatalog, renderCatalogForPrompt } = await import('../src/services/creation-chat/agent/template-catalog')
      const entry = buildTemplateCatalog().find((e) => e.key === 'match-day-brief')
      const segInput = entry?.inputs.find((i) => i.key === 'max_sec_per_segment')
      check(segInput?.range?.min === 1 && segInput?.range?.max === 45, '目录条目带 range（match-day-brief.max_sec_per_segment = 1~45）')
      const rendered = renderCatalogForPrompt(entry ? [entry] : [])
      check(rendered.includes('max_sec_per_segment(int,可选，默认=14，范围=1~45)'), '渲染目录把值域带进提示词（范围=1~45）')

      const { serializeTemplate } = await import('../src/pipeline/template-edit')
      const text = serializeTemplate(tpl)
      check(text.includes('range:') && text.includes('min: 1') && text.includes('max: 45'), 'serializeTemplate 回写保留 range')
      const re = validateTemplateText(text)
      check(re.ok && re.template?.inputs[0]?.range?.max === 45, '回写产物含 range 且可被加载器重新接受')
    },
    costcap: async () => {
      const { loadTemplate } = await import('../src/pipeline/loader')
      const { prepareRunInput } = await import('../src/services/run-create')
      const { COST_CAP_EXEMPTIONS, uncappedNumericInputs } = await import('./validate-templates')

      // 出厂模板真实面：照片与片段全空时不该让 run 起来（到合成步才炸＝白跑一遍前置）
      const montage = loadTemplate('photo-montage')
      check(JSON.stringify(montage.require_any) === JSON.stringify(['photos', 'clips']), '出厂模板 photo-montage 声明了二选一输入组')
      let noMaterial = ''
      try {
        prepareRunInput(montage, {})
      } catch (e) {
        noMaterial = `${(e as { code?: string }).code ?? ''}:${(e as Error).message}`
      }
      check(noMaterial.includes('bad_input') && noMaterial.includes('至少需填一项'), `素材全空在建 run 前被拒为 bad_input（${noMaterial || '未拒'}）`)
      const oneSide = noThrow('只给照片照常启动', () => prepareRunInput(montage, { photos: [5] })) ?? {}
      check(Array.isArray(oneSide['photos']), '只给照片照常启动（二选一不挡单边用法）')

      // 付费出图前的确认点：闸门挂在动作之后，所以闸设在便宜的提示词步上，拦住后面逐张出图
      const cheapStep = montage.steps.find((s) => s.key === 'card_bg')
      const paidStep = montage.steps.find((s) => s.key === 'card_bg_img')
      check(cheapStep?.gate?.mode === 'required' && cheapStep?.gate?.reject === 'stop', '字卡提示词步挂停止型闸门（付费出图前的确认点）')
      check(!!paidStep && (paidStep.after ?? []).includes('card_bg'), '付费出图步排在闸门步之后 → 闸门挂起期间一张图都不会生成')
      const paidBatch = paidStep?.batch
      check(!!paidBatch && paidBatch.maxConcurrent === 1 && paidBatch.retry === 1, `付费出图步并发与重试受控（实得 并发 ${paidBatch?.maxConcurrent} / 重试 ${paidBatch?.retry}）`)
      check(!!cheapStep?.gate?.message?.includes(`重试 ${paidBatch?.retry} 次`), `闸门提示语里的重试数与步骤配置同源（配置 ${paidBatch?.retry} 次；文案${cheapStep?.gate?.message?.includes(`重试 ${paidBatch?.retry} 次`) ? '已含' : '未含'}）`)

      // 豁免台账每行都必须指向真实仍缺上限的输入并带理由；空台账等于把闸门挂空
      const ledgerKeys = Object.keys(COST_CAP_EXEMPTIONS)
      const ledgerBad: string[] = []
      for (const [site, reason] of Object.entries(COST_CAP_EXEMPTIONS)) {
        const [tplKey, inputKey] = site.split('.')
        if (!tplKey || !inputKey) {
          ledgerBad.push(`${site}（键需形如 模板.输入）`)
          continue
        }
        if (!reason.trim()) {
          ledgerBad.push(`${site}（缺理由）`)
          continue
        }
        let exempted: ReturnType<typeof loadTemplate> | null = null
        try {
          exempted = loadTemplate(tplKey)
        } catch {
          ledgerBad.push(`${site}（模板加载失败）`)
          continue
        }
        if (!exempted.inputs.some((i) => i.key === inputKey)) ledgerBad.push(`${site}（输入不存在）`)
        else if (!uncappedNumericInputs(exempted).includes(inputKey)) ledgerBad.push(`${site}（已声明 range.max，应删行）`)
      }
      check(ledgerKeys.length >= 1 && ledgerBad.length === 0, `花钱上界豁免台账逐行有效（台账 ${ledgerKeys.length} 条；失效行：${ledgerBad.join('、') || '无'}）`)

      // 数值输入收上限：出厂模板的每个 int/float 输入都要有 max，除台账里那几条不参与放大的序号类字段
      let cappedTotal = 0
      const missedCap: string[] = []
      for (const key of ['photo-montage', 'note-clip', 'article-clip', 'quick-video', 'talking-clip', 'series-setup', 'video-plan', 'topic-radar', 'match-day-brief', 'mengbao-episode']) {
        const tpl = loadTemplate(key)
        for (const def of tpl.inputs.filter((i) => i.kind === 'int' || i.kind === 'float')) {
          if (typeof def.range?.max === 'number') cappedTotal += 1
          else if (!COST_CAP_EXEMPTIONS[`${key}.${def.key}`]) missedCap.push(`${key}.${def.key}`)
        }
      }
      check(missedCap.length === 0 && cappedTotal >= 12, `出厂模板数值输入全部带 range.max 或已登记豁免（漏网：${missedCap.join('、') || '无'}；带上限 ${cappedTotal} 个）`)
    },
    paramsref: async () => {
      const { validateTemplateText, loadTemplate, listTemplates } = await import('../src/pipeline/loader')
      const { resolveParams } = await import('../src/pipeline/refs')
      const { readFileSync } = await import('node:fs')
      const { resolve } = await import('node:path')

      const yamlWithSteps = (inputs: string, steps: string): string => `key: probe-t
version: 1
name: 探针模板
genre: other
inputs:
${inputs}
steps:
${steps}
`
      const secInput = `  - key: sec
    kind: int
    required: false
    default: 14
`
      const ok = validateTemplateText(
        yamlWithSteps(
          secInput,
          `  - key: s1
    action: literal
    title: 第一步
    inputs: {}
  - key: s2
    action: literal
    title: 第二步
    inputs: {}
    params:
      duration_per_shot: input.sec
      prev_asset: steps.s1.asset
      nested:
        list: [input.sec, plain-text]
        label: motion_prompt,image_prompt
`,
        ),
      )
      check(ok.ok, `params 引用已声明输入与前置步骤通过加载校验（${ok.errors.join('；') || '无错'}）`)
      check(ok.template?.steps[1]?.params?.['duration_per_shot'] === 'input.sec', '加载产物保留 params 里的引用原文（执行期才解析）')

      const reject = (label: string, steps: string, needle: string): void => {
        const r = validateTemplateText(yamlWithSteps(secInput, steps))
        check(!r.ok && r.errors.some((e) => e.includes(needle)), `${label} → 报错含「${needle}」（${r.errors.join('；') || '未报错'}）`)
      }
      reject(
        'params 引用未声明输入',
        `  - key: s1
    action: literal
    title: 第一步
    inputs: {}
    params: { x: input.nope }
`,
        '未声明的输入 nope',
      )
      reject(
        '嵌套 params 引用未声明输入',
        `  - key: s1
    action: literal
    title: 第一步
    inputs: {}
    params:
      nested:
        deep: [input.nope]
`,
        '未声明的输入 nope',
      )
      reject(
        'params 引用不存在的步骤',
        `  - key: s1
    action: literal
    title: 第一步
    inputs: {}
    params: { x: steps.missing.asset }
`,
        '不存在的步骤 missing',
      )
      reject(
        'params 引用非前置步骤',
        `  - key: s1
    action: literal
    title: 第一步
    inputs: {}
    params: { x: steps.s2.assets }
  - key: s2
    action: literal
    title: 第二步
    inputs: {}
`,
        '非前置步骤 s2',
      )

      const resolved = await resolveParams(
        {
          duration_per_shot: 'input.sec',
          absent: 'input.optional_not_given',
          prev_asset: 'steps.s1.asset',
          nested: { list: ['input.sec', 'plain-text'], label: 'motion_prompt,image_prompt' },
        },
        { projectId: 0, runInput: { sec: 10 }, stepOutputs: new Map([['s1', [7]]]) },
      )
      check(resolved['duration_per_shot'] === 10, 'resolveParams 把 input.x 引用解析为输入值')
      check(Array.isArray(resolved['prev_asset']) && (resolved['prev_asset'] as number[])[0] === 7, 'resolveParams 把 steps.x.asset 解析为上游产物 id')
      check(JSON.stringify((resolved['nested'] as { list?: unknown[] }).list) === JSON.stringify([10, 'plain-text']), '嵌套对象/数组里的引用同样解析，非引用字面量原样保留')
      check(resolved['absent'] === undefined, '引用未提供的选填输入 → undefined（宽容，与 inputs 同口径）')

      const hasRef = (v: unknown): boolean => (typeof v === 'string' ? /^(input\.[\w-]+|steps\.[\w-]+\.(?:asset|assets)|assets purpose=[\w-]+)$/.test(v) : Array.isArray(v) ? v.some(hasRef) : v && typeof v === 'object' ? Object.values(v as Record<string, unknown>).some(hasRef) : false)
      const emptyCtx = { projectId: 0, runInput: {}, stepOutputs: new Map<string, number[]>() }
      let identical = true
      let refFreeSteps = 0
      let refSteps = 0
      for (const meta of listTemplates()) {
        const tpl = loadTemplate(meta.key)
        for (const s of tpl.steps) {
          const raw = s.params ?? {}
          if (hasRef(raw)) {
            refSteps += 1
            continue
          }
          refFreeSteps += 1
          const out = await resolveParams(raw, emptyCtx)
          if (JSON.stringify(out) !== JSON.stringify(raw)) identical = false
        }
      }
      check(identical && refFreeSteps > 50, `无引用 params 经解析逐字等价（${refFreeSteps} 步）`)
      check(refSteps === 4, `真实模板带 params 引用的步骤数 = 4（实得 ${refSteps}）`)

      const match = loadTemplate('match-day-brief')
      const cast = match.steps.find((s) => s.key === 'cast_lines')
      check(cast?.params?.['target_seconds'] === 'input.target_seconds' && cast?.params?.['cps'] === 'input.cps', 'match-day-brief.cast_lines 用输入引用表达字数预算来源（target_seconds/cps）')
      check(cast?.params?.['min_total_chars'] === undefined && cast?.params?.['max_total_chars'] === undefined, 'match-day-brief.cast_lines 不再手抄字数上下限常量')
      check(cast?.inputs?.['target_seconds'] === 'input.target_seconds', 'match-day-brief.cast_lines 的 inputs 补上 target_seconds')
      const mCompose = match.steps.find((s) => s.key === 'compose')
      check(mCompose?.params?.['duration_per_shot'] === 'input.max_sec_per_segment', 'match-day-brief.compose.duration_per_shot 引用 max_sec_per_segment')
      for (const key of ['quick-video', 'talking-clip']) {
        const c = loadTemplate(key).steps.find((s) => s.key === 'compose')
        check(c?.params?.['duration_per_shot'] === 'input.duration_hint', `${key}.compose.duration_per_shot 引用 duration_hint（不再手抄默认秒数）`)
      }

      const castResolved = cast
        ? await resolveParams(cast.params ?? {}, {
            projectId: 0,
            runInput: { target_seconds: 45, cps: 5 },
            stepOutputs: new Map<string, number[]>(),
          })
        : {}
      check(castResolved['target_seconds'] === 45 && castResolved['cps'] === 5, 'cast_lines 参数引用解析为运行输入实值（45 / 5）')
      const { checkScriptSpec } = await import('../src/pipeline/actions/script-spec')
      const scriptLines = (total: number): Array<{ id: string; text: string }> => {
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
      check(checkScriptSpec(scriptLines(225), castResolved).length === 0, '派生字数预算：45 秒 × 5 字/秒 = 225 字 → 零警告')
      const low = checkScriptSpec(scriptLines(200), castResolved)
      check(low.length === 1 && low[0]!.includes('低于下限 207'), `派生字数预算：200 字低于下限 207（${low[0] ?? '无'}）`)
      const high = checkScriptSpec(scriptLines(250), castResolved)
      check(high.length === 1 && high[0]!.includes('超上限 243'), `派生字数预算：250 字超上限 243（${high[0] ?? '无'}）`)
      const composeResolved = mCompose
        ? await resolveParams(mCompose.params ?? {}, {
            projectId: 0,
            runInput: { max_sec_per_segment: 11 },
            stepOutputs: new Map<string, number[]>(),
          })
        : {}
      check(composeResolved['duration_per_shot'] === 11, 'compose.duration_per_shot 解析后跟随用户 max_sec_per_segment（11）')

      const engineSrc = readFileSync(resolve('src/pipeline/engine.ts'), 'utf8')
      check(engineSrc.includes('resolveParams(def.params') && engineSrc.includes('{ ...def, params: resolvedParams }') && engineSrc.includes('def: resolvedDef'), 'engine 执行步前解析 params 并把解析产物交给 StepContext（防接线回退）')
    },
    defaultsref: async () => {
      const { validateTemplateText, loadTemplate, listTemplates } = await import('../src/pipeline/loader')
      const { mergeRunSettings, readRunInput } = await import('../src/pipeline/run-settings')
      const { DEFAULTS_REF_FIELDS, validateSettingsBlock } = await import('../src/services/project-settings')
      const { isRefShape } = await import('../src/pipeline/types')
      const { readFileSync } = await import('node:fs')
      const { resolve } = await import('node:path')

      const probeInputs = `  - key: sec
    kind: int
    required: false
    default: 14
  - key: rate
    kind: float
    required: false
    default: 1.08
  - key: title
    kind: text
    required: false
`
      const yamlWithDefaults = (defaults: string): string => `key: probe-t
version: 1
name: 探针模板
genre: other
inputs:
${probeInputs}
defaults:
${defaults}steps:
  - key: s1
    action: literal
    title: 单步
    inputs: {}
    params:
      payload: 占位
`
      const passed = validateTemplateText(
        yamlWithDefaults(`  video: { duration: input.sec, resolution: "720p" }
  audio: { speed: input.rate }
`),
      )
      check(passed.ok, `defaults 的数字位引用已声明的数字输入通过写侧闸门（${passed.errors.join('；') || '无错'}）`)
      const passedVideo = (passed.template?.defaults?.['video'] ?? {}) as Record<string, unknown>
      check(passedVideo['duration'] === 'input.sec', '加载产物保留 defaults 引用原文（三层叠加时才解析）')

      const reject = (label: string, defaults: string, needle: string): void => {
        const r = validateTemplateText(yamlWithDefaults(defaults))
        check(!r.ok && r.errors.some((e) => e.includes(needle)), `${label} → 报错含「${needle}」（${r.errors.join('；') || '未报错'}）`)
      }
      reject('未登记的位写引用', '  llm: { temperature: input.sec }\n', '不支持跟随运行输入')
      reject('同组未登记的位写引用', '  audio: { voice: input.title }\n', '不支持跟随运行输入')
      reject('引用步骤产物', '  video: { duration: steps.s1.asset }\n', '只支持引用运行输入')
      reject('引用项目资产', '  video: { duration: "assets purpose=portrait" }\n', '只支持引用运行输入')
      reject('引用未声明输入', '  video: { duration: input.nope }\n', '引用了未声明的输入「nope」')
      reject('引用非数字输入', '  video: { duration: input.title }\n', '需引用数字输入')
      reject('defaults 顶层旧键写引用', '  max_sec: input.sec\n', 'defaults 顶层的键按字面量取用')

      const legacyTop = validateTemplateText(yamlWithDefaults('  max_sec: 12\n  video: { duration: input.sec }\n'))
      check(legacyTop.ok, `defaults 顶层的普通旧键照旧放行（${legacyTop.errors.join('；') || '无错'}）`)

      // 编辑保存通道把 Template 对象重新序列化成 YAML 落盘：引用串必须在往返后仍是同一条引用
      const { serializeTemplate } = await import('../src/pipeline/template-edit')
      const roundTrip = validateTemplateText(serializeTemplate(passed.template!))
      const rtVideo = (roundTrip.template?.defaults?.['video'] ?? {}) as Record<string, unknown>
      check(roundTrip.ok && rtVideo['duration'] === 'input.sec', `defaults 引用经 serializeTemplate 往返仍是引用（${roundTrip.errors.join('；') || '无错'}）`)

      const projSide = validateSettingsBlock({ video: { duration: 'input.sec' } }, 'settings')
      check(
        projSide.some((e) => e.includes('需为数字')),
        `项目 settings 无输入轴，同形态串按字面量拒（${projSide.join('；') || '未报错'}）`,
      )

      const derived = mergeRunSettings({ video: { duration: 'input.sec', resolution: '720p' }, audio: { speed: 'input.rate' } }, undefined, undefined, { sec: 11, rate: 1.2 })
      check(derived.video?.duration === 11 && derived.audio?.speed === 1.2, '叠加把引用位换成运行输入实值（11 秒 / 1.2 倍速）')
      const fellBack = mergeRunSettings({ video: { duration: 'input.sec', resolution: '720p' } }, { video: { duration: 8 } }, undefined, {})
      check(fellBack.video?.duration === 8 && fellBack.video?.resolution === '720p', '输入未填 → 只剔除该引用位，同组字面量保留并回落项目设置')
      const bare = mergeRunSettings({ video: { duration: 'input.sec', resolution: '720p' } }, undefined, undefined, {})
      check(!('duration' in (bare.video ?? {})) && bare.video?.resolution === '720p', '输入未填且项目层也没有 → 引用位整枚消失，不把「input.sec」字面量交给下游折算成 NaN')
      const overrode = mergeRunSettings({ video: { duration: 'input.sec' } }, { video: { duration: 8 } }, { video: { duration: 20 } }, { sec: 11 })
      check(overrode.video?.duration === 20, 'run 级集参数覆盖仍压过模板 defaults 推导值（三层顺序不变）')
      const mustThrow = (label: string, fn: () => unknown, needle: string): void => {
        try {
          fn()
          check(false, `${label} → 应抛错但未抛`)
        } catch (err) {
          check((err as Error).message.includes(needle), `${label} → 抛错含「${needle}」`)
        }
      }
      mustThrow('引用位取到非数字', () => mergeRunSettings({ video: { duration: 'input.sec' } }, undefined, undefined, { sec: 'abc' }), '取值需为数字')
      mustThrow('绕开闸门在未登记位的引用', () => mergeRunSettings({ llm: { temperature: 'input.sec' } }, undefined, undefined, { sec: 11 }), '不支持随运行输入推导')
      mustThrow('引用步骤产物', () => mergeRunSettings({ video: { duration: 'steps.s1.asset' } }, undefined, undefined, {}), '不支持随运行输入推导')

      check(JSON.stringify(readRunInput('{"sec":11}')) === '{"sec":11}', 'readRunInput 还原 run.input 快照')
      check(Object.keys(readRunInput('not-json')).length === 0 && Object.keys(readRunInput(null)).length === 0 && Object.keys(readRunInput('[1,2]')).length === 0, '坏 JSON / 空快照 / 数组 → 空表（引用位按未填回落，不因快照读不出而整链异常）')

      const GROUPS = ['llm', 'image', 'video', 'audio'] as const
      let identical = true
      let refFreeTemplates = 0
      let refBearingGroups = 0
      for (const meta of listTemplates()) {
        const d = (loadTemplate(meta.key).defaults ?? {}) as Record<string, unknown>
        let refGroups = 0
        for (const group of GROUPS) {
          const block = d[group]
          if (!block || typeof block !== 'object' || Array.isArray(block)) continue
          if (Object.values(block as Record<string, unknown>).some(isRefShape)) refGroups += 1
        }
        refBearingGroups += refGroups
        if (refGroups > 0) continue // 引用位的值要到运行输入才知道，等价判定只覆盖整表无引用的模板
        refFreeTemplates += 1
        const expected = {
          llm: { ...((d['llm'] ?? {}) as Record<string, unknown>) },
          image: { ...((d['image'] ?? {}) as Record<string, unknown>) },
          video: { ...((d['video'] ?? {}) as Record<string, unknown>) },
          audio: { ...((d['audio'] ?? {}) as Record<string, unknown>) },
        }
        if (JSON.stringify(mergeRunSettings(d, undefined, undefined, {})) !== JSON.stringify(expected)) identical = false
      }
      check(identical && refFreeTemplates >= 15, `无引用的 defaults 经叠加逐字等价（${refFreeTemplates} 份模板）`)
      check(refBearingGroups === 1, `真实模板带 defaults 引用的组数 = 1（实得 ${refBearingGroups}）`)

      const match = loadTemplate('match-day-brief')
      const matchVideo = (match.defaults?.['video'] ?? {}) as Record<string, unknown>
      check(matchVideo['duration'] === 'input.max_sec_per_segment', 'match-day-brief.defaults.video.duration 引用 max_sec_per_segment（不再手抄秒数）')
      const matchMerged = mergeRunSettings(match.defaults as { video?: Record<string, unknown> }, undefined, undefined, { max_sec_per_segment: 9 })
      check(matchMerged.video?.duration === 9 && matchMerged.video?.resolution === '720p' && matchMerged.video?.aspect_ratio === '9:16', '该模板按输入 9 秒叠加，同组档位与画幅不受影响')
      const secDef = match.inputs.find((i) => i.key === 'max_sec_per_segment')
      check(secDef?.default === 14 && secDef?.range?.max === 45, 'max_sec_per_segment 默认值仍是原字面量 14、值域上界 45（引用改造不改取值口径）')

      /** 反向闸只扫代码：整行注释里复述「整改前是什么形状」是必要的说明，不该被当成回归（行尾注释保留，避免误伤字符串里的 `//`） */
      const codeOnly = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
      const targetsSrc = readFileSync(resolve('src/services/continuity/targets.ts'), 'utf8')
      check(targetsSrc.includes('resolveSettingsLayers(') && targetsSrc.includes('pickSettingsValue(') && targetsSrc.includes('runParamsFromInput(') && !/template\.defaults\??\.(llm\b|\[\s*['"]llm['"])/.test(codeOnly(targetsSrc)), '连续性目标推导接回同一份设置轴层序：既不自读 template.defaults 的 llm 原始值，也不重写三层顺序；集级 `_params` 走同一个入口')
      // 反向闸自身的空转检查：把旁路写成代码必须命中，写成注释必须放行（否则上面那条是恒绿的）
      const BYPASS_RE = /template\.defaults\??\.(llm\b|\[\s*['"]llm['"])/
      check(BYPASS_RE.test("const o = template.defaults?.['llm']") && BYPASS_RE.test('return template.defaults.llm'), '旁路反向闸有牙：点取与下标两种直写都命中')
      check(BYPASS_RE.test('/* 整改前直接读 template.defaults.llm 原始值 */') && !BYPASS_RE.test(codeOnly('/* 整改前直接读 template.defaults.llm 原始值 */')), '旁路反向闸只判代码：注释复述旧形状不算回归')
      // continuity 组不在设置轴四组里，渲染上限仍按原始值自取——这条不是旁路，钉住它免得被上一条一并禁掉
      check(targetsSrc.includes("template.defaults?.['continuity']"), '渲染上限位仍直读 defaults.continuity（非设置轴组）')
      check(DEFAULTS_REF_FIELDS.llm.length === 0, 'llm 位仍未开放引用：没有模板需要在温度/输出预算上跟随运行输入，名单不放宽')
      mustThrow('未登记的 llm 位写引用', () => mergeRunSettings({ llm: { temperature: 'input.t' } }, undefined, undefined, { t: 0.5 }), '不支持随运行输入推导')
      const voiceSrc = readFileSync(resolve('src/services/voice-effective.ts'), 'utf8')
      check(voiceSrc.includes('resolveSettingsLayers(') && voiceSrc.includes('pickSettingsValue(') && !/template\.defaults\??\.(audio\b|\[)/.test(codeOnly(voiceSrc)), '配音生效链接回同一份设置轴层序：既不自读 template.defaults.audio 原始值，也不重写三层顺序')
      check(DEFAULTS_REF_FIELDS.audio.includes('speed') && !DEFAULTS_REF_FIELDS.audio.includes('voice'), 'audio 组只登记 speed：声线/偏好位没有引用的消费证据，不放宽名单')
      mustThrow('未登记的声线位写引用', () => mergeRunSettings({ audio: { voice: 'input.role' } }, undefined, undefined, { role: 'anna' }), '不支持随运行输入推导')
      const psSrc = readFileSync(resolve('src/services/project-settings.ts'), 'utf8')
      check(psSrc.includes('1, PLAN_SHOT_DURATION_MAX)') && !psSrc.includes(', 1, 30)'), '时长档位上界与平台单镜上界同源（不再各写一份数字）')
      const loaderSrc = readFileSync(resolve('src/pipeline/loader.ts'), 'utf8')
      check(loaderSrc.includes("validateTemplateDefaults(rawObj['defaults']"), '模板文本校验走含引用规则的 defaults 闸门（防退回只判字段白名单）')
      const prefillSrc = readFileSync(resolve('src/services/run-prefill.ts'), 'utf8')
      check(prefillSrc.includes('defaults[inp.key]'), 'defaults 顶层旧键仍被启动预填读取——这条读侧没有引用解析器，所以写入处拒引用；该读侧撤掉后此规则可放宽')
    },
    /**
     * 设置轴层序真源（`pickSettingsValue` / `mergeRunSettings` 共用）：执行链叠加、配音生效链、
     * 连续性目标推导现在都从这一份读，所以「谁压谁」与「什么算填了」必须逐格钉住。
     */
    layers: async () => {
      const { mergeRunSettings, pickSettingsValue, resolveSettingsLayers } = await import('../src/pipeline/run-settings')
      /** 三层夹具（顺序按「谁压谁」从高到低写，与参数位一一对应）：run > settings > defaults */
      const L = (run: Record<string, unknown> = {}, settings: Record<string, unknown> = {}, defaults: Record<string, unknown> = {}) => resolveSettingsLayers({ video: defaults }, { video: settings }, { video: run }, {})
      const hit = (layers: ReturnType<typeof L>, key: string) => pickSettingsValue(layers, 'video', key)

      const stacked = L({ duration: 10 }, { duration: 8 }, { duration: 6 })
      check(hit(stacked, 'duration')?.layer === 'run' && hit(stacked, 'duration')?.value === 10, '层序：run 压项目设置')
      check(hit(stacked, 'resolution') === null, '三层都没写的键 → null（不伪造命中层）')
      const noRun = L({}, { duration: 8 }, { duration: 6 })
      check(hit(noRun, 'duration')?.layer === 'settings' && hit(noRun, 'duration')?.value === 8, '层序：无 run 覆盖时项目设置压模板默认')
      check(hit(L({}, {}, { duration: 6 }), 'duration')?.layer === 'defaults', '层序：只有 defaults 时命中 defaults 层')

      check(hit(L({ duration: null }, { duration: 8 }, { duration: 6 }), 'duration')?.value === 8, 'run 层 null = 清除覆盖，回落到项目设置')
      check(hit(L({ duration: 10 }, { duration: null }, { duration: 6 }), 'duration')?.value === 10, '项目设置里的 null 按未填处理（三层同判据）')
      check(hit(L({}, { duration: null }, { duration: 6 }), 'duration')?.value === 6, '项目设置 null 不遮蔽模板默认（执行链与闸同读一个值）')
      check(hit(L({}, {}, { duration: null }), 'duration') === null, 'defaults 写 null 等于没写这条默认值')
      check(hit(L({}, { resolution: '' }, { resolution: '720p' }), 'resolution')?.value === '720p', '空白串不遮蔽下层（写侧按未设置放行，读侧同判）')
      check(hit(L({ resolution: '   ' }, { resolution: '1080p' }), 'resolution')?.value === '1080p', '纯空格串同样视同未设')
      check(hit(L({}, { fps: 0 }, { fps: 30 }), 'fps')?.value === 0, '数字 0 是实值（不被判据误伤）')
      check(hit(L({}, { loop: false }, { loop: true }), 'loop')?.value === false, '布尔 false 是实值（不被判据误伤）')
      check(hit(L({ resolution: '1080p' }, { resolution: '720p' }), 'resolution')?.layer === 'run', '默认 accepts 下高层命中')
      check(pickSettingsValue(L({ resolution: 'nope' }, { resolution: '720p' }), 'video', 'resolution', (v) => v === '720p')?.layer === 'settings', 'accepts 只改「算不算填」，不改层序（高层被拒后仍按同方向向下）')

      check(JSON.stringify(mergeRunSettings({ video: { a: 1, b: 2 } }, undefined, { video: { a: 9, c: 3 } }, {})) === '{"llm":{},"image":{},"video":{"a":9,"b":2,"c":3},"audio":{}}', '叠加产物键序保持 defaults 先（逐字比对的针依赖此形态）')
      check(Object.keys(mergeRunSettings(undefined, undefined, undefined, {})).join(',') === 'llm,image,video,audio', '三层皆无 → 四组都在且为空（读侧不必判空指针）')
      const brokenGroup = resolveSettingsLayers({ video: { duration: 6 } }, { video: 'oops' } as never, {}, {})
      check(pickSettingsValue(brokenGroup, 'video', 'duration')?.value === 6, '某层的组形态坏了（非对象）不参与层序')
      const arrayGroup = mergeRunSettings({ video: { duration: 6 } }, { video: [{ duration: 9 }] } as never, undefined, {})
      check(arrayGroup.video?.duration === 6 && arrayGroup.video?.['0'] === undefined, '组写成数组不被当键表读（既不造 0 号假键，也不吞掉下层默认值）')
      const agree = L({ duration: 10 }, { resolution: '' }, { resolution: '720p' })
      const merged = mergeRunSettings(agree.defaults, agree.settings, agree.run, {})
      check(merged.video?.duration === 10 && merged.video?.resolution === '720p', '叠加与逐值读法在同一份层序上给出同一生效值')
    },
    /**
     * 说明书↔消费面：inputs 里没人读的键 = 用户和模型照说明书填了、却不改变任何产物的字段。
     * 引用判定与执行期共用同一套解析（types 的 inputRefKey、refs 的 INTERP 与 parseWhenExpr），
     * 两侧口径不会分叉；代码直读名单是唯一豁免通道，此处双向钉住。
     */
    usage: async () => {
      const { loadTemplate, validateTemplateText } = await import('../src/pipeline/loader')
      const { CODE_READ_INPUT_KEYS, referencedInputKeys, unconsumedInputKeys } = await import('../src/pipeline/input-usage')
      const { TEMPLATES_DIR } = await import('../src/env')

      const yaml = (inputs: string, stepBody: string, top = ''): string => `key: probe-t\nversion: 1\nname: 探针\ngenre: other\n${top}inputs:\n${inputs}steps:\n  - key: s1\n    action: literal\n    title: 单步\n${stepBody}\n`
      const TEXT_KEY = '  - key: extra\n    label: 附加\n    kind: text\n    required: false\n'
      const INT_KEY = '  - key: extra\n    label: 附加\n    kind: int\n    required: false\n    range: { min: 1, max: 9 }\n'
      const deadOf = (res: ReturnType<typeof validateTemplateText>): string[] => (res.template ? unconsumedInputKeys(res.template) : ['<加载失败>'])

      // 九种引用写法各站一处消费点：漏认任何一种，那种位置上的真引用就会被报成空转，作者只好去删没病的声明
      const FORMS: Array<[string, string, string, string]> = [
        ['步骤输入整串引用', TEXT_KEY, '    inputs:\n      refs: input.extra', ''],
        ['步骤参数整串引用', TEXT_KEY, '    inputs: {}\n    params:\n      payload: input.extra', ''],
        ['步骤参数串内内插', TEXT_KEY, '    inputs: {}\n    params:\n      payload: "第 {extra} 期"', ''],
        ['闸门文案内插', TEXT_KEY, '    inputs: {}\n    gate:\n      mode: required\n      message: "请补 {extra}"', ''],
        ['when 条件', TEXT_KEY, '    inputs: {}\n    when: input.extra exists', ''],
        ['when_any 条件', TEXT_KEY, '    inputs: {}\n    when_any: [input.extra == 1]', ''],
        ['gate.when 条件', TEXT_KEY, '    inputs: {}\n    gate:\n      mode: required\n      message: m\n      when: input.extra exists', ''],
        ['输入项显隐条件', TEXT_KEY + '  - key: dep\n    kind: text\n    required: false\n    visible_when: input.extra exists\n', '    inputs: {}', ''],
        ['defaults 引用位', INT_KEY, '    inputs: {}', 'defaults:\n  video:\n    duration: input.extra\n'],
      ]
      for (const [label, inputs, stepBody, top] of FORMS) {
        const res = validateTemplateText(yaml(inputs, stepBody, top))
        const dead = deadOf(res)
        check(res.ok && !dead.includes('extra'), `${label} 被认成消费点（空转键 ${dead.join('、') || '无'}；错 ${res.errors.join('；') || '无'}）`)
      }
      // 上面九条的对照组：把引用整个撤掉，同一枚键必须被点名——否则九条会是恒绿的
      const idle = validateTemplateText(yaml(TEXT_KEY, '    inputs: {}'))
      const idleDead = deadOf(idle)
      check(idle.ok && idleDead.join() === 'extra', `撤掉引用后同一枚键即被点名（ok=${String(idle.ok)}，空转键 ${idleDead.join('、') || '无'}）`)
      check(
        idle.warnings.some((w) => w.includes('(extra)') && w.includes('没有任何步骤引用')),
        `空转声明按警告点名、不阻断保存（${idle.warnings.join('；') || '无警告'}）`,
      )
      const idleReq = validateTemplateText(yaml('  - key: extra\n    label: 附加\n    kind: text\n    required: true\n', '    inputs: {}'))
      check(idleReq.ok && idleReq.warnings.some((w) => w.includes('必填')), `必填又没人读 → 警告点明这是在要求填一项不影响产物的东西（${idleReq.warnings.join('；') || '无警告'}）`)

      // 二选一里混进空转键是"错误"而不是"警告"：只填那一侧照样过启动校验，跑到需要值的步骤才炸，可能已烧一次付费调用
      const otherKey = '  - key: other\n    label: 另一侧\n    kind: text\n    required: false\n'
      const bothDead = validateTemplateText(yaml(TEXT_KEY + otherKey, '    inputs: {}', 'require_any: [extra, other]\n'))
      check(!bothDead.ok && bothDead.errors.some((e) => e.includes('(extra)') && e.includes('(other)') && e.includes('require_any')), `require_any 两侧都没人读 → 保存即拒并点名两键（${bothDead.errors.join('；') || '未拒'}）`)
      const oneDead = validateTemplateText(yaml(TEXT_KEY + otherKey, '    inputs:\n      refs: input.extra', 'require_any: [extra, other]\n'))
      check(!oneDead.ok && oneDead.errors.some((e) => e.includes('(other)') && !e.includes('(extra)')), `只点名没人读的那一侧，接进步骤的那侧不牵连（${oneDead.errors.join('；') || '未拒'}）`)
      const bothRead = validateTemplateText(yaml(TEXT_KEY + otherKey, '    inputs:\n      refs: input.extra\n      others: input.other', 'require_any: [extra, other]\n'))
      check(bothRead.ok && deadOf(bothRead).length === 0, `二选一两侧都接进步骤 → 保存放行（${bothRead.errors.join('；') || '无错'}）`)

      // 闸门只许挂在写侧：加载器主校验里出现同一调用，存量模板与在途 run 会被一并拦停
      const loaderSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/pipeline/loader.ts'), 'utf8')
      const gateAt = loaderSrc.indexOf('unconsumedInputKeys(tpl)')
      const textStart = loaderSrc.indexOf('function validateTemplateTextWith')
      const textEnd = loaderSrc.indexOf('\n}', textStart)
      check(gateAt > textStart && gateAt < textEnd, `闸门落在文本校验函数体内（调用点 ${gateAt} 在 ${textStart}–${textEnd} 之间）`)
      const validateStart = loaderSrc.indexOf('\nfunction validate(')
      const validateEnd = loaderSrc.indexOf('\n}', validateStart)
      check(validateStart > 0 && validateEnd > validateStart && !loaderSrc.slice(validateStart, validateEnd).includes('unconsumedInputKeys('), '加载器主校验不含该闸门（存量模板仍可加载执行）')

      // 豁免名单双向对账：名单里的键必须真有人在源码里按名取用（陈名＝免检通道），
      // 出厂模板里「YAML 无引用又不在名单」的键必须为零（漏登记＝把好模板判成有病）
      const walkTs = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
          const full = join(dir, ent.name)
          return ent.isDirectory() ? walkTs(full) : ent.isFile() && ent.name.endsWith('.ts') ? [full] : []
        })
      const serverCode = walkTs(join(REPO_ROOT, 'apps/server', 'src'))
        .filter((file) => !file.endsWith('input-usage.ts'))
        .map((file) => lexSource(readFileSync(file, 'utf8')).code)
      const readByName = (key: string): boolean => serverCode.some((code) => code.includes(`'${key}'`) || code.includes(`"${key}"`))
      const stale = CODE_READ_INPUT_KEYS.filter((key) => !readByName(key))
      check(CODE_READ_INPUT_KEYS.length >= 4 && stale.length === 0, `代码直读名单无陈名（每键都在服务端源码按名取用；陈名：${stale.join('、') || '无'}）`)
      check(!readByName('probe_bogus_slot_key'), `负例：假键在源码里扫不到按名取用（实得 ${String(readByName('probe_bogus_slot_key'))}）`)

      const factoryKeys = readdirSync(TEMPLATES_DIR)
        .filter((n) => /\.ya?ml$/.test(n) && !n.startsWith(BRIDGED_RESIDUE_PREFIX))
        .map((n) => n.replace(/\.ya?ml$/, ''))
      check(factoryKeys.length >= 10, `出厂模板可枚举（读到 ${factoryKeys.length} 份）`)
      const unregistered: string[] = []
      for (const key of factoryKeys) {
        const tpl = loadTemplate(key)
        const referenced = referencedInputKeys(tpl)
        for (const def of tpl.inputs) {
          if (!referenced.has(def.key) && !CODE_READ_INPUT_KEYS.includes(def.key)) unregistered.push(`${key}.${def.key}`)
        }
      }
      check(unregistered.length === 0, `出厂说明书零空转键：代码直读键漏登记即在此判红（漏登记：${unregistered.join('、') || '无'}）`)
      const mengbao = loadTemplate('mengbao-episode')
      const yamlBlind = mengbao.inputs.map((i) => i.key).filter((key) => !referencedInputKeys(mengbao).has(key))
      check(yamlBlind.includes('continuity_context') && CODE_READ_INPUT_KEYS.includes('continuity_context'), `负例：承接包槽位在 YAML 面确实无人读、只靠名单豁免（YAML 盲区 ${yamlBlind.join('、') || '无'}）`)

      // 目录面（模型唯一看得见的说明书）：无消费点的键要带着点名串出现，且追加在既有 token 之后不动原文
      const { renderCatalogForPrompt, UNREFERENCED_INPUT_MARKER } = await import('../src/services/creation-chat/agent/template-catalog')
      const catalogText = renderCatalogForPrompt([
        {
          key: 'probe-t',
          name: '探针模板',
          genre: 'other',
          version: 1,
          stepCount: 1,
          reviewGate: false,
          gates: [],
          voiceTrack: false,
          postEdit: false,
          complianceCheck: false,
          inputs: [
            { key: 'tone', kind: 'text', required: false, label: '语气', unreferenced: true },
            { key: 'brief', kind: 'text', required: true, label: '简报' },
            { key: 'photos', kind: 'files', required: true, accept: ['.jpg', '.png'], unreferenced: true },
            { key: 'mode', kind: 'select', required: false, options: ['a', 'b'], default: 'a', range: undefined, visibleWhen: 'x == 1', unreferenced: true },
          ],
        },
      ] as never)
      check(catalogText.includes(`tone(text,可选)「语气」${UNREFERENCED_INPUT_MARKER}`), `可选文本输入被点名（实得片段：${/tone\([^\n；]*/.exec(catalogText)?.[0] ?? '缺失'}）`)
      check(catalogText.includes(`photos(files,必填)〔可收 .jpg/.png〕${UNREFERENCED_INPUT_MARKER}`), '点名串追加在可收格式之后，既有 token 原文不动')
      check(catalogText.includes(`mode(select,可选，可选值=a|b，默认="a"，仅当 x == 1)${UNREFERENCED_INPUT_MARKER}`), '带可选值/默认/条件必填的输入点名位置一致')
      check(catalogText.includes('brief(text,必填)「简报」') && !catalogText.includes('brief(text,必填)「简报」〔'), '有消费点的输入不带点名串（必填 token 未被污染）')
      check(catalogText.split(UNREFERENCED_INPUT_MARKER).length - 1 === 3, `一枚输入最多带一次点名（出现 ${catalogText.split(UNREFERENCED_INPUT_MARKER).length - 1} 次）`)

      // 披露清单的跨文件契约：回执里写出的键名必须全在搬运清单里，否则停在审阅闸的那次运行回填时静默丢一类披露
      const runsSrc = readFileSync(join(REPO_ROOT, 'apps/server', 'src', 'services', 'creation-workspace', 'template-runs.ts'), 'utf8')
      const runnerSrc = readFileSync(join(REPO_ROOT, 'apps/server', 'src', 'services', 'creation-workspace', 'runner.ts'), 'utf8')
      const roster = [...(runsSrc.match(/INPUT_NOTICE_KEYS = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
      const written = [...runsSrc.matchAll(/notices\['([^']+)'\]/g)].map((m) => m[1])
      check(roster.length >= 2 && written.length === roster.length && written.every((k) => roster.includes(k)) && roster.every((k) => written.includes(k)), `回执披露键与搬运清单逐一对齐（清单 ${roster.join('、') || '空'} / 写入 ${written.join('、') || '空'}）`)
      check(runnerSrc.includes('INPUT_NOTICE_KEYS') && runnerSrc.includes('gate.inputNotices') && !runnerSrc.includes("['ignored_keys']"), '挂起态按清单搬运披露，不在 runner 里硬写单个键名')
      const toolDesc = (await import('../src/services/creation-workspace/workspace-tools')).WORKSPACE_TOOL_SCHEMAS.find((t) => t.function.name === 'run_template')?.function.description ?? ''
      const { WORKSPACE_PERSONA } = await import('../src/services/creation-workspace/context')
      check(WORKSPACE_PERSONA.length > 0 && toolDesc.includes('ineffective_keys') && toolDesc.includes(UNREFERENCED_INPUT_MARKER), `工具说明同时点名无效标记与回执字段（实得含标记：${String(toolDesc.includes(UNREFERENCED_INPUT_MARKER))}）`)
      check(!catalogText.includes('undefined'), '目录 token 不含 undefined（可选字段拼接没漏判）')
    },
  },
})
