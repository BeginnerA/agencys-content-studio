<script setup lang="ts">
/**
 * 反推成果卡：服务端 sideCards 下发 key='reverseAnalysis' 时渲染。
 * 场景：用户只要反推提示词/文案/分镜（如「反推图片提示词」）而非生成成片时，会话回到 draft、无方案、无 run，
 * 反推交付物由后端裁决抬到右侧成果区，与成片方案卡 / 成片结果同属「当前会话权威成果」语义。
 * 数据取消息 payload.imageAnalysis / payload.refsAnalysis（后端已下发，不重复传输）。
 * 组件只呈现，显隐裁决权在后端 computeSideCards。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import PlanImageAnalysis from './PlanImageAnalysis.vue'
import PlanRefsAnalysis from './PlanRefsAnalysis.vue'
import ReverseReuseActions from './ReverseReuseActions.vue'
import type {
  CreationImageAnalysisEntry,
  CreationRefsAnalysisEntry,
} from '../../lib/types'
import type { useEasyCreate } from './use-creation-chat'

const props = defineProps<{ s: ReturnType<typeof useEasyCreate> }>()

// 取最新一条携带反推产物的 assistant 消息（draft 态下即本轮只反推交付落库的交付物）
const source = computed(() => {
  const msgs = props.s.state.detail?.messages ?? []
  return [...msgs]
    .reverse()
    .find(
      (x) =>
        x.role === 'assistant' &&
        (!!x.payload?.imageAnalysis?.length ||
          !!x.payload?.refsAnalysis?.length),
    )
})
const entries = computed<CreationImageAnalysisEntry[]>(
  () => source.value?.payload?.imageAnalysis ?? [],
)
const refEntries = computed<CreationRefsAnalysisEntry[]>(
  () => source.value?.payload?.refsAnalysis ?? [],
)
const title = computed(() =>
  entries.value.length && refEntries.value.length
    ? '反推结果'
    : refEntries.value.length
      ? '视频反推结果'
      : '图片反推结果',
)
</script>

<template>
  <div
    v-if="entries.length || refEntries.length"
    class="card panel"
    aria-label="反推结果"
  >
    <header class="hd">
      <h2><Icon name="sparkles" :size="16" /> {{ title }}</h2>
      <p class="muted">
        从你上传的参考素材实际反推出的可投产提示词与解析结果，可直接复制使用；本轮未生成视频。
      </p>
    </header>
    <PlanImageAnalysis v-if="entries.length" :entries="entries" />
    <PlanRefsAnalysis v-if="refEntries.length" :entries="refEntries" reversed />

    <!-- 反推产物复用：存档为参考包 / 带着提示词直接开新创作（零计费，不自动规划） -->
    <ReverseReuseActions :s="s" />
  </div>
</template>

<style scoped>
.card {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.hd {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.hd h2 {
  font-size: 15px;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
}
.hd h2 .ic {
  color: var(--accent-h);
}
.muted {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
}
</style>
