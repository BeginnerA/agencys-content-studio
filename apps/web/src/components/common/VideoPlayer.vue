<script setup lang="ts">
/**
 * 主题化视频播放器：把浏览器自带的 <video controls>（浅色系统控件，贴在暗色站上突兀）
 * 换成站内控件——画面底部浮一枚与试听条同形状的胶囊（同一播放键 + 同一条进度轨 + 同一等宽
 * 时钟），另加静音与全屏两枚弱化的圆形副键；窄盒用 compact 把胶囊排到画面下方。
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
    /** 窄盒档位：胶囊排到画面下方，并省掉时钟与静音，只留播放键 + 进度轨 + 全屏 */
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

onMounted(() =>
  document.addEventListener('fullscreenchange', onFullscreenChange),
)
onBeforeUnmount(() =>
  document.removeEventListener('fullscreenchange', onFullscreenChange),
)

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

/* 与试听条同一形状：同一枚承接口、同一高度、同一圆角 */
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
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--code-bg);
  box-shadow: 0 6px 18px -8px rgb(0 0 0 / 70%);
}

.vbar.bad {
  opacity: 0.62;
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
