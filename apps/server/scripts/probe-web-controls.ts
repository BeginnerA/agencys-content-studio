/**
 * 主题外原生控件棘轮 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-web-controls.ts [--report]
 *
 * 验的东西：界面控件走站内共享件（AudioPlayer / VideoPlayer / RangeField / Select / DatePicker / ColorField / Modal），
 * 不回退到浏览器自带外观。回退的后果不是审美问题而是可核的事实：原生媒体控件与原生下拉的弹层由系统绘制、
 * CSS 改不动，落在暗色台面上会自己开一块浅色，字号与配色脱离令牌体系，也拿不到站内统一的
 * 无障碍标签与键盘契约。音频与视频试听面都已全部收进站内播放器，这枚闸就是钉住它们别退回
 * <audio controls> / <video controls>。滑杆收进 RangeField——原生 range 留在共享件里当引擎（键盘与
 * 读屏契约白拿），宿主只挂组件，别处再手写一枚即判红。取色收进 ColorField——原生取色弹层整块归系统，
 * 暗色面板上就是一块亮斑。
 *
 * 判据分两档，按形态而不是按文件定性：
 *   - 零容忍档（tolerance: 'zero'）：盘上已经归零的形态，出现任何一枚即判红，且台账里
 *     不允许给它登记条目——否则清单就成了「以后想加就加一行」的许可证发放处。
 *   - 存量登记档（tolerance: 'ledger'）：改造尚未铺满的形态，按 (文件, 形态, 枚数) 逐枚登记，
 *     枚数必须与实测完全相等：多一枚判红（新增回退），少一枚也判红（已收敛就得当场删行），
 *     所以额度只减不增。每档另需一句非空裁定，说明这块存量凭什么存在。
 *
 * 静态读源看不出的形态：type 由绑定表达式给出的输入框（可绑出 date）。这类曾按枚点名，现已全部
 * 改写为字面量分支或改挂 DatePicker，因此收进零容忍档：要么形态静态可见，要么不给你绑定写法。
 * 「把 type 改成绑定表达式」不再是绕开日期控件闸的出路。
 *
 * --report 只打实测清单不做判定，基线必须由该档产出、不手抄。两档都认 ACS_CONTROLS_SRC
 * 指向的快照目录：工作树里混着别人未提交的播放器改造时，把台账归因到已提交内容，别把中间态冻进基线。
 * 纯静态读源：不建库、不起服务、不发网络，因此不走 isolatedEnv（无临时目录可清）。
 * 退出码：0 = 全绿；1 = 有失败断言。断言文案内不嵌三态词元。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeChecker, runSections, REPO_ROOT, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const SECTIONS = ['inventory', 'teeth'] as const

/**
 * 扫描根默认指向工作区的 apps/web/src；ACS_CONTROLS_SRC 可把它指到某个确定快照目录，
 * 用于混批工作树里把别人的未提交改动从归因面排除掉（红点落在已提交内容还是落在改动中，靠这个分）。
 */
const WEB_SRC = process.env.ACS_CONTROLS_SRC ? resolve(process.env.ACS_CONTROLS_SRC) : resolve(REPO_ROOT, 'apps', 'web', 'src')
/** 扫描面哨兵下限：实测 220 份 .vue，份数塌陷到远低于此说明遍历判据坏掉，不能拿空结果当通过 */
const MIN_VUE_FILES = 180

const DATETIME_TYPES = ['date', 'time', 'datetime-local', 'month', 'week']

interface FormRule {
  key: string
  /** 界面提示语（进失败明细） */
  text: string
  tolerance: 'zero' | 'ledger'
  /** tag = 标签名，attrs = 该标签开括号到闭合之间的原文 */
  match: (tag: string, attrs: string) => boolean
}

const FORM_RULES: FormRule[] = [
  {
    key: 'audio-controls',
    text: '原生音频控件（改挂 AudioPlayer）',
    tolerance: 'zero',
    match: (t, a) => t === 'audio' && hasAttr(a, 'controls'),
  },
  {
    key: 'video-controls',
    text: '原生视频控件（改挂 VideoPlayer）',
    tolerance: 'zero',
    match: (t, a) => t === 'video' && hasAttr(a, 'controls'),
  },
  { key: 'native-select', text: '原生下拉（改挂 Select / SearchSelect）', tolerance: 'zero', match: (t) => t === 'select' },
  { key: 'native-range', text: '原生滑杆', tolerance: 'ledger', match: (t, a) => t === 'input' && staticType(a) === 'range' },
  { key: 'native-color', text: '原生取色器（改挂 ColorField）', tolerance: 'zero', match: (t, a) => t === 'input' && staticType(a) === 'color' },
  {
    key: 'native-datetime',
    text: '原生日期时间控件（改挂 DatePicker）',
    tolerance: 'zero',
    match: (t, a) => t === 'input' && DATETIME_TYPES.includes(staticType(a) ?? ''),
  },
  { key: 'native-dialog', text: '原生对话框（改挂 Modal / ConfirmDialog）', tolerance: 'zero', match: (t) => t === 'dialog' },
  { key: 'native-meter', text: '原生进度/度量条', tolerance: 'zero', match: (t) => t === 'progress' || t === 'meter' },
  {
    key: 'input-bound-type',
    text: '绑定 type 的输入框（静态不可判，改写字面量分支或挂共享件）',
    tolerance: 'zero',
    match: (t, a) => t === 'input' && hasAttr(a, 'type') && !staticType(a),
  },
]

/** 存量登记档凭什么存在 —— 逐形态一句裁定，写不出理由的形态就该收进零容忍档 */
const KEY_VERDICTS: Record<string, string> = {
  'native-range': '留下的三枚都是重绘后的实现本体，不是宿主：两台播放器共用同一条进度轨样式，第三枚是共享滑杆 RangeField（原生 range 作引擎，外观与键盘契约由它一处给全）。宿主一律改挂 RangeField，别处再出现一枚原生滑杆就是绕开共享件。',
}

const SCAN_TAGS = new Set(['audio', 'video', 'select', 'input', 'dialog', 'progress', 'meter'])

/** 属性是否存在（词边界，避开 controlsList 同前缀） */
function hasAttr(attrs: string, name: string): boolean {
  return new RegExp(`(^|[\\s/:])${name}(\\s*=|[\\s>]|$)`, 'i').test(attrs)
}

/** 静态字面量 type 取值；`:type="x"` / `v-bind:type` 形态返回 null（值不是盘上字面量） */
function staticType(attrs: string): string | null {
  const m = /(?:^|[\s])type\s*=\s*["']([^"']*)["']/.exec(attrs)
  return m ? m[1]!.toLowerCase() : null
}

/** 抹掉 HTML 注释内容但保留换行：文档串里的 `<audio controls>` 是叙述，不是控件面 */
function blankHtmlComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
}

/**
 * 从 `<` 处取整段标签原文到闭合 `>`（引号内的 `>` 不算闭合）：
 * 属性被格式化拆成多行、或 v-if 里带 `a > b` 时，按「第一个 >」截断会吞掉后面的 controls。
 */
function tagSource(src: string, lt: number): string {
  let quote = ''
  for (let i = lt; i < src.length; i++) {
    const c = src[i]!
    if (quote) {
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === '>') return src.slice(lt, i)
  }
  return src.slice(lt)
}

/** 单份源码的命中清单：形如 `${key}` 的形态键数组（同文件多枚重复出现） */
function hitsOf(view: string): string[] {
  const out: string[] = []
  const re = /<([A-Za-z][\w-]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(view))) {
    // 标签名按盘上大小写比对，不做归一：`<Select>` / `<Input>` 是站内共享组件，
    // 归一成小写就把解决方案记成了待办，台账数字会随改造进度反向增长
    const tag = m[1]!
    if (!SCAN_TAGS.has(tag)) continue
    const attrs = tagSource(view, m.index)
    for (const rule of FORM_RULES) if (rule.match(tag, attrs)) out.push(rule.key)
  }
  return out
}

function walkVue(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name)
    if (e.isDirectory()) walkVue(abs, out)
    else if (e.name.endsWith('.vue')) out.push(abs)
  }
  return out
}

/** 实测清单：相对 apps/web/src 的路径 + 形态键 + 枚数 */
function scanWeb(): Array<{ rel: string; key: string; count: number }> {
  const rows: Array<{ rel: string; key: string; count: number }> = []
  for (const abs of walkVue(WEB_SRC).sort()) {
    const rel = abs.slice(WEB_SRC.length + 1).replace(/\\/g, '/')
    const tally = new Map<string, number>()
    for (const key of hitsOf(lexSource(blankHtmlComments(readFileSync(abs, 'utf8'))).code)) {
      tally.set(key, (tally.get(key) ?? 0) + 1)
    }
    for (const [key, count] of [...tally.entries()].sort()) rows.push({ rel, key, count })
  }
  return rows.sort((a, b) => `${a.rel} ${a.key}`.localeCompare(`${b.rel} ${b.key}`))
}

/** 扫描视图：抹模板注释 + 取词法代码面（脚本注释里的同形串不算控件面） */
const viewOf = (src: string): string[] => hitsOf(lexSource(blankHtmlComments(src)).code)

/** 组件样式面 = 组件自带样式 + `<style src>` 外链的样式表；外链取不到时退回自带面而不抛错 */
function styleFaceOf(abs: string, read: (p: string) => string): string {
  const own = read(abs)
  const linked = /<style[^>]*\bsrc="([^"]+)"/.exec(own)?.[1]
  if (!linked) return own
  try {
    return own + '\n' + read(resolve(abs, '..', linked))
  } catch {
    return own
  }
}
const styleFace = (abs: string): string => styleFaceOf(abs, (p) => readFileSync(p, 'utf8'))

/** 存量登记（只减不增）—— 由 --report 档派生 */
const BASELINE: Array<{ rel: string; key: string; count: number }> = [
  { rel: 'components/common/AudioPlayer.vue', key: 'native-range', count: 1 },
  { rel: 'components/common/RangeField.vue', key: 'native-range', count: 1 },
  { rel: 'components/common/VideoPlayer.vue', key: 'native-range', count: 1 },
]

const main = async (): Promise<void> => {
  if (process.argv.includes('--report')) {
    const rows = scanWeb()
    console.log(`// 实测扫描面：${walkVue(WEB_SRC).length} 份 .vue · 命中 ${rows.length} 条 / ${rows.reduce((n, r) => n + r.count, 0)} 枚`)
    for (const r of rows) console.log(`  { rel: '${r.rel}', key: '${r.key}', count: ${r.count} },`)
    return
  }
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-web-controls')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runInventory = async (): Promise<void> => {
    const files = walkVue(WEB_SRC)
    check(files.length >= MIN_VUE_FILES, `扫描面哨兵：.vue 份数不低于 ${MIN_VUE_FILES}（实得 ${files.length}，份数塌陷说明遍历判据失效）`)
    const rows = scanWeb()
    const actual = new Map(rows.map((r) => [`${r.rel}#${r.key}`, r.count]))
    const declared = new Map(BASELINE.map((b) => [`${b.rel}#${b.key}`, b]))
    const ruleKeys = new Set(FORM_RULES.map((r) => r.key))

    for (const [id, count] of actual) {
      const b = declared.get(id)
      check(!!b && b.count === count, `原生控件存量未新增（${id} 实得 ${count} 枚，在册 ${b ? `${b.count} 枚` : '未登记'}）`)
    }
    for (const b of BASELINE) {
      const id = `${b.rel}#${b.key}`
      check(ruleKeys.has(b.key), `${id} 的形态键在规则表里（抄错的形态名永不命中，白登记）`)
      check(actual.has(id), `${id} 仍在命中面（已收敛就删掉该行，只减不增）`)
    }

    for (const rule of FORM_RULES) {
      const total = rows.filter((r) => r.key === rule.key).reduce((n, r) => n + r.count, 0)
      const listed = BASELINE.filter((b) => b.key === rule.key)
      if (rule.tolerance === 'zero') {
        check(total === 0, `${rule.text} 零命中（实得 ${total} 枚）`)
        check(listed.length === 0, `${rule.key} 属零容忍形态，台账不得给它登记条目（实登 ${listed.length} 条）`)
      } else {
        check(!!KEY_VERDICTS[rule.key]?.trim(), `${rule.key} 带非空裁定（在册额度凭什么存在得写在盘上）`)
      }
    }
    // 正例契约：在册那几枚原生滑杆就是这类控件的参考实现，它们自己不得留着系统皮肤
    for (const name of ['AudioPlayer', 'VideoPlayer', 'RangeField'] as const) {
      const facePath = join(WEB_SRC, 'components', 'common', `${name}.vue`)
      const faceThere = existsSync(facePath)
      check(faceThere, `${name} 在册（这类控件的参考实现，判据不能指着一个不存在的文件绿）`)
      check(faceThere && /appearance:\s*none/.test(styleFace(facePath)), `${name} 的滑杆重绘了外观（共享件自带原生滑杆皮肤等于把问题带进解决方案）`)
    }
    // 存量裁定写着「改挂某共享件」就是给了收口出路：那块共享件得在盘上，否则登记行只是把存量冻住
    const colorPath = join(WEB_SRC, 'components', 'common', 'ColorField.vue')
    const colorThere = existsSync(colorPath)
    check(colorThere, 'ColorField 在册（原生取色器的改挂出路，判据不能指着一个不存在的文件绿）')
    check(colorThere && /type="button"/.test(lexSource(readFileSync(colorPath, 'utf8')).code), 'ColorField 的触发器是按钮形态（挂 input 会把原生控件外观又请回来）')
    log.info(`扫描 ${files.length} 份 .vue · 命中 ${rows.length} 条 / ${rows.reduce((n, r) => n + r.count, 0)} 枚 · 在册 ${BASELINE.length} 条`)
  }

  const runTeeth = async (): Promise<void> => {
    // 植入自证：走与盘上扫描同一个视图函数，把判据声称能拦的形态当场造出来，拦不住就是死针
    check(viewOf('<audio controls :src="u" />').join(',') === 'audio-controls', '行为判据：原生音频控件被点名（含绑定 src 的写法）')
    check(viewOf('<audio preload="metadata" :src="u" />').length === 0, '行为判据：无 controls 的隐藏原生本体不算控件面（AudioPlayer 宿主合法）')
    check(viewOf('<video :src="u" playsinline />').length === 0, '行为判据：无 controls 的视频本体不算控件面（VideoPlayer 宿主合法）')
    check(viewOf('<video\n  v-if="w > 1"\n  :src="u"\n  controls\n/>').join(',') === 'video-controls', '行为判据：属性多行换行 + 条件里带 > 号时仍不吞 controls')
    check(viewOf('<input type="range" v-model="x" />').join(',') === 'native-range', '行为判据：原生滑杆被点名')
    check(viewOf('<RangeField v-model="x" :max="1" />').length === 0, '行为判据：改挂站内滑杆共享件后宿主不计枚（收敛有路可走，不是只能把行删掉）')
    check(viewOf('<input type="color" v-model="c" />').join(',') === 'native-color', '行为判据：原生取色器被点名')
    check(viewOf('<input\n  type="color"\n  :disabled="k"\n/>').join(',') === 'native-color', '行为判据：属性拆成多行的原生取色器仍命中（漏读会把一枚回退洗成零枚，零容忍档就此失去牙）')
    check(viewOf('<ColorField v-model="c" swatch aria-label="t" />').length === 0, '行为判据：改挂站内取色器后宿主不计枚')
    check(viewOf('<input type="number" v-model.number="x" />').length === 0, '行为判据：数字输入框不算回退（站内无对应共享件）')
    check(viewOf('<input type="date" v-model="d" />').join(',') === 'native-datetime', '行为判据：原生日期框点名（零容忍档当场拦下）')
    check(viewOf('<input :type="kind" v-model="v" />').join(',') === 'input-bound-type', '行为判据：绑定 type 静态不可判，零容忍档当场拦下')
    check(viewOf("<input :type=\"k === 'd' ? 'date' : 'text'\" />").join(',') === 'input-bound-type', '行为判据：绑定表达式内含引号与 > 号时仍取到整段标签，且不把三元分支当静态 type')
    check(viewOf('<input v-if="n" type="number" /><input v-else type="text" />').length === 0, '行为判据：按字面量拆分支即静态可见，不再计枚（收口的出路是把 type 写回盘上）')
    check(viewOf('<DatePicker v-model="d" :aria-label="t" />').length === 0, '行为判据：日期改挂站内 DatePicker 不计枚（零容忍档不是只能把控件删掉）')
    check(viewOf('<dialog open><p>x</p></dialog>').join(',') === 'native-dialog', '行为判据：原生对话框被点名')
    check(viewOf('<Select v-model="x" :options="o" />').length === 0, '行为判据：共享下拉组件不算原生 select（标签名大小写不合并）')
    check(viewOf('<video controls /><VideoThumb />').length === 1, '行为判据：驼峰命名的视频组件不被计入原生控件枚数')
    check(viewOf('<!-- 曾用 <select> 现改共享件 -->').length === 0, '行为判据：模板注释里的同形标签不误计')
    check(viewOf('/* 旧写法 <select multiple> */\nconst s = 1').length === 0, '行为判据：脚本注释里的同形串不误计')
    check(viewOf('<audio controlsList="download" />').length === 0, '行为判据：controlsList 同前缀属性不冒充 controls')
    check(viewOf('<select\n v-model="x"\n>\n</select>').join(',') === 'native-select', '行为判据：闭合换行形态的原生下拉仍命中')
    check(viewOf('<div>{{ a > b ? 1 : 2 }}</div>\n<audio controls />').join(',') === 'audio-controls', '行为判据：前文表达式里的 > 不影响后续标签取属性')
    // 样式面判据的植入自证：外链写法与外链缺失两形都要有牙
    const stubFace = (linked: string | null, css: string | 'NO-FILE'): string =>
      styleFaceOf('/x/A.vue', (p) => {
        if (p.endsWith('A.vue')) return linked ? `<style scoped src="${linked}"></style>` : '<style>.a{color:red}</style>'
        if (css === 'NO-FILE') throw new Error('no such stylesheet')
        return css
      })
    check(/appearance:\s*none/.test(stubFace('./player.css', '.rng{appearance:none}')), '行为判据：外链样式表里的重绘也算重绘（样式搬出组件不等于没重绘）')
    check(stubFace('./gone.css', 'NO-FILE').includes('gone.css'), '行为判据：外链样式表取不到时退回自带样式面而不抛错')
    check(!/appearance/.test(stubFace(null, 'ignored')), '行为判据：没有外链时只看自带样式面')
  }

  await runSections({
    log,
    title: 'Web-Native-Controls',
    checker,
    sections: SECTIONS,
    runners: { inventory: runInventory, teeth: runTeeth },
  })
}

void main()
