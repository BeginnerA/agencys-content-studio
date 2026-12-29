<script setup lang="ts">
/**
 * 主题化音频试听条：把浏览器自带的 <audio controls> 换成站内控件（内凹台面 + 一枚强调色
 * 播放键 + 可拖进度 + 等宽时钟），曲库/合成/音色/分镜各处的试听面共用同一形状。
 * 播放本体仍是隐藏的原生 <audio>，这里只做控制面，不接管解码与缓冲；
 * 状态机与控件件取自视频舞台同一套真源，两处不会再各自漂移。
 */
import { ref } from 'vue'
import Icon from './Icon.vue'
import { useMediaTransport } from './use-media-transport'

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
})
</script>

<template>
  <div class="ap" :class="{ bad: failed }">
    <audio
      ref="el"
      class="ap-el"
      :src="src"
      :preload="preload"
      v-on="handlers"
    />
    <button
      type="button"
      class="pbtn"
      :class="{ busy: buffering && !failed }"
      :disabled="failed"
      :title="btnTitle"
      :aria-label="label"
      @click="toggle"
    >
      <Icon :name="playing ? 'pause' : 'play'" :size="13" :stroke-width="2.2" />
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
    <span class="ptime mono" :class="status?.cls">
      <template v-if="status">{{ status.text }}</template>
      <template v-else>
        <b>{{ fmtClock(cur) }}</b>
        <i>/</i>
        {{ fmtClock(dur) }}
      </template>
    </span>
  </div>
</template>

<style scoped src="./player.css"></style>

<style scoped>
.ap {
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
</style>
