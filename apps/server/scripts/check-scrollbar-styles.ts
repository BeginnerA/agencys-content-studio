/**
 * 滚动条样式契约门禁（根门禁一环）：`pnpm check:scrollbars`。
 *
 * 防的事故：站内的细滚动条不是 `width` 调出来的，而是「2px 透明描边 + `background-clip: content-box`」
 * 在 10px 常占槽里裁出来的（滑块画 6px，槽位仍占 10px，外扩补偿按槽宽算）。`background` 是简写，
 * 悬停档只重写它，层叠就会把静息档的 `background-clip` 抹回初值 `border-box`——描边不再裁色，
 * 滑块撑成整槽，观感是「鼠标一进滚动区滚动条肉眼可见地变粗」。另一头，静息档滑块被写成完全透明时，
 * 症状是「滚动条看不见但还能滚」。两类失效都不报错，类型检查与构建全绿，只有对着屏幕才看得出。
 *
 * 三条判据（一律只认剥掉注释后的样式代码——仓库里有多处注释写着「不设 scrollbar-width」，不剥即假红）：
 *   一、画滑块的规则必须把裁切组逐档重写：选择器含 `-webkit-scrollbar-thumb` 且声明了 `background` 简写的
 *       规则块，同块必须声明 `background-clip`。`background-color` 是长手，抹不掉裁切，不受此条约束。
 *   二、标准面不得抢走伪元素通道：`scrollbar-width` 全域禁用（元素上一设，Chrome 就整套改走原生配色，
 *       伪元素这里全部失效，露出约 15px 的浅色原生条）；`scrollbar-color` 只允许写在
 *       `@supports not selector(::-webkit-scrollbar)` 块内——该守卫在 Chromium 里恒假，只在真不认
 *       伪元素的引擎生效。
 *   三、静息档滑块常显：不带 `:hover` / `:focus-within` / `:active` 的滑块规则不得把 `background`
 *       写成完全透明（`transparent` / 零不透明度 / 100% 取 transparent 的 `color-mix`）。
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
/** 滑块规则枚数下限：静息 / 悬停显形 / 指针指着滑块三档都在册，整套被删空即判红。 */
const MIN_THUMB_RULES = 3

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

/** 静息档 = 选择器里不带任何显形状态；悬停与聚焦档不受「常显」这条约束。 */
function isResting(selector: string): boolean {
  return !/:(?:hover|focus|focus-within|focus-visible|active)\b/.test(selector.toLowerCase())
}

/** 保守的「完全透明」取值清单：整层无、零不透明度、以及把权重全给 transparent 的 color-mix。 */
function isInvisibleBackground(value: string): boolean {
  const s = value.replace(/\s+/g, ' ').trim().toLowerCase()
  if (s === 'transparent' || s === 'none') return true
  if (/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*0\s*\)$/.test(s)) return true
  if (/^rgba?\(\s*[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*0\s*\)$/.test(s)) return true
  if (/^rgba?\(\s*[0-9a-f]{3,8}\s*\/\s*0\s*\)$/.test(s)) return true
  return /^color-mix\([^,]+,\s*transparent\s+100%|\bcolor-mix\([^,]+,[^,]*\s0%\b/.test(s)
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
    if (isResting(rule.selector)) {
      for (const d of decls.filter((x) => x.prop === 'background' || x.prop === 'background-color')) {
        if (isInvisibleBackground(d.value)) {
          out.push({
            kind: '静息档滑块不可见',
            detail: `${rule.selector} 的 ${d.prop}: ${d.value} 是整块透明（滚动条看不见但还能滚）`,
          })
        }
      }
    }
  }
  for (const d of decls) {
    if (d.prop === 'scrollbar-width') out.push({ kind: '标准面抢道', detail: `${rule.selector} 设了 scrollbar-width: ${d.value}（Chromium 见此即整套弃用伪元素定制，露出原生粗条）` })
    if (d.prop === 'scrollbar-color' && !rule.guarded) out.push({ kind: '标准面抢道', detail: `${rule.selector} 在恒假守卫块外设了 scrollbar-color（同样会让 Chromium 改走原生配色）` })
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

  report(has('*:hover::-webkit-scrollbar-thumb { background: #33405f; border: 2px solid transparent; }', '简写抹掉裁切'), '守卫自检：滑块档只写 background 简写被判定为抹掉裁切（本闸要抓的形态）')
  report(!has('*:hover::-webkit-scrollbar-thumb { background: #33405f; border: 2px solid transparent; background-clip: content-box; }', '简写抹掉裁切'), '守卫自检：同档把 background-clip 一起重写即放过（不是见 background 就报）')
  report(!has('*::-webkit-scrollbar-thumb { background-color: rgba(51,64,95,.9); border: 2px solid transparent; }', '简写抹掉裁切'), '守卫自检：background-color 长手不受裁切判据约束（长手本来就不会抹掉 background-clip）')
  report(!has('::-webkit-scrollbar-track { background: transparent; }', '简写抹掉裁切') && !has('::-webkit-scrollbar-track { background: transparent; }', '静息档滑块不可见'), '守卫自检：轨道与槽位规则不被滑块判据牵连（轨道透明是设计本身）')
  // 剥注要两头都验：只验「注释不判红」时，把剥注整段删掉也照样绿——所以同一份文本带上代码行必须判红。
  report(!has('/* 不设 scrollbar-width，设了 Chrome 就整套改走标准面 */', '标准面抢道') && has('/* 说明文字 */ * { scrollbar-width: thin; }', '标准面抢道'), '守卫自检：注释里的属性名不判红、同形状文本带上代码行即判红（剥注既没漏读也没把说明文字当代码）')
  report(!has('@supports not selector(::-webkit-scrollbar) { * { scrollbar-color: #232c44 transparent; } }', '标准面抢道'), '守卫自检：恒假守卫块内的 scrollbar-color 放过（标准面正是给它留的）')
  report(has('main { scrollbar-color: #232c44 transparent; }', '标准面抢道') && has('main { scrollbar-width: thin; }', '标准面抢道'), '守卫自检：守卫块外的 scrollbar-color 与任意位置的 scrollbar-width 都判红')
  report(has('@media (min-width: 900px) { .side::-webkit-scrollbar-thumb { background: #1a2236; } }', '简写抹掉裁切'), '守卫自检：嵌在 at-rule 里的滑块规则照样枚举（只读顶层块即整条判据空转）')
  report(has('::-webkit-scrollbar-thumb { background: transparent; border: 2px solid transparent; background-clip: content-box; }', '静息档滑块不可见') && has('::-webkit-scrollbar-thumb { background: color-mix(in srgb, transparent 100%, var(--text-3)); background-clip: content-box; }', '静息档滑块不可见'), '守卫自检：静息档写成完全透明（含 100% 取 transparent 的 color-mix）判红')
  report(!has('*:hover::-webkit-scrollbar-thumb { background: transparent; background-clip: content-box; }', '静息档滑块不可见') && !has('*::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--text-3) 70%, transparent); background-clip: content-box; }', '静息档滑块不可见'), '守卫自检：常显判据只圈静息档，且不误伤带 transparent 兜底的半透明取值（见 transparent 就报即假红）')
}

function main(): void {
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
  if (failures || hits.length) {
    for (const h of hits) console.error(`  FAIL  ${h}`)
    console.error(`\n滚动条样式契约未通过：${hits.length} 处违规 + ${failures} 处守卫自检失败。`)
    console.error('修法：画滑块的每一档都把 background / border / background-clip 整组重写；标准面只在恒假守卫块里写 scrollbar-color，且不碰 scrollbar-width；静息档保留低对比实色。')
    console.error('确要变更这套形态时，连同本闸的判据与文件头一起改，别只改样式。')
    process.exit(1)
  }
  console.log(`滚动条样式契约通过：${styleSources} 份样式源 / ${thumbRules} 档滑块规则 / ${clipRules.length} 档裁切在册，无违规（守卫自检全部通过）`)
}

main()
