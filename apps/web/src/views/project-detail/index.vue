<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ActionMenu, {
  type ActionMenuItem,
} from '../../components/common/ActionMenu.vue'
import RunFormModal from '../../components/run/RunFormModal.vue'
import PublishModal from '../../components/run/PublishModal.vue'
import BatchFormModal from '../../components/project/BatchFormModal.vue'
import ProjectFormModal from '../../components/project/ProjectFormModal.vue'
import ProjectDangerModal from '../../components/project/ProjectDangerModal.vue'
import NextStepsBar from '../../components/project/NextStepsBar.vue'
import OneLinerPanel from '../../components/project/OneLinerPanel.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import { fmtQty } from '../../lib/format'
import { useProjectDetailPage } from './use-project-detail'
import RunsPanel from './RunsPanel.vue'
import AssetsPanel from './AssetsPanel.vue'
import PubsPanel from './PubsPanel.vue'
import AddAssetModal from './AddAssetModal.vue'
import AgentLoopDialog from './AgentLoopDialog.vue'

const s = useProjectDetailPage()
// 自主循环弹窗开关（入口在发起区，与一句话任务、批量运行并列）
const showAgentLoop = ref(false)
const briefExpanded = ref(false)
const briefEl = ref<HTMLElement | null>(null)
const briefTruncated = ref(false)

/* 该不该出「展开全文」不能按字数猜：钳行是按渲染行裁的，字宽与容器宽度共同决定行数，
   按字数判会窄屏漏判、宽屏误判。夹紧后量 scrollHeight 才是真被裁。
   展开态量到的是全文高度，会把「收起」按钮自己收走，所以只在夹紧态取值。 */
let briefRo: ResizeObserver | null = null

function measureBrief(): void {
  const el = briefEl.value
  if (!el || briefExpanded.value) return
  briefTruncated.value = el.scrollHeight > el.clientHeight + 1
}

// 简介随项目详情异步到达，元素出现晚于挂载：观察器跟着元素建、随元素换而拆
watch(
  briefEl,
  (el) => {
    briefRo?.disconnect()
    briefRo = null
    if (!el) return
    briefRo = new ResizeObserver(measureBrief)
    briefRo.observe(el)
    measureBrief()
  },
  { flush: 'post' },
)

// 从展开退回夹紧时重量一次：展开期间跳过了取值，宽度可能已经变了
watch(briefExpanded, () => measureBrief(), { flush: 'post' })

onBeforeUnmount(() => {
  briefRo?.disconnect()
  briefRo = null
})
const {
  projectId,
  TABS,
  activeTab,
  switchTab,
  project,
  assets,
  pubs,
  pubSummary,
  coreLoading,
  coreErr,
  runningCount,
  waitingRuns,
  assetCount,
  gotoRuns,
  cntOf,
  showRunForm,
  showBatch,
  runFormTplKey,
  runFormPrefill,
  onOneLinerSeed,
  closeRunForm,
  onRunCreated,
  onBatchCreated,
  showPublish,
  editingPub,
  onPubSaved,
  showEdit,
  showDanger,
  tplName,
  defaultTplKey,
  onEdited,
  onDeleted,
} = s

// 页头只留一枚主动作；管理动作收进溢出菜单，避免把跳转/编辑/危险操作平铺成同级按钮
const headerMenu = computed<ActionMenuItem[]>(() => [
  {
    id: 'edit',
    label: '编辑项目信息',
    icon: 'pencil',
    detail: '名称、简介、默认模板与平台归属',
    disabled: !project.value,
    action: () => {
      showEdit.value = true
    },
  },
  {
    id: 'settings',
    label: '项目设置',
    icon: 'sliders',
    detail: '成片外观与创作开关的项目级覆盖',
    action: () => {
      void s.router.push(`/projects/${projectId}/settings`)
    },
  },
  {
    id: 'danger',
    label: '归档 / 彻底删除',
    icon: 'trash',
    danger: true,
    separator: true,
    disabled: !project.value,
    action: () => {
      showDanger.value = true
    },
  },
])
</script>

<template>
  <div>
    <ProjectStageNav
      class="project-stage-nav"
      :project-id="projectId"
      :stage="null"
      :show-home="false"
    />
    <div class="page-h">
      <RouterLink to="/" class="back"
        ><Icon name="arrow-left" :size="14" /> 项目</RouterLink
      >
      <h1>{{ project?.name ?? `项目 #${projectId}` }}</h1>
      <span
        v-if="project"
        class="badge"
        :class="project.status === 'active' ? 'completed' : 'cancelled'"
      >
        {{ project.status === 'active' ? '进行中' : '已归档' }}
      </span>
      <span v-if="project?.templateKey" class="sub"
        >默认模板：{{ tplName(project.templateKey) }}</span
      >
      <div class="page-h-actions">
        <button class="btn primary" @click="showRunForm = true">
          <Icon name="bolt" :size="14" /> 启动流水线
        </button>
        <ActionMenu label="管理" icon="more" :items="headerMenu" align="end" />
      </div>
    </div>

    <div v-if="coreErr && !project" class="err-text">{{ coreErr }}</div>
    <div v-if="coreLoading && !project" class="empty">加载中…</div>

    <template v-if="project">
      <!-- 计数条：数字即入口，零值只降亮度不抢注意力（不做四张同形指标卡） -->
      <div class="tally">
        <button
          class="tally-item"
          type="button"
          :class="{ live: runningCount > 0 }"
          title="按「进行中」查看运行"
          @click="gotoRuns('active')"
        >
          <span class="tv">{{ runningCount }}</span>
          <span class="tk">运行中</span>
        </button>
        <span class="tally-sep" aria-hidden="true" />
        <button
          class="tally-item"
          type="button"
          :class="{
            live: waitingRuns.length > 0,
            warn: waitingRuns.length > 0,
          }"
          title="按「待审阅」查看运行"
          @click="gotoRuns('waiting')"
        >
          <span class="tv">{{ waitingRuns.length }}</span>
          <span class="tk">待审阅</span>
        </button>
        <span class="tally-sep" aria-hidden="true" />
        <button
          class="tally-item"
          type="button"
          :class="{ live: assetCount > 0 }"
          title="查看资产"
          @click="switchTab('assets')"
        >
          <span class="tv">{{ assetCount }}</span>
          <span class="tk">资产</span>
        </button>
        <span class="tally-sep" aria-hidden="true" />
        <button
          class="tally-item"
          type="button"
          :class="{ live: pubs.length > 0 }"
          title="查看发布记录"
          @click="switchTab('pubs')"
        >
          <span class="tv">{{ pubs.length }}</span>
          <span class="tk">已发布</span>
          <span v-if="pubSummary.views || pubSummary.interactions" class="tk2">
            播放 {{ fmtQty(pubSummary.views) }} · 互动
            {{ fmtQty(pubSummary.interactions) }}</span
          >
        </button>
      </div>

      <!-- 待审阅是唯一需要打断的状态：有件才出现，没件不占行 -->
      <div v-if="waitingRuns.length" class="attention" role="status">
        <Icon name="clock" :size="14" />
        <span> {{ waitingRuns.length }} 个运行等你审阅放行 </span>
        <button class="btn sm" @click="gotoRuns('waiting')">去审阅</button>
      </div>

      <div
        v-if="project.brief"
        ref="briefEl"
        class="brief muted"
        :class="{ clamped: !briefExpanded }"
      >
        {{ project.brief }}
      </div>
      <button
        v-if="briefTruncated"
        class="brief-more"
        type="button"
        @click="briefExpanded = !briefExpanded"
      >
        {{ briefExpanded ? '收起' : '展开全文' }}
      </button>

      <!-- 下一步建议（服务端规则引擎，≤3 条；run 终态自动重拉） -->
      <NextStepsBar :project-id="projectId" />

      <!-- 一句话任务：自然语言 → 结构化 run 输入候选（只解析，启动仍走既有表单与闸） -->
      <OneLinerPanel :project-id="projectId" @seed="onOneLinerSeed" />

      <!-- 另两种发起方式：一次最多上百个 run / 交给自主循环，都比单条启动重一档，故不并进页头 -->
      <div class="launch-more">
        <span class="lm-k muted">批量发起</span>
        <button class="btn sm" @click="showBatch = true">
          <Icon name="bolt" :size="13" /> 批量运行
        </button>
        <button
          class="btn sm"
          title="一句话目标交给自主循环，由模型自行选工具并交付终态产物"
          @click="showAgentLoop = true"
        >
          <Icon name="wand" :size="13" /> 自主循环
        </button>
      </div>

      <!-- 页内 Tab（?tab= 深链接） -->
      <div class="tabs" role="tablist" aria-label="项目分区">
        <button
          v-for="t in TABS"
          :id="`ptab-${t.key}`"
          :key="t.key"
          class="tab"
          role="tab"
          :aria-selected="activeTab === t.key"
          :class="{ on: activeTab === t.key }"
          @click="switchTab(t.key)"
        >
          <Icon :name="t.icon" :size="13" :strokeWidth="1.8" />
          {{ t.label }}
          <span class="cnt">{{ cntOf(t.key) }}</span>
        </button>
      </div>

      <!-- 运行 -->
      <RunsPanel :s="s" />

      <!-- 资产 -->
      <AssetsPanel :s="s" />

      <!-- 发布 -->
      <PubsPanel :s="s" />
    </template>

    <!-- 启动 run（剧集「起作」预选项目模板 + 预填 episode_number；一句话任务带模板与解析输入） -->
    <RunFormModal
      v-if="showRunForm"
      :project-id="projectId"
      :initial-template-key="runFormTplKey"
      :default-template-key="defaultTplKey"
      :prefill-input="runFormPrefill"
      @done="onRunCreated"
      @close="closeRunForm"
    />

    <!-- 自主循环 -->
    <AgentLoopDialog
      v-if="showAgentLoop"
      :project-id="projectId"
      @done="showAgentLoop = false"
      @close="showAgentLoop = false"
    />

    <!-- 添加素材（上传 / URL 抓取两条通道同一个弹窗） -->
    <AddAssetModal :s="s" />

    <!-- 批量创建 -->
    <BatchFormModal
      v-if="showBatch"
      :project-id="projectId"
      :default-template-key="defaultTplKey"
      @done="onBatchCreated"
      @close="showBatch = false"
    />

    <!-- 编辑项目 -->
    <ProjectFormModal
      v-if="showEdit && project"
      :project="project"
      @done="onEdited"
      @close="showEdit = false"
    />

    <!-- 危险操作：归档 / 彻底删除 -->
    <ProjectDangerModal
      v-if="showDanger && project"
      :project="project"
      @archived="onDeleted"
      @purged="onDeleted"
      @close="showDanger = false"
    />

    <!-- 标记发布 / 编辑回填 -->
    <PublishModal
      v-if="showPublish"
      :project-id="projectId"
      :asset-options="assets.map((a) => ({ id: a.id, name: a.name }))"
      :publication="editingPub"
      @done="onPubSaved"
      @close="showPublish = false"
    />
  </div>
</template>

<style scoped>
.project-stage-nav {
  margin-bottom: 14px;
}

/* ---------- 计数条 ---------- */
.tally {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  margin: 0 0 12px;
  padding: 7px 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
}

.tally-item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 9px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font: inherit;
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s;
}

.tally-item:hover {
  background: var(--hover);
}

.tv {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* 零值退到三级灰：没有的事不该和有的事争眼球 */
.tk {
  font-size: 12.5px;
  color: var(--text-3);
}

.tally-item.live .tv {
  color: var(--text);
}

.tally-item.live .tk {
  color: var(--text-2);
}

.tally-item.warn .tv,
.tally-item.warn .tk {
  color: var(--warn);
}

.tk2 {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.tally-sep {
  flex: none;
  width: 1px;
  height: 16px;
  background: var(--border);
}

/* ---------- 待审阅提示条 ---------- */
.attention {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 0 0 12px;
  padding: 8px 12px;
  border: 1px solid rgb(245 158 11 / 35%);
  border-radius: 10px;
  background: var(--warn-weak);
  color: var(--warn);
  font-size: 12.5px;
}

.attention .btn {
  margin-left: auto;
}

/* ---------- 项目简介 ---------- */
.brief {
  margin: 0 0 4px;
  font-size: 13px;
  line-height: 1.6;
  /* 简介长度服务端不设上限，不夹紧就会把首屏整段吃掉 */
  overflow-wrap: anywhere;
}

.brief.clamped {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}

.brief-more {
  margin: 0 0 12px;
  padding: 0;
  border: none;
  background: none;
  color: var(--accent-h);
  font-size: 12px;
  cursor: pointer;
}

/* ---------- 批量发起 ---------- */
.launch-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: -6px 0 14px;
  padding-left: 2px;
}

.lm-k {
  font-size: 12px;
}

/* ---------- 页内 Tab（全局原语 .tabs / .tab / .cnt，此处仅补间距） ---------- */
.tabs {
  margin: 0 0 14px;
}

@media (prefers-reduced-motion: reduce) {
  .tally-item {
    transition: none;
  }
}
</style>
