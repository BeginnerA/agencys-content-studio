<script setup lang="ts">
import type { TraceLine } from './timeline-turn-history'

/**
 * 轮次过程轨迹：把工具调用行渲染成「字形 + 标题 + 摘要 + 失败原因」一行。
 * live 区分轮次是否还在进行：进行中没回执的那步转圈，已结束轮次里改显示静态灰点——
 * 那枚转圈会被读成「还在忙」，而进程被杀后重启收口的轮次确实已经不会再动。
 * 两种形态都不顶替成成功勾。
 */
defineProps<{ lines: TraceLine[]; live?: boolean }>()
</script>

<template>
  <div class="trace">
    <div
      v-for="line in lines"
      :key="line.callId"
      class="tline"
      :class="line.state"
    >
      <span class="tic" aria-hidden="true">
        <span v-if="line.state === 'running' && live" class="spinner" />
        <span v-else-if="line.state === 'running'" class="pdot" />
        <span v-else-if="line.state === 'fail'" class="mark bad">!</span>
        <span v-else-if="line.state === 'waiting'" class="mark wait">?</span>
        <span v-else class="mark ok">✓</span>
      </span>
      <span class="ttitle">{{ line.title }}</span>
      <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
      <span v-if="line.error" class="terr">{{ line.error }}</span>
    </div>
  </div>
</template>

<style scoped src="./timeline-trace.css"></style>
