/**
 * 3D 导演台右列「对象 / 属性」的高度配比：拖分隔把手改的是对象面板的 flex-basis 占比，
 * 属性面板靠自身的 flex-grow 吃掉剩下的空间，所以一个数就能同时决定两栏高度。
 * 记两笔：用户要的配比进本地存储，屏上生效的还要按右列实测高度收紧（保住属性面板至少
 * 一档可读），列长回来生效值就跟着恢复——只存生效值会让一次矮窗口永久吃掉用户拖到的位置。
 * 键盘上下键微调、双击或回车回到默认配比。对象面板收起时它的 flex 由面板自己的折叠态接管，
 * 这时拖拽起手先把它展开，免得把手按下去毫无反应。
 */
import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
  type CSSProperties,
  type Ref,
} from 'vue'

const SPLIT_STORAGE_KEY = 'acs.stage3d.objectsSplit'
const SPLIT_DEFAULT_PCT = 42
const SPLIT_MIN_PCT = 12
const SPLIT_MAX_PCT = 88
/**
 * 属性面板至少保住的像素（面板头 + 一组能读到的字段）；对象面板拖到这里为止，
 * 把手自己那 8px 间隙也算在这份留量里，所以剩下的才是属性面板真正拿到的。
 */
const PROPS_KEEP_PX = 156
/**
 * 对象面板至少保住的像素（面板头 + 搜索框）。屏上生效值不得低于它换算出的百分比，
 * 否则 aria 报的比例会比把手真实位置小一截；CSS 侧的 min-height 读同一个数，不各写一份。
 */
const OBJECTS_KEEP_PX = 132
const NUDGE_STEP_PCT = 2
const NUDGE_COARSE_PCT = 10

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

function readStoredPct(): number {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY)
    // 键不存在时 getItem 给 null，而 Number(null) 是 0——不先分开放式，第一次开页
    // 会把「没存过」读成「存了 0%」再夹到下限，出厂配比 42% 永远用不上
    if (raw === null || raw === '') return SPLIT_DEFAULT_PCT
    const value = Number(raw)
    if (Number.isFinite(value))
      return clamp(value, SPLIT_MIN_PCT, SPLIT_MAX_PCT)
  } catch {
    /* 隐私模式或存储不可用时回到默认配比 */
  }
  return SPLIT_DEFAULT_PCT
}

function writeStoredPct(pct: number): void {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(pct)))
  } catch {
    /* 存不下就只影响下次开页的初值 */
  }
}

export interface Stage3dSplitOptions {
  /** 右列容器：占比的基准高度与把手实测位置都从它量 */
  container: Ref<HTMLElement | null>
  /** 对象面板的折叠态（把手在面板收起时先展开它再让路给拖拽） */
  objectsCollapsed: Ref<boolean>
}

export function useStage3dSplit(opts: Stage3dSplitOptions) {
  /** 用户要的配比（存本地）；生效值是它按右列当前高度收紧后的结果，两者分开记 */
  const desired = ref(readStoredPct())
  const liveMax = ref(SPLIT_MAX_PCT)
  const liveMin = ref(SPLIT_MIN_PCT)
  const dragging = ref(false)
  let drag: { pointerId: number; startY: number; startPct: number } | null =
    null

  /** 右列的量测基准：顶边与高度同一次读，避免滚动后两者不同源 */
  function columnBox(): { top: number; height: number } | null {
    const rect = opts.container.value?.getBoundingClientRect()
    if (!rect || rect.height <= 0) return null
    return { top: rect.top, height: rect.height }
  }

  /** 占比上限随右列高度变化：列太矮时按百分比给不出属性面板的保底层，只能提前收手 */
  function upperPct(): number {
    const box = columnBox()
    if (!box) return liveMax.value
    const keep = ((box.height - PROPS_KEEP_PX) / box.height) * 100
    return clamp(keep, SPLIT_MIN_PCT, SPLIT_MAX_PCT)
  }

  /** 占比下限随右列高度变化：对象面板压不到自己的最小高度下，那档就是屏上的最低位 */
  function floorPct(): number {
    const box = columnBox()
    if (!box) return liveMin.value
    return clamp(
      (OBJECTS_KEEP_PX / box.height) * 100,
      SPLIT_MIN_PCT,
      SPLIT_MAX_PCT,
    )
  }

  function refreshBounds(): void {
    const box = columnBox()
    liveMax.value = upperPct()
    liveMin.value = box ? floorPct() : SPLIT_MIN_PCT
  }

  /** 生效配比：矮窗口里被上下限收紧，列长回来就自动回到用户原本要的那一档 */
  const pct = computed(() => clamp(desired.value, liveMin.value, liveMax.value))

  function setDesired(next: number, persist: boolean): void {
    refreshBounds()
    desired.value = clamp(next, SPLIT_MIN_PCT, SPLIT_MAX_PCT)
    // 存的是「要多少」而不是「此刻屏上是多少」：一次性把收紧后的值写回去，
    // 窗口拉长后就再也回不到用户原来拖到的位置
    if (persist) writeStoredPct(desired.value)
  }

  const splitStyle = computed<CSSProperties>(() => ({
    ['--s3d-objects-split' as string]: `${pct.value.toFixed(2)}%`,
    // 两块面板的保底像素也从这里出：CSS 里的 min-height 与这里的夹紧算式必须同一个数
    ['--s3d-objects-min' as string]: `${OBJECTS_KEEP_PX}px`,
    ['--s3d-props-keep' as string]: `${PROPS_KEEP_PX}px`,
  }))

  const valueNow = computed(() => Math.round(pct.value))
  const valueText = computed(() => `${valueNow.value}%`)
  // 上下限报当前列高算出来的那一档，不是常量 12 / 88：读屏按 aria 定位时，报常量会让
  // 「已经拖到头」听起来还有余量。列矮到两档保底互相挤时取小者，免得 min 大于 max
  const valueMin = computed(() =>
    Math.min(Math.round(liveMin.value), Math.round(liveMax.value)),
  )
  const valueMax = computed(() => Math.round(liveMax.value))

  function onPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const host = e.currentTarget as HTMLElement
    // 连击的第二下在 detail 上；dblclick 是否还会来取决于按住时的默认动作有没有被咽掉，
    // 两条腿都接（见返回值），这里先认 detail 这一条
    if (e.pointerType === 'mouse' && e.detail > 1) {
      reset()
      return
    }
    const box = columnBox()
    if (!box) return
    const wasCollapsed = opts.objectsCollapsed.value
    opts.objectsCollapsed.value = false
    // 起点取屏上把手的真实位置：面板收起时它停在折叠高度，展开后才会落到当前配比，
    // 那一档直接读配比值，免得按折叠高度起拖把把手顶到别处去
    const startPct = wasCollapsed
      ? pct.value
      : ((host.getBoundingClientRect().top - box.top) / box.height) * 100
    drag = { pointerId: e.pointerId, startY: e.clientY, startPct }
    dragging.value = true
    host.setPointerCapture(e.pointerId)
    host.focus()
    e.preventDefault()
  }

  function onPointerMove(e: PointerEvent): void {
    if (!drag || e.pointerId !== drag.pointerId) return
    const box = columnBox()
    if (!box) return
    setDesired(
      drag.startPct + ((e.clientY - drag.startY) / box.height) * 100,
      false,
    )
  }

  function onPointerUp(e: PointerEvent): void {
    if (!drag || e.pointerId !== drag.pointerId) return
    drag = null
    dragging.value = false
    writeStoredPct(desired.value)
  }

  function onKeyDown(e: KeyboardEvent): void {
    const step = e.shiftKey ? NUDGE_COARSE_PCT : NUDGE_STEP_PCT
    if (e.key === 'ArrowUp') setDesired(pct.value - step, true)
    else if (e.key === 'ArrowDown') setDesired(pct.value + step, true)
    else if (e.key === 'Home') setDesired(floorPct(), true)
    else if (e.key === 'End') setDesired(upperPct(), true)
    else if (e.key === 'Enter') reset()
    else return
    e.preventDefault()
  }

  function reset(): void {
    setDesired(SPLIT_DEFAULT_PCT, true)
  }

  // 右列高度随窗口变，占比的上下限也跟着变：越界的生效配比在这里就地夹回，屏上读数才与
  // 把手位置同源，起拖量到的实测位置才是可信起点；用户原本的配比只收紧不写坏，
  // 列长回来即恢复。右列要等舞台文档到位才渲染，所以跟的是容器引用本身而不是挂载时机
  let sizeWatcher: ResizeObserver | null = null
  watch(
    () => opts.container.value,
    (el) => {
      sizeWatcher?.disconnect()
      sizeWatcher = null
      if (!el || typeof ResizeObserver === 'undefined') return
      sizeWatcher = new ResizeObserver(() => refreshBounds())
      sizeWatcher.observe(el)
    },
    { immediate: true },
  )
  onBeforeUnmount(() => {
    sizeWatcher?.disconnect()
    sizeWatcher = null
  })

  return {
    dragging,
    splitStyle,
    valueNow,
    valueText,
    ariaMin: valueMin,
    ariaMax: valueMax,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onKeyDown,
    // 双击复位走两条腿：按下第二次的 detail，以及没被咽掉时的 dblclick。
    // 哪条先到都只会把同一档默认值写两次，不必再判连击时间窗
    onDoubleClick: reset,
  }
}
