/**
 * 模板速查字典的回归判据（由 probe-web-logic 的「字典」分节调用，本身不是探针）。
 *
 * 要拦的两类改坏：
 * 1. 字典与服务端契约漂移——loader 加了动作、输入类型，或类型契约加了输入项字段而字典没跟上时，
 *    页面照旧渲染、没有任何报错：动作/类型漏配的使用者会被加载器一句「未注册」挡回来，
 *    输入项字段漏配的使用者则根本不知道有这项能力（速查表搜不到条目）。
 *    反向多出来的名字同样判红（说明服务端删了契约而说明还留着）。
 * 2. 弹层搜索筛选的判据被改宽或改窄——多关键词退化成并集、只命中分组标题时整组不放行、
 *    零命中仍把空分组渲染出来，这些在页面上都只表现为「搜不到」，人工回归难以稳定复现。
 * 3. 「哪些位置会替换 {占位}」的说明与引擎实调点漂移——说明里多写一个位置，使用者就把占位留在
 *    不会替换它的正文里（提示词原样送模型，花括号照原样进模型），界面不会报任何错。
 *
 * 契约清单取自 loader / types 源码文本而不是 import 模块：本分节所在探针不起服务端运行时，
 * loader 连带 db 引用，导入就要拉数据库夹具。判据面走 lexSource 的代码视图，
 * 加载器注释里举例写的动作名不会被当成契约。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, quotedSource, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

/** 与被探针加载器同构的签名：探针把自己的 node:vm 装载函数传进来 */
export type WebModuleLoader = <T>(relPath: string, opts?: { stubs?: Record<string, unknown>; globals?: Record<string, unknown> }) => T

export interface DictItem {
  name: string
  desc: string
  example?: string
  req?: boolean
}
export interface DictGroup {
  title: string
  note?: string
  items: DictItem[]
}
export interface DictFilterResult {
  groups: Array<{ group: DictGroup; items: DictItem[] }>
  hits: number
  total: number
}
export interface DictModule {
  ACTION_TEXT: Record<string, string>
  KIND_TEXT: Record<string, string>
  HELP_GROUPS: DictGroup[]
  filterHelp(groups: DictGroup[], query: string, groupTitle?: string): DictFilterResult
  splitHighlight(text: string, query: string): Array<{ text: string; hit: boolean }>
}

/** 从服务端模板加载器源码取三份契约清单（现行动作集 / 已退场动作名 / 输入类型集） */
export function serverTemplateContract(): {
  actions: string[]
  retired: string[]
  kinds: string[]
} {
  const src = readFileSync(join(REPO_ROOT, 'apps/server/src/pipeline/loader.ts'), 'utf8')
  const code = lexSource(src).code
  const actionsBlock = /const KNOWN_ACTIONS = \[([\s\S]*?)\]/.exec(code)?.[1] ?? ''
  const retiredBlock = /const RETIRED_ACTIONS = \[([\s\S]*?)\]/.exec(code)?.[1] ?? ''
  const kindsBlock = /\[([^\]]+)\]\.includes\(String\(kind\)\)/.exec(code)?.[1] ?? ''
  const quoted = (s: string): string[] => [...s.matchAll(new RegExp(quotedSource(), 'g'))].map((m) => m[1]!)
  return { actions: quoted(actionsBlock), retired: quoted(retiredBlock), kinds: quoted(kindsBlock) }
}

/**
 * 从类型契约源码取「启动表单 inputs 列表项」的字段名清单。
 * 只认 `export interface TemplateInputDef { … }` 块内行首的 `name:` / `name?:`；
 * 文档串在代码视图里已被原位抹成空格，注释里出现的字段名不会被当成契约。
 */
export function serverInputFieldNames(): string[] {
  const src = readFileSync(join(REPO_ROOT, 'apps/server/src/pipeline/types.ts'), 'utf8')
  const code = lexSource(src).code
  const body = /export interface TemplateInputDef \{([\s\S]*?)\n\}/.exec(code)?.[1] ?? ''
  return [...body.matchAll(/^ {2}([A-Za-z_]\w*)\??:/gm)].map((m) => m[1]!)
}

/** 一条说明可被搜到的文本面（须与字典里的筛选判据一致） */
function dictItemText(it: DictItem): string {
  return `${it.name} ${it.desc} ${it.example ?? ''}`.toLowerCase()
}

/**
 * 从服务端源码取「占位真会被替换的位置」：扫 interpolate( 调用点，只取被替换的那个首参归类。
 * 按整行匹配会把新加的内插面误归成已登记的位置（同一行常别着别的同名变量），针就空转了。
 * 归不进去的形态返回 unknown:<文件>:<片段>，由判据判红——新增一个内插面时这里必须跟着登记，
 * 否则「说明书说只有两处会替换」就成了没人核对的旧话（反方向漂移同样致命）。
 * 只看代码视图：注释里举例如「值缺失 → 抛错（防止文件名/提示词带残缺占位）」不算调用点。
 */
export function serverInterpSurfaces(): string[] {
  const root = join(REPO_ROOT, 'apps/server/src')
  const out: string[] = []
  for (const rel of readdirSync(root, { recursive: true })) {
    if (!String(rel).endsWith('.ts')) continue
    const file = String(rel)
    const code = lexSource(readFileSync(join(root, file), 'utf8')).code
    for (const line of code.split('\n')) {
      // 函数定义本身写作 `export function interpolate(tpl: string, …)`，不是调用点
      if (/\bfunction\s+interpolate\(/.test(line)) continue
      const open = line.search(/\binterpolate\(/)
      if (open < 0) continue
      const arg = firstArg(line, open + 'interpolate('.length)
      const token = /nameTpl|name_tpl/.test(arg) ? 'name_tpl' : /gate|message|\braw\b/.test(arg) ? 'gate.message' : `unknown:${file}:${arg.slice(0, 28)}`
      if (!out.includes(token)) out.push(token)
    }
  }
  return out
}

/** 取调用括号里的第一个实参文本：按嵌套深度找同层逗号或收尾括号 */
function firstArg(line: string, from: number): string {
  let depth = 1
  for (let i = from; i < line.length; i++) {
    const c = line[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) return line.slice(from, i).trim()
    } else if (c === ',' && depth === 1) return line.slice(from, i).trim()
  }
  return line.slice(from).trim()
}

/** 「模板字典对账 + 筛选判据」分节 */
export function makeDictSection(check: Checker['check'], loadWebModule: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = loadWebModule<DictModule>('lib/template-dict.ts')
    const contract = serverTemplateContract()
    const dictActions = Object.keys(mod.ACTION_TEXT)
    const dictKinds = Object.keys(mod.KIND_TEXT)
    const actionGroup = mod.HELP_GROUPS.find((g) => g.title.startsWith('动作字典'))
    const kindGroup = mod.HELP_GROUPS.find((g) => g.title.startsWith('输入类型'))

    /* 对账前的正向对照：三份清单真从加载器源码里读到了，否则下面的包含断言是空集自证 */
    check(contract.actions.length >= 10 && contract.kinds.length >= 5, `从加载器源码取到现行动作集与输入类型集（动作 ${contract.actions.length} 项 / 输入类型 ${contract.kinds.length} 项）`)
    check(contract.retired.length >= 1, `从加载器源码取到已退场动作名单（${contract.retired.length} 项，零命中说明退场名单被删空或改名）`)

    // 动作集对账按现行动作与退场动作分档：速查表必须覆盖全部现行动作，多出的键只能是已退场动作名——
    // 历史 run 的模板快照与步骤行里仍带这些 key，运行详情要按中文名回显，所以字典保留它们的词条。
    // 名单外又不在现行清单里的键（改名、拼错、擅自新增）仍判红，字典不得凭空长词。
    const missingActions = contract.actions.filter((a) => !dictActions.includes(a))
    const extraActions = dictActions.filter((a) => !contract.actions.includes(a) && !contract.retired.includes(a))
    check(missingActions.length === 0 && extraActions.length === 0, `速查表动作集覆盖 KNOWN_ACTIONS，多出的键全在退场名单内（字典缺：${missingActions.join('/') || '无'}；字典多：${extraActions.join('/') || '无'}）`)
    const retiredMissing = contract.retired.filter((a) => !dictActions.includes(a))
    check(retiredMissing.length === 0, `已退场动作仍保留中文词条供历史 run 回显（词条缺：${retiredMissing.join('/') || '无'}；名单 ${contract.retired.join('/')}）`)
    check(contract.actions.filter((a) => contract.retired.includes(a)).length === 0, '现行动作集与退场名单互不相交（同时出现在两侧即判红）')
    const missingKinds = contract.kinds.filter((k) => !dictKinds.includes(k))
    const extraKinds = dictKinds.filter((k) => !contract.kinds.includes(k))
    check(missingKinds.length === 0 && extraKinds.length === 0, `速查表输入类型集与加载器 kind 合法集相等（字典缺：${missingKinds.join('/') || '无'}；字典多：${extraKinds.join('/') || '无'}）`)

    /* 输入项字段对账：速查表「启动表单 inputs」组 = TemplateInputDef 的字段名集合 */
    const inputFields = serverInputFieldNames()
    const inputGroup = mod.HELP_GROUPS.find((g) => g.title.startsWith('启动表单 inputs'))
    check(inputFields.length >= 5 && !!inputGroup, `从类型契约取到输入项字段清单（${inputFields.length} 个），且速查表存在「启动表单 inputs」分组`)
    const dictInputNames = inputGroup?.items.map((i) => i.name) ?? []
    const missingFields = inputFields.filter((f) => !dictInputNames.includes(f))
    const extraFields = dictInputNames.filter((f) => !inputFields.includes(f))
    check(inputFields.length >= 5 && missingFields.length === 0 && extraFields.length === 0, `速查表输入项字段集与 TemplateInputDef 字段集相等（字典缺：${missingFields.join('/') || '无'}；字典多：${extraFields.join('/') || '无'}）`)

    /* 字典形状：说明不得拿中文名顶替，标题与字段名不得撞车 */
    check(!!actionGroup && actionGroup.items.length === dictActions.length && actionGroup.items.every((it) => it.desc !== it.example), `动作字典逐条都有独立用途说明（条目 ${actionGroup?.items.length ?? 0} / 动作 ${dictActions.length}，无一条以中文名顶替）`)
    check(!!kindGroup && kindGroup.items.length === dictKinds.length && kindGroup.items.every((it) => it.desc !== it.example), `输入类型字典逐条都有说明（条目 ${kindGroup?.items.length ?? 0} / 类型 ${dictKinds.length}）`)
    const titles = mod.HELP_GROUPS.map((g) => g.title)
    check(new Set(titles).size === titles.length, '分组标题互不重复（弹层的分组筹码与列表 key 都取标题）')
    const dupGroups = mod.HELP_GROUPS.filter((g) => new Set(g.items.map((i) => i.name)).size !== g.items.length).map((g) => g.title)
    check(dupGroups.length === 0, `同组内字段名不重复（撞名组：${dupGroups.join('、') || '无'}）`)
    const thin = mod.HELP_GROUPS.flatMap((g) => g.items.filter((i) => !i.name.trim() || i.desc.trim().length < 6).map((i) => `${g.title}/${i.name}`))
    check(thin.length === 0, `每条说明都填了字段名与成句正文（空或过短项：${thin.join('、') || '无'}）`)

    /* 「哪些位置会替换 {占位}」的说法与引擎实调点对账：两侧都缺方向都要针 */
    const surfaces = serverInterpSurfaces()
    const unknownSurfaces = surfaces.filter((s) => s.startsWith('unknown:'))
    check(surfaces.length >= 2 && unknownSurfaces.length === 0, `服务端每处占位替换都归到已登记的位置（实得 ${surfaces.join('、') || '零处——扫描失效'}；未归类：${unknownSurfaces.join('、') || '无'}）`)
    const interpItem = mod.HELP_GROUPS.flatMap((g) => g.items).find((it) => it.name.includes('内插'))
    // 词表闭合到「真会接占位的字段名」：中文说法（提示词 / 指令）不进判据，免得否定句被当成主张
    const interpVocab = ['name_tpl', 'prompt_tpl', 'prompt_inline', 'gate.message']
    const claimed = interpVocab.filter((f) => (interpItem?.desc ?? '').includes(f))
    check(!!interpItem && claimed.length > 0, `速查表有「内插」词条并点到具体字段（实得词条 ${interpItem?.name ?? '无'}）`)
    check(surfaces.length >= 2 && claimed.length === surfaces.length && claimed.every((f) => surfaces.includes(f)), `说明书点名的内插面与引擎实调点一一对应（代码：${surfaces.join('、')}；说明书：${claimed.join('、') || '未点名'}）`)

    const staleCounts: string[] = []
    for (const text of mod.HELP_GROUPS.flatMap((g) => [g.title, g.note ?? '', ...g.items.map((i) => i.desc)])) {
      for (const m of text.matchAll(/(\d+)\s*种([^，。；）]*)/g)) {
        const n = Number(m[1])
        const tail = m[2] ?? ''
        if (tail.includes('动作') && n !== dictActions.length) staleCounts.push(`${n} 种${tail}`)
        if ((tail.includes('输入') || tail.includes('类型')) && n !== dictKinds.length) staleCounts.push(`${n} 种${tail}`)
      }
    }
    check(staleCounts.length === 0, `文案里写死的数量与字典实际长度一致（陈旧计数：${staleCounts.join('、') || '无'}）`)

    /* 搜索筛选判据 */
    const all = mod.filterHelp(mod.HELP_GROUPS, '')
    check(all.hits === all.total && all.groups.length === mod.HELP_GROUPS.length && all.total > 0, `空关键词返回全量（命中 ${all.hits} / 总 ${all.total}，分组 ${all.groups.length} 个）`)
    const gate = mod.filterHelp(mod.HELP_GROUPS, 'gate')
    check(gate.hits > 0 && gate.groups.every((m) => m.items.length > 0), '搜「gate」有命中，且返回的每个分组都非空（零命中分组不占版面）')
    const gateWhen = mod.filterHelp(mod.HELP_GROUPS, 'gate when')
    /** 标题/说明本身含这两个词的分组是「整组放行」，不参与逐条交集判据 */
    const perItem = gateWhen.groups.filter((m) => {
      const head = `${m.group.title}${m.group.note ?? ''}`.toLowerCase()
      return !(head.includes('gate') && head.includes('when'))
    })
    check(perItem.length > 0 && perItem.every((m) => m.items.every((it) => dictItemText(it).includes('gate') && dictItemText(it).includes('when'))), `多关键词要求同一条目全部命中（交集而非并集；整组放行的标题命中组除外；逐条核验组 ${perItem.length} 个）`)
    check(gateWhen.hits <= gate.hits, '加一个词只会收窄结果，不会变多')
    check(mod.filterHelp(mod.HELP_GROUPS, 'GATE').hits === gate.hits, '关键词大小写不敏感（搜 GATE 与 gate 结果一致）')
    const byTitle = mod.filterHelp(mod.HELP_GROUPS, '动作字典')
    const actionMatch = byTitle.groups.find((m) => m.group.title.startsWith('动作字典'))
    check(!!actionMatch && !!actionGroup && actionMatch.items.length === actionGroup.items.length, '关键词只命中分组标题时整组放行（搜「动作字典」看到全表，而不是只剩一个标题）')
    if (actionGroup) {
      const only = mod.filterHelp(mod.HELP_GROUPS, '', actionGroup.title)
      check(only.groups.length === 1 && only.groups[0]?.group.title === actionGroup.title && only.hits === actionGroup.items.length, '按分组收窄只返回该组全部条目（分组筹码的判据）')
      check(only.total === all.total, '收窄分组不动字典总条数（「共 N 条」的分母稳定）')
      const stray = mod.filterHelp(mod.HELP_GROUPS, 'action', actionGroup.title).groups.filter((m) => m.group.title !== actionGroup.title)
      check(stray.length === 0, '分组收窄与关键词叠加时不会漏进别的分组')
    }
    const none = mod.filterHelp(mod.HELP_GROUPS, '一定不在这个字典里的串')
    check(none.hits === 0 && none.groups.length === 0 && none.total === all.total, '零命中返回空列表、总条数不变（弹层据此显示空态）')

    /* 命中高亮切片 */
    const sample = '人工审阅闸门 gate'
    const slices = mod.splitHighlight(sample, 'gate')
    check(slices.map((s) => s.text).join('') === sample, '高亮切片拼回原文一字不差（只标色，不吞字符）')
    check(slices.filter((s) => s.hit).length === 1 && slices.some((s) => s.hit && s.text === 'gate'), '命中段单独成块')
    check(mod.splitHighlight('Gate gate', 'gate').filter((s) => s.hit).length === 2, '同一个词出现两次全部高亮')
    check(
      mod.splitHighlight('Gate', 'gate').some((s) => s.hit && s.text === 'Gate'),
      '匹配忽略大小写但高亮段保留原文写法（不把用户看到的字段名改成小写）',
    )
    check(mod.splitHighlight('abc', 'zz').every((s) => !s.hit) && mod.splitHighlight('abc', 'zz').length === 1, '未命中返回整段、不分块')
    check(mod.splitHighlight('abc', '').length === 1 && mod.splitHighlight('abc', '   ')[0]?.text === 'abc', '空白或纯空格关键词不产生高亮')
  }
}
