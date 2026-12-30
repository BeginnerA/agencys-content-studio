/**
 * 前端纯逻辑回归探针（node:vm + 假 DOM，零新增依赖）
 *
 * 要拦的改坏：显隐与仲裁类决策函数被改坏后，当前没有任何自动化会判红。五族具体病灶：
 * - 覆盖层 Escape 只应由最顶层消费（层级仲裁退化成「谁都在顶」或「永远看栈底」时，
 *   一次按键会把两层一起关掉，或者一层都关不掉）；
 * - 快捷键匹配被放宽（忽略 shift、忽略输入法组合态）会让中文选词的回车误触发全局动作；
 * - 画布视口的坐标换算（滚轮锚点用元素局部坐标、fit 居中、稳定回写基线）错一个坐标空间，
 *   缩放就会「漂移」，而这类数值错误在页面上只表现为手感不对，人工回归难以稳定复现；
 * - 模板速查字典是给使用者看的唯一字段真源：服务端加了动作或输入类型而字典没跟上，
 *   页面照旧渲染、没有任何报错，只有使用者按字典写完模板后被加载器一句「未注册」挡回来。
 *   字典自身的分组标题重复、条目缺正文、筛选判据被改宽或改窄，也都是「看不见的坏」。
 * - 运行返修入口（单步重跑 / 级联返修 / 任务重试）：判据一旦拿「有无创作会话」这类代理猜链型，
 *   在跑的正常运行会被整体误关写入口，而已退场链的入口反而漏关——点下去只剩服务端一句拒绝。
 *
 * 手法：apps/web/src/lib 下的模块经 node:vm 加载，而不是宿主直接 import，理由三条：
 * 1) apps/server 的编译基线没有 DOM 类型库，服务端也不该为测试在前端之外引入 vue 运行时依赖；
 * 2) 被测模块带模块级可变单例（Escape 层栈、快捷键表），每次 vm 执行都是一份全新的模块状态，
 *    断言之间天然隔离，不存在「上一节把栈用脏」；
 * 3) 依赖面靠 stubs 显式登记：未声明的 import 直接抛错，隐藏依赖会在前置节暴露而不是静默生效。
 * TypeScript 编译器与 vue 运行时都从 apps/web 已装好的 node_modules 取，本探针不新增任何依赖。
 *
 * 未纳入的模块与原因：canvas-history.ts（撤销/重做栈）判红要先有跨多次异步提交的时间基准夹具；
 * composables 目录的显隐决策与 ./api 网络取数耦合，要先造取数层假件才有断言面——返修入口那批判据
 * 已抽成 lib 下的纯函数进断言面，取数部分仍留在 composable。
 * 两者的共同点是桩化成本高于本探针能拦的改坏，需要时另立带夹具的探针，不算这里的漏项。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import vm from 'node:vm'
import { REPO_ROOT, isolatedEnv, makeChecker, quotedSource, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'
import { makeDictSection } from './web-dict-audit'
import { makeVisibleSection } from './web-visible-audit'
import { makeSampleSection } from './web-sample-audit'
import { makeMemorySection } from './web-memory-audit'
import { makeAgentLoopSection } from './web-agent-loop-audit'
import { makeRunParamsSection, type RunParamsServerDeps } from './web-run-params-audit'
import { makeEmotionSection } from './web-emotion-audit'
import { makeRepairSection } from './web-repair-gates-audit'
import { makeBrandInheritSection } from './web-brand-inherit-audit'
import { makeConfirmSection } from './web-confirm-audit'
import { makeTimelineSection } from './web-timeline-audit'

const { cleanup: envCleanup } = isolatedEnv('weblogic')

type AnyRecord = Record<string, unknown>

/* ------------------------------------------------------------------ */
/* node:vm 加载器                                                       */
/* ------------------------------------------------------------------ */

const webRequire = createRequire(join(REPO_ROOT, 'apps/web/package.json'))
const tsLib = webRequire('typescript') as {
  ModuleKind: { CommonJS: number }
  ScriptTarget: { ES2022: number }
  version: string
  transpileModule: (src: string, opts: unknown) => { outputText: string }
}
const vueLib = webRequire('vue') as AnyRecord

interface LoadOptions {
  /** 模块说明符 → 桩实现；未登记的说明符一律抛错，用来暴露隐藏依赖 */
  stubs?: Record<string, unknown>
  /** 注入被加载模块所在 realm 的全局对象（假 window、假 ResizeObserver） */
  globals?: Record<string, unknown>
}

/** 加载 apps/web/src 下的一个模块，返回它的导出与该 realm 可见的全局袋（用于断言副作用落在假对象上） */
function loadWebModule<T>(relPath: string, opts: LoadOptions = {}): T {
  const filename = join(REPO_ROOT, 'apps/web/src', relPath)
  const source = readFileSync(filename, 'utf8')
  const emitted = tsLib.transpileModule(source, {
    compilerOptions: {
      module: tsLib.ModuleKind.CommonJS,
      target: tsLib.ScriptTarget.ES2022,
    },
    fileName: filename,
  }).outputText
  const moduleObj = { exports: {} as AnyRecord }
  const context: AnyRecord = {
    module: moduleObj,
    exports: moduleObj.exports,
    console,
    require: (id: string): unknown => {
      const stub = opts.stubs?.[id]
      if (stub !== undefined) return stub
      throw new Error(`探针未桩化依赖 ${id}（来自 ${relPath}）`)
    },
    ...opts.globals,
  }
  vm.runInContext(emitted, vm.createContext(context), { filename })
  return moduleObj.exports as T
}

/** 装载 lib/format.ts 时注入真 template-dict 模块：全探针 format.ts 消费点 3 处（format/agent-loop/confirm）；apps/web/src/lib 导入 ./template-dict 的只有 format.ts 1 处 */
function loadWebModuleWithTemplateDict<T>(relPath: string, opts: LoadOptions = {}): T {
  if (relPath !== 'lib/format.ts') return loadWebModule<T>(relPath, opts)
  const templateDict = loadWebModule<Record<string, unknown>>('lib/template-dict.ts')
  return loadWebModule<T>(relPath, { ...opts, stubs: { './template-dict': templateDict, ...(opts.stubs ?? {}) } })
}

/** 只取代码视图（注释已原位抹空）里的静态依赖说明符，注释里举例写的 import 不算依赖 */
function staticImportSpecifiers(relPath: string): string[] {
  const src = readFileSync(join(REPO_ROOT, 'apps/web/src', relPath), 'utf8')
  const code = lexSource(src).code
  const found = new Set<string>()
  const patterns = [new RegExp(String.raw`(?:^|\n)\s*import\b[^\n]*?\bfrom\s*${quotedSource()}`, 'g'), new RegExp(String.raw`(?:^|\n)\s*import\s*${quotedSource()}`, 'g'), new RegExp(String.raw`\brequire\(\s*${quotedSource()}\s*\)`, 'g')]
  for (const re of patterns) {
    for (const m of code.matchAll(re)) {
      const spec = m[1]
      if (spec) found.add(spec)
    }
  }
  return [...found].sort()
}

/* ------------------------------------------------------------------ */
/* 假 DOM / 假事件                                                     */
/* ------------------------------------------------------------------ */

interface SynthKey {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  isComposing: boolean
  keyCode: number
  prevented: number
  preventDefault(): void
}

function synthKey(key: string, over: Partial<SynthKey> = {}): SynthKey {
  const base: SynthKey = {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 0,
    prevented: 0,
    preventDefault(): void {
      this.prevented += 1
    },
  }
  return Object.assign(base, over)
}

interface SynthWheel {
  deltaY: number
  clientX: number
  clientY: number
  prevented: number
  preventDefault(): void
}

function synthWheel(deltaY: number, clientX: number, clientY: number): SynthWheel {
  return {
    deltaY,
    clientX,
    clientY,
    prevented: 0,
    preventDefault(): void {
      this.prevented += 1
    },
  }
}

/** 记录监听器并允许手动派发按键的假 window（快捷键模块只用到这两个方法） */
function makeEventWindow(): {
  globals: Record<string, unknown>
  bound: Array<{ type: string; fn: (e: AnyRecord) => void }>
  dispatch: (e: AnyRecord) => void
} {
  const bound: Array<{ type: string; fn: (e: AnyRecord) => void }> = []
  const win = {
    addEventListener: (type: string, fn: (e: AnyRecord) => void): void => {
      bound.push({ type, fn })
    },
    removeEventListener: (type: string, fn: (e: AnyRecord) => void): void => {
      const i = bound.findIndex((l) => l.type === type && l.fn === fn)
      if (i >= 0) bound.splice(i, 1)
    },
  }
  return {
    globals: { window: win },
    bound,
    dispatch: (e) => {
      for (const l of [...bound]) if (l.type === 'keydown') l.fn(e)
    },
  }
}

interface FakeTimer {
  id: number
  ms: number
  fn: () => void
}

/** 定时器不进真时钟：记录待触发回调，由断言自己决定何时到期（防抖节要求确定性） */
function makeTimedWindow(): {
  globals: Record<string, unknown>
  pending: FakeTimer[]
  clearedIds: number[]
  firePending: () => void
} {
  const pending: FakeTimer[] = []
  const clearedIds: number[] = []
  let seq = 0
  const win = {
    setTimeout: (fn: () => void, ms: number): number => {
      seq += 1
      pending.push({ id: seq, ms, fn })
      return seq
    },
    clearTimeout: (id: number): void => {
      clearedIds.push(id)
      const i = pending.findIndex((t) => t.id === id)
      if (i >= 0) pending.splice(i, 1)
    },
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  }
  return {
    globals: { window: win },
    pending,
    clearedIds,
    firePending: () => {
      for (const t of pending.splice(0, pending.length)) t.fn()
    },
  }
}

/** 最小假元素：只提供被测模块真正读的三个成员（尺寸 + 位置） */
function fakeElement(w = 800, h = 600, left = 100, top = 50): AnyRecord {
  return {
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ left, top, width: w, height: h }),
  }
}

interface RoInstance {
  observeCount: number
  disconnectCount: number
  fire: () => void
}

/** ResizeObserver 桩：构造函数返回记账对象，实例清单供断言数 observe/disconnect 次数 */
function makeResizeObserver(): { ctor: unknown; instances: RoInstance[] } {
  const instances: RoInstance[] = []
  const ctor = function (cb: () => void): AnyRecord {
    const rec: RoInstance = {
      observeCount: 0,
      disconnectCount: 0,
      fire: () => cb(),
    }
    instances.push(rec)
    return {
      observe: () => {
        rec.observeCount += 1
      },
      disconnect: () => {
        rec.disconnectCount += 1
      },
    }
  }
  return { ctor, instances }
}

/** vue 桩：响应式原语用真实现（视口的显隐/防抖语义就靠它），生命周期只收集不外跑 */
function makeVueStub(sink: { unmountHooks: Array<() => void> }): Record<string, unknown> {
  return {
    ref: vueLib.ref,
    watch: vueLib.watch,
    onBeforeUnmount: (fn: () => void): void => {
      sink.unmountHooks.push(fn)
    },
  }
}

/** 等一次宿主微任务批次，让 vue 调度器把 pre 刷完 */
const settleFlush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const near = (a: number, b: number, eps = 1e-9): boolean => Number.isFinite(a) && Math.abs(a - b) <= eps

/* ------------------------------------------------------------------ */
/* 被测模块的导出契约（只声明本探针用到的成员）                          */
/* ------------------------------------------------------------------ */

interface EscLayerApi {
  hold(): void
  release(): void
  isTop(): boolean
}
interface EscModule {
  registerEscLayer(): EscLayerApi
}

type Combo = {
  key: string
  ctrlOrMeta?: boolean
  shift?: boolean
  alt?: boolean
}
interface HotkeysModule {
  initHotkeys(): void
  bindHotkey(combo: Combo, handler: (e: SynthKey) => void): () => void
  setHotkeysEnabled(on: boolean): void
}

interface LabelsModule {
  checkerLabel(checker: string): string
  dimensionLabel(dimension: string): string
  severityLabel(severity: string): string
  evidenceSummary(evidence: unknown): string
}

interface ViewportState {
  x: number
  y: number
  zoom: number
}
interface ViewportApi {
  viewportEl: { value: unknown }
  pan: { value: { x: number; y: number } }
  zoom: { value: number }
  viewW: { value: number }
  viewH: { value: number }
  setViewport(v: ViewportState): void
  currentViewport(): ViewportState
  beginPan(ev: { clientX: number; clientY: number }): void
  movePan(ev: { clientX: number; clientY: number }): boolean
  applyZoom(nz: number, cx: number, cy: number): void
  onWheel(ev: SynthWheel): void
  zoomBy(f: number): void
  fit(bounds: { x: number; y: number; width: number; height: number } | null, pad?: number): void
  screenToWorld(clientX: number, clientY: number): { x: number; y: number }
}
interface ViewportModule {
  useBoardViewport(opts?: unknown): ViewportApi
}

const TARGETS = ['lib/esc-layer.ts', 'lib/hotkeys.ts', 'lib/quality-gate-labels.ts', 'lib/template-dict.ts', 'lib/board-viewport.ts', 'lib/template-visible.ts', 'lib/template-sample.ts', 'lib/memory-context.ts', 'lib/usage-scope.ts', 'lib/run-params-ui.ts', 'lib/emotion-map.ts', 'lib/step-repair-gates.ts'] as const

/* ------------------------------------------------------------------ */
/* 分节实现                                                            */
/* ------------------------------------------------------------------ */

/** 前置：加载手法本身要先自证可信，否则后面的绿是假绿 */
function makeRegistry(check: Checker['check']): () => Promise<void> {
  return async () => {
    check(tsLib.version.length > 0 && typeof vueLib.ref === 'function', `编译器与响应式运行时都能从 apps/web 现有依赖解析（typescript ${tsLib.version}）`)

    const first = loadWebModule<EscModule>('lib/esc-layer.ts')
    const second = loadWebModule<EscModule>('lib/esc-layer.ts')
    const layerInFirst = first.registerEscLayer()
    layerInFirst.hold()
    const layerInSecond = second.registerEscLayer()
    layerInSecond.hold()
    check(layerInFirst.isTop() && layerInSecond.isTop(), '同一模块两次加载得到互相独立的模块级栈（前节用脏不会渗到后节）')

    const allowed = new Set(['vue'])
    const offenders = TARGETS.filter((rel) => staticImportSpecifiers(rel).some((spec) => !allowed.has(spec)))
    check(offenders.length === 0, `${TARGETS.length} 个被测模块的静态依赖面只含 vue 或为空（越界面：${offenders.length ? offenders.join('、') : '无'}）`)
  }
}

/** Escape 层栈：显隐只能有一种契约——栈顶唯一，且注册不等于入栈 */
function makeEscLayerSection(check: Checker['check']): () => Promise<void> {
  return async () => {
    const mod = loadWebModule<EscModule>('lib/esc-layer.ts')
    const a = mod.registerEscLayer()
    const b = mod.registerEscLayer()
    a.hold()
    check(a.isTop() === true, '单层入栈后该层位于栈顶')
    b.hold()
    check(b.isTop() === true && a.isTop() === false, '两层叠开时只有最后入栈者在栈顶（先开的那层必须让位）')
    b.release()
    check(a.isTop() === true && b.isTop() === false, '顶层释放后下一层自动接手，不是「谁最后释放谁算顶」')

    const c = mod.registerEscLayer()
    a.hold()
    b.hold()
    c.hold()
    b.release()
    check(c.isTop() === true && a.isTop() === false, '抽掉中间层不影响栈顶判定（按令牌定位出栈）')
    c.release()
    check(a.isTop() === true, '栈顶出栈后回到仅剩的底层')

    const d = mod.registerEscLayer()
    check(d.isTop() === false && a.isTop() === true, '注册不等于入栈：未 hold 的层永不抢占栈顶')

    a.release()
    a.release()
    check(a.isTop() === false && d.isTop() === false, '空栈时任何层都不自认为顶（重复释放幂等，栈不会残留假顶）')

    // 三个真实消费点（Modal / CommandPalette / 资产预览器）的共同写法：命中 Escape 且自己在栈顶才消费
    const layers = [mod.registerEscLayer(), mod.registerEscLayer(), mod.registerEscLayer()]
    for (const l of layers) l.hold()
    const consumed: number[] = []
    layers.forEach((l, i) => {
      if (l.isTop()) consumed.push(i)
    })
    check(consumed.length === 1 && consumed[0] === layers.length - 1, '三层叠开时一次 Escape 恰好被一层消费，且是最上面那层')
  }
}

/** 快捷键表：修饰键精确匹配、输入法让路、全局闸与解绑 */
function makeHotkeysSection(check: Checker['check']): () => Promise<void> {
  return async () => {
    const sink = makeEventWindow()
    const mod = loadWebModule<HotkeysModule>('lib/hotkeys.ts', {
      globals: sink.globals,
    })
    mod.initHotkeys()
    mod.initHotkeys()
    check(sink.bound.length === 1, '重复安装只挂一个文档级按键监听（幂等防重）')

    let paletteHits = 0
    const unbindPalette = mod.bindHotkey({ key: 'k', ctrlOrMeta: true }, () => {
      paletteHits += 1
    })
    const fire = (over: Partial<SynthKey> = {}): SynthKey => {
      const e = synthKey('k', over)
      sink.dispatch(e as unknown as AnyRecord)
      return e
    }

    const hit = fire({ ctrlKey: true })
    check(paletteHits === 1 && hit.prevented === 1, '组合键命中时执行处理器并拦截默认行为（按键名大小写不敏感）')
    const metaHit = fire({ metaKey: true })
    check(paletteHits === 2 && metaHit.prevented === 1, 'Ctrl 与 Cmd 任一都算命中（跨平台修饰键）')

    fire()
    fire({ ctrlKey: true, shiftKey: true })
    fire({ ctrlKey: true, altKey: true })
    check(paletteHits === 2, '少修饰键或多 shift / alt 一律不命中（修饰键是精确匹配，不静默放宽）')

    fire({ ctrlKey: true, isComposing: true })
    fire({ ctrlKey: true, keyCode: 229 })
    check(paletteHits === 2, '输入法组合期间的按键不劫发快捷键（选词回车不触发全局动作）')

    mod.setHotkeysEnabled(false)
    const muted = fire({ ctrlKey: true })
    check(paletteHits === 2 && muted.prevented === 0, '全局禁用期间既不执行处理器也不拦截默认行为')
    mod.setHotkeysEnabled(true)
    fire({ ctrlKey: true })
    check(paletteHits === 3, '恢复启用后同一绑定立即可用（开关是可逆的，不是一次性）')

    let secondHits = 0
    const unbindSecond = mod.bindHotkey({ key: 'k', ctrlOrMeta: true }, () => {
      secondHits += 1
    })
    fire({ ctrlKey: true })
    check(paletteHits === 4 && secondHits === 0, '同一组合键只由先注册的绑定消费（首个命中即短路，不会一个键两个动作）')

    unbindPalette()
    fire({ ctrlKey: true })
    check(paletteHits === 4 && secondHits === 1, '解绑后原绑定不再消费，同键的后备绑定接手（解绑只摘自己那一枚）')

    let upperHits = 0
    mod.bindHotkey({ key: 'S', ctrlOrMeta: true }, () => {
      upperHits += 1
    })
    fire({ key: 's', ctrlKey: true })
    const upperPressed = synthKey('S', { ctrlKey: true })
    sink.dispatch(upperPressed as unknown as AnyRecord)
    check(upperHits === 0, '登记侧必须用小写组合键：大写 key 永不命中（按键名比较前只归一化事件侧）')
    unbindSecond()
  }
}

/** 质量门禁展示词表：未知代码回落中文兜底，非法证据降级成空摘要 */
function makeLabelsSection(check: Checker['check']): () => Promise<void> {
  return async () => {
    const mod = loadWebModule<LabelsModule>('lib/quality-gate-labels.ts')
    check(mod.severityLabel('blocking') === '阻断' && mod.severityLabel('warning') === '警告' && mod.severityLabel('info') === '提示', '三个已知严重级别都有中文档名')
    check(mod.severityLabel('Blocking') === '未知级别' && mod.severityLabel('') === '未知级别' && mod.severityLabel('fatal') === '未知级别', '大小写变体与未登记级别落到兜底文案（词表不做大小写归一化，服务端必须给机读小写值）')
    check(mod.checkerLabel('qc.audio_peak') === '音频峰值' && mod.checkerLabel('content.completeness') === '内容完整性' && mod.checkerLabel('qc.not_shipped') === '其他检查项', '检查项代码按词表翻译，未登记代码回落到中文兜底而不是露出英文键')
    check(mod.dimensionLabel('delivery') === '交付质量' && mod.dimensionLabel('mystery') === '其他维度', '维度代码同样有兜底档')

    check(mod.evidenceSummary(null) === '' && mod.evidenceSummary(undefined) === '' && mod.evidenceSummary('passed') === '' && mod.evidenceSummary(7) === '' && mod.evidenceSummary(true) === '', '证据缺位或给了原始值时摘要为空串（面板据此不渲染摘要行）')
    check(mod.evidenceSummary([{ key: 'qc.verdict' }]) === '' && mod.evidenceSummary({}) === '', '数组与空对象证据不摊平，摘要为空')

    check(mod.evidenceSummary({ key: 'qc.audio_peak' }) === '检查项：音频峰值', 'key 字段的值走检查项词表，而不是把机读代码原样摊在面板上')
    check(mod.evidenceSummary({ status: 'passed' }) === '状态：通过' && mod.evidenceSummary({ status: 'not_applicable' }) === '状态：不适用', '枚举值按词表翻译')
    check(mod.evidenceSummary({ mysteryKey: 'v' }) === '其他信息：v', '未知键名回落兜底、未知值原样保留（排障要看得到原文）')

    const four = mod.evidenceSummary({ a: '1', b: '2', c: '3', d: '4' })
    check(four === '其他信息：1；其他信息：2；其他信息：3', '摘要最多取前三项、以全角分号连接，未知键名统一回落兜底（面板一行放不下长证据）')

    check(
      mod.evidenceSummary({
        ok: true,
        bad: false,
        none: null,
        list: [1, 2, 3],
        nested: { x: 1 },
      }) === '其他信息：是；其他信息：否；其他信息：无',
      '布尔显示为是/否、空值显示为无，且第三项之后不再展开',
    )
    const longText = 'x'.repeat(41)
    const edgeText = 'y'.repeat(40)
    check(mod.evidenceSummary({ note: longText }) === `说明：${'x'.repeat(40)}...` && mod.evidenceSummary({ note: edgeText }) === `说明：${edgeText}`, '长文本截到 40 字符并补省略号、恰好 40 字符不动（边界不重复截）；已登记的证据键显示中文档名')
  }
}

/** 画布视口：坐标空间、钳制、fit 居中、稳定回写防抖、尺寸跟踪与卸载清理 */
function makeViewportSection(check: Checker['check']): () => Promise<void> {
  return async () => {
    /* 几何与尺寸跟踪用不带 onSettled 的实例：定时器面单独一节验，避免两条关注点互相污染读数 */
    const sink = { unmountHooks: [] as Array<() => void> }
    const geoWindow = makeTimedWindow()
    const mod = loadWebModule<ViewportModule>('lib/board-viewport.ts', {
      stubs: { vue: makeVueStub(sink) },
      globals: { ...geoWindow.globals },
    })
    const api = mod.useBoardViewport({})

    check(api.pan.value.x === 40 && api.pan.value.y === 40 && api.zoom.value === 1, '没有持久化视口时用默认起点（40,40 / 缩放 1）')

    const high = mod.useBoardViewport({ initial: { x: 10, y: 20, zoom: 99 } })
    const low = mod.useBoardViewport({ initial: { x: 0, y: 0, zoom: 0.01 } })
    check(high.zoom.value === 2.5 && low.zoom.value === 0.2, '持久化值越界时夹进缩放区间两端（脏数据不会把画布放到看不见）')

    api.viewportEl.value = fakeElement()
    await settleFlush()
    check(api.viewW.value === 800 && api.viewH.value === 600, '环境没有 ResizeObserver 实现时退化为挂载时的尺寸快照，不报错也不留空值')

    // 假元素左上角在 client(100,50)，光标 client(300,250) → 局部 (200,200) → 世界 (160,160)
    const worldBefore = api.screenToWorld(300, 250)
    api.applyZoom(2, 200, 200)
    const worldAfter = api.screenToWorld(300, 250)
    check(near(worldBefore.x, 160) && near(worldBefore.y, 160) && near(worldAfter.x, 160) && near(worldAfter.y, 160), '缩放前后光标指着的还是同一块内容（锚点不变式，成立前提是传元素局部坐标而非 client 坐标）')
    check(api.pan.value.x === -120 && api.pan.value.y === -120 && api.zoom.value === 2, '缩放后的平移量与公式逐值相符（锚点式换算而非居中换算）')

    api.applyZoom(99, 200, 200)
    const topped = { ...api.pan.value }
    api.applyZoom(99, 200, 200)
    check(api.zoom.value === 2.5 && topped.x === api.pan.value.x && topped.y === api.pan.value.y, '已在缩放上限时同向再滚不产生位移（触底早退，否则空滚也会拖动画布）')

    const wheel = mod.useBoardViewport({})
    wheel.viewportEl.value = fakeElement()
    await settleFlush()
    const wheelEvent = synthWheel(-100, 300, 250)
    wheel.onWheel(wheelEvent)
    const wheelWorld = wheel.screenToWorld(300, 250)
    check(wheelEvent.prevented === 1 && near(wheel.zoom.value, Math.exp(0.12), 1e-12) && near(wheel.pan.value.x, 19.600503747299882, 1e-9) && near(wheel.pan.value.y, 19.600503747299882, 1e-9), '滚轮按 exp(-deltaY×0.0012) 定倍率，并按光标处的局部坐标重算平移')
    check(near(wheelWorld.x, 160, 1e-9) && near(wheelWorld.y, 160, 1e-9), '滚轮缩放同样保持光标锚点不漂移（把 client 坐标当局部坐标传进去即在此判红）')

    const zoomByApi = mod.useBoardViewport({})
    zoomByApi.viewportEl.value = fakeElement()
    await settleFlush()
    zoomByApi.zoomBy(1.25)
    check(near(zoomByApi.zoom.value, 1.25, 1e-12) && near(zoomByApi.pan.value.x, -50, 1e-9) && near(zoomByApi.pan.value.y, -25, 1e-9), '按钮缩放锚在视口中心（800×600 元素 → 局部 (400,300)），与滚轮锚光标是两套锚点')

    const bare = mod.useBoardViewport({})
    const bareWorld = bare.screenToWorld(300, 250)
    const bareWheel = synthWheel(-120, 300, 250)
    bare.onWheel(bareWheel)
    const noSize = mod.useBoardViewport({})
    noSize.viewportEl.value = fakeElement(0, 0)
    await settleFlush()
    const noSizeBefore = noSize.currentViewport()
    noSize.fit({ x: 0, y: 0, width: 500, height: 500 })
    check(bareWorld.x === 0 && bareWorld.y === 0 && bareWheel.prevented === 1 && bare.zoom.value === 1 && noSize.viewW.value === 0 && noSizeBefore.zoom === noSize.zoom.value && noSizeBefore.x === noSize.pan.value.x, '元素缺位与尺寸未实测时只吃掉默认行为、不动视口（指针事件早于挂载不报错，空视口也不会被甩到原点）')

    const fit = mod.useBoardViewport({})
    fit.viewportEl.value = fakeElement()
    await settleFlush()
    fit.fit({ x: -200, y: -150, width: 1200, height: 900 })
    check(near(fit.zoom.value, 15 / 26, 1e-12) && near(fit.pan.value.x, 169.23076923076922, 1e-9) && near(fit.pan.value.y, 126.92307692307692, 1e-9), '内容适应按「包围盒 + 两侧留白」取更小边定倍率，且缩放收敛上限为 1（小内容不放大糊图）')
    const fitCenter = fit.screenToWorld(500, 350)
    check(near(fitCenter.x, 400, 1e-6) && near(fitCenter.y, 300, 1e-6), '适应后内容中心落在视口中心（可视区居中，留白对称）')
    const fitBefore = fit.currentViewport()
    fit.fit(null)
    check(fitBefore.zoom === fit.zoom.value && fitBefore.x === fit.pan.value.x && fitBefore.y === fit.pan.value.y, '包围盒缺位时适应不动作（空画布保持当前视口）')

    const drag = mod.useBoardViewport({})
    drag.viewportEl.value = fakeElement()
    await settleFlush()
    const dragStart = { ...drag.pan.value }
    drag.beginPan({ clientX: 500, clientY: 400 })
    const moved = drag.movePan({ clientX: 530, clientY: 400 })
    const stayed = drag.movePan({ clientX: 530, clientY: 400 })
    check(moved === true && drag.pan.value.x === dragStart.x + 30 && drag.pan.value.y === dragStart.y && stayed === false && drag.pan.value.x === dragStart.x + 30, '单轴位移照样生效、零位移返回否（组件据此区分「拖拽」与「点空白取消选中」）')

    /* ---- 稳定回写：防抖窗口、只发尾次、基线相同不发 ---- */
    const settleSink = { unmountHooks: [] as Array<() => void> }
    const settleWindow = makeTimedWindow()
    const settleMod = loadWebModule<ViewportModule>('lib/board-viewport.ts', {
      stubs: { vue: makeVueStub(settleSink) },
      globals: { ...settleWindow.globals },
    })
    const settled: ViewportState[] = []
    const persisted = settleMod.useBoardViewport({
      onSettled: (v: ViewportState) => settled.push(v),
    })
    persisted.viewportEl.value = fakeElement()
    await settleFlush()
    persisted.applyZoom(2, 200, 200)
    await settleFlush()
    check(settleWindow.pending.length === 1 && settleWindow.pending[0]?.ms === 500 && settled.length === 0, '视口变更后登记的是 500ms 防抖定时器，不是立即回写')

    const firstTimerId = settleWindow.pending[0]?.id
    persisted.beginPan({ clientX: 10, clientY: 10 })
    persisted.movePan({ clientX: 25, clientY: 10 })
    await settleFlush()
    check(settleWindow.clearedIds.length === 1 && settleWindow.clearedIds[0] === firstTimerId && settleWindow.pending.length === 1 && settled.length === 0, '连改两次只保留最后一个定时器，前一次到期被取消（一次拖拽只写一行库）')

    settleWindow.firePending()
    check(settled.length === 1 && settled[0]?.x === -105 && settled[0]?.y === -120 && settled[0].zoom === 2, '到期回调收到的是拖完之后的最终视口，而不是中途值')

    persisted.pan.value = { x: -105, y: -120 }
    await settleFlush()
    check(settleWindow.pending.length === 0 && settled.length === 1, '改回与基线相同的视口不排新定时器（相等即跳过，避免空转回写）')

    const applied: ViewportState[] = []
    const programmatic = settleMod.useBoardViewport({
      onSettled: (v: ViewportState) => applied.push(v),
    })
    programmatic.viewportEl.value = fakeElement()
    await settleFlush()
    programmatic.setViewport({ x: 300, y: 300, zoom: 1.5 })
    await settleFlush()
    check(settleWindow.pending.length === 0 && applied.length === 0, '程序化应用视口不排回写（挂载与服务端回填不该写库）')

    programmatic.beginPan({ clientX: 0, clientY: 0 })
    programmatic.movePan({ clientX: 12, clientY: 0 })
    await settleFlush()
    const pendingAfterDrag = settleWindow.pending.length
    settleWindow.firePending()
    check(pendingAfterDrag === 1 && applied.length === 1 && applied[0]?.x === 312 && applied[0].y === 300 && near(applied[0].zoom, 1.5, 1e-12), '同一实例上的用户拖拽照样排定时器并在到期回写（上一条的空结果不是定时器没装起来）')

    const silent = settleMod.useBoardViewport({})
    silent.viewportEl.value = fakeElement()
    await settleFlush()
    silent.applyZoom(2, 200, 200)
    await settleFlush()
    check(settleWindow.pending.length === 0, '不传稳定回调的调用方不起定时器（持久化是可选能力，缺位时零副作用）')

    /* ---- 尺寸跟踪：有 ResizeObserver 实现时的观察、同步与清理 ---- */
    const roSink = { unmountHooks: [] as Array<() => void> }
    const roWindow = makeTimedWindow()
    const roStub = makeResizeObserver()
    const roMod = loadWebModule<ViewportModule>('lib/board-viewport.ts', {
      stubs: { vue: makeVueStub(roSink) },
      globals: { ...roWindow.globals, ResizeObserver: roStub.ctor },
    })
    const ro = roMod.useBoardViewport({})
    check(roStub.instances.length === 0 && ro.viewW.value === 0 && roSink.unmountHooks.length === 1, '实例创建即登记卸载清理，但元素未挂载时不建观察器')
    const firstEl = fakeElement(640, 480)
    ro.viewportEl.value = firstEl
    await settleFlush()
    const firstObserver = roStub.instances[0]
    check(roStub.instances.length === 1 && firstObserver?.observeCount === 1 && firstObserver.disconnectCount === 0, '挂载后为该元素建观察器并开始观察')
    firstEl.clientWidth = 1024
    firstEl.clientHeight = 768
    firstObserver?.fire()
    check(ro.viewW.value === 1024 && ro.viewH.value === 768, '元素尺寸变化经观察器同步到实测值（渲染虚拟化的可见区依赖它）')
    ro.viewportEl.value = fakeElement(320, 240)
    await settleFlush()
    check(roStub.instances.length === 2 && (roStub.instances[0]?.disconnectCount ?? 0) === 1 && ro.viewW.value === 320 && ro.viewH.value === 240, '换元素时断掉旧观察器并按新元素重测，不留双份观察')
    roSink.unmountHooks[0]?.()
    check((roStub.instances[1]?.disconnectCount ?? 0) === 1, '卸载时断开当前观察器（离开画布页后不再持有元素引用）')
  }
}

/** run 输入摘要与项目危险弹窗两条界面契约：`_` 前缀内部键不上屏；purge 取消路径按已归档口径关窗刷新 */
function makeFormatSection(check: Checker['check']): () => Promise<void> {
  return async () => {
    const fmt = loadWebModuleWithTemplateDict<{
      inputSummary: (i: Record<string, unknown> | null | undefined) => string
      tagText: (v: string | undefined) => string
    }>('lib/format.ts')
    const uiRun = fmt.inputSummary({
      idea: '赛事口播第 3 期',
      _params: { audio: { voice: 'x' } },
      _caller: 'qoder-web-ui',
    })
    check(!uiRun.includes('_caller') && !uiRun.includes('_params') && uiRun.includes('idea='), `UI 建 run 的三键形态：内部下划线键不进摘要（实得「${uiRun}」）`)
    check(fmt.inputSummary({ _params: { a: 1 }, _caller: 'x' }) === '—', '全是内部键 →「—」（不再上屏调用方戳）')
    check(fmt.inputSummary(null) === '—', '空输入 →「—」')
    const three = fmt.inputSummary({ a: '1', b: '2', c: '3', d: '4' })
    check(three === 'a=1 · b=2 · c=3', `前 3 键截断不变（实得「${three}」）`)
    const long = fmt.inputSummary({ t: 'x'.repeat(100) })
    check(long.length === 81 && long.endsWith('…'), '超 80 字截断补省略号不变')
    let actionLabel = '<异常>'
    try {
      actionLabel = fmt.tagText('ai_video')
    } catch {
      actionLabel = '<异常>'
    }
    check(actionLabel === 'AI 生成视频', `format.tagText 经真 template-dict 把动作键转写为中文（实得「${actionLabel}」）`)
    // 探针不执行 Vue 组件，取消接线以源码形态钉住（lexSource 代码视图排除注释误配）：
    // 首删被归属护栏拦下时服务端已归档，二次确认点「取消」若仍只报错不刷新，列表会停在活跃态
    const sfcCode = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/components/project/ProjectDangerModal.vue'), 'utf8')).code
    check(/delete_cancelled'[\s\S]{0,220}?emit\('archived'\)/.test(sfcCode), 'ProjectDangerModal：delete_cancelled 取消路径接 emit archived 关窗刷新（purge 取消后列表不再失真为活跃）')
  }
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */
void (async () => {
  const { createLogger } = await import('../src/logger')
  const { validateTemplateText } = await import('../src/pipeline/loader')
  const log = createLogger('probe-web-logic')
  const checker = makeChecker(log)
  const check = checker.check

  log.info(`前端纯逻辑回归：模块 ${TARGETS.length} 个，全部经 node:vm 加载（假 DOM 与假定时器，不进真时钟）`)

  const sections = ['esc-layer', 'hotkeys', 'labels', 'dict', 'visible', 'sample', 'viewport', 'format', 'memory', 'agent-loop', 'run-params', 'emotion', 'confirm', 'repair', 'brand', 'timeline'] as const
  const rp = await import('../src/services/run-params')
  const vc = await import('../src/adapters/video-capabilities')
  // 服务端一侧只递真出口：白名单、校验闸、像素与档位解析都在 run-params / video-capabilities 里，探针不另抄规则
  const runParamsDeps: RunParamsServerDeps = {
    runParamFields: (g) => rp.runParamFields(g as (typeof rp.PARAM_GROUPS)[number]),
    validateRunParams: (raw) => rp.validateRunParams(raw) as unknown as { params: Record<string, Record<string, unknown>>; errors: string[] },
    parsePixelSize: vc.parsePixelSize,
    parseComposePixelSize: vc.parseComposePixelSize,
    parseTierSpelling: vc.parseTierSpelling,
  }
  await runSections({
    log,
    title: '前端纯逻辑',
    checker,
    sections,
    registry: makeRegistry(check),
    runners: {
      'esc-layer': makeEscLayerSection(check),
      hotkeys: makeHotkeysSection(check),
      labels: makeLabelsSection(check),
      // 字典判据面在 web-dict-audit.ts（本文件逼近单文件行数上限），这里只把 node:vm 装载函数递进去
      dict: makeDictSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      visible: makeVisibleSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      // 示例模板判据面在 web-sample-audit.ts；校验闸与「创建」按钮背后是同一个函数，探针喂真闸不另写宽松版
      sample: makeSampleSection(check, (rel, opts) => loadWebModule(rel, opts ?? {}), validateTemplateText),
      viewport: makeViewportSection(check),
      format: makeFormatSection(check),
      // 记忆注入开关是跨包内部键，判据面在 web-memory-audit.ts（本文件已逼近单文件行数上限）
      memory: makeMemorySection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      // 自主循环前端入口判据在 web-agent-loop-audit.ts（本文件已逼近单文件行数上限）
      'agent-loop': makeAgentLoopSection(check, (rel, opts) => loadWebModuleWithTemplateDict(rel, opts ?? {})),
      // 热调面板的界面措辞与控件选型判据在 web-run-params-audit.ts
      'run-params': makeRunParamsSection(check, (rel, opts) => loadWebModule(rel, opts ?? {}), runParamsDeps),
      // 项目级情绪映射入口判据在 web-emotion-audit.ts
      emotion: makeEmotionSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      confirm: makeConfirmSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      // 返修入口显隐判据在 lib/step-repair-gates.ts（纯函数，零桩化）
      repair: makeRepairSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      // 品牌设置「默认跟随全局」的三层继承判据在 web-brand-inherit-audit.ts
      brand: makeBrandInheritSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
      // 轮次时间线的过程块派生与跨文件块类型对账在 web-timeline-audit.ts
      timeline: makeTimelineSection(check, (rel, opts) => loadWebModule(rel, opts ?? {})),
    },
    cleanup: envCleanup,
  })
})()
