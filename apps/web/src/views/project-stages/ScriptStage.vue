<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import { assetApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { episodeStatus, errMsg, useStageData } from './use-stage-data'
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

const isEpisodeView = computed(() => episodeId.value != null)

const contentId = computed<number | null>(() => {
  if (episodeId.value != null) {
    return selectedEpisode.value ? selectedEpisode.value.contentAssetId : null
  }
  return series.value ? series.value.contentAssetId : null
})

const contentLabel = computed(() => {
  if (episodeId.value != null) {
    return selectedEpisode.value
      ? `第 ${selectedEpisode.value.number} 集正文`
      : '剧集正文'
  }
  return '剧集总览正文'
})

const text = ref('')
const textLoading = ref(false)
const textErr = ref('')
let textSeq = 0

async function loadText(): Promise<void> {
  const id = contentId.value
  const seq = ++textSeq
  textErr.value = ''
  if (id == null) {
    text.value = ''
    textLoading.value = false
    return
  }
  textLoading.value = true
  text.value = ''
  try {
    const res = await fetch(`/api/v1/assets/${id}/file`, { cache: 'no-store' })
    if (!res.ok) throw new Error(`正文读取失败（HTTP ${res.status}）`)
    const raw = await res.text()
    if (seq !== textSeq) return
    text.value = raw
  } catch (e) {
    if (seq !== textSeq) return
    textErr.value = errMsg(e)
  } finally {
    if (seq === textSeq) textLoading.value = false
  }
}

watch(contentId, () => void loadText(), { immediate: true })

async function refresh(): Promise<void> {
  if (!(await leaveEdit())) return
  await load()
  await loadText()
}

// ===== 正文编辑 =====
// 写面复用文本资产内容覆写（服务端按 purpose 白名单放行 script，并留 content_edits 痕迹）。
const editing = ref(false)
const draft = ref('')
const saving = ref(false)
const editErr = ref('')
const savedTip = ref('')

const dirty = computed(() => editing.value && draft.value !== text.value)
const canEdit = computed(
  () => contentId.value != null && !textLoading.value && !textErr.value,
)
const canSave = computed(
  () => dirty.value && draft.value.trim() !== '' && !saving.value,
)

function startEdit(): void {
  if (!canEdit.value) return
  editErr.value = ''
  savedTip.value = ''
  draft.value = text.value
  editing.value = true
}

/** 退出编辑态；脏草稿先确认。返回 false 表示用户选择留下继续写 */
async function leaveEdit(): Promise<boolean> {
  if (dirty.value) {
    const ok = await confirmDialog({
      title: '放弃编辑',
      message: '剧本正文有未保存的修改，确定放弃？',
      confirmText: '放弃修改',
      danger: true,
    })
    if (!ok) return false
  }
  editing.value = false
  draft.value = ''
  editErr.value = ''
  return true
}

async function saveEdit(): Promise<void> {
  const id = contentId.value
  if (id == null || !canSave.value) return
  saving.value = true
  editErr.value = ''
  try {
    await assetApi.updateContent(id, draft.value)
    // 就地同步只读文本，避免整篇重读；正文读取通道已是 no-store，无陈旧缓存可言
    text.value = draft.value
    editing.value = false
    draft.value = ''
    savedTip.value = new Date().toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch (e) {
    editErr.value = errMsg(e)
  } finally {
    saving.value = false
  }
}

function onEditorKey(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void saveEdit()
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    void leaveEdit()
  }
}

/** 换集与切阶段都会换掉正文资产，先把编辑态收干净 */
async function pickEpisode(id: number | null): Promise<void> {
  if (!(await leaveEdit())) return
  selectEpisode(id)
}

onBeforeRouteLeave(async () => await leaveEdit())

// 正文资产换了就是一篇新文稿：草稿与保存回执一起清掉，避免把上一集的文本误存进新资产
watch(contentId, () => {
  editing.value = false
  draft.value = ''
  editErr.value = ''
  savedTip.value = ''
})

function warnOnUnload(e: BeforeUnloadEvent): void {
  if (!dirty.value) return
  e.preventDefault()
  e.returnValue = ''
}
window.addEventListener('beforeunload', warnOnUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnOnUnload))
</script>

<template>
  <div class="stage-page">
    <ProjectStageNav
      :project-id="projectId"
      stage="script"
      :episode="episodeId"
    />

    <div class="page-h">
      <div class="stage-h-left">
        <h1>{{ project?.name || '项目' }}</h1>
        <span class="stage-tag">剧本</span>
        <span v-if="series" class="muted stage-sub">
          {{ series.name }} · 共 {{ episodes.length }} 集
        </span>
        <span v-else-if="loaded" class="muted stage-sub">尚未建立剧集</span>
      </div>
      <div class="stage-h-actions">
        <button
          type="button"
          class="btn sm quiet"
          :disabled="loading || textLoading"
          @click="refresh"
        >
          <Icon name="refresh" :size="14" />
          {{ loading || textLoading ? '刷新中…' : '刷新' }}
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
        <span class="stage-empty-icon"><Icon name="doc" :size="22" /></span>
        <div>
          <h3>该项目尚未建立剧集</h3>
          <p class="muted">
            在项目总览的剧集面板中创建剧集并绑定剧本资产后，这里会展示剧集总览与分集正文。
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
        @select="pickEpisode"
      />

      <div v-if="missingEpisode" class="panel stage-state empty">
        <Icon name="alert" :size="22" />
        <div>
          <h3>找不到所选剧集</h3>
          <p class="muted">链接中的剧集可能已删除，或不属于当前项目。</p>
        </div>
        <button type="button" class="btn sm" @click="pickEpisode(null)">
          查看剧集总览
        </button>
      </div>

      <template v-else>
        <section class="panel stage-card">
          <div class="stage-card-h">
            <div class="stage-card-title">
              <h2 v-if="isEpisodeView && selectedEpisode">
                第 {{ selectedEpisode.number }} 集<template
                  v-if="selectedEpisode.title"
                >
                  · {{ selectedEpisode.title }}</template
                >
              </h2>
              <h2 v-else>{{ series.name }}</h2>
              <span
                v-if="isEpisodeView && selectedEpisode"
                class="badge"
                :class="episodeStatus(selectedEpisode).cls"
              >
                {{ episodeStatus(selectedEpisode).text }}
              </span>
              <span v-else class="badge">{{ episodes.length }} 集</span>
            </div>
            <div class="stage-card-actions">
              <span v-if="savedTip && !editing" class="saved-tip">
                已保存 {{ savedTip }}
              </span>
              <template v-if="editing">
                <button
                  type="button"
                  class="btn sm quiet"
                  :disabled="saving"
                  @click="leaveEdit"
                >
                  <Icon name="x" :size="14" /> 取消
                </button>
                <button
                  type="button"
                  class="btn sm primary"
                  :disabled="!canSave"
                  @click="saveEdit"
                >
                  <Icon name="check" :size="14" />
                  {{ saving ? '保存中…' : '保存' }}
                </button>
              </template>
              <button
                v-else-if="canEdit"
                type="button"
                class="btn sm quiet"
                @click="startEdit"
              >
                <Icon name="edit" :size="14" /> 编辑
              </button>
              <span v-if="contentId != null" class="muted mono">
                正文资产 #{{ contentId }}
              </span>
              <strong class="stage-content-label">{{ contentLabel }}</strong>
            </div>
          </div>

          <div v-if="contentId == null" class="stage-inline-empty">
            <Icon name="doc" :size="18" />
            <div>
              <strong>{{ contentLabel }}暂未绑定</strong>
              <p class="muted">
                在项目剧集面板中绑定正文资产后，这里会展示对应的剧本内容。
              </p>
            </div>
          </div>
          <div v-else-if="textLoading" class="stage-inline-state">
            <Icon name="clock" :size="16" /> 正在读取正文…
          </div>
          <div v-else-if="textErr" class="stage-inline-state bad" role="alert">
            <Icon name="alert" :size="16" />
            <span class="err-text">{{ textErr }}</span>
            <button type="button" class="btn sm quiet" @click="loadText">
              重试
            </button>
          </div>
          <div v-else-if="editing" class="script-edit">
            <textarea
              v-model="draft"
              class="script-editbox"
              spellcheck="false"
              aria-label="编辑剧本正文"
              :disabled="saving"
              @keydown="onEditorKey"
            />
            <div class="script-edit-foot">
              <span class="muted">{{ draft.length }} 字符</span>
              <span v-if="dirty" class="draft-dirty">未保存</span>
              <span class="muted edit-kbd">Ctrl / ⌘ + S 保存 · Esc 取消</span>
            </div>
            <div v-if="editErr" class="stage-inline-state bad" role="alert">
              <Icon name="alert" :size="16" />
              <span class="err-text">{{ editErr }}</span>
              <button type="button" class="btn sm quiet" @click="saveEdit">
                重试保存
              </button>
            </div>
          </div>
          <div v-else-if="text.trim() === ''" class="stage-inline-empty">
            <Icon name="doc" :size="18" />
            <div>
              <strong>正文文件为空</strong>
              <p class="muted">
                已绑定正文资产，但文件内容为空。可点击编辑直接写入。
              </p>
            </div>
          </div>
          <template v-else>
            <div class="stage-text-meta muted">{{ text.length }} 字符</div>
            <pre class="script-text" aria-label="剧本正文">{{ text }}</pre>
          </template>
        </section>

        <section v-if="!isEpisodeView" class="panel stage-card">
          <div class="stage-card-h">
            <div class="stage-card-title">
              <h2>分集剧本</h2>
              <span class="badge">{{ episodes.length }} 集</span>
            </div>
            <span class="muted">点击任意一集查看该集正文</span>
          </div>

          <div v-if="!episodes.length" class="stage-inline-empty">
            <Icon name="doc" :size="18" />
            <div>
              <strong>还没有分集</strong>
              <p class="muted">
                在项目总览的剧集面板中新增分集后，这里会列出每集标题、状态与正文绑定情况。
              </p>
            </div>
          </div>
          <div v-else class="ep-list">
            <button
              v-for="ep in episodes"
              :key="ep.id"
              type="button"
              class="ov-ep"
              @click="pickEpisode(ep.id)"
            >
              <span class="ov-ep-no">第 {{ ep.number }} 集</span>
              <span class="ov-ep-title">{{ ep.title || '未命名' }}</span>
              <span class="badge" :class="episodeStatus(ep).cls">
                {{ episodeStatus(ep).text }}
              </span>
              <span
                class="ov-ep-script"
                :class="{ none: ep.contentAssetId == null }"
              >
                {{ ep.contentAssetId != null ? '已绑定正文' : '未绑定正文' }}
              </span>
              <Icon name="chevron-right" :size="14" />
            </button>
          </div>
        </section>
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

.stage-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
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
  margin: 0;
  font-size: 15px;
}

.stage-card-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}

.stage-content-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.stage-inline-empty {
  display: flex;
  align-items: flex-start;
  gap: 10px;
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
  padding: 14px;
  color: var(--text-2);
  font-size: 12.5px;
}

.stage-inline-state.bad {
  border: 1px solid rgb(239 68 68 / 38%);
  border-radius: 10px;
  background: var(--bad-weak);
}

.stage-text-meta {
  font-size: 11.5px;
  margin-bottom: -6px;
}

.script-text {
  margin: 0;
  padding: 14px 16px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--text);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.85;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.ep-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.script-edit {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.script-editbox {
  width: 100%;
  min-height: 320px;
  padding: 14px 16px;
  background: var(--code-bg);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  color: var(--text);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.85;
  resize: vertical;
}

.script-editbox:focus {
  outline: none;
  border-color: rgb(99 102 241 / 60%);
}

.script-editbox:disabled {
  opacity: 0.7;
}

.script-edit-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11.5px;
}

.draft-dirty {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
}

.edit-kbd {
  margin-left: auto;
}

.saved-tip {
  font-size: 11.5px;
  color: var(--ok);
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

.ov-ep-script {
  flex: none;
  font-size: 11.5px;
  color: var(--ok);
}

.ov-ep-script.none {
  color: var(--text-3);
}

.ov-ep > :last-child {
  flex: none;
  color: var(--text-3);
}

@media (max-width: 640px) {
  .ov-ep-script {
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
