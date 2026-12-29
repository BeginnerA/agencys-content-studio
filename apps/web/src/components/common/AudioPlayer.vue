<script setup lang="ts">
/**
 * 主题化音频试听条：把浏览器自带的 <audio controls> 换成站内控件（内凹台面 + 一枚强调色
 * 播放键 + 可拖进度 + 等宽时钟），曲库/合成/音色/分镜各处的试听面共用同一形状。
 * 播放本体仍是隐藏的原生 <audio>，这里只做控制面，不接管解码与缓冲。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'

const props = withDefaults(
  defineProps<{
    src: string
    /** 无障碍名称：同屏多台试听机时用来区分播的是哪一条 */
    label?: string
    /** 元数据就绪后自动开播；被浏览器拦下时退化为「等一次点击」并说明原因 */
    autoplay?: boolean
    preload?: 'none' | 'metadata' | 'auto'
  }>(),
  { label: '音频试听', autoplay: false, preload: 'metadata' },
)

const el = ref<HTMLAudioElement | null>(null)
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
  if (failed.value) return '这条音频放不出来，可能已损坏或格式不支持'
  if (hint.value) return hint.value
  return playing.value ? '暂停' : '播放'
})

function fmtClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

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

function onLoadedMetadata() {
  syncDuration()
  if (props.autoplay && !autoTried) {
    autoTried = true
    start()
  }
}

function onPlay() {
  playing.value = true
  hint.value = ''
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

watch(() => props.src, reset)
onBeforeUnmount(() => el.value?.pause())
</script>

<template>
  <div class="ap" :class="{ bad: failed }">
    <audio
      ref="el"
      class="ap-el"
      :src="src"
      :preload="preload"
      @play="onPlay"
      @pause="playing = false"
      @timeupdate="cur = el?.currentTime ?? 0"
      @loadedmetadata="onLoadedMetadata"
      @durationchange="syncDuration"
      @waiting="buffering = true"
      @playing="buffering = false"
      @canplay="buffering = false"
      @ended="onEnded"
      @error="failed = true"
    />
    <button
      type="button"
      class="ap-btn"
      :class="{ busy: buffering && !failed }"
      :disabled="failed"
      :title="btnTitle"
      :aria-label="label"
      @click="toggle"
    >
      <Icon :name="playing ? 'pause' : 'play'" :size="13" :stroke-width="2.2" />
    </button>
    <input
      class="ap-range"
      type="range"
      min="0"
      :max="dur || 0"
      step="0.05"
      :value="cur"
      :disabled="!seekable || failed"
      :title="seekable ? '拖动定位' : '时长读不出来，暂时不能拖动'"
      :aria-label="`${label} 进度`"
      :style="{ '--ap-p': pct + '%' }"
      @input="seek"
    />
    <span class="ap-time mono" :class="status?.cls">
      <template v-if="status">{{ status.text }}</template>
      <template v-else>
        <b>{{ fmtClock(cur) }}</b>
        <i>/</i>
        {{ fmtClock(dur) }}
      </template>
    </span>
  </div>
</template>

<style scoped>
.ap {
  --ap-p: 0%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 176px;
  height: 34px;
  padding: 0 11px 0 4px;
  border: 1px solid var(--border);
  border-radius: 999px;
  /* 与代码/日志同族承接口：试听条是内容面，不是操作台面 */
  background: var(--code-bg);
}

.ap-el {
  display: none;
}

.ap.bad {
  opacity: 0.62;
}

.ap-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: var(--grad-brand);
  color: var(--text);
  cursor: pointer;
  transition:
    transform 0.12s ease,
    filter 0.12s ease;
}

.ap-btn:hover {
  filter: brightness(1.12);
}

.ap-btn:active {
  transform: scale(0.93);
}

/* 在途与禁用分档：缓冲只降一点亮度，真放不出来才压到 0.35 */
.ap-btn.busy {
  opacity: 0.8;
}

.ap-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.ap-range {
  -webkit-appearance: none;
  appearance: none;
  flex: 1 1 auto;
  min-width: 40px;
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent) var(--ap-p),
    var(--chip-bg) var(--ap-p)
  );
  cursor: pointer;
}

.ap-range:disabled {
  cursor: not-allowed;
}

.ap-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 10px;
  height: 10px;
  border: none;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 0 0 3px var(--accent-weak);
}

.ap-range::-moz-range-thumb {
  width: 10px;
  height: 10px;
  border: none;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 0 0 3px var(--accent-weak);
}

.ap-range:hover:not(:disabled)::-webkit-slider-thumb {
  box-shadow: 0 0 0 4px var(--accent-weak);
}

.ap-time {
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  color: var(--text-3);
}

.ap-time b {
  font-weight: 400;
  color: var(--text-2);
}

.ap-time i {
  font-style: normal;
  padding: 0 2px;
}

.ap-time.bad {
  color: var(--bad);
}

.ap-time.warn {
  color: var(--warn);
}

@media (prefers-reduced-motion: reduce) {
  .ap-btn {
    transition: none;
  }
}
</style>
