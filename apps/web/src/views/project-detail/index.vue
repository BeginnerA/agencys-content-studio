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
import OneLinerPanel from '../../components/project/OneLinerPanel.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import SeriesBoard from '../../components/project/SeriesBoard.vue'
import { fmtQty, projectStatusMeta } from '../../lib/format'
import { projectGenreText } from '../../lib/scene'
import { version as appVersion } from '../../../../../package.json'
import { useProjectDetailPage } from './use-project-detail'
import RunsPanel from './RunsPanel.vue'
import AssetsPanel from './AssetsPanel.vue'
import PubsPanel from './PubsPanel.vue'
import AddAssetModal from './AddAssetModal.vue'
import AgentLoopDialog from './AgentLoopDialog.vue'
import ProjectRail from './ProjectRail.vue'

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
  seriesRef,
  onStartEpisode,
  finalVideo,
} = s

const statusMeta = computed(() =>
  projectStatusMeta(project.value?.status ?? ''),
)

/** 页头标签：体裁 + 前 2 个标签（长标签由 flex 折行，不截断信息） */
const headerTags = computed(() => (project.value?.tags ?? []).slice(0, 2))

/** 从最近成片反推的时长/画质档（无成片不显示，不按模板默认猜） */
const videoChips = computed(() => {
  const v = finalVideo.value
  if (!v) return []
  const out: string[] = []
  if (v.duration) out.push(`${Math.round(v.duration)}s`)
  if (v.width && v.height) {
    const short = Math.min(v.width, v.height)
    const tiers = [360, 480, 720, 1080, 1440, 2160]
    out.push(tiers.includes(short) ? `${short}p` : `${v.width}×${v.height}`)
  }
  return out
})

// 页头只留一枚主动作；管理动作收进溢出菜单，避免把跳转/编辑/危险操作平铺成同级按钮
const headerMenu = computed<ActionMenuItem[]>(() => [
  {
    id: 'edit',
    label: '编辑项目信息',
    icon: 'pencil',
    detail: '名称、简介、默认模板与标签',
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
  <div class="pd-page">
    <ProjectStageNav :project-id="projectId" :stage="null" home-to-list />

    <div v-if="coreErr && !project" class="err-text">{{ coreErr }}</div>
    <div v-if="coreLoading && !project" class="empty">加载中…</div>

    <template v-if="project">
      <!-- 项目头：标题 + 状态 + 默认模板；右侧主动作与管理，其下标签胶囊 -->
      <div class="pd-head">
        <div class="pd-head-l">
          <div class="pd-title-row">
            <h1>{{ project.name }}</h1>
            <span class="badge pd-status" :class="statusMeta.cls">
              {{ statusMeta.text }}
            </span>
          </div>
          <div class="pd-sub">
            默认模板：<span>{{
              defaultTplKey ? tplName(defaultTplKey) : '未绑定模板'
            }}</span>
          </div>
        </div>
        <div class="pd-head-r">
          <div class="pd-actions">
            <button class="btn primary pd-start" @click="showRunForm = true">
              <Icon name="bolt" :size="14" /> 启动流水线
            </button>
            <ActionMenu
              label="管理"
              icon="sliders"
              :items="headerMenu"
              align="end"
            />
          </div>
          <div class="pd-chips">
            <span class="mchip">{{ projectGenreText(project.genre) }}</span>
            <span v-for="t in headerTags" :key="t" class="mchip" :title="t">{{
              t
            }}</span>
            <span v-for="c in videoChips" :key="c" class="mchip">{{ c }}</span>
          </div>
        </div>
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

      <!-- 计数条：数字即入口；右侧挂批量运行与自主循环（量级比单条启动重一档） -->
      <div class="tally">
        <div class="tally-items">
          <button
            class="tally-item"
            type="button"
            :class="{ live: runningCount > 0 }"
            title="按「进行中」查看运行"
            @click="gotoRuns('active')"
          >
            <span class="tdot ok" aria-hidden="true" />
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
            <span class="tdot warn" aria-hidden="true" />
            <span class="tv">{{ waitingRuns.length }}</span>
            <span class="tk">待审阅</span>
          </button>
          <span class="tally-sep" aria-hidden="true" />
          <button
            class="tally-item"
            type="button"
            :class="{ live: assetCount > 0 }"
            title="查看项目资产"
            @click="switchTab('assets')"
          >
            <Icon name="folder" :size="13" />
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
            <Icon name="send" :size="13" />
            <span class="tv">{{ pubs.length }}</span>
            <span class="tk">已发布</span>
            <span
              v-if="pubSummary.views || pubSummary.interactions"
              class="tk2"
            >
              播放 {{ fmtQty(pubSummary.views) }} · 互动
              {{ fmtQty(pubSummary.interactions) }}</span
            >
          </button>
        </div>
        <div class="tally-actions">
          <button class="btn sm tally-btn" @click="showBatch = true">
            <Icon name="layers" :size="13" /> 批量运行
          </button>
          <button
            class="btn sm tally-btn"
            title="一句话目标交给自主循环，由模型自行选工具并交付终态产物"
            @click="showAgentLoop = true"
          >
            <Icon name="refresh" :size="13" /> 自主循环
          </button>
        </div>
      </div>

      <!-- 页内 Tab：默认运行总览不占行；进入资产/发布分区时露出返回入口 -->
      <div
        v-show="activeTab !== 'runs'"
        class="tabs"
        role="tablist"
        aria-label="项目分区"
      >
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

      <!-- 内容区：整页定高后只有这一层滚动，页头/计数条/页脚常驻 -->
      <div class="pd-body">
        <!-- 总控台双栏：左 = 一句话任务 + 批次与运行；右 = 最近成片 / 下一步建议 / 项目费用 -->
        <div v-show="activeTab === 'runs'" class="pd-grid">
          <div class="pd-main">
            <!-- 一句话任务：自然语言 → 结构化 run 输入候选（只解析，启动仍走既有表单与闸） -->
            <OneLinerPanel :project-id="projectId" @seed="onOneLinerSeed" />
            <!-- 运行 -->
            <RunsPanel :s="s" />
            <!-- 剧集地图（一项目一剧；起作直达 run 表单并预填集号） -->
            <SeriesBoard
              ref="seriesRef"
              :project-id="projectId"
              @start-episode="onStartEpisode"
            />
          </div>
          <ProjectRail :s="s" />
        </div>

        <!-- 资产（全量管理面板） -->
        <AssetsPanel :s="s" />

        <!-- 发布 -->
        <PubsPanel :s="s" />
      </div>

      <!-- 页脚：项目归属与版本读数 -->
      <footer class="pd-foot">
        <div class="pf-l">
          <span class="pf-name">{{ project.name }}</span>
          <span class="pf-meta">{{
            defaultTplKey ? tplName(defaultTplKey) : '未绑定模板'
          }}</span>
          <span class="pf-sep" aria-hidden="true" />
          <span class="pf-meta">v{{ appVersion }}</span>
          <span class="pf-meta">{{ assetCount }} 资产</span>
        </div>
      </footer>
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
/* 整页收进一屏：定高 + 下限（与制作资产库、项目列表同一形状，不拿视口高度当开关——
   硬闸门是断崖，视口差 1px 就从「内容区内部滚」整页退回「滚动条在全局」，而 1080p 屏
   125%～175% 缩放的 CSS 视口高实测落在 520～770px）。下限之上整页不动、滚动只落在 .pd-body；
   低于下限只溢出那段差值由 .main 承接（此时页脚靠 sticky 继续钉住）。
   500 = 常驻区块实测 256（运行页签：阶段导航 55 + 页头 69 + 简介 32 + 计数条 71 + 页脚 29）
   到 305（资产/发布页签多出 Tab 栏 49）+ 内容窗至少放得下一块面板的头与两三行。
   44 = 布局层 .main 的上下内边距，页面滚动真源仍是它 */
.pd-page {
  display: flex;
  flex-direction: column;
  height: calc(100dvh - 44px);
  min-height: 500px;
}

/* 弹性列里默认 flex-shrink: 1，装不下时会先把常驻区块逐条压扁、内容照样溢出；
   常驻区块不参与伸缩，余量整块让给内容区 */
.pd-page > :not(.pd-body) {
  flex: none;
}

/* ---------- 项目头 ---------- */
.pd-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 20px;
}

.pd-head-l {
  min-width: 0;
}

.pd-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.pd-title-row h1 {
  margin: 0;
  font-size: 32px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.2px;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pd-status {
  flex: none;
}

.pd-sub {
  margin-top: 6px;
  color: var(--text-3);
  font-size: 12.5px;
}

.pd-sub span {
  color: var(--text-2);
}

.pd-head-r {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  margin-left: auto;
}

.pd-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pd-start {
  padding: 9px 18px;
  border-radius: 10px;
  font-weight: 600;
}

.pd-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.mchip {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
}

/* ---------- 项目简介 ---------- */
.brief {
  margin: 8px 0 4px;
  font-size: 12.5px;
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
  margin: 0 0 8px;
  padding: 0;
  border: none;
  background: none;
  color: var(--accent-h);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

/* ---------- 计数条 ---------- */
.tally {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 10px 0 14px;
  padding: 8px 12px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
}

.tally-items {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
}

.tally-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.tally-btn {
  padding: 5px 12px;
  border-radius: 8px;
}

.tally-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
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

.tally-item .ic {
  color: var(--text-3);
}

.tdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}

.tdot.ok {
  background: var(--ok);
}

.tdot.warn {
  background: var(--warn);
}

.tv {
  font-size: 17px;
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

/* ---------- 页内 Tab（仅非总览分区可见） ---------- */
.tabs {
  margin: 0 0 14px;
}

/* ---------- 内容区（三个分区共享一条滚动契约） ---------- */
/* 只写 overflow-y 时 overflow-x 会被提升为 auto，凭多出的横向余量凭空长出一条滚动条，故显式关掉。
   滚动条槽宽 10px 且真占位：滚动区外扩进 .main 的内边距再补同宽右内边距，
   面板宽度与不外扩时逐位一致，轨道挪进内边距区、不再紧贴面板右缘 */
.pd-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  margin-right: -10px;
  padding-right: 10px;
}

/* ---------- 双栏总览 ---------- */
.pd-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr);
  gap: 16px;
  align-items: start;
}

.pd-main {
  min-width: 0;
}

/* ---------- 页脚 ---------- */
/*
 * 常驻在可用区底边：正常档页面定高、内容区自己滚，页脚本来就在末位；
 * 视口低于下限退回整页滚动时由 sticky 继续钉住，项目归属与版本读数不脱离视线。
 * 负 bottom 抵消 .main 的 22px 下内边距（sticky 基准在内容框，留 0 会在条下方透出一条滚动内容）；
 * 同宽的 padding-bottom 把文字抬回条内不被屏幕下缘裁掉，margin-bottom 再把这段盒子让给底边、
 * 让条面一直铺到屏幕下缘（扣掉的高度由弹性列按剩余空间结算）。
 */
.pd-foot {
  position: sticky;
  bottom: -22px;
  z-index: 3;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  margin-bottom: -22px;
  padding: 10px 2px 22px;
  border-top: 1px solid var(--border);
  background: rgb(10 14 25 / 94%);
  backdrop-filter: blur(6px);
  color: var(--text-3);
  font-size: 12px;
}

.pf-l {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pf-name {
  color: var(--text);
  font-weight: 600;
}

.pf-sep {
  width: 1px;
  height: 12px;
  background: var(--border-strong);
}

@media (max-width: 1080px) {
  .pd-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .pd-head-r {
    align-items: flex-start;
    margin-left: 0;
  }

  .pd-chips {
    justify-content: flex-start;
  }
}

/* 矮屏档：常驻区块不参与压缩就会逐像素吃掉内容区，这里省下的每一像素都落在滚动窗上。
   1366×768 与 1080p 屏放大缩放的笔记本是本页的最小目标屏，标题、计数条与条间距按档收 */
@media (max-height: 720px) {
  .pd-title-row h1 {
    font-size: 24px;
  }
  .pd-sub {
    margin-top: 3px;
  }
  .brief {
    margin: 6px 0 2px;
  }
  .tally {
    margin: 6px 0 10px;
    padding: 5px 10px;
  }
  .tv {
    font-size: 15px;
  }
  .tabs {
    margin-bottom: 10px;
  }
  .pd-foot {
    padding-top: 7px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tally-item {
    transition: none;
  }
}
</style>
