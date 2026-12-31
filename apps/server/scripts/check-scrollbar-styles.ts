/**
 * 滚动条样式契约门禁（根门禁一环）：`pnpm check:scrollbars`。
 *
 * 防的事故：站内的细滚动条不是 `width` 调出来的，而是「2px 透明描边 + `background-clip: content-box`」
 * 在 10px 常占槽里裁出来的（滑块画 6px，槽位仍占 10px，外扩补偿按槽宽算）。`background` 是简写，
 * 悬停档只重写它，层叠就会把静息档的 `background-clip` 抹回初值 `border-box`——描边不再裁色，
 * 滑块撑成整槽，观感是「鼠标一进滚动区滚动条肉眼可见地变粗」。另一头，静息档滑块被写成完全透明或
 * 贴近底色时，症状是「滚动条看不见但还能滚」；把显形状态挂到容器上时，症状是「内容列那根一直亮着、
 * 别处要移进去才亮」；三档色值只差一点时，症状是「鼠标移入移出看不出变化」——滑块只画 6px 宽，
 * 等差提亮在这个宽度上读不出来。这些失效都不报错，类型检查与构建全绿，只有对着屏幕才看得出。
 *
 * 六条判据（一律只认剥掉注释后的样式代码——仓库里有多处注释写着「不设 scrollbar-width」，不剥即假红）：
 *   一、画滑块的规则必须把裁切组逐档重写：选择器含 `-webkit-scrollbar-thumb` 且声明了 `background` 简写的
 *       规则块，同块必须声明 `background-clip`。`background-color` 是长手，抹不掉裁切，不受此条约束。
 *   二、标准面不得抢走伪元素通道：`scrollbar-width` 全域禁用（元素上一设，Chrome 就整套改走原生配色，
 *       伪元素这里全部失效，露出约 15px 的浅色原生条）；`scrollbar-color` 只允许写在
 *       `@supports not selector(::-webkit-scrollbar)` 块内——该守卫在 Chromium 里恒假，只在真不认
 *       伪元素的引擎生效。
 *   三、显形状态只许挂在滑块伪元素上：`:hover` / `:active` / `:focus*` 写在 `-webkit-scrollbar` 之前
 *       （即挂在容器上）判红。整页滚动的真源是内容列，光标几乎一直在它里面，按容器配色会让它常驻亮档、
 *       内层面板却要移进去才亮——同一根条在站内就成了两种行为，这正是「有的地方移入移开没变化」的成因。
 *       标准面那条 `*:hover { scrollbar-color }` 不受此条约束：那边没有滑块粒度的通道，且只在真不认
 *       伪元素的引擎生效。
 *   四、滑块档必须能在承托面上合成出确定的实色：十六进制、带 alpha 的 rgb()/rgba()（含 `transparent`），
 *       以及经 var 顺 `:root` 一跳落到这些形态的令牌。合成出来的实色才进后面的实测；合成不出来的写法
 *       （`color-mix(...)` 带百分比、`currentColor`、具面色、未登记令牌）判红——淡到什么程度没法核验。
 *       半透明不禁，而且它才是「各处一样淡」的正确写法：按各自承托面合成后淡度跨度远小于单一不透明色
 *       （不透明色在最深的页面上很清楚、在最亮的浮层面上几乎看不见，那正是当初的三种观感）。
 *   五、静息档合成后对每一档承托面的对比不得低于下限：写成贴近底色的实色、或 alpha 小到合成回底色，
 *       都算「看不见但还能滚」，这一条逐面实测，不看有没有写 `transparent`。
 *   六、三档要成倍拉开、且不许缺档：静息 / 悬停 / 按住是跨块比较（三档各在自己那条规则里），
 *       所以这一条把所有滑块规则按档位收齐后再比。悬停档对静息档、按住档对悬停档的相对亮度倍数
 *       各设下限（细条上的等差提亮读不出差别），悬停档另按承托面实测一道下限——只比大小不比幅度，
 *       整套挤在暗处照样「移入移出没变化」。任一档解析不出色值即判红，不静默跳过比较。
 *
 * 非空跑：先用合成输入正反各验一遍判定本身（坏形必判红、好形与长手必须放过），再扫真实样式面；
 * 样式源枚数与滑块规则枚数各设下限——扫描根被改名、或整套描边裁切被删空时，响亮判红而不是静默绿。
 *
 * 用法：tsx scripts/check-scrollbar-styles.ts（只读 apps/web/src，不联网、不写盘、不起服务）
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT } from './probe-lib'

const WEB_SRC = join(REPO_ROOT, 'apps/web/src')
/** 样式源枚数下限：低于此值说明遍历坏掉了（当前实扫 20 份 .css ＋ 219 份带 style 块的 .vue）。 */
const MIN_STYLE_SOURCES = 200
/** 滑块规则枚数下限：静息 / 指着滑块 / 按住拖动三档都在册，整套被删空即判红。 */
const MIN_THUMB_RULES = 3
/** 承托面令牌：静息档对比按这几档表面实测，缺任一枚即判红（令牌被改名时不能把判据静默跳过）。 */
const SURFACE_TOKENS = ['--bg', '--panel', '--panel-2', '--raised']
/** 滚动条三档令牌：伪元素面与标准面共用同一份色值，三枚都必须在 :root 登记且解析成实色，缺任一枚即判红。 */
const SCROLL_TOKENS = ['--scroll-thumb', '--scroll-thumb-hover', '--scroll-thumb-active']
/** 静息档合成后对承托面的最低对比（逐面实测、取最低那一面）：贴着底色写也算看不见（条读不出来但还能滚）。
 *  真值 1.14（最深的那面上），薄纱退到 8% 仍过、7% 判红——这条圈的是「整根消失」那一形，不是保守。 */
const MIN_REST_CONTRAST = 1.1
/** 悬停档对静息档的最低相对亮度倍数：真值 5.36 倍；上一版只提亮 2.82 倍时被实测判为「移入看不出变化」。 */
const MIN_HOVER_STEP = 3.0
/** 按住档对悬停档的最低相对亮度倍数：拖动回执比显形本身细一档，真值 2.01 倍。 */
const MIN_ACTIVE_STEP = 1.5
/** 悬停档对最亮承托面的最低对比：倍数只保证「比静息档亮」，整套挤在暗处仍读不出，真值 3.01。 */
const MIN_HOVER_CONTRAST = 2.8

/** 滑块档位，按伪元素自己带的状态后缀分档。 */
type Tier = 'rest' | 'hover' | 'active'
const TIER_ORDER: Tier[] = ['rest', 'hover', 'active']
const TIER_LABELS: Record<Tier, string> = { rest: '静息档', hover: '悬停档', active: '按住档' }
/** 相邻档的下限：[上档, 下档, 倍数下限, 判红串里的档名] */
const STEP_FLOORS: Array<[Tier, Tier, number, string]> = [
  ['hover', 'rest', MIN_HOVER_STEP, '悬停'],
  ['active', 'hover', MIN_ACTIVE_STEP, '按住'],
]

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** 一档色值铺在某一档承托面上合成出的实色：面与色成对存，判据读对里的两枚，不再靠下标把两边对上。 */
interface FaceStop {
  face: string
  hex: string
}

interface TierSample {
  /** 每个承托面上合成后的实色，与 `surfaces` 同序（不透明写法时各项相同） */
  stops: FaceStop[]
  /** 判红串里引用的那一枚：最亮承托面上的合成结果 */
  hex: string
  /** 读者能跳的那一处 `文件:行号` */
  where: string
}

/** `:root` 令牌真值与承托面色值，由 main() 在跑自检前装载（自检夹具同样走 var 解析这条路）。 */
let rootTokens = new Map<string, string>()
let surfaces: string[] = []

interface Rule {
  selector: string
  body: string
  /** 规则块左花括号在（剥注后）文本里的字符下标，用于回显读者能跳的那一行 */
  open: number
  /** 是否落在 Chromium 恒假的标准面守卫块里 */
  guarded: boolean
}

interface Chunk {
  file: string
  text: string
  /** 该样式块首行在原文件里的行号，用于将块内偏移换算成读者能跳的行 */
  baseLine: number
}

/** 剥注释但保留换行与长度，让下标和行号跟原文件对齐。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
}

/** 取一个文件里真正是样式的内容：.css 全文；.vue 只取 style 块，免得把脚本里的花括号当规则。 */
function styleChunks(file: string, source: string): Chunk[] {
  const base = (index: number): number => countNewlinesBefore(source, index) + 1
  if (file.endsWith('.css')) return [{ file, text: stripComments(source), baseLine: 1 }]
  const out: Chunk[] = []
  for (const m of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const start = (m.index ?? 0) + m[0].indexOf('>') + 1
    out.push({ file, text: stripComments(m[1] ?? ''), baseLine: base(start) })
  }
  return out
}

/** 在 Chromium 里恒假的标准面守卫：只允许它承载 scrollbar-color。 */
function isInertStandardFaceGuard(selector: string): boolean {
  return /^@supports\b/i.test(selector) && /not\s+selector\(\s*::?-webkit-scrollbar\s*\)/i.test(selector)
}

/** 花括号扫描：规则块与 at-rule 嵌套都枚举，内层继承外层的守卫态。 */
function scanRules(text: string): Rule[] {
  const rules: Rule[] = []
  const stack: Array<{ selector: string; guarded: boolean; open: number }> = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') {
      const selector = text.slice(start, i).trim()
      const guarded = isInertStandardFaceGuard(selector) || (stack.at(-1)?.guarded ?? false)
      stack.push({ selector, guarded, open: i })
      start = i + 1
    } else if (ch === '}') {
      const frame = stack.pop()
      // at-rule 本身不是声明块，只作嵌套容器；选择器为空的块（异常形状）也跳过
      if (frame && frame.selector && !frame.selector.startsWith('@')) rules.push({ selector: frame.selector, body: text.slice(start, i), open: frame.open, guarded: frame.guarded })
      start = i + 1
    }
  }
  return rules
}

/** 声明拆成「属性名 → 值」：按分号切段取冒号前的属性名，避免用属性名正则误伤同前缀长手。 */
function declarations(body: string): Array<{ prop: string; value: string }> {
  const out: Array<{ prop: string; value: string }> = []
  for (const seg of body.split(';')) {
    const at = seg.indexOf(':')
    if (at < 0) continue
    const prop = seg.slice(0, at).trim().toLowerCase()
    if (prop) out.push({ prop, value: seg.slice(at + 1).trim() })
  }
  return out
}

function thumbSelectors(selector: string): string[] {
  return selector
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes('-webkit-scrollbar-thumb'))
}

/** 静息档 = 选择器里不带任何显形状态；显形档不受「对比不得低于下限」这条约束。 */
function isResting(selector: string): boolean {
  return !/:(?:hover|focus|focus-within|focus-visible|active)\b/.test(selector.toLowerCase())
}

/** 选择器里 `-webkit-scrollbar` 之前的那一段：挂在容器上的状态就写在这里。 */
function containerHeads(selector: string): string[] {
  return selector
    .toLowerCase()
    .split(',')
    .filter((s) => s.includes('-webkit-scrollbar-thumb'))
    .map((s) => s.split('-webkit-scrollbar')[0] ?? '')
}

/** 容器级显形状态：状态伪类出现在滑块伪元素之前，等于按整块容器配色。 */
const CONTAINER_STATE = /:(?:hover|active|focus|focus-within|focus-visible)\b|:is\([^)]*:(?:hover|active|focus)/

/** 十六进制里第 offset 位起的通道，按 sRGB 线性化。 */
function channel(hex: string, offset: number): number {
  const v = parseInt(hex.slice(offset, offset + 2), 16) / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

/** sRGB 相对亮度（只接已归一的 6 位十六进制）。 */
function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5)
}

/** WCAG 对比度。 */
function contrast(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** 把取值解析成不透明 6 位十六进制，只用于承托面令牌：承托面自己必须是实色，否则合成没有基准。 */
function opaqueHex(value: string): string | null {
  const s = value.replace(/\s+/g, ' ').trim().toLowerCase()
  const named = /^var\(\s*(--[a-z0-9-]+)\s*(?:,[^)]*)?\)$/.exec(s)?.[1]
  const hex = (named ? (rootTokens.get(named) ?? '') : s).trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex
  if (/^#[0-9a-f]{3}$/.test(hex)) return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
  return null
}

/** 把滑块档取值解析成 rgb + alpha：var() 顺 `:root` 令牌一跳；`color-mix`、`currentColor`、具面色、没登记的令牌返回 null。 */
function rgbaOf(value: string): Rgba | null {
  const s = value.replace(/\s+/g, ' ').trim().toLowerCase()
  const named = /^var\(\s*(--[a-z0-9-]+)\s*(?:,[^)]*)?\)$/.exec(s)?.[1]
  const raw = (named ? (rootTokens.get(named) ?? '') : s).trim().toLowerCase()
  if (raw === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  // 引用了没登记的令牌时取到空串：判 null 而不是当透明——透明会把「令牌写错」洗成「淡到看不见」，那是另一条判据的活。
  if (!raw) return null
  const hex8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/.exec(raw) ?? /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/.exec(raw)
  if (hex8) {
    const dup = raw.length === 4 || raw.length === 5
    const [h1, h2, h3, h4] = [hex8[1], hex8[2], hex8[3], hex8[4]] as [string, string, string, string | undefined]
    const at = (v: string): number => parseInt(dup ? v.repeat(2) : v, 16)
    return { r: at(h1), g: at(h2), b: at(h3), a: h4 === undefined ? 1 : at(h4) / 255 }
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(raw)?.[1]
  if (fn) {
    // 通道可以空格分隔、alpha 由斜杠引出（现代写法），也可以一路逗号（legacy）：盘上两种都出现过，只解一种即把另一种判成违规
    const bits = fn.split('/')
    const head = bits[0] ?? ''
    const parts = head.split(/[,/\s]+/).filter(Boolean)
    if (parts.length < 3) return null
    const chan = (p: string): number | null => {
      if (p.endsWith('%')) {
        const pct = Number(p.slice(0, -1))
        return Number.isFinite(pct) ? Math.round((pct / 100) * 255) : null
      }
      const n = Number(p)
      return Number.isFinite(n) ? Math.max(0, Math.min(255, Math.round(n))) : null
    }
    const [c1, c2, c3] = [parts[0], parts[1], parts[2]] as [string, string, string]
    const r = chan(c1)
    const g = chan(c2)
    const b = chan(c3)
    if (r === null || g === null || b === null) return null
    const tail = (bits[1] ?? parts[3] ?? '').trim()
    const alpha = !tail ? 1 : Number(tail.replace(/%$/, '')) / (tail.endsWith('%') ? 100 : 1)
    if (!Number.isFinite(alpha)) return null
    return { r, g, b, a: Math.max(0, Math.min(1, alpha)) }
  }
  return null
}

/** 把 rgb 写成 6 位十六进制（判定串与亮度函数都只认这个形态）。 */
function toHex(c: Rgba): string {
  return `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** 半透明按承托面合成成实色——Chromium 就是这条路：槽位是透明的，透出来的是元素自己的底色。 */
function mixOnto(c: Rgba, surface: string): string {
  if (c.a >= 1) return toHex(c)
  const over = (src: number, dst: number): number => Math.round(c.a * src + (1 - c.a) * dst)
  return toHex({ r: over(c.r, parseInt(surface.slice(1, 3), 16)), g: over(c.g, parseInt(surface.slice(3, 5), 16)), b: over(c.b, parseInt(surface.slice(5, 7), 16)), a: 1 })
}

/** 一档取值在各承托面上合成出的实色，顺序与 `surfaces` 一致；承托面还没装载时退回按自身色值比较（只影响倍数，实测下限那步本来就跳过）。 */
function compositesOf(value: string): FaceStop[] | null {
  const c = rgbaOf(value)
  if (!c) return null
  const hosts = surfaces.length ? surfaces : ['#000000']
  return hosts.map((face) => ({ face, hex: mixOnto(c, face) }))
}

/** 判红串里给读者看的那一枚：取最亮承托面上的合成结果——那一处对比最低，是本条判据真正咬住的地方。 */
function bindingStop(stops: FaceStop[]): string {
  return stops.reduce<FaceStop | null>((hi, s) => (!hi || luminance(s.hex) > luminance(hi.hex) ? s : hi), null)?.hex ?? ''
}

/** 从 :root 块读令牌真值（站内令牌全小写，属性名按小写比对）。 */
function rootTokenMap(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const rule of scanRules(text)) {
    if (rule.selector.trim().toLowerCase() !== ':root') continue
    for (const d of declarations(rule.body)) if (d.prop.startsWith('--')) out.set(d.prop, d.value)
  }
  return out
}

interface Finding {
  kind: string
  detail: string
}

/** 单条规则的判定，返回它自己的违规项——真实面与合成输入共用同一份逻辑。 */
function ruleFindings(rule: Rule): Finding[] {
  const decls = declarations(rule.body)
  const out: Finding[] = []
  const thumbs = thumbSelectors(rule.selector)
  if (thumbs.length) {
    const shorthand = decls.filter((d) => d.prop === 'background')
    const hasClip = decls.some((d) => d.prop === 'background-clip')
    if (shorthand.length && !hasClip) {
      out.push({
        kind: '简写抹掉裁切',
        detail: `${rule.selector} 写了 background 简写却没写 background-clip（层叠会把低档的 content-box 抹回 border-box，滑块撑成整槽）`,
      })
    }
    const resting = isResting(rule.selector)
    for (const d of decls.filter((x) => x.prop === 'background' || x.prop === 'background-color')) {
      const stops = compositesOf(d.value)
      if (!stops) {
        out.push({
          kind: '滑块档解析不出实色',
          detail: `${rule.selector} 的 ${d.prop}: ${d.value} 在任何承托面上都合成不出确定的实色（「color-mix 带百分比」「currentColor」、具面色，或引用了没在 :root 登记的令牌）——合成不出色就没法实测淡度`,
        })
        continue
      }
      if (!resting || !surfaces.length) continue
      const worst = Math.min(...stops.map((p) => contrast(p.hex, p.face)))
      if (worst < MIN_REST_CONTRAST) {
        out.push({
          kind: '静息档贴近承托面',
          detail: `${rule.selector} 的静息色合成到最亮承托面是 ${bindingStop(stops)}，逐面实测最低只有 ${worst.toFixed(2)}（下限 ${MIN_REST_CONTRAST}）——贴着底色写等于看不见，但还能滚`,
        })
      }
    }
  }
  for (const head of containerHeads(rule.selector)) {
    if (!CONTAINER_STATE.test(head)) continue
    out.push({
      kind: '容器级状态档',
      detail: `${rule.selector} 把显形状态挂在容器上（${head.trim() || '选择器开头'}）——整页滚动的那根光标几乎一直在里面，会常驻亮档，内层面板却要移进去才亮，两处就不是同一根条`,
    })
  }
  for (const d of decls) {
    if (d.prop === 'scrollbar-width') out.push({ kind: '标准面抢道', detail: `${rule.selector} 设了 scrollbar-width: ${d.value}（Chromium 见此即整套弃用伪元素定制，露出原生粗条）` })
    if (d.prop === 'scrollbar-color' && !rule.guarded) out.push({ kind: '标准面抢道', detail: `${rule.selector} 在恒假守卫块外设了 scrollbar-color（同样会让 Chromium 改走原生配色）` })
  }
  return out
}

/** 滑块规则的档位：只看 `-webkit-scrollbar-thumb` 之后那一段状态——挂在容器上的状态另有判据管。 */
function thumbTiers(selector: string): Tier[] {
  const out = new Set<Tier>()
  for (const sel of thumbSelectors(selector)) {
    const at = sel.indexOf('-webkit-scrollbar-thumb')
    // 状态写在伪元素之前的是「按整块容器配色」，它不是滑块的一档，混进比较会把判据指向错的那条规则
    if (CONTAINER_STATE.test(sel.slice(0, at))) continue
    const tail = sel.slice(at + '-webkit-scrollbar-thumb'.length)
    if (/:active\b/.test(tail)) out.add('active')
    else if (/:hover\b/.test(tail)) out.add('hover')
    else out.add('rest')
  }
  return [...out]
}

/** 把所有滑块规则按档位收齐：三档各在自己那条规则里，跨块比较前先把色值按档归堆。 */
function collectTiers(entries: Array<{ rule: Rule; where: string }>): Map<Tier, TierSample[]> {
  const out = new Map<Tier, TierSample[]>()
  for (const { rule, where } of entries) {
    const tiers = thumbTiers(rule.selector)
    if (!tiers.length) continue
    for (const d of declarations(rule.body)) {
      if (d.prop !== 'background' && d.prop !== 'background-color') continue
      const stops = compositesOf(d.value)
      if (!stops) continue
      for (const t of tiers) out.set(t, [...(out.get(t) ?? []), { stops, hex: bindingStop(stops), where }])
    }
  }
  return out
}

interface LadderFinding extends Finding {
  where: string
}

interface TierStep {
  /** 判红串里的档名（悬停 / 按住） */
  label: string
  upper: Tier
  lower: Tier
  /** 上档相对下档的亮度倍数，取所有配对里最差的那一组 */
  ratio: number
  floor: number
  hi: TierSample
  lo: TierSample
}

/** 相邻档的最差配对：多处滑块规则时按最保守的那一组判，读出的倍数也来自这一组。 */
function tierSteps(tiers: Map<Tier, TierSample[]>): TierStep[] {
  const out: TierStep[] = []
  for (const [upper, lower, floor, label] of STEP_FLOORS) {
    let worst: TierStep | null = null
    for (const lo of tiers.get(lower) ?? []) {
      for (const hi of tiers.get(upper) ?? []) {
        // 静息档写成半透明时，同一份声明在各承托面上合成出的深浅不同，逐面比再取最保守的那一档
        let ratio = Infinity
        for (const [i, p] of hi.stops.entries()) {
          const q = lo.stops[i]
          if (!q) continue
          ratio = Math.min(ratio, luminance(p.hex) / Math.max(luminance(q.hex), 1e-9))
        }
        if (!worst || ratio < worst.ratio) worst = { label, upper, lower, ratio, floor, hi, lo }
      }
    }
    if (worst) out.push(worst)
  }
  return out
}

/** 悬停档对最亮承托面的对比（同样取所有在册写法里最差的那一枚）。 */
function worstHoverContrast(tiers: Map<Tier, TierSample[]>): { c: number; s: TierSample } | null {
  if (!surfaces.length) return null
  let worst: { c: number; s: TierSample } | null = null
  for (const s of tiers.get('hover') ?? []) {
    const c = Math.min(...s.stops.map((p) => contrast(p.hex, p.face)))
    if (!worst || c < worst.c) worst = { c, s }
  }
  return worst
}

/** 跨档判据：缺一档、相邻两档挤在一起、或整套贴在暗处，都算「鼠标移入移出看不出变化」。 */
function ladderFindings(tiers: Map<Tier, TierSample[]>): LadderFinding[] {
  const out: LadderFinding[] = []
  const blank = TIER_ORDER.filter((t) => !(tiers.get(t) ?? []).length)
  if (blank.length) {
    out.push({
      kind: '滑块缺档',
      where: '滑块三档汇总',
      detail: `${blank.map((t) => TIER_LABELS[t]).join(' / ')}在任何承托面上都合成不出实色——三档是同一根条的静息、指着、按住三种状态，缺哪档那一处就恒亮在剩下的色上（不是"没写就等于没状态"）`,
    })
    return out
  }
  for (const s of tierSteps(tiers)) {
    if (s.ratio >= s.floor) continue
    out.push({
      kind: `${s.label}档提亮不足`,
      where: s.hi.where,
      detail: `${TIER_LABELS[s.upper]} ${s.hi.hex} 的相对亮度（各承托面合成后取最保守一档）只是${TIER_LABELS[s.lower]} ${s.lo.hex}（${s.lo.where}）的 ${s.ratio.toFixed(2)} 倍（下限 ${s.floor}）——滑块只画 6px 宽，等差提亮在这个宽度上读不出来，体感就是鼠标移入移出没变化`,
    })
  }
  const hover = worstHoverContrast(tiers)
  if (hover && hover.c < MIN_HOVER_CONTRAST) {
    out.push({
      kind: '悬停档贴近承托面',
      where: hover.s.where,
      detail: `悬停色合成到最亮承托面是 ${hover.s.hex}，逐面实测最低 ${hover.c.toFixed(2)}（下限 ${MIN_HOVER_CONTRAST}）——倍数达标但整套挤在暗处，提亮仍看不见`,
    })
  }
  return out
}

/** 原文件行号 = 样式块首行 ＋ 块内到该规则左花括号的换行数。 */
function lineOf(chunk: Chunk, charIndex: number): number {
  return chunk.baseLine + countNewlinesBefore(chunk.text, charIndex)
}

function countNewlinesBefore(text: string, index: number): number {
  let n = 0
  for (let i = 0; i < index; i++) if (text[i] === '\n') n++
  return n
}

function collectStyleSources(): Chunk[] {
  const chunks: Chunk[] = []
  ;(function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      if (statSync(abs).isDirectory()) walk(abs)
      else if (/\.(css|vue)$/.test(name)) {
        const rel = relative(REPO_ROOT, abs).replace(/\\/g, '/')
        chunks.push(...styleChunks(name, readFileSync(abs, 'utf8')).map((c) => ({ ...c, file: rel })))
      }
    }
  })(WEB_SRC)
  return chunks
}

/** 喂一段样式文本跑判定，返回带文件与行号标注的违规清单（真实面与自检同一入口）。 */
function findingsOf(chunk: Chunk): string[] {
  return scanRules(chunk.text).flatMap((rule) => ruleFindings(rule).map((f) => `${chunk.file}:${lineOf(chunk, rule.open)}  [${f.kind}]  ${f.detail}`))
}

let failures = 0
function report(ok: boolean, message: string): void {
  if (ok) return
  failures++
  console.error(`  FAIL  ${message}`)
}

/** 自检：判定对合成输入必须正反都敏感，否则「真实面零命中」其实是判定坏了。 */
function selfCheck(): void {
  const run = (css: string): string[] => findingsOf({ file: 'synthetic.css', text: stripComments(css), baseLine: 1 })
  const has = (css: string, kind: string): boolean => run(css).some((l) => l.includes(`[${kind}]`))
  /** 合规的一档写法：三件一起重写，色值走真源令牌——好形夹具反复用它，坏形只差被验那一处 */
  const GOOD = 'background: var(--scroll-thumb); border: 2px solid transparent; background-clip: content-box;'

  report(has(`*::-webkit-scrollbar-thumb:hover { background: var(--scroll-thumb-hover); border: 2px solid transparent; }`, '简写抹掉裁切'), '守卫自检：滑块档只写 background 简写被判定为抹掉裁切（本闸要抓的形态）')
  report(!has(`*::-webkit-scrollbar-thumb:hover { ${GOOD} }`, '简写抹掉裁切'), '守卫自检：同档把 background-clip 一起重写即放过（不是见 background 就报）')
  report(!has(`*::-webkit-scrollbar-thumb { background-color: var(--scroll-thumb); border: 2px solid transparent; }`, '简写抹掉裁切'), '守卫自检：background-color 长手不受裁切判据约束（长手本来就不会抹掉 background-clip）')
  report(!has('::-webkit-scrollbar-track { background: transparent; }', '简写抹掉裁切') && !has('::-webkit-scrollbar-track { background: transparent; }', '滑块档解析不出实色'), '守卫自检：轨道规则不被滑块判据牵连（轨道透明是设计本身；判据挪出滑块分支即在这里暴露）')
  // 剥注要两头都验：只验「注释不判红」时，把剥注整段删掉也照样绿——所以同一份文本带上代码行必须判红。
  report(!has('/* 不设 scrollbar-width，设了 Chrome 就整套改走标准面 */', '标准面抢道') && has('/* 说明文字 */ * { scrollbar-width: thin; }', '标准面抢道'), '守卫自检：注释里的属性名不判红、同形状文本带上代码行即判红（剥注既没漏读也没把说明文字当代码）')
  report(!has('@supports not selector(::-webkit-scrollbar) { * { scrollbar-color: var(--scroll-thumb) transparent; } }', '标准面抢道'), '守卫自检：恒假守卫块内的 scrollbar-color 放过（标准面正是给它留的）')
  report(has('main { scrollbar-color: var(--scroll-thumb) transparent; }', '标准面抢道') && has('main { scrollbar-width: thin; }', '标准面抢道'), '守卫自检：守卫块外的 scrollbar-color 与任意位置的 scrollbar-width 都判红')
  report(has('@media (min-width: 900px) { .side::-webkit-scrollbar-thumb { background: var(--scroll-thumb); } }', '简写抹掉裁切'), '守卫自检：嵌在 at-rule 里的滑块规则照样枚举（只读顶层块即整条判据空转）')
  report(has(`*:hover::-webkit-scrollbar-thumb { ${GOOD} }`, '容器级状态档') && has(`.panel:focus-within::-webkit-scrollbar-thumb { ${GOOD} }`, '容器级状态档'), '守卫自检：状态挂在容器上（悬停与聚焦两形）判红——「内容列常驻亮档、别处要移进去才亮」的成因')
  report(has(`.side:is(:hover, :focus-within)::-webkit-scrollbar-thumb { ${GOOD} }`, '容器级状态档'), '守卫自检：状态用 :is() 合并写同样判红（只按单层伪类匹配即漏这一形）')
  report(!has(`*::-webkit-scrollbar-thumb:hover { ${GOOD} }`, '容器级状态档') && !has(`*::-webkit-scrollbar-thumb:active { ${GOOD} }`, '容器级状态档'), '守卫自检：状态挂在滑块伪元素自己身上即放过（本闸要的写法，写成见 hover 就报即假红）')
  report(has('*::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--text-3) 70%, transparent); border: 2px solid transparent; background-clip: content-box; }', '滑块档解析不出实色') && has('*::-webkit-scrollbar-thumb { background: currentColor; border: 2px solid transparent; background-clip: content-box; }', '滑块档解析不出实色') && has('*::-webkit-scrollbar-thumb { background: var(--thumb-not-registered); border: 2px solid transparent; background-clip: content-box; }', '滑块档解析不出实色'), '守卫自检：合成不出实色的写法（color-mix 带百分比、currentColor、没登记的令牌）判红——禁的是没法核验的淡度，不是半透明本身')
  // 淡度改成逐面实测后，浅 alpha 与整块透明靠「合成回底色」判红；旧的「见半透明即报」在这里已无形式可抓。
  report(has('*::-webkit-scrollbar-thumb { background: rgb(148 163 184 / 3%); border: 2px solid transparent; background-clip: content-box; }', '静息档贴近承托面') && has('*::-webkit-scrollbar-thumb { background: transparent; border: 2px solid transparent; background-clip: content-box; }', '静息档贴近承托面'), '守卫自检：alpha 小到合成回底色、与整块透明都按逐面实测判红（只认不透明写法即漏这两形）')
  report(!has('*::-webkit-scrollbar-thumb { background: rgba(77, 91, 125, 0.8); border: 2px solid transparent; background-clip: content-box; }', '滑块档解析不出实色'), '守卫自检：逗号写法的 rgba() 与斜杠写法同样合成（只解新语法即把存量写法判成违规）')
  // 下限要落在「在册值」与「再退一档」之间，而不是贴着真值写：8% 过、7% 判红，在册 10% 留两档实测余量。
  const veilRule = (alpha: string) => `*::-webkit-scrollbar-thumb { background: rgb(148 163 184 / ${alpha}); border: 2px solid transparent; background-clip: content-box; }`
  report(has(veilRule('7%'), '静息档贴近承托面') && !has(veilRule('8%'), '静息档贴近承托面'), '守卫自检：静息档对比下限卡在薄纱 7%（合成后 1.09）与 8%（1.11）之间——下限贴着真值写即整站恒红或恒绿')
  report(has(`*::-webkit-scrollbar-thumb { background: var(--scroll-ghost-thumb); border: 2px solid transparent; background-clip: content-box; }`, '滑块档解析不出实色'), '守卫自检：引用没在 :root 登记的令牌判红（解析不出色值即无法实测对比，不能算合规）')
  report(!has(`*::-webkit-scrollbar-thumb { ${GOOD} }`, '滑块档解析不出实色'), '守卫自检：在册令牌合成得出实色即放过（见 var() 就报即假红）')
  report(has(`*::-webkit-scrollbar-thumb { background: #1b2338; border: 2px solid transparent; background-clip: content-box; }`, '静息档贴近承托面'), '守卫自检：静息档贴着底色写（对最亮承托面 1.02）按实测对比判红——不写 transparent 也算看不见')
  report(!has(`*::-webkit-scrollbar-thumb { ${GOOD} }`, '静息档贴近承托面'), '守卫自检：在册静息令牌过得了实测下限（下限高过真值即整站恒红）')
  report(!has(`*::-webkit-scrollbar-thumb:hover { background: #1b2338; border: 2px solid transparent; background-clip: content-box; }`, '静息档贴近承托面'), '守卫自检：对比下限只圈静息档，显形档不受这条约束（全档按静息下限判即假红）')

  /** 跨档自检：同一段合成文本按档收齐后跑档位比较，取出的判据种类去重成串好比对 */
  const ladder = (css: string): string[] => ladderFindings(collectTiers(scanRules(stripComments(css)).map((rule) => ({ rule, where: 'synthetic' })))).map((f) => f.kind)
  const tiers = (hover: string, active: string, rest = 'var(--scroll-thumb)'): string =>
    `*::-webkit-scrollbar-thumb { background: ${rest}; border: 2px solid transparent; background-clip: content-box; }
     *::-webkit-scrollbar-thumb:hover { background: ${hover}; border: 2px solid transparent; background-clip: content-box; }
     *::-webkit-scrollbar-thumb:active { background: ${active}; border: 2px solid transparent; background-clip: content-box; }`
  const SHIPPED = tiers('var(--scroll-thumb-hover)', 'var(--scroll-thumb-active)')
  report(ladder(SHIPPED).length === 0, `守卫自检：在册三档过得了倍数与对比两道下限（${ladder(SHIPPED).join(' / ') || '无'}）——下限高过真值即整站恒红`)
  // 静息档也写字面色值：这条要复现的是「上一版那一对」的 2.82 倍，挂在册令牌上就会随静息档改淡而变绿。
  report(ladder(tiers('#4d5b7d', 'var(--scroll-thumb-active)', '#2a3652')).includes('悬停档提亮不足'), '守卫自检：悬停档只提亮 2.82 倍（上一版真值，被读成「移入移出没变化」）判红——倍数判据有牙，不是见 hover 就过')
  report(ladder(tiers('var(--scroll-thumb)', 'var(--scroll-thumb-hover)')).includes('悬停档提亮不足'), '守卫自检：悬停档与静息档同色（倍数 1.00）判红')
  report(ladder(tiers('var(--scroll-thumb-hover)', 'var(--scroll-thumb-hover)')).includes('按住档提亮不足'), '守卫自检：按住档与悬停档同色判红（拖动没有自己的回执）')
  report(ladder(tiers('#4a5570', 'var(--scroll-thumb-active)', '#1b2338')).join() === '悬停档贴近承托面', '守卫自检：倍数达标（5.30 / 3.26）但整套挤在暗处，只判「悬停档贴近承托面」——这道下限不被倍数判据覆盖，也不是重复报')
  report(ladder(`*::-webkit-scrollbar-thumb { ${GOOD} } *::-webkit-scrollbar-thumb:hover { background: var(--scroll-thumb-hover); border: 2px solid transparent; background-clip: content-box; }`).includes('滑块缺档'), '守卫自检：只写静息与悬停两档（按住档缺位）判红，不静默跳过比较')
  report(ladder(tiers('var(--scroll-thumb-hover)', 'var(--scroll-thumb-active)', 'rgb(148 163 184 / 13%)')).length === 0, '守卫自检：薄纱档静息色按各承托面合成后参与比较（把 alpha 丢掉按原色算，这里会被误判成提亮不足）')
  report(ladder(tiers('var(--scroll-thumb-hover)', 'var(--scroll-thumb-active)', 'rgb(148 163 184 / 92%)')).includes('悬停档提亮不足'), '守卫自检：静息 alpha 高到合成出亮灰时判红（半透明一律当「浅」即漏这一形）')
  // 采样按伪元素自己那一段分档：容器级状态由「容器级状态档」管，混进档位比较会把红点指向错的那条规则。
  // 这条夹具用字面色值而不是令牌——否则真源一旦低于下限，这里会跟着变红，就分不出「豁免坏了」还是「真值变了」。
  const WIDE = tiers('#8595b4', '#f0f4fb', '#2a3652')
  report(ladder(WIDE).length === 0, `守卫自检：字面写开的宽梯度三档放过（${ladder(WIDE).join(' / ') || '无'}）`)
  report(ladder(`${WIDE} *:hover::-webkit-scrollbar-thumb { background: #f0f4fb; border: 2px solid transparent; background-clip: content-box; }`).length === 0, '守卫自检：挂在容器上的规则不参与档位比较（被当成静息档取样即误报成提亮不足）')
  report(ladder(`${WIDE} *::-webkit-scrollbar-thumb:horizontal:hover { background: #2a3652; border: 2px solid transparent; background-clip: content-box; }`).includes('悬停档提亮不足'), '守卫自检：状态跟在方向伪元素之后仍按悬停档取样（只认紧贴的写法即漏这一形，横向条的提亮无人管）')
}

function main(): void {
  // 令牌真值先装载：滑块档的 var() 要顺一跳解析出色值才能实测，自检夹具走同一条解析路径。
  // 读之前照样剥注释——文件头的横幅紧贴 `:root {`，不剥即把注释当成选择器的一部分、整块令牌读不到。
  rootTokens = rootTokenMap(stripComments(readFileSync(join(WEB_SRC, 'style.css'), 'utf8')))
  const blindSurfaces = SURFACE_TOKENS.filter((t) => !opaqueHex(`var(${t})`))
  report(!blindSurfaces.length, `承托面令牌可解析为实色（缺或不是十六进制：${blindSurfaces.join(' / ') || '无'}）——静息档对比按这些面实测，缺任一枚本闸就退化成不看颜色`)
  const blindScroll = SCROLL_TOKENS.filter((t) => !rgbaOf(`var(${t})`))
  report(!blindScroll.length, `滚动条三档令牌在册且合成得出色值（缺、带百分比的 color-mix、或没登记：${blindScroll.join(' / ') || '无'}）——伪元素面与标准面共用这三枚，任一枚没了两处就各写一份再漂移`)
  surfaces = SURFACE_TOKENS.map((t) => opaqueHex(`var(${t})`)).filter((v): v is string => v !== null)

  selfCheck()

  const chunks = collectStyleSources()
  const parsed = chunks.map((chunk) => ({ chunk, rules: scanRules(chunk.text) }))
  const styleSources = new Set(chunks.map((c) => c.file)).size
  report(styleSources >= MIN_STYLE_SOURCES, `遍历到 ${styleSources} 份样式源（下限 ${MIN_STYLE_SOURCES}，防止扫描根断了却报「无违规」）`)

  const thumbRules = parsed.reduce((n, p) => n + p.rules.filter((r) => thumbSelectors(r.selector).length).length, 0)
  report(thumbRules >= MIN_THUMB_RULES, `遍历到 ${thumbRules} 档滑块规则（下限 ${MIN_THUMB_RULES}：整套描边裁切被删空时本闸判红而不是恒绿）`)
  const clipRules = parsed
    .filter((p) => p.chunk.file.endsWith('src/style.css'))
    .flatMap((p) => p.rules)
    .filter((r) => thumbSelectors(r.selector).length && declarations(r.body).some((d) => d.prop === 'background-clip' && /content-box/.test(d.value)))
  report(clipRules.length >= 1, `全局真源 style.css 仍承载 ${clipRules.length} 档 content-box 裁切（细条成立的前提；归零即说明整套退场未同步本闸）`)

  const hits = parsed.flatMap((p) => p.rules.flatMap((rule) => ruleFindings(rule).map((f) => `${p.chunk.file}:${lineOf(p.chunk, rule.open)}  [${f.kind}]  ${f.detail}`)))
  // 档位比较跨规则块（三档各在自己那条规则里），所以先把全站滑块规则按档收齐再比
  const tiers = collectTiers(parsed.flatMap((p) => p.rules.filter((r) => thumbSelectors(r.selector).length).map((rule) => ({ rule, where: `${p.chunk.file}:${lineOf(p.chunk, rule.open)}` }))))
  const ladder = ladderFindings(tiers).map((f) => `${f.where}  [${f.kind}]  ${f.detail}`)
  const stepReadout = tierSteps(tiers)
    .map((s) => `${s.label} ×${s.ratio.toFixed(2)}/${s.floor}`)
    .join(' ')
  const hoverContrast = worstHoverContrast(tiers)
  if (failures || hits.length || ladder.length) {
    for (const h of [...hits, ...ladder]) console.error(`  FAIL  ${h}`)
    console.error(`\n滚动条样式契约未通过：${hits.length + ladder.length} 处违规 + ${failures} 处守卫自检失败。`)
    console.error('修法：画滑块的每一档都把 background / border / background-clip 整组重写；显形状态跟在 -webkit-scrollbar-thumb 之后（挂在容器上会让光标常驻的内容列一直停在亮档）；三档色值用 :root 的滚动条令牌且能在每档承托面上合成出实色，后一档要比前一档亮出倍数下限（细条上等差提亮读不出）；标准面只在恒假守卫块里写 scrollbar-color，且不碰 scrollbar-width。')
    console.error('确要变更这套形态时，连同本闸的判据与文件头一起改，别只改样式。')
    process.exit(1)
  }
  console.log(`滚动条样式契约通过：${styleSources} 份样式源 / ${thumbRules} 档滑块规则 / ${clipRules.length} 档裁切在册，静息档对 ${surfaces.length} 档承托面均达对比下限，档位提亮 ${stepReadout}，悬停档对最亮承托面 ${hoverContrast ? hoverContrast.c.toFixed(2) : '—'}，无违规（守卫自检全部通过）`)
}

main()
