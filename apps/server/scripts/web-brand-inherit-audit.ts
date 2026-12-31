/**
 * 品牌设置「默认跟随全局」的判据（由 probe-web-logic 调用，本身不是探针）。
 *
 * 要拦的改坏：
 * - 项目层表单只读 projects.settings.brand，缺字段时兜到界面内置常数——新项目停在默认值而不是全局配置；
 * - 保存把与全局相等的值也写进项目层，一次保存就把全局当前观感钉成快照，之后改全局跟不上；
 * - 界面另抄一份缺省 / 百分比换算，与服务端 sanitizeWatermark、buildSubtitleStyle 的基线漂移；
 * - 载入后不发预览快照，右侧停在空态（表单值恰等内置默认时 watcher 不触发）；
 * - 字体让使用者手填族名：多一个空格或未装的字族会被 libass 静默回落，配置看着生效其实没变。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, type Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

interface AnyRecord {
  [k: string]: unknown
}
interface WmView {
  enabled: boolean
  position: string
  opacity: number
  width: number
  margin: number
}
interface SubView {
  font: string
  size: number
  color: string
  outlineColor: string
  outline: number
  shadow: number
  marginV: number
  align: number
  bold: boolean
}
interface BrandHelpersModule {
  SUB_DEFAULTS: { font: string; size: number; outline: number; marginV: number; shadow: number }
  SUB_FONT_OPTIONS: Array<{ v: string; t: string }>
  fontOptionsWith(current: string): Array<{ v: string; t: string }>
  normBrand(v: unknown): AnyRecord
  mergeFront(...layers: unknown[]): AnyRecord
  fileOf(b: AnyRecord, slot: string): string
  wmEffective(wm: unknown): WmView
  subEffective(s: unknown): SubView
  complianceEffective(c: unknown): { enabled: boolean; checkEnabled: boolean }
  wmDiffPatch(form: WmView, base: WmView): AnyRecord
  slotSourceDetail(slot: unknown, assetName?: (id: number) => string): string
  wmParamsDetail(wm: unknown): string
  layerSummary(label: string, b: AnyRecord, kind: string, assetName?: (id: number) => string): string
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')
const readServer = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', rel), 'utf8')
/** 只取代码视图（注释原位抹空）：判据要盯真接线，不能被注释里的示例措辞糊过去 */
const webCode = (rel: string): string => lexSource(readWeb(rel)).code

const BRAND_DIR = join('components', 'brand')
/** 平台层样例：水印四参数 + 片头文件 + 字号 + 关角标，全部与界面内置默认不同，才有资格证明「跟的是全局」 */
const PLAT: AnyRecord = {
  watermark: { file: 'wm.png', position: 'tl', opacity: 0.5, width_pct: 0.2, margin_px: 40 },
  intro: { file: 'in.mp4' },
  subtitle: { size_pct: 0.05 },
  compliance: { enabled: false },
}

export function makeBrandInheritSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const m = load<BrandHelpersModule>('components/brand/brand-form-helpers.ts')

    // ---------- 缺省真源：三块配置的「什么都没配」态 ----------
    const noWm = m.wmEffective(undefined)
    check(noWm.enabled === true && noWm.position === 'br' && noWm.opacity === 90 && noWm.width === 15 && noWm.margin === 24, '两层都没配水印时兜到服务端同款缺省（启用 · 右下 · 90% · 15% · 24px）')
    check(m.wmEffective({ opacity: 'x', width_pct: null, margin_px: 9999 }).opacity === 90 && m.wmEffective({ margin_px: 9999 }).margin === 200, '脏值回落缺省、越界值温和 clamp（前端温和、服务端硬 clamp）')
    const noSub = m.subEffective(undefined)
    check(noSub.font === m.SUB_DEFAULTS.font && noSub.size === m.SUB_DEFAULTS.size && noSub.marginV === m.SUB_DEFAULTS.marginV && noSub.outline === m.SUB_DEFAULTS.outline, '字幕缺省全部来自 SUB_DEFAULTS 单一真源（回填与展示共用一份）')
    const noCmp = m.complianceEffective(undefined)
    check(noCmp.enabled === true && noCmp.checkEnabled === true, '合规两开关缺省即开（仅显式 false 才关）')

    // ---------- 载入侧：项目层为空时生效值必须等于平台层 ----------
    const eff = m.mergeFront(PLAT, {})
    const ew = m.wmEffective(eff.watermark)
    check(ew.position === 'tl' && ew.opacity === 50 && ew.width === 20 && ew.margin === 40, '项目层为空时水印逐字段等于平台层（0.5 → 显示 50%），不是界面内置默认')
    check(m.subEffective(eff.subtitle).size === 5, '项目层为空时字幕字号仍取平台层（0.05 → 5%）')
    check(m.complianceEffective(eff.compliance).enabled === false, '平台关掉角标时未配置的项目也跟随关闭')
    check(m.fileOf(eff, 'intro') === 'in.mp4', '槽文件路径同样从合并层读（项目未自带时回落平台文件）')
    check(m.normBrand(null) !== null && Object.keys(m.normBrand('x')).length === 0, '脏品牌值归一成空对象（读侧不抛错也不假装有配置）')

    // ---------- 合并形状：槽内字段级浅合并，不是整槽替换 ----------
    const partial = m.mergeFront(PLAT, { watermark: { enabled: false } })
    const pw = m.wmEffective(partial.watermark)
    check(pw.enabled === false && pw.opacity === 50 && pw.margin === 40, '项目只关开关时平台参数原样保留（字段级覆盖，不整槽替换）')
    const both = m.mergeFront(PLAT, { intro: { asset_id: 9 } })
    check(m.fileOf(both, 'intro') === 'in.mp4' && (both.intro as AnyRecord).asset_id === 9, '平台 file 与项目 asset_id 并存时两个字段都留着')
    check(m.mergeFront(PLAT, null).intro !== undefined && m.mergeFront(null, PLAT).watermark !== undefined, '非对象层被跳过（脏数据不会把整块抹空）')
    check(Object.keys(m.mergeFront()).length === 0, '无层可并时得到空对象（空项目 + 空平台 = 全缺省，而不是 undefined）')

    // ---------- 保存侧：只写与继承值真正偏离的字段 ----------
    const base = m.wmEffective(PLAT.watermark)
    check(Object.keys(m.wmDiffPatch({ ...base }, base)).length === 0, '表单与继承值逐字段相等 → 空补丁（不把全局当前观感钉成项目快照）')
    const patch = m.wmDiffPatch({ ...base, opacity: 60 }, base)
    check(Object.keys(patch).length === 1 && patch.opacity === 0.6, '只有真正偏离的字段落盘，且换算回存储单位（60% → 0.6）')
    const off = m.wmDiffPatch({ ...base, enabled: false }, base)
    check(off.enabled === false && Object.keys(off).length === 1, '关开关算偏离 → 只写 enabled:false 一个键')
    check(m.wmDiffPatch({ ...base, position: 'tl' }, base).position === undefined, '与继承相同的位置不重复落盘')
    check(Object.keys(m.wmDiffPatch({ ...base, margin: base.margin + 0.4 }, base)).length === 0, '边距取整后相等就不算偏离（否则每次保存都钉一个快照）')
    check(m.wmDiffPatch({ ...base, width: 80 }, base).width_pct === 0.5, '宽度越界先 clamp 到 50% 再落盘（0.5）')

    // ---------- 上层摘要行：三 scope 共用一套措辞 ----------
    check(m.slotSourceDetail(undefined).includes('未配置'), '空槽摘要直说合成时跳过')
    check(m.slotSourceDetail({ enabled: false, file: 'a.png' }).includes('已禁用'), '禁用槽不声称自己有来源')
    check(m.slotSourceDetail({ asset_id: 7, file: 'p.png' }, (id) => (id === 7 ? 'logo.png' : '')).includes('logo.png'), 'asset_id 优先于 file，且可读名优先于编号（同服务端素材解析顺序）')
    check(m.slotSourceDetail({ asset_id: 7 }).includes('#7'), '取不到名字时回落 #id，不留空')
    check(m.slotSourceDetail({ file: 'p.png' }).includes('p.png'), '无 asset_id 时回落平台文件名')
    const wmLine = m.layerSummary('全局', PLAT, 'watermark')
    check(wmLine.startsWith('全局：') && wmLine.includes('wm.png') && wmLine.includes('左上') && wmLine.includes('50%'), '一行水印摘要含来源与参数，位置用档位中文名')
    check(m.layerSummary('全局', { intro: { file: 'in.mp4' } }, 'intro').includes('in.mp4'), '片头摘要读来源文件')
    check(m.layerSummary('全局', {}, 'subtitle').includes('4%'), '字幕摘要按显示单位（缺省字号 4% 短边）')
    check(m.layerSummary('全局', {}, 'compliance').includes('角标启用'), '合规摘要按缺省即开措辞')
    check(m.layerSummary('继承', PLAT, 'outro').startsWith('继承：'), '前缀由 label 决定：project 说全局、run 说继承，生成逻辑一份')

    // ---------- 与服务端真源对账：界面缺省漂移即红 ----------
    const subSrc = readServer(join('pipeline', 'actions', 'ffmpeg-merge', 'subtitle-style.ts'))
    check(/size_pct \?\? 0\.04/.test(subSrc) && m.SUB_DEFAULTS.size === 4, '界面字号默认与服务端 buildSubtitleStyle 的 size_pct 0.04 对齐')
    // 字号口径：服务端取成片短边（竖屏不再按帧高放大），界面预览以「模拟帧锁 16:9」为前提才等价——两头都要钉住
    check(/Math\.max\(minPx,\s*Math\.round\(Math\.min\(width, height\)/.test(subSrc) && /minPx = 16/.test(subSrc), '服务端字号算式 = 短边 × size_pct，缺省下限 16px（subtitleFontSize 唯一收口）')
    // 反向那条走剥注释的代码视图：注释里写「不再按 height * size_pct」是正常说明，不该把闸判红
    check(!/height \* size_pct|height \* sizePct|height \* \(cfg\.size_pct/.test(lexSource(subSrc).code), '服务端不再有按帧高取字号的旁路（口径只有一处）')
    // 另外两个字号载体（多轨文字轨缺省、片头尾卡内标题）必须调同一个算式：各自抄一份百分比乘法，竖屏就又放大近一倍
    const timelineSrc = lexSource(readServer(join('services', 'edit-timeline', 'args.ts'))).code
    const cardSrc = lexSource(readServer(join('pipeline', 'actions', 'ffmpeg-merge', 'title-card.ts'))).code
    check(timelineSrc.includes('subtitleFontSize(') && !/Math\.round\((?:opts\.)?height \* 0\.05\)/.test(timelineSrc), '多轨文字轨缺省字号取短边算式，没有另抄 height × 0.05')
    check(cardSrc.includes('subtitleFontSize(') && !/Math\.round\(Math\.max\(1, height\)/.test(cardSrc), '卡内标题字号取短边算式，没有另抄帧高公式')
    const previewSrc = webCode(join(BRAND_DIR, 'BrandPreview.vue'))
    check(/aspect-ratio:\s*16 \/ 9/.test(previewSrc) && /container-type:\s*size/.test(previewSrc) && /fontSize: `\$\{sizeCqh\.toFixed\(2\)\}cqh`/.test(previewSrc), '预览字幕用 cqh 的前提仍在：模拟帧锁 16:9 且自身是尺寸容器（短边=高），改竖幅框要连字号口径一起改')
    check(/margin_v_pct \?\? 0\.02/.test(subSrc) && m.SUB_DEFAULTS.marginV === 2, '界面底边距默认与服务端 0.02 对齐')
    check(/outline_pct \?\? 0\.0009/.test(subSrc) && Math.abs(m.SUB_DEFAULTS.outline - 0.09) < 1e-9, '界面描边默认与服务端 0.0009 对齐')
    check(subSrc.includes('Noto Sans CJK SC') && m.SUB_DEFAULTS.font === 'Noto Sans CJK SC', '默认字体两侧同字')
    const cfgSrc = readServer(join('services', 'brand-config.ts'))
    check(/clamp\(cfg\.opacity, 0\.05, 1\) : 0\.9/.test(cfgSrc) && noWm.opacity === 90, '界面透明度缺省与服务端 sanitizeWatermark 的 0.9 对齐')
    check(/clamp\(cfg\.width_pct, 0\.03, 0\.5\) : 0\.15/.test(cfgSrc) && noWm.width === 15, '界面宽度缺省与服务端 0.15 对齐')
    check(/clamp\(cfg\.margin_px, 0, 200\)\)[\s\S]{0,12}: 24/.test(cfgSrc) && noWm.margin === 24 && m.wmEffective({ margin_px: 9999 }).margin === 200, '界面边距缺省与上限同服务端（24px / clamp 200）')
    check(/: 'br'/.test(cfgSrc) && noWm.position === 'br', '界面位置缺省与服务端同为右下')
    check(/enabled: !cfg \|\| cfg\.enabled !== false/.test(cfgSrc) && noCmp.enabled === true, '合规缺省即开的判据与服务端 sanitizeCompliance 同形')

    // ---------- 接线：项目层载入必须拿到平台层作来源 ----------
    const actions = webCode(join(BRAND_DIR, 'use-brand-actions.ts'))
    check(/Promise\.all\(\[\s*projectApi\.detail\(pid\),\s*fetchPlatformBrand\(\),?\s*\]\)/.test(actions), 'project 载入并行取项目层与平台层（缺平台层就只能兜内置默认）')
    check(/const eff = mergeFront\(plat, b\)/.test(actions), 'project 生效值 = 平台被项目逐字段覆盖（镜像服务端三层合并顺序）')
    check(/fillCommon\(eff, b\.subtitle !== undefined\)/.test(actions), 'project 数值按生效值回填，字幕勾选只看项目层（继承的样式不显示成自己的覆盖）')
    check(/wmFile\.value = fileOf\(eff, 'watermark'\)/.test(actions) && /introFile\.value = fileOf\(eff, 'intro'\)/.test(actions) && /outroFile\.value = fileOf\(eff, 'outro'\)/.test(actions), '预览素材路径三槽都取合并层')
    check(/refreshProjectAssets\(\)[\s\S]{0,160}emitPreview\(\)/.test(actions), '载入收尾主动发一次预览快照（表单值恰等默认时 watcher 不触发）')
    check(/wmDiffPatch\([\s\S]{0,320}wmEffective\(platformBrand\.value\.watermark\)/.test(actions), 'project 水印保存的基线是平台层，只写偏离字段')
    check(/complianceEffective\(platformBrand\.value\.compliance\)/.test(actions), 'project 合规保存的基线是平台层')
    check(/baseSlot \? baseSlot\.enabled !== false : true/.test(actions), 'project 片头尾启用态基线按平台层缺省即开')
    check(/const settings = \{ \.\.\.projectSettings\.value, brand: next \}/.test(actions), '写数只替换 settings.brand，同块兄弟键原样保留')
    check(/else delete next\.watermark/.test(actions) && /if \(following\) delete next\.compliance/.test(actions) && /delete next\.subtitle/.test(actions), '与全局一致时删掉本层键回到跟随，而不是写回一个相等值')

    // ---------- 接线：run 层的继承来源与表单回填同源 ----------
    const runMod = webCode(join(BRAND_DIR, 'use-brand-run.ts'))
    check(/inheritBrand\.value = mergeFront\(plat, proj\)/.test(runMod), 'run 的继承层是平台+项目合并，顺序与服务端一致')
    check(/const src = wmEffective\(\{ \.\.\.inheritBrand\.value\.watermark, \.\.\.rw \}\)/.test(runMod), 'run 表单回填走合并层 + 同一套缺省判据')
    const formMod = webCode(join(BRAND_DIR, 'use-brand-form.ts'))
    check(/const wm = wmEffective\(b\.watermark\)/.test(formMod) && /const e = subEffective\(s \?\? undefined\)/.test(formMod), 'platform/project 表单回填也走同一批换算函数（不再各写一份 clamp）')

    // ---------- 缺省数值只许有一份 ----------
    const offenders = readdirSync(join(REPO_ROOT, 'apps', 'web', 'src', BRAND_DIR))
      .filter((f) => (f.endsWith('.ts') || f.endsWith('.vue')) && f !== 'brand-form-helpers.ts')
      .filter((f) => /pctShow\([^)]*, ?(90|15|24)\)/.test(readWeb(join(BRAND_DIR, f))))
    check(offenders.length === 0, `水印缺省数值只在 brand-form-helpers 出现一份（越界文件：${offenders.length ? offenders.join('、') : '无'}）`)
    const section = webCode(join('components', 'run', 'SubtitleStyleSection.vue'))
    check(!section.includes('size: 1.8') && /from '\.\.\/brand\/brand-form-helpers'/.test(section), '合成设置的字幕节不再自带基线（缺省与百分比换算都取自品牌辅助模块）')

    // ---------- 界面把「跟随全局」说出来 ----------
    const ui = readWeb(join(BRAND_DIR, 'BrandSettings.vue'))
    check(/layerSummary\('全局', platformBrand\.value/.test(ui) && /layerSummary\('继承', inheritBrand\.value/.test(ui), 'project 看全局、run 看继承层的摘要行都经同一生成函数')
    check(/globalLine\('subtitle'\)/.test(ui) && /globalLine\('watermark'\)/.test(ui) && /globalLine\(slot\)/.test(ui) && /globalLine\('compliance'\)/.test(ui), '字幕 / 水印 / 片头尾 / 合规四块都展示了全局来源')
    check(ui.includes('不使用项目资产（跟随全局来源）'), '素材下拉明确未选时跟随全局来源')

    // ---------- 字幕字体：内置常用字族下拉，不再是自由文本 ----------
    const fonts = m.SUB_FONT_OPTIONS
    check(fonts.length >= 8, `内置常用字族 ${fonts.length} 项（下限 8：Windows 自带中文主力 + 默认名 + 常见第三方）`)
    check(new Set(fonts.map((f) => f.v)).size === fonts.length && fonts.every((f) => f.v.trim() !== '' && f.t.trim() !== ''), '字族值与标签都非空、值不重复（下拉框靠值唯一命中当前项）')
    const noChinese = fonts.filter((f) => !/[一-龥]/.test(f.t)).map((f) => f.v)
    check(noChinese.length === 0, `每项标签都写成中文可读名（越界：${noChinese.length ? noChinese.join('、') : '无'}）`)
    check(
      fonts.some((f) => f.v === m.SUB_DEFAULTS.font),
      '服务端默认字体在可选表内（缺省态被下拉框原样选中，不会被改写成另一个字族）',
    )
    const builtinOnly = ['Microsoft YaHei', 'SimHei', 'SimSun', 'KaiTi', 'FangSong', 'LiSu', 'YouYuan'].filter((n) => !fonts.some((f) => f.v === n))
    check(builtinOnly.length === 0, `Windows 自带中文字族全部在册（缺：${builtinOnly.length ? builtinOnly.join('、') : '无'}）`)
    check(!fonts.some((f) => f.v.trim() !== f.v), '字族值不带首尾空格（ASS FontName 逐字比对，多一个空格就静默回落）')
    check(m.fontOptionsWith('Microsoft YaHei') === m.SUB_FONT_OPTIONS, '当前值已在表内时直接复用内置表（不复制第二份、不插自定义项）')
    const custom = m.fontOptionsWith('  Custom Font  ')
    const top = custom[0] ?? { v: '', t: '' }
    check(custom.length === fonts.length + 1 && top.v === 'Custom Font' && /自定义/.test(top.t), '表外的存量手填值清洗后置顶保留（换成下拉框不改掉已出片的字形）')
    check(m.fontOptionsWith('').length === fonts.length && m.fontOptionsWith('   ').length === fonts.length, '空值不造自定义项（回落默认名，而不是选出一个空字族）')
    check(/const fontOpts = computed\(\(\) => fontOptionsWith\(subFont\.value\)\)/.test(formMod), 'BrandSettings 的可选面在 form 里算一次（三 scope 共用，不在界面各写一份）')
    // 字体项随全局下拉组件改造换掉原生 select：判据搬到共享组件的真实契约上，并钉住组件侧渲染标签，
    // 免得调用侧写了 :options 而组件不显示，判据仍在绿
    const selectComp = readWeb(join('components', 'common', 'Select.vue'))
    const fontSelectOk = (src: string): boolean => /<Select[\s\S]{0,180}v-model="subFont"[\s\S]{0,180}:options="fontSelectOptions"/.test(src) && /const fontSelectOptions = computed\(\(\) =>\s*fontOpts\.value\.map\(\(o\) => \(\{ value: o\.v, label: o\.t \}\)\)/.test(src) && !/<select\b/.test(src)
    check(fontSelectOk(ui) && /\{\{\s*option\.label\s*\}\}/.test(selectComp), '品牌设置的字体项走共享下拉组件并逐条渲染字族表')
    check(!/v-model="subFont"[\s\S]{0,120}type="text"/.test(ui) && !/v-model="subFont"[\s\S]{0,120}type="text"/.test(section), '两处字体输入框都没有留下文本框（手填错一个族名会静默回落）')
    check(fontSelectOk(section) && section.includes("from '../brand/brand-form-helpers'") && /fontOptionsWith\(subFont\.value\)/.test(section), '合成设置的字幕节用同一张表换共享下拉（不再自带输入框）')
    const css = readWeb(join(BRAND_DIR, 'brand-settings.css'))
    check(!/\.bs-txt\b/.test(css), '字体项换下拉后 .bs-txt 不再残留（样式里留着等于给旧输入框留后门）')
  }
}
