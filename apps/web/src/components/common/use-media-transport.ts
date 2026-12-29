import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'

/** 试听条（隐藏 audio）与视频舞台（可见 video）走同一套媒体元素事件，类型取两者上界 */
export type MediaElement = HTMLAudioElement | HTMLVideoElement

export interface MediaTransportHooks {
  /** 当前播放地址：换源即整表重置，宿主不必各自再写一遍 src 监视 */
  src: () => string
  /** 元数据就绪后是否自动开播（读宿主 prop，换源后才允许再试一次） */
  autoplay?: () => boolean
  /** 放不出来时宿主的自救（如审片面板从对照基准切回当前成片） */
  onFailed?: () => void
  /** 进度推进（毫秒）：审片面板据此联动问题时间轴 */
  onTick?: (ms: number) => void
  /** 元数据就绪（秒）：宿主据此跳转到挂起的时间点 */
  onReady?: (sec: number) => void
}

export interface MediaTransport {
  playing: Ref<boolean>
  buffering: Ref<boolean>
  failed: Ref<boolean>
  cur: Ref<number>
  dur: Ref<number>
  seekable: ComputedRef<boolean>
  pct: ComputedRef<number>
  status: ComputedRef<{ text: string; cls: string } | null>
  btnTitle: ComputedRef<string>
  /** 绑到媒体元素上的事件表（模板里 v-on 整表挂一次） */
  handlers: Record<string, (e: Event) => void>
  fmtClock: (sec: number) => string
  toggle: () => void
  seek: (e: Event) => void
  reset: () => void
}

/** 秒 → h:mm:ss（超过一小时才露小时位），读数等宽不跳动 */
export function fmtClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/**
 * 播放控制面共用的状态机：进度、缓冲、时长、失败与自动播放被拦的说明。
 * 只管控制面读数，解码与缓冲仍由元素自己负责。
 */
export function useMediaTransport(
  el: Ref<MediaElement | null>,
  hooks: MediaTransportHooks,
): MediaTransport {
  const playing = ref(false)
  const buffering = ref(false)
  const cur = ref(0)
  const dur = ref(0)
  /** 放不出来（文件损坏 / 取不到 / 编码不支持）：控件停用并自带原因 */
  const failed = ref(false)
  /** 自动播放被浏览器拦下的一次性说明，不改变可点状态 */
  const hint = ref('')
  let autoTried = false

  /** 时长未知（未加载完 / 无时长头）时不许拖进度，也不报 0:00 假读数 */
  const seekable = computed(() => Number.isFinite(dur.value) && dur.value > 0)
  const pct = computed(() =>
    seekable.value ? Math.min(100, (cur.value / dur.value) * 100) : 0,
  )
  const status = computed(() => {
    if (failed.value) return { text: '放不出来', cls: 'bad' }
    if (hint.value) return { text: '点播放开播', cls: 'warn' }
    if (!seekable.value) {
      return { text: buffering.value ? '加载中…' : '时长未知', cls: '' }
    }
    return null
  })
  const btnTitle = computed(() => {
    if (failed.value) return '这条媒体放不出来，可能已损坏或格式不支持'
    if (hint.value) return hint.value
    return playing.value ? '暂停' : '播放'
  })

  function syncDuration() {
    const d = el.value?.duration
    dur.value = d && Number.isFinite(d) ? d : 0
  }

  function start() {
    const a = el.value
    if (!a || failed.value) return
    buffering.value = true
    a.play().catch((e: unknown) => {
      buffering.value = false
      if ((e as DOMException)?.name === 'NotAllowedError') {
        hint.value = '浏览器拦住了自动播放，点一下即可开播'
        return
      }
      failed.value = true
      hooks.onFailed?.()
    })
  }

  function toggle() {
    const a = el.value
    if (!a || failed.value) return
    if (!a.paused) void a.pause()
    else start()
  }

  function seek(e: Event) {
    const a = el.value
    const v = Number((e.target as HTMLInputElement).value)
    if (!a || !Number.isFinite(v)) return
    cur.value = v
    a.currentTime = v
  }

  /** 播完回到起点，但总时长留在读数上（区别于换源时的整表重置） */
  function onEnded() {
    playing.value = false
    buffering.value = false
    cur.value = 0
  }

  function reset() {
    playing.value = false
    buffering.value = false
    failed.value = false
    hint.value = ''
    cur.value = 0
    dur.value = 0
    autoTried = false
  }

  const handlers: Record<string, (e: Event) => void> = {
    play: () => {
      playing.value = true
      hint.value = ''
    },
    pause: () => {
      playing.value = false
    },
    timeupdate: () => {
      const t = el.value?.currentTime ?? 0
      cur.value = t
      hooks.onTick?.(Math.round(t * 1000))
    },
    loadedmetadata: () => {
      syncDuration()
      hooks.onReady?.(el.value?.currentTime ?? 0)
      if (hooks.autoplay?.() && !autoTried) {
        autoTried = true
        start()
      }
    },
    durationchange: syncDuration,
    waiting: () => {
      buffering.value = true
    },
    playing: () => {
      buffering.value = false
    },
    canplay: () => {
      buffering.value = false
    },
    ended: onEnded,
    error: () => {
      failed.value = true
      buffering.value = false
      hooks.onFailed?.()
    },
  }

  watch(hooks.src, reset)
  onBeforeUnmount(() => el.value?.pause())

  return {
    playing,
    buffering,
    failed,
    cur,
    dur,
    seekable,
    pct,
    status,
    btnTitle,
    handlers,
    fmtClock,
    toggle,
    seek,
    reset,
  }
}
