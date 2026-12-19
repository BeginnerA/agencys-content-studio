/**
 * 集级参数热调面板的界面契约判据（由 probe-web-logic 的「热调参数」分节调用，本身不是探针）。
 *
 * 要拦的改坏：这块界面是「服务端白名单 + 供应商能力真源」的投影，两侧各写一份规则时坏得无声——
 * - 界面多给一个服务端不认的键，用户填完提交才吃 400；
 * - 界面漏给一个键，热调永远改不到它，而写侧与读侧都看不出差别；
 * - 界面抄一份画质档或预设值，模型目录一变候选就漂（档位真源在服务端能力表）；
 * - 字段只剩英文键名或「0–2」「256–65536」这类供应商口径措辞时，界面等价于把内部术语上屏，
 *   使用者只能盲试；
 * - 把通道与型号摆在主面，等于让普通使用者去做只有专家才该做的决定。
 *
 * 手法：界面契约与控件上下文装配都经探针的 node:vm 装载执行（lib/run-params-ui.ts 零依赖，
 * views/run-detail/use-param-field-ctx.ts 只吃这两个 lib 模块，装载时把它们桩成同一 realm 的真模块），
 * 服务端一侧用真闸 validateRunParams 与真解析器复验（不另写宽松版）；Vue 组件本体不被执行，
 * 只能按源码形态钉接线。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, quotedSource, type Checker } from './probe-lib'
import { lexSource } from './lex-source'
import type { WebModuleLoader } from './web-dict-audit'

interface UiField {
  key: string
  label: string
  help: string
  control: string
  advanced?: boolean
  numeric?: boolean
  needAction?: string
}
interface UiGroup {
  key: string
  label: string
  blurb: string
  fields: UiField[]
}
interface RunParamsUiModule {
  ALL_PARAM_GROUPS: string[]
  PARAM_GROUPS_UI: UiGroup[]
  TEMPERATURE_CHOICES: Array<{ value: string; label: string; note: string }>
  MAX_TOKEN_CHOICES: Array<{ value: string; label: string }>
  IMAGE_SIZE_CHOICES: Array<{ value: string; label: string }>
  OUTPUT_SIZE_CHOICES: Array<{ value: string; label: string }>
  pixelChoicesOf: (group: string) => Array<{ value: string; label: string }>
  fieldUiOf: (group: string, key: string) => UiField | undefined
  fieldLabelOf: (group: string, key: string) => string
  paramFieldLabel: (group: string, key: string) => string
  groupLabelOf: (group: string) => string
  visibleGroupsOf: (actionKeys: string[]) => string[]
  fieldsOf: (g: UiGroup, actionKeys: string[], tier: 'basic' | 'advanced') => UiField[]
  hasAdvancedFields: (g: UiGroup, actionKeys: string[]) => boolean
  tierModeOf: (caps: { consumption: string; selectableResolutions: string[] } | null) => string
  CUSTOM_CHOICE: string
  renderPlanOf: (
    ctx: {
      choices: Array<{ value: string; label: string }>
      allowCustom?: boolean
      lock: string
    },
    value: string,
    forcedCustom: boolean,
  ) => { select: boolean; input: boolean; selectValue: string; keepValue: string }
}

/** 一个候选列表，供控件取舍判据取样 */
const ONE_CHOICE = [{ value: '720p', label: '720p（推荐）' }]

/** 装配函数产出的控件上下文（与 lib/run-params-ui 的 FieldCtx 同形，探针侧只声明判据用到的面） */
interface FieldCtxShape {
  choices: Array<{ value: string; label: string }>
  blank: string
  note: string
  lock: string
  suggest: string[]
  datalist: Array<{ value: string; label: string }>
  allowCustom?: boolean
  placeholder?: string
  min?: number
  max?: number
  step?: number
}
interface CtxModule {
  useParamFieldCtx: (src: Record<string, unknown>) => (g: UiGroup, f: UiField) => FieldCtxShape
}
interface VoiceEchoModule {
  audioBlockedDesc: (v: unknown) => string
  manualVoiceIssue: (v: unknown, s: string) => string
}

/** 服务端一侧真出口（由探针入口注入，避免在界面判据里另抄一份规则） */ export interface RunParamsServerDeps {
  runParamFields: (group: string) => string[]
  validateRunParams: (raw: unknown) => {
    params: Record<string, Record<string, unknown>>
    errors: string[]
  }
  parsePixelSize: (raw?: string | null) => unknown
  parseComposePixelSize: (raw?: string | null) => unknown
  parseTierSpelling: (raw?: string | null) => string | null
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')
const CJK = /[㐀-鿿぀-ヿ一-龥]/

/** 该字段在服务端是数字规则还是字符串规则——由真闸判，不在探针里抄类型表 */
function isNumberField(deps: RunParamsServerDeps, group: string, key: string): boolean {
  const probe = deps.validateRunParams({ [group]: { [key]: '1.5' } })
  const got = probe.params[group]?.[key]
  return typeof got === 'number'
}

/** 按控件选型给一个「界面上真会提交出去」的代表值（候选为空时给该控件允许的最小合法形态） */
function sampleValueOf(ui: RunParamsUiModule, group: string, f: UiField): unknown {
  switch (f.control) {
    case 'pixel':
      return ui.pixelChoicesOf(group)[0]?.value
    case 'style':
      return Number(ui.TEMPERATURE_CHOICES[0]?.value)
    case 'tokens':
      return Number(ui.MAX_TOKEN_CHOICES[0]?.value)
    case 'seconds':
      return 10
    case 'voice':
      return 'Cherry'
    case 'channel':
      return 'dashscope'
    case 'model':
      return 'z-image-turbo'
    default:
      return undefined
  }
}

/** 「热调参数界面契约」分节 */
export function makeRunParamsSection(check: Checker['check'], loadWebModule: WebModuleLoader, deps: RunParamsServerDeps): () => Promise<void> {
  return async () => {
    const ui = loadWebModule<RunParamsUiModule>('lib/run-params-ui.ts')
    const groups = ui.PARAM_GROUPS_UI
    const uiKeys = groups.flatMap((g) => g.fields.map((f) => `${g.key}.${f.key}`))

    /* 取数自证：两侧清单都真拿到了，否则后面的对账是空集自证 */
    check(groups.length === 4 && uiKeys.length >= 10, `界面契约含 4 组共 ${uiKeys.length} 个字段（组：${groups.map((g) => g.key).join('/')}）`)
    const srvAll = ['image', 'video', 'audio', 'llm', 'compliance'].map((g) => `${g}:${deps.runParamFields(g).length}`)
    check(deps.runParamFields('image').length >= 3 && deps.runParamFields('compliance').length === 1, `服务端白名单逐组取到键（${srvAll.join(' ')}）`)

    /* 一、字段集逐组求差集：界面多给即 400，漏给即永远调不到 */
    const allowedUnlisted: Record<string, string[]> = { audio: ['ack_default'] }
    let uiExtraTotal = 0
    let srvMissTotal = 0
    for (const g of groups) {
      const srvKeys = deps.runParamFields(g.key)
      const uiExtra = g.fields.map((f) => f.key).filter((k) => !srvKeys.includes(k))
      const srvMiss = srvKeys.filter((k) => !g.fields.some((f) => f.key === k))
      const expectMiss = allowedUnlisted[g.key] ?? []
      uiExtraTotal += uiExtra.length
      srvMissTotal += srvMiss.filter((k) => !expectMiss.includes(k)).length
      check(uiExtra.length === 0, `${g.key} 界面字段都在服务端白名单内（界面多出会被 400 的键：${uiExtra.join('/') || '无'}）`)
      check(srvMiss.join('/') === expectMiss.join('/'), `${g.key} 服务端白名单在界面不缺项（应只在界面外：${expectMiss.join('/') || '无'}；实得：${srvMiss.join('/') || '无'}）`)
    }
    check(uiExtraTotal === 0 && srvMissTotal === 0, `四组字段集与服务端白名单逐组对齐（界面多 ${uiExtraTotal} / 界面漏 ${srvMissTotal}）`)
    check(deps.runParamFields('compliance').join('/') === 'enabled', '合规开关仍是 compliance.enabled 单键（面板按三态渲染，不进字段白名单）')

    /* 二、界面给出的每个字段与预设，服务端同一判据都收（含负例，防零报错恒真） */
    const payload: Record<string, Record<string, unknown>> = {}
    for (const g of groups) {
      for (const f of g.fields) {
        const v = sampleValueOf(ui, g.key, f)
        if (v !== undefined) (payload[g.key] ??= {})[f.key] = v
      }
    }
    const combined = deps.validateRunParams(payload)
    check(combined.errors.length === 0, `界面全部字段同时提交时服务端零报错（实得：${combined.errors.join('；') || '无'}）`)
    const negative = deps.validateRunParams({ image: { not_a_whitelist_key: 1 } })
    const badPixel = deps.validateRunParams({ image: { size: '1080' } })
    check(negative.errors.length > 0 && badPixel.errors.length > 0, `负例仍被真闸拒（未知键 ${negative.errors.length} 条 / 非像素串 ${badPixel.errors.length} 条），上面的零报错不是空跑`)

    /* 三、预设值必须通过服务端同一个解析器（界面抄的档位会随模型目录漂，这里只复验像素域与数值域） */
    const badImage = ui.IMAGE_SIZE_CHOICES.filter((c) => deps.parsePixelSize(c.value) === null)
    const badOutput = ui.OUTPUT_SIZE_CHOICES.filter((c) => deps.parseComposePixelSize(c.value) === null)
    check(badImage.length === 0, `出图尺寸预设都过 parsePixelSize（不过：${badImage.map((c) => c.value).join('/') || '无'}）`)
    check(badOutput.length === 0, `成片尺寸预设都过 parseComposePixelSize 的偶数边长要求（不过：${badOutput.map((c) => c.value).join('/') || '无'}）`)
    check(ui.pixelChoicesOf('image') === ui.IMAGE_SIZE_CHOICES && ui.pixelChoicesOf('video') === ui.OUTPUT_SIZE_CHOICES && ui.pixelChoicesOf('llm').length === 0, '尺寸预设按组取用（未知组退回手填而不是复用别组预设）')
    const temps = ui.TEMPERATURE_CHOICES.map((c) => Number(c.value))
    check(temps.length >= 2 && temps.every((n) => Number.isFinite(n) && n >= 0 && n <= 2) && temps.every((n, i) => i === 0 || n > temps[i - 1]!), `措辞风格档位严格递增且落在服务端 [0,2]（实得 ${temps.join('/')}）`)
    check(ui.TEMPERATURE_CHOICES.every((c) => c.note.trim().length >= 4) && ui.TEMPERATURE_CHOICES.every((c) => CJK.test(c.label)), '每个措辞档位都带中文说明（只有数值等于把 0.2 与 1.2 的差别留给使用者猜）')
    const tokens = ui.MAX_TOKEN_CHOICES.map((c) => Number(c.value))
    check(tokens.every((n) => Number.isInteger(n) && n >= 256 && n <= 65536) && tokens.every((n, i) => i === 0 || n > (tokens[i - 1] ?? -1)), `输出上限档位都是服务端值域内的递增整数（实得 ${tokens.join('/')}）`)
    check(
      ui.MAX_TOKEN_CHOICES.every((c) => CJK.test(c.label)),
      '输出上限档位标签带中文用途说明，不是裸数字',
    )

    /* 四、画质档候选不在界面抄第二份（唯一真源是服务端能力出口，界面只判三态） */
    const libSrc = readWeb(join('lib', 'run-params-ui.ts'))
    check(!/'\d{3,4}p'/.test(libSrc), '界面契约里没有 480p/720p 之类档位字面量（档位候选只能来自服务端能力出口）')
    check(ui.tierModeOf(null) === 'text' && ui.tierModeOf({ consumption: 'tier', selectableResolutions: [] }) === 'none' && ui.tierModeOf({ consumption: 'wh', selectableResolutions: ['720p'] }) === 'none' && ui.tierModeOf({ consumption: 'tier', selectableResolutions: ['720p'] }) === 'select', '画质控件三态：取不到能力退回手填、非档位通道连手填都不给、有背书档位才给下拉')

    /* 五、措辞面：中文标签 + 「改了会怎样」，且不把内部键名或供应商口径原样上屏 */
    const allKeys = ['provider', 'model', 'size', 'resolution', 'output_size', 'duration', 'voice', 'temperature', 'max_tokens']
    const bareLabels = groups.flatMap((g) => g.fields.filter((f) => !CJK.test(f.label) || f.label.trim() === f.key || !CJK.test(f.help) || f.help.trim().length < 12).map((f) => `${g.key}.${f.key}`))
    check(bareLabels.length === 0, `每个字段都有中文标签与 ≥12 字的中文说明（不达标：${bareLabels.join('/') || '无'}）`)
    const jargon = groups.flatMap((g) => g.fields.filter((f) => allKeys.some((k) => `${f.label} ${f.help}`.includes(k))).map((f) => `${g.key}.${f.key}`))
    check(jargon.length === 0, `标签与说明里不出现服务端键名（泄漏：${jargon.join('/') || '无'}）`)
    check(
      groups.every((g) => g.label.trim() && CJK.test(g.label) && g.blurb.trim().length >= 6),
      '每组都有中文名与一句话职责说明（组级说明缺失时使用者不知道该组管成片里的哪一层）',
    )

    /* 六、控件选型与服务端类型对齐：数字规则必须 numeric，否则提交前不转 Number */
    const numericMismatch = groups.flatMap((g) => g.fields.filter((f) => (f.numeric === true) !== isNumberField(deps, g.key, f.key)).map((f) => `${g.key}.${f.key}(界面 numeric=${f.numeric === true})`))
    check(numericMismatch.length === 0, `numeric 标记与服务端 number/string 规则逐键一致（不一致：${numericMismatch.join('/') || '无'}）`)
    const controls = groups.flatMap((g) => g.fields.map((f) => `${g.key}.${f.key}=${f.control}`))
    check(groups.every((g) => g.fields.every((f) => typeof f.control === 'string' && f.control.length > 0)) && new Set(controls).size === controls.length, `每个字段都声明了控件选型（${controls.length} 项）`)

    /* 七、收纳：通道与型号只进「高级」，主面不得整组空掉 */
    const probeActions = ['ai_image', 'ai_video', 'ffmpeg_merge', 'tts', 'ai_text', 'subtitle']
    const advancedKeys = groups.flatMap((g) => ui.fieldsOf(g, probeActions, 'advanced').map((f) => `${g.key}.${f.key}`))
    const basicKeys = groups.flatMap((g) => ui.fieldsOf(g, probeActions, 'basic').map((f) => `${g.key}.${f.key}`))
    check(advancedKeys.every((k) => k.endsWith('.provider') || k.endsWith('.model') || k.endsWith('.max_tokens')) && advancedKeys.length > 0, `「高级」区只装通道/型号与输出上限（实得：${advancedKeys.join('/')}）`)
    const tierKeys = [...advancedKeys, ...basicKeys]
    check(new Set(tierKeys).size === tierKeys.length && tierKeys.length === groups.reduce((n, g) => n + g.fields.length, 0), `主面与「高级」区互不重叠且并集覆盖全部字段（折叠不等于丢字段：${tierKeys.length} 项）`)
    check(!basicKeys.some((k) => k.endsWith('.provider') || k.endsWith('.model')), '主面不再出现通道与型号字段（专家项不摆在普通使用者面前）')
    check(
      groups.every((g) => ui.fieldsOf(g, probeActions, 'basic').length > 0),
      '每组主面都至少留一个字段（不能把整组塞进折叠区导致主面空白）',
    )
    check(groups.every((g) => ui.hasAdvancedFields(g, probeActions) === ui.fieldsOf(g, probeActions, 'advanced').length > 0) && ui.hasAdvancedFields(groups[2]!, []) === true, '折叠条出现与否与高级字段数同源（步骤未加载时也按字段声明判，不出现有折叠条却无字段）')

    /* 八、可见性：死字段不误导，取不到步骤时保守全显示 */
    check(ui.visibleGroupsOf([]).join(',') === ui.ALL_PARAM_GROUPS.join(','), '步骤未加载时四组全显示（拿不到 actionKeys 就少显示字段会误导使用者）')
    const groupByAction: Array<[string, string]> = [
      ['ai_image', 'image'],
      ['ai_video', 'video'],
      ['ffmpeg_merge', 'video'],
      ['tts', 'audio'],
      ['ai_text', 'llm'],
      ['subtitle', 'llm'],
    ]
    const wrongVisible = groupByAction.filter(([a, g]) => ui.visibleGroupsOf([a]).length !== 1 || ui.visibleGroupsOf([a])[0] !== g)
    check(wrongVisible.length === 0, `单动作只放出它真正读取的组（不符：${wrongVisible.map(([a]) => a).join('/') || '无'}）`)
    check(ui.visibleGroupsOf(['compose', 'quality_report']).join(',') === ui.ALL_PARAM_GROUPS.join(','), '动作全不在读参数表内时保守全显示（而不是把面板清空）')
    check(ui.visibleGroupsOf(['tts', 'ai_image']).join(',') === 'image,audio', '多动作时按 ALL_PARAM_GROUPS 固定次序输出（渲染顺序不随入参顺序漂）')
    const videoGroup = groups.find((g) => g.key === 'video')!
    const withoutMerge = ui.fieldsOf(videoGroup, ['ai_video'], 'basic').map((f) => f.key)
    const withMerge = ui.fieldsOf(videoGroup, ['ai_video', 'ffmpeg_merge'], 'basic').map((f) => f.key)
    check(!withoutMerge.includes('output_size') && withMerge.includes('output_size'), '成片尺寸只在含合成步骤的 run 露出（无 ffmpeg_merge 时改了不生效）')
    const noSteps = ui.fieldsOf(videoGroup, [], 'basic').map((f) => f.key)
    check(noSteps.includes('output_size'), `步骤未加载时不过滤 needAction 字段（与组可见性同一口径，实得主面：${noSteps.join('/')}）`)

    /* 九、留痕与查表：脏键原样带出，不把审计数据改写空 */
    check(ui.fieldLabelOf('video', 'duration') === '单镜时长（秒）' && ui.paramFieldLabel('video', 'duration').startsWith('视频·'), `留痕字段名带组前缀与中文标签（实得「${ui.paramFieldLabel('video', 'duration')}」）`)
    check(ui.fieldLabelOf('video', 'legacy_dirty_key') === 'legacy_dirty_key' && ui.groupLabelOf('unknown') === 'unknown', '未命中白名单的历史脏键原样带出（改写成空等于抹掉审计线索）')
    check(ui.fieldUiOf('audio', 'voice')?.control === 'voice' && ui.fieldUiOf('audio', 'nope') === undefined, '按组+键查字段视图命中真实控件选型，未命中返回 undefined')

    /* 十、组件接线：契约真被面板消费，而不是 lib 里养着一份没人用的说明书 */
    const panelRaw = readWeb(join('views', 'run-detail', 'RunParamsPanel.vue'))
    // 脚本面走去注释视图判（注释里出现同名措辞不算接线）；模板 markup 只能用原文判——JS 词法视图会打散 <template> 块
    const panel = lexSource(panelRaw).code
    check(panel.includes("from '../../lib/run-params-ui'") && panel.includes('PARAM_GROUPS_UI'), '面板按界面契约取字段，不再自带一份白名单')
    check(panelRaw.includes("import RunParamField from './RunParamField.vue'") && (panelRaw.match(/<RunParamField/g) ?? []).length === 2, '主面与「高级」区都交给同一个控件渲染器（字段渲染只有一处实现）')
    check(!panel.includes('覆盖模板默认模型') && !panel.includes('音色 id') && !/ph:\s*'/.test(panel), '面板里已无「音色 id」「覆盖模板默认模型」这类供应商口径占位与本地字段表')
    check(panel.includes('readAutoHealLog(props.run.input)'), '自愈留痕读侧接线未动（内部键不进摘要类守卫同源）')
    check(/\(out\[g\.key\] \?\?= \{\}\)\[f\.key\] = null/.test(panel) && panel.includes('baseline[fk(g.key, f.key)]'), '清空已填字段仍提交 null 取消覆盖，并按打开面板时的快照判定（未碰过的空字段不发 null）')
    check(panel.includes('res.applied') && panel.includes('runApi.updateParams'), '提交回执逐键回灌表单与基线（已清除的键不再重复发 null）')
    check(panel.includes("complianceSel.value === 'true'") && (panel.match(/COMPLIANCE_OPTIONS/g) ?? []).length >= 2, '合规三态（跟随/启用/关闭）写侧仍在，选「跟随」且已有覆盖时传 null 清除')
    check(panel.includes('paramFieldLabel(') && !/\{\{ c\.group \}\}\.\{\{ c\.key \}\}/.test(panelRaw), '留痕行用上屏中文标签而不是 group.key 原键')
    check(panel.includes('configApi.providers()') && /templateApi\s*\.\s*prefill\(/.test(panel), '通道候选取自 AI 配置在用实例、档位与声线候选取自模板预填（界面不另立一份候选真源）')
    check(/if \(!canEdit\.value\) return/.test(panel) && panel.includes('refsFailed'), '只读 run 不取候选，取数失败走 refsFailed 分支（不把「读不到」说成「没有」）')
    const inspectorRaw = readWeb(join('views', 'run-detail', 'RunInspector.vue'))
    check(inspectorRaw.includes('<RunParamsPanel') && /:action-keys="steps\.map\(\(s\) => s\.actionKey\)"/.test(inspectorRaw), '面板真实挂在运行详情「参数」页并收到 actionKeys（可见性判据有数据源，否则整段是死代码）')

    const fieldRaw = readWeb(join('views', 'run-detail', 'RunParamField.vue'))
    const field = lexSource(fieldRaw).code
    check(field.includes('FieldHelp') && fieldRaw.includes(':text="field.help"'), '字段说明由统一提示组件承载，不靠 placeholder 挤在输入框里')
    check(fieldRaw.includes('<SearchSelect') && fieldRaw.includes('<datalist'), '型号走可搜索候选、声线走候选 + 手输（两者候选都由面板算好传入）')
    const lockBranch = /v-if="ctx\.lock"([\s\S]{0,240}?)(<template|<input|<select)/.exec(fieldRaw)
    check(!!lockBranch && lockBranch[2] === '<template', '没有可覆盖对象时只呈现成因，不给填了也不生效的输入框')
    check(field.includes('renderPlanOf(') && field.includes('plan.select') && field.includes('plan.input'), '控件取舍不在组件里另写一份，一律走契约模块的 renderPlanOf（否则判据与渲染会各漂一边）')
    check(fieldRaw.includes('（当前值，不在候选）') && fieldRaw.includes(':options="ctx.suggest"'), '已填但不在候选里的值在下拉里原样标注，型号候选确实接到搜索控件')
    check(!/grid-template-columns:\s*1fr 1fr/.test(panelRaw) && panelRaw.includes('curRows'), '字段单列排布、生效值只列改过的组（窄侧栏里两列加四行「未覆盖」会把面板铺成参差碎块）')
    const quoted = [...libSrc.matchAll(new RegExp(quotedSource(), 'g'))].map((m) => m[1]!)
    check(quoted.length > 40, `界面契约源码真读到 ${quoted.length} 个字面量（措辞判据不是对空文本跑出来的）`)

    /* 十一、控件上下文的装配函数被执行侧复验（候选、三态成因、按通道收窄） */
    const ve = loadWebModule<VoiceEchoModule>('lib/voice-echo.ts')
    const ctxMod = loadWebModule<CtxModule>('views/run-detail/use-param-field-ctx.ts', {
      stubs: {
        '../../lib/run-params-ui': ui as unknown as Record<string, unknown>,
        '../../lib/voice-echo': ve as unknown as Record<string, unknown>,
      },
    })
    check(typeof ctxMod.useParamFieldCtx === 'function', '装配模块装载成功且真导出装配函数（下面的判据不是只对源码文本跑）')

    const capsTier = { model: 'wan-x', consumption: 'tier', selectableResolutions: ['720p', '1080p'], defaultResolution: '720p', durations: [5, 10], defaultDuration: 5 }
    const capsWh = { model: 'wan-x', consumption: 'wh', selectableResolutions: [], defaultResolution: null, durations: [], defaultDuration: 0 }
    /** 假 ref 只需被读：装配函数只取 `.value`，因此普通对象即可充当，不必引 vue 运行时 */
    const build = (over: Record<string, unknown> = {}) =>
      ctxMod.useParamFieldCtx({
        providers: { value: [] },
        videoCaps: { value: null },
        voiceInfo: { value: null },
        refsLoading: { value: false },
        refsFailed: { value: false },
        draftOf: () => '',
        ...over,
      })

    const tierField = ui.fieldUiOf('video', 'resolution')!
    const secField = ui.fieldUiOf('video', 'duration')!
    const audioGroup = groups.find((g) => g.key === 'audio')!
    const imageGroup = groups.find((g) => g.key === 'image')!
    const voiceField = ui.fieldUiOf('audio', 'voice')!
    const chField = ui.fieldUiOf('image', 'provider')!
    const mdField = ui.fieldUiOf('image', 'model')!
    check(!!tierField && !!secField && !!voiceField && !!chField && !!mdField, '被装配判据覆盖的字段都在界面契约里查得到（改名即判红，不留悬空夹具）')

    const tierSel = build({ videoCaps: { value: capsTier } })(videoGroup, tierField)
    check(tierSel.lock === '' && tierSel.choices.map((c) => c.value).join(',') === '720p,1080p' && (tierSel.choices[0]?.label ?? '').includes('推荐'), `能力表背书档位时按它给候选并标出推荐（实得：${tierSel.choices.map((c) => c.label).join('/')}）`)
    const tierWh = build({ videoCaps: { value: capsWh } })(videoGroup, tierField)
    const tierIgnored = build({ videoCaps: { value: { ...capsWh, consumption: 'ignored' } } })(videoGroup, tierField)
    check(tierWh.lock.includes('成片尺寸') && tierWh.choices.length === 0 && tierIgnored.lock.includes('不会改变出片') && tierIgnored.choices.length === 0, `按像素下发与压根不读档位的通道各自锁住画质档并说不同成因（wh：「${tierWh.lock}」；ignored：「${tierIgnored.lock}」）`)
    const tierText = build()(videoGroup, tierField)
    check(tierText.lock === '' && tierText.choices.length === 0 && !!tierText.placeholder, `取不到能力时退回手填而不是断言「无档位」（占位「${tierText.placeholder ?? ''}」，说明「${tierText.note}」）`)

    const secCaps = build({ videoCaps: { value: capsTier } })(videoGroup, secField)
    const secFallback = build()(videoGroup, secField)
    check(secCaps.min === 5 && secCaps.max === 10 && secFallback.min === 1 && secFallback.max === undefined && (secFallback.placeholder ?? '').includes('不低于') && secFallback.note.includes('暂无背书'), `单镜时长域随能力表收窄；取不到能力表时只给下限、不自造上界（能力表：${secCaps.min}–${secCaps.max}；无能力表：min ${secFallback.min}、max ${String(secFallback.max)}、占位「${secFallback.placeholder ?? ''}」）`)

    const vBlocked = build({
      voiceInfo: { value: { audioBlocked: { provider: 'minimax', instances: [{ id: 1, name: '实例A', model: null, reason: 'asr' }] }, candidates: [{ value: 'Cherry', label: 'Cherry', gender: 'female' }] } },
    })(audioGroup, voiceField)
    check(!!vBlocked.lock && vBlocked.datalist.length === 0, `配音池为空时只呈现成因、不给填了也不生效的声线框（成因起首「${vBlocked.lock.slice(0, 16)}…」）`)
    const voiceBase = { audioBlocked: null, candidates: [{ value: 'Cherry', label: 'Cherry', gender: 'female' }], voice: 'Cherry', source: 'instance', genderVoice: null }
    const vOk = build({ voiceInfo: { value: voiceBase } })(audioGroup, voiceField)
    check(vOk.lock === '' && vOk.datalist.length === 1 && (vOk.datalist[0]?.label ?? '').includes('女声') && vOk.note.includes('本集生效') && vOk.note.includes('来源'), `声线候选带性别标注并回显生效值与来源（说明「${vOk.note}」）`)
    const vDirty = build({ voiceInfo: { value: voiceBase }, draftOf: (_g: string, k: string) => (k === 'voice' ? '中文音色' : '') })(audioGroup, voiceField)
    check(vDirty.note.includes('非 ASCII'), `手输非 ASCII 声线令牌即时预警，不等执行链静默回落（实得「${vDirty.note.slice(0, 26)}…」）`)

    const chLoading = build({ refsLoading: { value: true } })(imageGroup, chField)
    check(chLoading.lock === '' && chLoading.note.includes('正在读取'), `候选还在读时说「正在读取」而不是断言未配置（实得「${chLoading.note}」）`)
    const chFailed = build({ refsFailed: { value: true } })(imageGroup, chField)
    const chEmpty = build()(imageGroup, chField)
    check(chFailed.lock === '' && chFailed.note.includes('未能读取') && !!chFailed.placeholder && chEmpty.lock.includes('尚未配置') && !chEmpty.note.includes('未能读取'), `读不到与真没配说不同的话：前者放开手填交服务端裁决，后者锁住输入并指路配置入口（读不到：「${chFailed.note}」；没配：「${chEmpty.lock.slice(0, 18)}…」）`)
    const mkProvider = (key: string, serviceType: string, configs: Array<Record<string, unknown>>): Record<string, unknown> => ({ key, name: key.toUpperCase(), isActive: true, serviceType, configs })
    const chNoActiveInst = build({ providers: { value: [mkProvider('a', 'image', [{ model: 'm', isActive: false }])] } })(imageGroup, chField)
    const chOtherType = build({ providers: { value: [mkProvider('v', 'video', [{ model: 'm', isActive: true }])] } })(imageGroup, chField)
    check(chNoActiveInst.lock.includes('尚未配置') && chOtherType.lock.includes('尚未配置'), '服务商实例全部停用、或实例属于别的通道类型时都不算可用候选（否则会给出填了不生效的通道）')
    const providersTwo = [mkProvider('a', 'image', [{ model: 'a-ready', isActive: true }]), mkProvider('b', 'image', [{ model: 'b-ready', isActive: true }])]
    const mdAll = build({ providers: { value: providersTwo } })(imageGroup, mdField)
    const mdNarrow = build({ providers: { value: providersTwo }, draftOf: (_g: string, k: string) => (k === 'provider' ? 'a' : '') })(imageGroup, mdField)
    check(mdAll.suggest.join(',') === 'a-ready,b-ready' && mdNarrow.suggest.join(',') === 'a-ready', `型号候选按已选通道收窄（未选通道：${mdAll.suggest.join('/')}；选 a：${mdNarrow.suggest.join('/')}）`)

    const shapeProbe = build({
      providers: { value: providersTwo },
      videoCaps: { value: capsTier },
      voiceInfo: { value: { ...voiceBase, candidates: [] } },
    })
    const ctxEmpty = (c: FieldCtxShape): string[] => ['choices', 'blank', 'note', 'lock', 'suggest', 'datalist'].filter((k) => (c as unknown as Record<string, unknown>)[k] === undefined)
    const ctxDead = (c: FieldCtxShape): boolean => !c.choices.length && !c.suggest.length && !c.datalist.length && !c.placeholder && c.min === undefined && !c.note && !c.lock
    const shapeIssues = groups.flatMap((g) =>
      g.fields.map((f) => {
        const c = shapeProbe(g, f)
        const miss = ctxEmpty(c)
        if (miss.length) return `${g.key}.${f.key} 缺 ${miss.join('/')}`
        return ctxDead(c) ? `${g.key}.${f.key} 装配出空控件` : ''
      }),
    )
    check(shapeIssues.filter(Boolean).length === 0, `每个字段都装配出完整且有用的控件上下文（问题：${shapeIssues.filter(Boolean).join('、') || '无'}）`)

    const ctxSrc = readWeb(join('views', 'run-detail', 'use-param-field-ctx.ts'))
    const ctxCode = lexSource(ctxSrc).code
    check(panel.includes('useParamFieldCtx(') && ctxCode.includes('export function useParamFieldCtx') && !/function tierCtx/.test(panel), '控件上下文装配只有一处实现（面板调用它，自己不留副本）')
    check(ctxCode.includes('tierModeOf(') && ctxCode.includes('selectableResolutions') && !/'\d{3,4}p'/.test(ctxCode), '档位三态判据沿用界面契约的 tierModeOf 与能力出口字段，装配处不另抄一份档位表')

    /* 十二、控件取舍判据（渲染器与探针同源）：同一字段同一时刻只出一个可编辑控件 */
    const planBlank = ui.renderPlanOf({ choices: ONE_CHOICE, allowCustom: true, lock: '' }, '', false)
    check(planBlank.select && !planBlank.input && planBlank.selectValue === '' && !planBlank.keepValue, `未覆盖时只出一个下拉——空值不等于「填了个不在预设里的值」（实得 select=${planBlank.select} input=${planBlank.input}）`)
    const planForced = ui.renderPlanOf({ choices: ONE_CHOICE, allowCustom: true, lock: '' }, '', true)
    check(planForced.select && planForced.input && planForced.selectValue === ui.CUSTOM_CHOICE, '只有显式选了「其他」才并排出手填框（选项目身已说明它不放开手填）')
    const planNoCand = ui.renderPlanOf({ choices: [], allowCustom: false, lock: '' }, '', false)
    check(!planNoCand.select && planNoCand.input, '压根没有候选时退回手填，不给一个只有「跟随」一项的空下拉')
    const planStale = ui.renderPlanOf({ choices: ONE_CHOICE, allowCustom: false, lock: '' }, '1080p', false)
    check(planStale.select && !planStale.input && planStale.keepValue === '1080p' && planStale.selectValue === '1080p', `已填但不在候选里的值原样留在下拉并标注，不另开输入框也不当成没填（keepValue=${planStale.keepValue}）`)
    const planLocked = ui.renderPlanOf({ choices: ONE_CHOICE, allowCustom: true, lock: '该通道不读画质档' }, '720p', true)
    check(!planLocked.select && !planLocked.input, '锁住的字段两个控件都不出，只留成因（给了控件就是给了一个改了不生效的入口）')
    const planNoCustomPick = ui.renderPlanOf({ choices: ONE_CHOICE, lock: '' }, '', true)
    check(planNoCustomPick.select && !planNoCustomPick.input, '未声明放开手填的字段（通道与画质档）即便选了其他也不出手填框')
    const blankDup = groups
      .flatMap((g) => g.fields.map((f) => `${g.key}.${f.key}`))
      .filter((id) => {
        const [gk, fk2] = id.split('.')
        const g = groups.find((x) => x.key === gk)!
        const c = shapeProbe(
          g,
          g.fields.find((f) => f.key === fk2)!,
        )
        return !!c.blank && c.note.includes('留空')
      })
    check(blankDup.length === 0, `「留空跟随谁」只写一处：空值选项的标签就是这句话，说明行不再重复（重复字段：${blankDup.join('、') || '无'}）`)
  }
}
