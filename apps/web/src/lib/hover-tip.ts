/**
 * 全站 title 悬浮层：把浏览器原生气泡换成与台面同源的自绘浮层。
 *
 * 原生 title 的绘制面归系统，样式表染不上色，暗面板上就是一块亮斑。title 在本应用里
 * 既承载按钮说明，也承载截断文本的完整内容，逐处换成组件不划算，所以只换渲染通道：
 * 悬停命中时把 title 摘进内存交给本模块绘制，指针离开再挂回去。挂回保住两件事——
 * 无障碍树里的描述语义，以及本模块没覆盖到的场景（首屏脚本就绪前、下拉列表内部）
 * 仍由原生气泡兜底，不至于把说明整个咽掉。
 */

/** 悬停多久显影：比原生气泡快，读截断文本不必等系统计时 */
const SHOW_MS = 220
/** 上次显影后多久内换元素，按连续扫读处理：不再等待，直接换字 */
const CHAIN_MS = 500
const GAP = 6
const GUTTER = 8

/** 摘下来待挂回的原始 title 文本（按元素持有，不污染 data-* 与无障碍树） */
const held = new WeakMap<Element, string>()

let surface: HTMLDivElement | null = null
let anchor: Element | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let watcher: MutationObserver | null = null
let lastPaintAt = 0
let installed = false

function titleOf(el: Element): string {
  return (el.getAttribute('title') ?? held.get(el) ?? '').trim()
}

/**
 * 命中的承载元素。坐标命中优先于事件 target：禁用态表单控件的 hover 事件在浏览器里
 * 未必以它自身为 target，而「为什么不能点」的说明恰好挂在禁用控件自身（实测禁用态由
 * 本通道接管，原生气泡不再出现）。
 */
function anchorAt(ev: MouseEvent): Element | null {
  let node: Element | null =
    document.elementFromPoint(ev.clientX, ev.clientY) ??
    (ev.target instanceof Element ? ev.target : null)
  while (node) {
    if (node.hasAttribute('title') || held.has(node)) {
      // 空 title 是显式静音（浏览器同样不提示），不再往上找
      return titleOf(node) ? node : null
    }
    node = node.parentElement
  }
  return null
}

function box(): HTMLDivElement {
  if (surface) return surface
  const el = document.createElement('div')
  el.className = 'acs-tip'
  // 正文已由挂回的 title 表达给无障碍树，浮层只是它的可视替身，不再重复播报
  el.setAttribute('aria-hidden', 'true')
  document.body.appendChild(el)
  surface = el
  return el
}

function paint(el: Element, text: string): void {
  const tip = box()
  tip.classList.remove('on')
  tip.textContent = text
  tip.style.left = '0px'
  tip.style.top = '0px'
  const a = el.getBoundingClientRect()
  if (a.width === 0 && a.height === 0) return
  const b = tip.getBoundingClientRect()
  const below = a.bottom + GAP
  const top =
    below + b.height > window.innerHeight - GUTTER
      ? a.top - b.height - GAP
      : below
  const w = window.innerWidth
  const h = window.innerHeight
  tip.style.left = `${Math.max(GUTTER, Math.min(a.left, w - b.width - GUTTER))}px`
  tip.style.top = `${Math.max(GUTTER, Math.min(top, h - b.height - GUTTER))}px`
  tip.classList.add('on')
  lastPaintAt = performance.now()
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

function schedule(el: Element): void {
  clearTimer()
  const text = titleOf(el)
  if (!text) return
  if (performance.now() - lastPaintAt < CHAIN_MS) {
    paint(el, text)
    return
  }
  timer = setTimeout(() => {
    timer = null
    if (anchor === el) paint(el, text)
  }, SHOW_MS)
}

/** 收起浮层并把 title 还给元素（元素在此期间被重渲染写过 title 就不必再还） */
function detach(): void {
  clearTimer()
  watcher?.disconnect()
  watcher = null
  if (anchor) {
    const raw = held.get(anchor)
    held.delete(anchor)
    if (
      raw !== undefined &&
      raw.trim() &&
      anchor.getAttribute('title') === null
    ) {
      anchor.setAttribute('title', raw)
    }
    anchor = null
  }
  if (surface) surface.classList.remove('on')
}

/** 跟随承载元素被重渲染改写的 title：取新值继续压住原生气泡，免得同一次停留里两种提示并排 */
function watch(el: Element): void {
  watcher?.disconnect()
  watcher = new MutationObserver(() => {
    if (!anchor) return
    const raw = anchor.getAttribute('title')
    if (raw === null) {
      held.delete(anchor)
      detach()
      return
    }
    held.set(anchor, raw)
    anchor.removeAttribute('title')
    if (!raw.trim()) {
      detach()
      return
    }
    if (surface?.classList.contains('on')) paint(anchor, raw.trim())
    else schedule(anchor)
  })
  watcher.observe(el, { attributes: true, attributeFilter: ['title'] })
}

function reconcile(ev: MouseEvent): void {
  const el = anchorAt(ev)
  if (el === anchor) return
  detach()
  if (!el) return
  anchor = el
  const raw = el.getAttribute('title')
  if (raw === null) return
  held.set(el, raw)
  el.removeAttribute('title')
  watch(el)
  schedule(el)
}

/** 滚动/按键/按下会让锚点失去意义：只收浮层，title 继续压着，指针离开时才还回去 */
function collapse(): void {
  clearTimer()
  if (surface) surface.classList.remove('on')
}

export function installHoverTip(): void {
  if (installed) return
  installed = true
  const opts = { capture: true } as const
  document.addEventListener('mouseover', reconcile, opts)
  document.addEventListener('mouseout', onOut, opts)
  document.addEventListener('mousemove', reconcile, opts)
  document.addEventListener('mouseleave', detach, opts)
  document.addEventListener('pointerdown', onPressDown, opts)
  document.addEventListener('keydown', collapse, opts)
  window.addEventListener('scroll', collapse, opts)
  window.addEventListener('resize', collapse, opts)
  window.addEventListener('blur', detach)
}

function onOut(ev: MouseEvent): void {
  // relatedTarget 不在文档内表示指针离开了窗口，此时坐标还在页内，reconcile 认不出「已离开」
  if (ev.relatedTarget instanceof Node) reconcile(ev)
  else detach()
}

function onPressDown(ev: PointerEvent): void {
  collapse()
  // 触摸没有「移开」这一刻，点完就把 title 还回去，别让它一直哑着
  if (ev.pointerType && ev.pointerType !== 'mouse') detach()
}
