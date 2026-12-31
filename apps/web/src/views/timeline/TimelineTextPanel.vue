<script setup lang="ts">
/**
 * 剪辑器左侧文字面板：点选预设即可在播放头处新增一条带样式的字幕片段。
 */
import Icon from '../../components/common/Icon.vue'
import { TEXT_PRESETS, type TextPreset } from './timeline-presets'

const emit = defineEmits<{
  add: [preset: TextPreset]
}>()

function alignLabel(align?: string): string {
  if (align === 'top') return '顶部'
  if (align === 'center') return '居中'
  return '底部'
}
</script>

<template>
  <div class="side-panel">
    <div class="side-head">
      <span class="side-title">文本</span>
      <span class="side-count">{{ TEXT_PRESETS.length }}</span>
    </div>
    <p class="side-tip">
      点击预设，在播放头位置添加文字片段；内容与样式可在右侧属性面板修改。
    </p>
    <div class="side-list text-list">
      <button
        v-for="p in TEXT_PRESETS"
        :key="p.id"
        type="button"
        class="text-card"
        :title="`添加「${p.name}」到播放头`"
        @click="emit('add', p)"
      >
        <span
          class="text-card-sample"
          :class="[p.style.align ?? 'bottom', `preset-${p.id}`]"
        >
          <span
            :style="{
              color: p.style.color ?? '#ffffff',
              textShadow: `${p.style.outlineColor ?? '#000'} 0 0 2px`,
            }"
            >{{ p.text }}</span
          >
        </span>
        <span class="text-card-meta">
          <span class="text-card-name">
            <Icon name="doc" :size="12" /> {{ p.name }}
          </span>
          <span class="text-card-desc"
            >{{ alignLabel(p.style.align) }} ·
            {{ p.durationSec.toFixed(1) }}s</span
          >
        </span>
      </button>
    </div>
  </div>
</template>
