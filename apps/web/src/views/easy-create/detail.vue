<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import type { Component } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import { creationStatusLabel, creationStatusTone } from '../../lib/types'
import { stepHealthLabel } from '../../lib/format'
import ConversationPanel from './ConversationPanel.vue'
import CreationPlanCard from './CreationPlanCard.vue'
import CreationProgress from './CreationProgress.vue'
import CreationReview from './CreationReview.vue'
import CreationResult from './CreationResult.vue'
import CreationArtifacts from './CreationArtifacts.vue'
import AgentGuideCard from './AgentGuideCard.vue'
import ClarifyNextStepCard from './ClarifyNextStepCard.vue'
import AgentDecisionCard from './AgentDecisionCard.vue'
import ReverseAnalysisCard from './ReverseAnalysisCard.vue'
import ChainProgressCard from './ChainProgressCard.vue'
import ChainAwaitingCard from './ChainAwaitingCard.vue'
import { useEasyCreate } from './use-creation-chat'

const s = useEasyCreate()
const route = useRoute()

// 卡片注册表：服务端 sideCards[].key → 组件。显隐与顺序完全由后端裁决，前端只登记可渲染单元。
const registry: Record<string, Component> = {
  guide: AgentGuideCard,
  planning: AgentGuideCard,
  clarify: ClarifyNextStepCard,
  reverseAnalysis: ReverseAnalysisCard,
  planCard: CreationPlanCard,
  decisionCard: AgentDecisionCard,
  review: CreationReview,
  chainProgress: ChainProgressCard,
  chainAwaiting: ChainAwaitingCard,
  result: CreationResult,
  progress: CreationProgress,
  artifacts: CreationArtifacts,
}

const id = computed(() => Number(route.params.id))
const detail = computed(() => s.state.detail)
const session = computed(() => detail.value?.session ?? null)
const sideCards = computed(() => detail.value?.sideCards ?? [])
const projectId = computed(() => session.value?.projectId ?? null)
// 确认前项目仍是 draft 影子态（不进项目列表）：此时不暴露「项目」入口，避免点进半成品
const projectIsDraft = computed(() => session.value?.project?.isDraft === true)

// 状态徽标（与列表页共用 creationStatusLabel/Tone）：有可执行方案但不可确认时显「待完善配置」；started 控制态按 run 真实状态派生（progress 已带 run 状态）
const hasExecutable = computed(() => session.value?.hasExecutable === true)
const confirmable = computed(() => session.value?.confirmable === true)
const degradedLabel = computed(() =>
  stepHealthLabel(detail.value?.progress?.stepHealth),
)
const statusLabel = computed(() =>
  session.value
    ? creationStatusLabel(
        session.value.status,
        hasExecutable.value,
        confirmable.value,
        detail.value?.progress?.status ?? null,
        session.value.zeroRunDelivery ?? null,
      )
    : '',
)
const statusBadge = computed(() =>
  session.value
    ? creationStatusTone(
        session.value.status,
        hasExecutable.value,
        confirmable.value,
        detail.value?.progress?.status ?? null,
        session.value.zeroRunDelivery ?? null,
      )
    : 'pending',
)

function load(): void {
  if (id.value) void s.open(id.value)
}

onMounted(load)
watch(() => route.params.id, load)
onUnmounted(() => s.leave())
</script>

<template>
  <div class="ecw">
    <header class="appbar panel">
      <RouterLink class="back" to="/create">
        <Icon name="chevron-left" :size="16" /> 轻松创作
      </RouterLink>
      <span class="sep" aria-hidden="true" />
      <div class="wt">
        <span v-if="session" class="badge" :class="statusBadge">{{
          statusLabel
        }}</span>
        <span v-if="degradedLabel" class="badge partial_failed">{{
          degradedLabel
        }}</span>
        <span class="wname">{{ session?.plan?.title || '创作会话' }}</span>
      </div>
      <nav class="wlinks" aria-label="专业工作台">
        <RouterLink
          v-if="projectId && !projectIsDraft"
          class="wl"
          :to="`/projects/${projectId}`"
        >
          <Icon name="folder" :size="13" /> 项目
        </RouterLink>
        <RouterLink class="wl" to="/settings">
          <Icon name="sliders" :size="13" /> AI 配置
        </RouterLink>
      </nav>
    </header>

    <div v-if="s.state.loadingDetail && !detail" class="empty pad">加载中…</div>

    <div v-else class="cols">
      <ConversationPanel class="col conv" :s="s" />
      <div class="col ec-side">
        <!-- 服务端权威卡片流：按 sideCards 顺序渲染注册表组件；未知 key 跳过（不阻断其余卡片） -->
        <component
          :is="registry[card.key]"
          v-for="card in sideCards"
          :key="card.key"
          :s="s"
          v-bind="card.props"
        />
        <AgentGuideCard v-if="!sideCards.length" :s="s" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.ecw {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  height: calc(100dvh - 44px);
  min-height: 540px;
}

.appbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 11px 16px;
  border-radius: 12px;
  background:
    linear-gradient(180deg, rgb(99 102 241 / 6%), transparent 60%), var(--panel);
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--text-2);
  text-decoration: none;
  font-size: 13px;
  white-space: nowrap;
  padding: 3px 6px 3px 2px;
  border-radius: 7px;
  transition:
    color 0.15s,
    background 0.15s;
}

.back:hover {
  color: #fff;
  background: var(--hover);
  text-decoration: none;
}

.sep {
  width: 1px;
  height: 18px;
  background: var(--border-strong);
  flex: none;
}

.wt {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1;
  min-width: 0;
}

.wname {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wlinks {
  display: flex;
  gap: 6px;
}

.wl {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--text-2);
  text-decoration: none;
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  transition:
    border-color 0.15s,
    color 0.15s,
    background 0.15s;
}

.wl:hover {
  border-color: var(--accent);
  color: #fff;
  background: var(--raised);
  text-decoration: none;
}

.wl .ic {
  color: var(--accent-h);
}

.pad {
  padding: 24px;
}

.cols {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
}

.conv {
  min-height: 0;
  height: 100%;
}

.ec-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
}

.idle {
  padding: 30px 22px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
}

.idle .ic {
  color: var(--accent-h);
  margin-bottom: 4px;
}

.idle-t {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.idle p.muted {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  max-width: 300px;
}

@media (max-width: 900px) {
  .ecw {
    height: auto;
    min-height: calc(100dvh - 44px);
  }

  .cols {
    grid-template-columns: 1fr;
  }

  .conv {
    height: auto;
    min-height: 60vh;
  }

  .ec-side {
    height: auto;
    overflow: visible;
  }
}
</style>
