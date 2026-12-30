<script setup lang="ts">
/**
 * 剪辑阶段页：按集定位带合成步骤的运行，展示镜头序列轨、合成配置、成片预览与导出。
 * 只做「按镜头序列的合成台」，不提供自由时间轴多轨编辑；重排 / 增删镜头去分镜阶段。
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import ShotSfxModal from '../../components/shot/ShotSfxModal.vue'
import { timelineApi } from '../../lib/api'
import { runStatus } from '../../lib/format'
import { episodeStatus, useStageData } from './use-stage-data'
import { useEditStage } from './use-edit-stage'
import StageEpisodeBar from './StageEpisodeBar.vue'
import EditPreview from './EditPreview.vue'
import EditComposePanel from './EditComposePanel.vue'
import EditShotTrack from './EditShotTrack.vue'
import EditExportPanel from './EditExportPanel.vue'

const {
  projectId,
  project,
  series,
  episodes,
  loading,
  loaded,
  err,
  load,
  episodeId,
  selectedEpisode,
  missingEpisode,
  selectEpisode,
} = useStageData()

const {
  runDetail,
  runId,
  runSource,
  runLoading,
  runErr,
  board,
  boardLoading,
  boardErr,
  config,
  easyChain,
  bgm,
  sfxItems,
  sfxMap,
  configLoading,
  configErr,
  runAssets,
  assetsErr,
  finalVideos,
  subtitleAssets,
  hasFinalVideo,
  editExFormats,
  editExBusy,
  notice,
  actionErr,
  savingCfg,
  recomposing,
  sfxShotId,
  active,
  editable,
  composeStepKey,
  composeInfo,
  shots,
  transition,
  transitionDuration,
  saveTransition,
  recompose,
  exportExchange,
  openSfx,
  closeSfx,
  onSfxChanged,
  onSettingsChanged,
  onAssetsChanged,
  onReworkApplied,
  refreshAssets,
  reload,
} = useEditStage({ projectId, selectedEpisode })

const selectedStatus = computed(() =>
  selectedEpisode.value ? episodeStatus(selectedEpisode.value) : null,
)
const runStatusView = computed(() =>
  runDetail.value ? runStatus(runDetail.value.run.status) : null,
)
const storyboardLink = computed(() => {
  const query: Record<string, string> = {}
  if (episodeId.value != null) query.episode = String(episodeId.value)
  return { path: `/projects/${projectId.value}/storyboard`, query }
})
const extrasErr = computed(() => configErr.value || assetsErr.value)
const activeSfxShotId = computed(() => sfxShotId.value ?? '')
const sfxBound = computed(() =>
  sfxShotId.value ? (sfxMap.value[sfxShotId.value] ?? null) : null,
)

async function refresh(): Promise<void> {
  await load()
  await reload()
}

const router = useRouter()
const multiBusy = ref(false)
const multiErr = ref('')

async function importToTimeline(): Promise<void> {
  const rid = runId.value
  if (rid == null || multiBusy.value) return
  multiBusy.value = true
  multiErr.value = ''
  try {
    const r = await timelineApi.fromRun(projectId.value, {
      runId: rid,
      episodeId: selectedEpisode.value?.id ?? null,
    })
    await router.push(`/projects/${projectId.value}/timeline/${r.document.id}`)
  } catch (e) {
    multiErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    multiBusy.value = false
  }
}
</script>

<template>
  <div class="stage-page">
    <ProjectStageNav
      :project-id="projectId"
      stage="edit"
      :episode="episodeId"
    />

    <div class="page-h">
      <div class="stage-h-left">
        <h1>{{ project?.name || '项目' }}</h1>
        <span class="stage-tag">剪辑</span>
        <span v-if="series" class="muted stage-sub">
          {{ series.name }} · 共 {{ episodes.length }} 集
        </span>
        <span v-else-if="loaded" class="muted stage-sub">尚未建立剧集</span>
      </div>
      <div class="stage-h-actions">
        <RouterLink
          class="btn sm"
          :to="`/projects/${projectId}/timeline`"
          title="打开多轨剪辑文档列表"
        >
          <Icon name="layers" :size="14" /> 多轨剪辑
        </RouterLink>
        <button
          v-if="runId"
          type="button"
          class="btn sm primary"
          :disabled="multiBusy"
          title="把本运行成片的时间轴导入为可编辑的多轨剪辑文档并打开"
          @click="importToTimeline"
        >
          <Icon name="layers" :size="14" />
          {{ multiBusy ? '导入中…' : '导入多轨剪辑' }}
        </button>
        <button
          type="button"
          class="btn sm quiet"
          :disabled="loading || runLoading || boardLoading"
          @click="refresh"
        >
          <Icon name="refresh" :size="14" />
          {{ loading || runLoading || boardLoading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <div v-if="multiErr" class="stage-err" role="alert">
      <Icon name="alert" :size="14" /> {{ multiErr }}
    </div>

    <div v-if="err && loaded" class="stage-err" role="alert">
      <Icon name="alert" :size="14" /> {{ err }}
      <button type="button" class="btn sm quiet" @click="refresh">重试</button>
    </div>

    <div v-if="loading && !loaded" class="panel stage-state">
      <Icon name="clock" :size="18" />
      <span>正在加载项目与剧集…</span>
    </div>

    <div v-else-if="err && !loaded" class="panel stage-state bad" role="alert">
      <Icon name="alert" :size="20" />
      <div>
        <h3>项目加载失败</h3>
        <p class="err-text">{{ err }}</p>
      </div>
      <button type="button" class="btn sm" @click="refresh">重试</button>
    </div>

    <template v-else-if="projectId <= 0">
      <div class="panel stage-state">
        <Icon name="alert" :size="20" />
        <span>项目编号无效，请从项目列表重新进入。</span>
        <RouterLink class="btn sm" to="/">项目列表</RouterLink>
      </div>
    </template>

    <template v-else-if="loaded && !series">
      <div class="panel stage-state empty">
        <span class="stage-empty-icon"><Icon name="film" :size="22" /></span>
        <div>
          <h3>该项目尚未建立剧集</h3>
          <p class="muted">
            在项目总览的剧集面板中创建剧集并启动流水线后，这里会按集展示剪辑与成片。
          </p>
        </div>
        <RouterLink class="btn" :to="`/projects/${projectId}`">
          <Icon name="arrow-left" :size="14" /> 去项目总览
        </RouterLink>
      </div>
    </template>

    <template v-else-if="series">
      <StageEpisodeBar
        :episodes="episodes"
        :selected-id="episodeId"
        @select="selectEpisode"
      />

      <div v-if="missingEpisode" class="panel stage-state empty">
        <Icon name="alert" :size="22" />
        <div>
          <h3>找不到所选剧集</h3>
          <p class="muted">链接中的剧集可能已删除，或不属于当前项目。</p>
        </div>
        <button type="button" class="btn sm" @click="selectEpisode(null)">
          查看剧集总览
        </button>
      </div>

      <section v-else-if="!selectedEpisode" class="panel stage-card">
        <div class="stage-card-h">
          <div class="stage-card-title">
            <h2>选择剧集</h2>
            <span class="badge">{{ episodes.length }} 集</span>
          </div>
          <span class="muted">
            按集查看镜头序列、合成配置、成片预览与导出。
          </span>
        </div>

        <div v-if="!episodes.length" class="stage-inline-empty">
          <Icon name="film" :size="18" />
          <div>
            <strong>还没有分集</strong>
            <p class="muted">
              在项目总览的剧集面板中新增分集并启动流水线后，这里会列出每集的最新运行入口。
            </p>
          </div>
        </div>
        <div v-else class="ep-list">
          <button
            v-for="ep in episodes"
            :key="ep.id"
            type="button"
            class="ov-ep"
            @click="selectEpisode(ep.id)"
          >
            <span class="ov-ep-no">第 {{ ep.number }} 集</span>
            <span class="ov-ep-title">{{ ep.title || '未命名' }}</span>
            <span class="badge" :class="episodeStatus(ep).cls">
              {{ episodeStatus(ep).text }}
            </span>
            <span class="ov-ep-run" :class="{ none: ep.latestRunId == null }">
              {{
                ep.latestRunId != null ? `运行 #${ep.latestRunId}` : '暂无运行'
              }}
            </span>
            <Icon name="chevron-right" :size="14" />
          </button>
        </div>
      </section>

      <template v-else>
        <section class="panel stage-card">
          <div class="stage-card-h">
            <div class="stage-card-title">
              <h2>
                第 {{ selectedEpisode.number }} 集<template
                  v-if="selectedEpisode.title"
                >
                  · {{ selectedEpisode.title }}</template
                >
              </h2>
              <span
                v-if="selectedStatus"
                class="badge"
                :class="selectedStatus.cls"
              >
                {{ selectedStatus.text }}
              </span>
              <span
                v-if="selectedEpisode.latestRunId != null"
                class="muted mono"
              >
                最新运行 #{{ selectedEpisode.latestRunId }}
              </span>
              <span v-else class="muted">暂无运行</span>
            </div>
            <div class="stage-card-actions">
              <button
                type="button"
                class="btn sm quiet"
                @click="selectEpisode(null)"
              >
                剧集总览
              </button>
              <RouterLink class="btn sm quiet" :to="storyboardLink">
                <Icon name="pencil" :size="13" /> 查看本集分镜
              </RouterLink>
            </div>
          </div>

          <div v-if="runLoading" class="stage-inline-state">
            <Icon name="clock" :size="16" /> 正在定位本集剪辑运行与合成步骤…
          </div>
          <div v-else-if="runErr" class="stage-inline-state bad" role="alert">
            <Icon name="alert" :size="16" />
            <span class="err-text">{{ runErr }}</span>
            <button type="button" class="btn sm quiet" @click="refresh">
              重试
            </button>
          </div>
          <div v-else-if="!runDetail" class="stage-inline-empty">
            <Icon name="clock" :size="18" />
            <div>
              <strong>该集尚无可用剪辑运行</strong>
              <p class="muted">
                在项目总览启动该集流水线，并确保模板包含合成步骤后，这里会按镜头序列展示合成与成片。
              </p>
            </div>
            <RouterLink class="btn sm" :to="`/projects/${projectId}`">
              <Icon name="flow" :size="13" /> 去项目总览启动
            </RouterLink>
          </div>
        </section>

        <template v-if="runDetail && runId != null">
          <section class="panel sb-runbar">
            <div class="stage-card-h">
              <div class="stage-card-title">
                <h2><Icon name="film" :size="15" /> 剪辑台</h2>
                <span class="badge">运行 #{{ runId }}</span>
                <span
                  v-if="runStatusView"
                  class="badge"
                  :class="runStatusView.cls"
                >
                  {{ runStatusView.text }}
                </span>
                <span v-if="shots.length" class="muted sb-source">
                  共 {{ shots.length }} 镜 · {{ finalVideos.length }} 份成片
                </span>
                <span
                  v-if="runSource === 'fallback'"
                  class="muted sb-source"
                  title="该集最新运行没有合成步骤，已回退到本集其它可用运行"
                >
                  最新运行无合成步骤 · 已回退到本集可用运行
                </span>
              </div>
              <div class="stage-card-actions">
                <RouterLink class="btn sm quiet" :to="storyboardLink">
                  <Icon name="pencil" :size="13" /> 去分镜阶段
                </RouterLink>
                <RouterLink class="btn sm quiet" :to="`/runs/${runId}`">
                  <Icon name="play_circle" :size="13" /> 打开运行详情
                </RouterLink>
              </div>
            </div>

            <div v-if="notice" class="sb-notice" role="status">
              <Icon name="check" :size="12" /> {{ notice }}
            </div>
            <div v-if="actionErr" class="stage-err" role="alert">
              <Icon name="alert" :size="14" /> {{ actionErr }}
            </div>
            <div v-if="extrasErr" class="stage-err" role="alert">
              <Icon name="alert" :size="14" /> {{ extrasErr }}
              <button type="button" class="btn sm quiet" @click="refresh">
                重试
              </button>
            </div>
          </section>

          <div class="ed-grid">
            <EditPreview
              :run-id="runId"
              :assets="runAssets"
              :run="runDetail.run"
              :steps="runDetail.steps"
            />
            <EditComposePanel
              :run-id="runId"
              :project-id="projectId"
              :config="config"
              :easy-chain="easyChain"
              :bgm="bgm"
              :sfx-count="sfxItems.length"
              :compose-info="composeInfo"
              :step-key="composeStepKey ?? undefined"
              :active="active"
              :editable="editable"
              :recomposing="recomposing"
              :saving-cfg="savingCfg"
              :config-loading="configLoading"
              :has-final-video="hasFinalVideo"
              :run-assets="runAssets"
              :transition="transition"
              :transition-duration="transitionDuration"
              @save-transition="saveTransition"
              @recompose="recompose"
              @settings-changed="onSettingsChanged"
              @assets-changed="onAssetsChanged"
              @rework-applied="onReworkApplied"
            />
          </div>

          <section v-if="boardLoading && !board" class="panel ed-track-card">
            <div class="stage-inline-state">
              <Icon name="clock" :size="16" /> 正在读取镜头序列…
            </div>
          </section>
          <section v-else-if="boardErr && !board" class="panel ed-track-card">
            <div class="stage-inline-state bad" role="alert">
              <Icon name="alert" :size="16" />
              <span class="err-text">{{ boardErr }}</span>
              <button type="button" class="btn sm quiet" @click="refresh">
                重试
              </button>
            </div>
          </section>
          <EditShotTrack
            v-else
            :shots="shots"
            :transition="transition"
            :transition-duration="transitionDuration"
            :sfx-map="sfxMap"
            :active="active"
            :easy-chain="easyChain"
            :can-operate="editable"
            @open-sfx="openSfx"
          />

          <EditExportPanel
            :run-id="runId"
            :final-videos="finalVideos"
            :subtitle-assets="subtitleAssets"
            :edit-ex-formats="editExFormats"
            :edit-ex-busy="editExBusy"
            :active="active"
            :editable="editable"
            @export-exchange="exportExchange"
            @refresh="refreshAssets"
          />
        </template>
      </template>
    </template>

    <ShotSfxModal
      v-if="sfxShotId && runId != null && !easyChain"
      :run-id="runId"
      :project-id="projectId"
      :shot-id="activeSfxShotId"
      :bound="sfxBound"
      @close="closeSfx"
      @changed="onSfxChanged"
    />
  </div>
</template>

<style scoped>
.stage-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.stage-page .page-h {
  margin-bottom: 0;
}

.stage-h-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}

.stage-h-left h1 {
  margin: 0;
}

.stage-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-weak);
  border: 1px solid rgb(99 102 241 / 40%);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 600;
}

.stage-sub {
  font-size: 12px;
}

.stage-h-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.stage-err {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border: 1px solid rgb(239 68 68 / 38%);
  border-radius: 10px;
  background: var(--bad-weak);
  font-size: 12.5px;
}

.stage-state {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 20px 18px;
  color: var(--text-2);
}

.stage-state.bad {
  border-color: rgb(239 68 68 / 38%);
}

.stage-state.empty {
  align-items: flex-start;
}

.stage-state h3 {
  margin: 0 0 4px;
  font-size: 14px;
  color: var(--text);
}

.stage-state p {
  margin: 0;
  font-size: 12.5px;
  max-width: 560px;
  line-height: 1.6;
}

.stage-empty-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 12px;
  background: var(--chip-bg);
  color: var(--text-2);
}

.stage-card,
.sb-runbar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
}

.ed-track-card {
  padding: 14px 16px;
}

.ed-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}

.stage-card-h {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  flex-wrap: wrap;
}

.stage-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.stage-card-title h2 {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 15px;
}

.stage-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.stage-inline-empty {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  color: var(--text-2);
}

.stage-inline-empty strong {
  display: block;
  margin-bottom: 3px;
  color: var(--text);
  font-size: 13px;
}

.stage-inline-empty p {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
}

.stage-inline-state {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 14px;
  color: var(--text-2);
  font-size: 12.5px;
}

.stage-inline-state.bad {
  border: 1px solid rgb(239 68 68 / 38%);
  border-radius: 10px;
  background: var(--bad-weak);
}

.ep-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ov-ep {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s;
}

.ov-ep:hover {
  background: var(--hover);
  border-color: var(--border-strong);
}

.ov-ep-no {
  flex: none;
  min-width: 54px;
  font-size: 12px;
  font-weight: 600;
}

.ov-ep-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
  font-size: 12.5px;
}

.ov-ep-run {
  flex: none;
  font-size: 11.5px;
  color: var(--text-2);
}

.ov-ep-run.none {
  color: var(--text-3);
}

.ov-ep > :last-child {
  flex: none;
  color: var(--text-3);
}

.sb-source {
  font-size: 11.5px;
}

.sb-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
}

@media (max-width: 980px) {
  .ed-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .ov-ep-run {
    display: none;
  }
}

@media (pointer: coarse), (max-width: 600px) {
  .ov-ep {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ov-ep {
    transition: none;
  }
}
</style>
