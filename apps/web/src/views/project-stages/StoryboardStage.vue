<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import ShotBoard from '../../components/shot/board/index.vue'
import StoryboardEditor from '../../components/shot/storyboard-editor/index.vue'
import { runStatus } from '../../lib/format'
import { episodeStatus, useStageData } from './use-stage-data'
import { useStoryboardStage } from './use-storyboard-stage'
import StageEpisodeBar from './StageEpisodeBar.vue'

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
  stepErr,
  candidateSteps,
  selectedStep,
  selectedStepKey,
  stepBoard,
  active,
  canEditStoryboard,
  notice,
  editorOpen,
  editorKey,
  boardEpoch,
  boardLoading,
  stepIsStoryboard,
  selectStep,
  openEditor,
  closeEditor,
  onEditorSaved,
  onBoardChanged,
  reload,
} = useStoryboardStage({ projectId, selectedEpisode })

const selectedStatus = computed(() =>
  selectedEpisode.value ? episodeStatus(selectedEpisode.value) : null,
)
const runStatusView = computed(() =>
  runDetail.value ? runStatus(runDetail.value.run.status) : null,
)
const scriptLink = computed(() => {
  const id = selectedEpisode.value?.id
  const query: Record<string, string> = {}
  if (id != null) query.episode = String(id)
  return { path: `/projects/${projectId.value}/script`, query }
})
const selectedStepErr = computed(() => {
  const key = selectedStepKey.value
  return key ? (stepErr.value[key] ?? '') : ''
})
const editDisabled = computed(
  () =>
    !canEditStoryboard.value ||
    editorOpen.value ||
    !stepBoard.value?.shots.length,
)
const editTitle = computed(() => {
  if (editorOpen.value) return '编辑器已展开'
  if (active.value) return 'run 执行中，完成后再编辑分镜'
  const board = stepBoard.value
  if (!board) return '正在读取分镜'
  if (!board.repairable.ok) return board.repairable.reason ?? '当前分镜不可返修'
  if (!board.shots.length) return '当前分镜为空，无可编辑镜头'
  return '展开分镜编辑器（增删 / 改字段 / 拖拽重排，不触发生成）'
})

async function refresh(): Promise<void> {
  await load()
  await reload()
}

async function refreshBoard(): Promise<void> {
  await reload()
}
</script>

<template>
  <div class="stage-page">
    <ProjectStageNav
      :project-id="projectId"
      stage="storyboard"
      :episode="episodeId"
    />

    <div class="page-h">
      <div class="stage-h-left">
        <h1>{{ project?.name || '项目' }}</h1>
        <span class="stage-tag">分镜</span>
        <span v-if="series" class="muted stage-sub">
          {{ series.name }} · 共 {{ episodes.length }} 集
        </span>
        <span v-else-if="loaded" class="muted stage-sub">尚未建立剧集</span>
      </div>
      <div class="stage-h-actions">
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
            在项目总览的剧集面板中创建剧集并启动流水线后，这里会按集展示分镜阶段。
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
            按集查看镜头序列、角色场景引用与首帧版本。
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
              <RouterLink class="btn sm quiet" :to="scriptLink">
                <Icon name="doc" :size="13" /> 查看本集剧本
              </RouterLink>
            </div>
          </div>

          <div v-if="runLoading" class="stage-inline-state">
            <Icon name="clock" :size="16" /> 正在定位本集运行与分镜步骤…
          </div>
          <div v-else-if="runErr" class="stage-inline-state bad" role="alert">
            <Icon name="alert" :size="16" />
            <span class="err-text">{{ runErr }}</span>
            <button type="button" class="btn sm quiet" @click="refreshBoard">
              重试
            </button>
          </div>
          <div v-else-if="!runDetail" class="stage-inline-empty">
            <Icon name="clock" :size="18" />
            <div>
              <strong>该集尚无可用运行</strong>
              <p class="muted">
                在项目总览启动该集流水线并产出运行后，这里会定位最新分镜步骤。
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
                <h2><Icon name="film" :size="15" /> 分镜工作台</h2>
                <span class="badge">运行 #{{ runId }}</span>
                <span
                  v-if="runStatusView"
                  class="badge"
                  :class="runStatusView.cls"
                >
                  {{ runStatusView.text }}
                </span>
                <span
                  v-if="runSource === 'fallback'"
                  class="muted sb-source"
                  title="该集最新运行没有分镜工作台步骤，已回退到本集其它可用运行"
                >
                  最新运行无分镜工作台 · 已回退到本集可用运行
                </span>
              </div>
              <div class="stage-card-actions">
                <RouterLink class="btn sm quiet" :to="`/runs/${runId}`">
                  <Icon name="play_circle" :size="13" /> 打开运行详情
                </RouterLink>
                <button
                  type="button"
                  class="btn sm primary"
                  :disabled="editDisabled"
                  :title="editTitle"
                  @click="openEditor"
                >
                  <Icon name="pencil" :size="13" /> 编辑分镜
                </button>
              </div>
            </div>

            <div v-if="candidateSteps.length" class="sb-steps-row">
              <span class="muted sb-steps-lb">镜头步骤</span>
              <div class="sb-steps">
                <button
                  v-for="s in candidateSteps"
                  :key="s.stepKey"
                  type="button"
                  class="sb-step"
                  :class="{
                    on: s.stepKey === selectedStepKey,
                    like: stepIsStoryboard(s.stepKey),
                  }"
                  :disabled="editorOpen"
                  :title="
                    editorOpen
                      ? '编辑中不可切换步骤（先保存或关闭编辑器）'
                      : stepIsStoryboard(s.stepKey)
                        ? '分镜步骤'
                        : '参考图/其它镜头步骤'
                  "
                  @click="selectStep(s.stepKey)"
                >
                  {{ s.title }}
                  <span v-if="stepIsStoryboard(s.stepKey)" class="sb-step-tag">
                    分镜
                  </span>
                </button>
              </div>
            </div>

            <div v-if="notice" class="sb-notice">
              <Icon name="check" :size="12" /> {{ notice }}
            </div>
          </section>

          <StoryboardEditor
            v-if="editorOpen && selectedStep && stepBoard"
            :key="editorKey"
            :run-id="runId"
            :step="selectedStep"
            :shots="stepBoard.shots"
            :can-operate="canEditStoryboard"
            @close="closeEditor"
            @saved="onEditorSaved"
          />

          <section class="panel sb-board-card">
            <div v-if="!stepBoard && boardLoading" class="stage-inline-state">
              <Icon name="clock" :size="16" /> 正在读取分镜…
            </div>
            <div
              v-else-if="!stepBoard && selectedStepErr"
              class="stage-inline-state bad"
              role="alert"
            >
              <Icon name="alert" :size="16" />
              <span class="err-text">{{ selectedStepErr }}</span>
              <button type="button" class="btn sm quiet" @click="refreshBoard">
                重试
              </button>
            </div>
            <div v-else-if="!selectedStep" class="stage-inline-empty">
              <Icon name="film" :size="18" />
              <div>
                <strong>该运行没有可用的分镜工作台步骤</strong>
                <p class="muted">
                  需要包含出图或出视频步骤且带镜头输入，才能在这里展示分镜。
                </p>
              </div>
            </div>
            <ShotBoard
              v-else-if="stepBoard && selectedStep && runId != null"
              :key="`${runId}:${selectedStepKey}:${boardEpoch}`"
              :run-id="runId"
              :project-id="projectId"
              :step="selectedStep"
              :active="active"
              @changed="onBoardChanged"
            />
          </section>
        </template>
      </template>
    </template>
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

.sb-board-card {
  padding: 14px 16px 16px;
}

.sb-board-card :deep(.wb) {
  margin-top: 0;
  border-top: none;
  padding-top: 0;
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

.stage-card-actions .btn,
.stage-inline-empty .btn {
  text-decoration: none;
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

.sb-steps-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sb-steps-lb {
  font-size: 11.5px;
}

.sb-steps {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.sb-step {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.sb-step:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--border-strong);
  color: var(--text);
}

.sb-step.on {
  border-color: rgb(99 102 241 / 60%);
  background: var(--accent-weak);
  color: var(--text);
  font-weight: 600;
}

.sb-step:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.sb-step-tag {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-3);
  font-size: 10px;
  font-weight: 500;
  line-height: 15px;
}

.sb-step.on .sb-step-tag,
.sb-step.like .sb-step-tag {
  color: var(--accent);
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

@media (max-width: 640px) {
  .ov-ep-run {
    display: none;
  }
}

@media (pointer: coarse), (max-width: 600px) {
  .ov-ep,
  .sb-step {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ov-ep,
  .sb-step {
    transition: none;
  }
}
</style>
