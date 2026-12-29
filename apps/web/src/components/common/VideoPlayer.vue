<script setup lang="ts">
/**
 * 主题化视频播放器：把浏览器自带的 <video controls>（浅色系统控件，贴在暗色站上突兀）
 * 换成站内控件——画面底部浮一排与试听条同款的控件（同一播放键 + 同一条进度轨 + 同一等宽
 * 时钟），另加静音 / 倍速 / 画中画 / 全屏四枚副键；控件不带底色，平时收着，鼠标移入或键盘
 * 聚焦到任一枚键才出现。窄盒用 compact 把控件排到画面下方并只留播控三件（几十到一百多像素宽
 * 的盒面上，多两枚键就会把进度轨挤没），且常驻不藏——它没压住画面，藏起来只剩一行空位。
 * 倍速与画中画是原生控件菜单里的能力，换掉控件不等于换掉能力面，所以这两枚在站内自己给出；
 * 浏览器不提供该 API 时整枚键不渲染，而不是留一枚点了没反应的键。
 * 播放本体仍是原生 <video>，这里只做控制面。
 * 尺寸由宿主给：画面按 object-fit 完整可见（多出来的空间留黑边，不裁切）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { useMediaTransport } from './use-media-transport'

const props = withDefaults(
  defineProps<{
    src: string
    /** 无障碍名称：同屏多台播放器时用来区分播的是哪一条 */
    label?: string
    /** 首帧封面（未开播或取不到时长时垫底） */
    poster?: string
    /** 元数据就绪后自动开播；被浏览器拦下时退化为「等一次点击」并说明原因 */
    autoplay?: boolean
    preload?: 'none' | 'metadata' | 'auto'
    /** 窄盒档位：控件排到画面下方并常驻，且省掉时钟、静音、倍速与画中画，只留播放键 + 进度轨 + 全屏 */
    compact?: boolean
  }>(),
  {
    label: '视频播放',
    poster: '',
    autoplay: false,
    preload: 'metadata',
    compact: false,
  },
)

const emit = defineEmits<{
  /** 进度推进（毫秒）：审片面板据此联动问题时间轴与镜头高亮 */
  tick: [ms: number]
  /** 元数据就绪：宿主据此跳转到换源前挂起的时间点 */
  ready: []
  /** 放不出来：宿主据此换回可用地址或说明真实原因 */
  fail: []
}>()

const el = ref<HTMLVideoElement | null>(null)
const box = ref<HTMLDivElement | null>(null)
const {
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
} = useMediaTransport(el, {
  src: () => props.src,
  autoplay: () => props.autoplay,
  onTick: (ms) => emit('tick', ms),
  onReady: () => emit('ready'),
  onFailed: () => emit('fail'),
})

/** 静音真源在元素上，这里只镜像一次用于图标与提示 */
const muted = ref(false)
function toggleMute() {
  const v = el.value
  if (!v) return
  v.muted = !v.muted
  muted.value = v.muted
}

const canFullscreen = computed(
  () =>
    typeof document !== 'undefined' &&
    document.fullscreenEnabled === true &&
    typeof Element.prototype.requestFullscreen === 'function',
)
const fullscreen = ref(false)

function onFullscreenChange() {
  fullscreen.value = document.fullscreenElement === box.value
}

async function toggleFullscreen() {
  const b = box.value
  if (!b) return
  if (document.fullscreenElement) {
    await document.exitFullscreen().catch(() => {})
    return
  }
  await b.requestFullscreen().catch(() => {})
}

/** 倍速档位循环：元素上的 playbackRate 才是真源，键上读数靠 ratechange 镜像回来 */
const RATE_STEPS: number[] = [1, 1.25, 1.5, 2, 0.75]
const rate = ref(1)

function onRateChange() {
  const v = el.value
  if (v) rate.value = v.playbackRate
}

function cycleRate() {
  const v = el.value
  if (!v) return
  const at = RATE_STEPS.indexOf(v.playbackRate)
  // 档位不在册（有人直接写过元素）就退回常速，不猜它在循环里的位置
  v.playbackRate = RATE_STEPS[at < 0 ? 0 : (at + 1) % RATE_STEPS.length] ?? 1
}

/** 浏览器不暴露这个 API 时整枚键不渲染，而不是留一枚点了没反应的键 */
const canPip = computed(
  () =>
    typeof document !== 'undefined' &&
    document.pictureInPictureEnabled === true &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function',
)
const pipOn = ref(false)
/** 请求被拒（源未就绪 / 浏览器不让开）时的一次可见回执：咽掉点击只会让人反复点同一枚键 */
const pipErr = ref('')
let pipErrTimer: number | undefined

/** 画中画同全屏一样是全局单例：按「当前那枚是不是我这台」定态，别相信事件顺序 */
function onPipChange() {
  pipOn.value = document.pictureInPictureElement === el.value
}

async function togglePip() {
  const v = el.value
  if (!v) return
  if (document.pictureInPictureElement) {
    await document.exitPictureInPicture().catch(() => {})
    return
  }
  window.clearTimeout(pipErrTimer)
  pipErr.value = ''
  try {
    await v.requestPictureInPicture()
  } catch {
    pipErr.value = '这个画面开不了画中画'
    pipErrTimer = window.setTimeout(() => {
      pipErr.value = ''
      pipErrTimer = undefined
    }, 2400)
  }
}

const pipTitle = computed(() => {
  if (pipErr.value) return pipErr.value
  if (pipOn.value) return '退出画中画'
  return seekable.value
    ? '画中画：把画面浮到窗口最前'
    : '画中画：等画面信息读出来才能开'
})

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('enterpictureinpicture', onPipChange)
  document.addEventListener('leavepictureinpicture', onPipChange)
})
onBeforeUnmount(() => {
  window.clearTimeout(pipErrTimer)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.removeEventListener('enterpictureinpicture', onPipChange)
  document.removeEventListener('leavepictureinpicture', onPipChange)
})

/** 宿主按毫秒定位（审片面板的镜头条 / 问题定位）；元素本身仍是时间真源 */
function getEl(): HTMLVideoElement | null {
  return el.value
}

defineExpose({ getEl })
</script>

<template>
  <div ref="box" class="vp" :class="{ bad: failed, full: fullscreen, compact }">
    <video
      ref="el"
      class="vp-el"
      :src="src"
      :poster="poster || undefined"
      :preload="preload"
      :title="label"
      playsinline
      v-on="handlers"
      @click="toggle"
      @ratechange="onRateChange"
    />
    <!-- 未开播时的中央提示：纯装饰，可聚焦的那枚键在底部胶囊里 -->
    <span v-if="!playing && !failed" class="vp-cue" aria-hidden="true">
      <Icon name="play" :size="30" :stroke-width="1.6" />
    </span>

    <div class="vbar" :class="{ bad: failed }">
      <button
        type="button"
        class="pbtn"
        :class="{ busy: buffering && !failed }"
        :disabled="failed"
        :title="btnTitle"
        :aria-label="label"
        @click="toggle"
      >
        <Icon
          :name="playing ? 'pause' : 'play'"
          :size="13"
          :stroke-width="2.2"
        />
      </button>
      <input
        class="prange"
        type="range"
        min="0"
        :max="dur || 0"
        step="0.05"
        :value="cur"
        :disabled="!seekable || failed"
        :title="seekable ? '拖动定位' : '时长读不出来，暂时不能拖动'"
        :aria-label="`${label} 进度`"
        :style="{ '--pl-p': pct + '%' }"
        @input="seek"
      />
      <span v-if="!compact" class="ptime mono" :class="status?.cls">
        <template v-if="status">{{ status.text }}</template>
        <template v-else>
          <b>{{ fmtClock(cur) }}</b>
          <i>/</i>
          {{ fmtClock(dur) }}
        </template>
      </span>
      <button
        v-if="!compact"
        type="button"
        class="pghost"
        :title="muted ? '取消静音' : '静音'"
        :aria-label="muted ? '取消静音' : '静音'"
        :disabled="failed"
        @click="toggleMute"
      >
        <Icon :name="muted ? 'speaker-x' : 'speaker-wave'" :size="14" />
      </button>
      <button
        v-if="!compact"
        type="button"
        class="pghost prate"
        :class="{ on: rate !== 1 }"
        :title="`播放倍速（当前 ${rate}x，点击换档）`"
        :aria-label="`播放倍速，当前 ${rate} 倍`"
        :disabled="failed"
        @click="cycleRate"
      >
        {{ rate }}x
      </button>
      <button
        v-if="canPip && !compact"
        type="button"
        class="pghost"
        :class="{ on: pipOn, warn: !!pipErr }"
        :title="pipTitle"
        :aria-label="pipOn ? '退出画中画' : '画中画'"
        :disabled="failed || !seekable"
        @click="togglePip"
      >
        <Icon name="pip" :size="14" />
      </button>
      <button
        v-if="canFullscreen"
        type="button"
        class="pghost"
        :title="fullscreen ? '退出全屏' : '全屏'"
        :aria-label="fullscreen ? '退出全屏' : '全屏'"
        @click="toggleFullscreen"
      >
        <Icon :name="fullscreen ? 'collapse' : 'expand'" :size="14" />
      </button>
    </div>
  </div>
</template>

<style scoped src="./player.css"></style>

<style scoped>
.vp {
  position: relative;
  display: block;
  /* 圆角由宿主给（宿主规则就落在这个根元素上），这里只负责把画面裁进圆角 */
  overflow: hidden;
}

.vp-el {
  display: block;
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: contain;
  cursor: pointer;
}

.vp.bad .vp-el {
  opacity: 0.45;
  cursor: default;
}

.vp-cue {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgb(255 255 255 / 88%);
  pointer-events: none;
  text-shadow: 0 2px 12px rgb(0 0 0 / 55%);
}

/* 与试听条同一套控件（播放键 / 进度轨 / 时钟），但不带承接口：底与描边都撤掉，
   画面是这块区域唯一的底，任何胶囊色都只会糊在内容上 */
.vbar {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 8px 0 4px;
  border: none;
  background: none;
}

.vbar.bad {
  opacity: 0.62;
}

/* 浮在画面上的档位平时收着，移入（或键盘聚焦到任一枚键）才出现；
   compact 档的胶囊排在画面下方而不是压住画面，藏起来只剩一行空位，所以照旧常驻。
   放不出来时那句说明也不藏——否则画面只剩一格暗掉的帧，回执咽在悬停里。 */
.vp:not(.compact):not(.bad) .vbar {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.vp:not(.compact):not(.bad):hover .vbar,
.vp:not(.compact):not(.bad):focus-within .vbar {
  opacity: 1;
  pointer-events: auto;
}

/* 触屏没有「移入」这回事：不给 hover 机会等于控件永远点不到 */
@media (hover: none) {
  .vp:not(.compact):not(.bad) .vbar {
    opacity: 1;
    pointer-events: auto;
  }
}

/* 控件直接压在像素上，整条加一圈暗投影；逐枚改色会跟主题态撞特异性 */
.vp:not(.compact) .vbar {
  filter: drop-shadow(0 1px 3px rgb(0 0 0 / 55%));
}

.pghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  transition:
    color 0.12s ease,
    background 0.12s ease;
}

.pghost:hover:not(:disabled) {
  color: var(--text);
  background: var(--hover);
}

.pghost:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* 接管态（画中画开着 / 非倍速）用强调色标出来，否则看不出这枚键已经生效 */
.pghost.on {
  color: var(--accent);
  background: var(--accent-weak);
}

/* 请求被拒的那一会儿：换成警示色，配合 title 给出「刚才没成」的回执 */
.pghost.warn {
  color: var(--warn);
}

/* 倍速键是文字不是图标：按内容宽收缩，等宽数字免得换档时胶囊里跳动 */
.prate {
  width: auto;
  min-width: 30px;
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

.vp.full {
  border-radius: 0;
  background: #000;
}

.vp.full .vbar {
  left: 16px;
  right: 16px;
  bottom: 16px;
}

/* 窄盒档位：胶囊改排在画面下方——几十像素高的预览条上，压住画面就等于没给看 */
.vp.compact {
  display: flex;
  flex-direction: column;
}

.vp.compact .vp-el {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}

.vp.compact .vbar {
  position: static;
  margin: 6px;
}
</style>
