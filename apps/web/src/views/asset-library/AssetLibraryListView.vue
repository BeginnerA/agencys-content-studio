<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { exportApi } from '../../lib/api'
import { fmtSize } from '../../lib/format'
import AssetLibraryList from './AssetLibraryList.vue'
import AssetLibraryToolbar from './AssetLibraryToolbar.vue'
import AddToTimelineModal from './AddToTimelineModal.vue'
import EpisodeAssignModal from './EpisodeAssignModal.vue'
import StylePresetModal from './StylePresetModal.vue'
import { useAssetLibrary } from './use-asset-library'
import type { LibraryShell } from './use-library-shell'

const props = defineProps<{ shell: LibraryShell }>()
const s = useAssetLibrary(props.shell)
const {
  projectId,
  category,
  episode,
  q,
  result,
  loading,
  listErr,
  allCount,
  totalPages,
  project,
  presets,
  presetsErr,
  projectEpisodes,
  episodesErr,
  canvases,
  selectedCanvasId,
  selectedCanvas,
  canvasLoading,
  canvasErr,
  nodeTotal,
  canvasKindStats,
  pinnedPresetIds,
  pinnedPresetNames,
  aspectDraft,
  aspectSaving,
  pinErr,
  presetSaving,
  presetErr,
  showPresetModal,
  showAssign,
  showTimeline,
  notice,
  exporting,
  exportErr,
  exportResult,
  brokenThumbs,
  selectedKeys,
  selectedItems,
  allSelected,
  qInput,
  setCategory,
  setEpisode,
  setPage,
  setCanvas,
  loadLibrary,
  loadPresets,
  loadEpisodes,
  loadCanvases,
  loadCanvasDoc,
  toggleItem,
  toggleAllPage,
  clearSelection,
  markBrokenThumb,
  submitQ,
  onQInput,
  clearQ,
  resetFilters,
  openPresetModal,
  closePresetModal,
  openAssignModal,
  closeAssignModal,
  openTimelineModal,
  closeTimelineModal,
  savePresets,
  pickAspect,
  runExport,
  onAssignDone,
} = s

const mediaSelectedCount = computed(
  () =>
    selectedItems.value.filter(
      (it) =>
        it.kind === 'asset' &&
        !!it.asset &&
        (it.asset.kind === 'image' ||
          it.asset.kind === 'video' ||
          it.asset.kind === 'audio'),
    ).length,
)

function onTimelineDone(summary: string): void {
  s.onTimelineDone(summary)
}

const episodeButtons = computed(() => {
  if (result.value) {
    return result.value.episodes.map((ep) => ({
      episodeId: ep.episodeId,
      number: ep.number,
      title: ep.title,
      count: ep.count as number | null,
    }))
  }
  return projectEpisodes.value.map((ep) => ({
    episodeId: ep.id,
    number: ep.number,
    title: ep.title,
    count: null as number | null,
  }))
})

const hasFilter = computed(
  () => !!q.value || category.value != null || episode.value != null,
)

function closeNotice(): void {
  s.notice.value = ''
}

function closeExportErr(): void {
  s.exportErr.value = ''
}

function closeExportResult(): void {
  s.exportResult.value = null
}

function closePinErr(): void {
  s.pinErr.value = ''
}
</script>

<template>
  <div class="lib-view">
    <AssetLibraryToolbar
      :project="project"
      :pinned-preset-names="pinnedPresetNames"
      :aspect-draft="aspectDraft"
      :aspect-saving="aspectSaving"
      :canvases="canvases"
      :selected-canvas-id="selectedCanvasId"
      :selected-canvas="selectedCanvas"
      :canvas-loading="canvasLoading"
      :canvas-err="canvasErr"
      :node-total="nodeTotal"
      :canvas-kind-stats="canvasKindStats"
      @open-preset="openPresetModal"
      @pick-aspect="pickAspect"
      @set-canvas="setCanvas"
      @retry-doc="loadCanvasDoc"
      @retry-canvases="loadCanvases"
    />

    <div v-if="pinErr" class="lib-banner bad" role="alert">
      <Icon name="alert" :size="15" />
      <span class="banner-text">设置保存失败：{{ pinErr }}</span>
      <button type="button" class="btn sm" @click="closePinErr">
        <Icon name="x" :size="13" /> 关闭
      </button>
    </div>

    <div v-if="notice" class="lib-banner ok" role="status">
      <Icon name="check" :size="15" />
      <span class="banner-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="closeNotice">
        <Icon name="x" :size="13" /> 关闭
      </button>
    </div>
    <div v-if="exportErr" class="lib-banner bad" role="alert">
      <Icon name="alert" :size="15" />
      <span class="banner-text">批量导出失败：{{ exportErr }}</span>
      <button type="button" class="btn sm" @click="closeExportErr">
        <Icon name="x" :size="13" /> 关闭
      </button>
    </div>
    <div v-if="exportResult" class="lib-banner ok export-done" role="status">
      <Icon name="download" :size="15" />
      <span class="banner-text">
        已打包 {{ exportResult.stats.packed }} 项，跳过
        {{ exportResult.stats.skipped }} 项：{{ exportResult.asset.name }}（{{
          fmtSize(exportResult.asset.size)
        }}）
      </span>
      <a
        class="btn sm primary dl-link"
        :href="exportApi.fileUrl(exportResult.asset.id, true)"
        title="下载批量导出 ZIP"
      >
        <Icon name="download" :size="14" /> 下载 ZIP
      </a>
      <button type="button" class="btn sm" @click="closeExportResult">
        <Icon name="x" :size="13" /> 关闭
      </button>
    </div>

    <div class="lib-body">
      <aside class="lib-side panel" aria-label="资产分类">
        <div class="side-head">
          <span class="side-title">资产库</span>
          <span class="muted side-total">共 {{ allCount }} 项</span>
        </div>
        <div class="cat-list" role="tablist" aria-label="按分类筛选">
          <button
            type="button"
            role="tab"
            class="cat-item"
            :class="{ on: category == null }"
            :aria-selected="category == null"
            @click="setCategory('')"
          >
            <span class="cat-label">全部</span>
            <span class="cnt">{{ allCount }}</span>
          </button>
          <button
            v-for="c in result?.categories ?? []"
            :key="c.key"
            type="button"
            role="tab"
            class="cat-item"
            :class="{ on: category === c.key }"
            :aria-selected="category === c.key"
            @click="setCategory(c.key)"
          >
            <span class="cat-label">{{ c.label }}</span>
            <span class="cnt">{{ c.count }}</span>
          </button>
        </div>
      </aside>

      <main class="lib-main panel" :aria-busy="loading">
        <div class="main-head">
          <form class="search-box" role="search" @submit.prevent="submitQ">
            <Icon name="search" :size="15" />
            <input
              v-model="qInput"
              type="search"
              placeholder="搜索名称 / 摘要 / 别名"
              aria-label="搜索资产"
              @input="onQInput"
            />
            <button
              v-if="qInput || q"
              type="button"
              class="search-clear"
              aria-label="清除搜索"
              title="清除搜索"
              @click="clearQ"
            >
              <Icon name="x" :size="13" />
            </button>
          </form>
          <span class="muted main-count" role="status">
            {{ loading ? '加载中…' : result ? `共 ${result.total} 项` : '' }}
          </span>
        </div>

        <div class="batch-bar" role="group" aria-label="批量操作">
          <label class="all-check">
            <input
              type="checkbox"
              :checked="allSelected"
              :disabled="!(result?.items.length ?? 0)"
              @change="toggleAllPage"
            />
            <span>全选本页</span>
          </label>
          <span class="muted sel-count"
            >已选 {{ selectedItems.length }} 项</span
          >
          <div class="batch-actions">
            <button
              type="button"
              class="btn sm primary"
              :disabled="selectedItems.length === 0 || exporting"
              :title="
                selectedItems.length === 0
                  ? '先勾选要导出的条目'
                  : '把所选条目打包为 ZIP'
              "
              @click="runExport"
            >
              <Icon name="download" :size="14" />
              {{ exporting ? '导出中…' : '批量导出' }}
            </button>
            <button
              type="button"
              class="btn sm"
              :disabled="selectedItems.length === 0"
              :title="
                selectedItems.length === 0
                  ? '先勾选要归类的条目'
                  : '把所选条目加入或移出剧集'
              "
              @click="openAssignModal"
            >
              <Icon name="flag" :size="14" /> 按集归类
            </button>
            <button
              type="button"
              class="btn sm"
              :disabled="mediaSelectedCount === 0"
              :title="
                mediaSelectedCount === 0
                  ? '先勾选图片 / 视频 / 音频资产'
                  : '把所选图片 / 视频 / 音频追加到多轨剪辑时间轴'
              "
              @click="openTimelineModal"
            >
              <Icon name="layers" :size="14" /> 加入时间轴
            </button>
            <button
              type="button"
              class="btn sm"
              :disabled="selectedItems.length === 0"
              @click="clearSelection"
            >
              清空选择
            </button>
          </div>
        </div>

        <div v-if="listErr" class="err-text list-err">
          资产库加载失败：{{ listErr }}
          <button type="button" class="btn sm" @click="loadLibrary">
            重试
          </button>
        </div>
        <div v-else-if="loading && !result" class="empty">加载中…</div>
        <template v-else-if="result">
          <AssetLibraryList
            v-if="result.items.length"
            :items="result.items"
            :categories="result.categories"
            :selected-keys="selectedKeys"
            :broken-thumbs="brokenThumbs"
            @toggle="toggleItem"
            @episode-click="setEpisode"
            @thumb-error="markBrokenThumb"
          />
          <div v-else class="empty list-empty">
            <template v-if="hasFilter">
              <div>当前筛选下没有条目。</div>
              <button type="button" class="btn sm" @click="resetFilters">
                清空筛选
              </button>
            </template>
            <template v-else> 项目还没有可展示的实体或资产。 </template>
          </div>
          <div v-if="result.total > 0" class="pager">
            <span class="muted">
              第 {{ result.page }} / {{ totalPages }} 页 · 每页
              {{ result.pageSize }} 项
            </span>
            <button
              type="button"
              class="btn sm"
              :disabled="result.page <= 1"
              @click="setPage(result.page - 1)"
            >
              上一页
            </button>
            <button
              type="button"
              class="btn sm"
              :disabled="result.page >= totalPages"
              @click="setPage(result.page + 1)"
            >
              下一页
            </button>
          </div>
        </template>
      </main>
    </div>

    <footer class="lib-episodes panel" aria-label="按集筛选">
      <span class="ep-label">剧集</span>
      <div class="ep-buttons" role="group" aria-label="选择要查看的集">
        <button
          type="button"
          class="ep-btn"
          :class="{ on: episode == null }"
          :aria-pressed="episode == null"
          @click="setEpisode(null)"
        >
          全剧
        </button>
        <button
          v-for="ep in episodeButtons"
          :key="ep.episodeId"
          type="button"
          class="ep-btn"
          :class="{ on: episode === ep.episodeId }"
          :title="
            ep.title ? `第 ${ep.number} 集 ${ep.title}` : `第 ${ep.number} 集`
          "
          :aria-pressed="episode === ep.episodeId"
          @click="setEpisode(ep.episodeId)"
        >
          第 {{ ep.number }} 集
          <span v-if="ep.count != null" class="ep-cnt">{{ ep.count }}</span>
        </button>
      </div>
      <span v-if="episodesErr" class="err-inline ep-hint">
        剧集加载失败：{{ episodesErr }}
        <button type="button" class="btn sm" @click="loadEpisodes">重试</button>
      </span>
      <span v-else-if="!episodeButtons.length" class="muted ep-hint">
        项目尚未建立剧集，全部条目标记为未归集。
      </span>
      <span v-else class="muted ep-hint ep-note">
        集计数随当前分类与搜索变化
      </span>
    </footer>

    <StylePresetModal
      v-if="showPresetModal"
      :presets="presets"
      :initial-ids="pinnedPresetIds"
      :saving="presetSaving"
      :err="presetErr"
      :presets-err="presetsErr"
      @close="closePresetModal"
      @save="savePresets"
      @retry="loadPresets"
    />
    <EpisodeAssignModal
      v-if="showAssign"
      :items="selectedItems"
      :episodes="projectEpisodes"
      :episodes-err="episodesErr"
      @close="closeAssignModal"
      @done="onAssignDone"
      @retry-episodes="loadEpisodes"
    />
    <AddToTimelineModal
      v-if="showTimeline && mediaSelectedCount > 0"
      :project-id="projectId"
      :items="selectedItems"
      :default-episode-id="episode"
      @close="closeTimelineModal"
      @done="onTimelineDone"
    />
  </div>
</template>

<style scoped>
.lib-view {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
}
.dl-link {
  text-decoration: none;
}
.err-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--bad);
}
.lib-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  font-size: 12.5px;
}
.lib-banner.ok {
  border-color: rgb(34 197 94 / 34%);
  background: var(--ok-weak);
  color: var(--ok);
}
.lib-banner.bad {
  border-color: rgb(248 113 113 / 38%);
  background: var(--bad-weak);
  color: var(--bad);
}
.lib-banner .banner-text {
  flex: 1;
  min-width: 0;
  color: var(--text);
  line-height: 1.5;
  word-break: break-word;
}
.lib-body {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.lib-side {
  flex: none;
  width: 196px;
  padding: 10px;
  position: sticky;
  top: 0;
}
.side-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 6px 8px;
}
.side-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.side-total {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.cat-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cat-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}
.cat-item:hover {
  background: var(--hover);
  color: var(--text);
}
.cat-item.on {
  background: var(--accent-weak);
  color: #fff;
  border-color: rgb(99 102 241 / 38%);
}
.cat-item .cnt {
  flex: none;
  font-size: 11.5px;
  line-height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.cat-item.on .cnt {
  background: rgb(99 102 241 / 28%);
  color: #fff;
}
.lib-main {
  flex: 1;
  min-width: 0;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.main-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.search-box {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: #0d1730;
  color: var(--text-3);
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}
.search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(99 102 241 / 26%);
}
.search-box input[type='search'] {
  flex: 1;
  min-width: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  padding: 7px 0;
  margin: 0;
  font-size: 13px;
}
.search-box input[type='search']:focus {
  border: none;
  box-shadow: none;
}
.search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.search-clear:hover {
  background: var(--hover);
  color: var(--text);
}
.main-count {
  flex: none;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
}
.all-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
}
.all-check input:disabled {
  cursor: not-allowed;
}
.sel-count {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.batch-actions {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.list-err {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.list-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 32px 0;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
.pager .muted {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  margin-right: 4px;
}
.lib-episodes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 14px;
}
.ep-label {
  flex: none;
  font-size: 12px;
  color: var(--text-2);
}
.ep-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ep-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 11px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s,
    color 0.15s;
}
.ep-btn:hover {
  border-color: rgb(99 102 241 / 55%);
  color: var(--text);
  background: var(--hover);
}
.ep-btn.on {
  border-color: rgb(99 102 241 / 70%);
  background: var(--accent-weak);
  color: #fff;
}
.ep-cnt {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 0 6px;
  line-height: 17px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
}
.ep-btn.on .ep-cnt {
  background: rgb(99 102 241 / 28%);
  color: #fff;
}
.ep-hint {
  margin-left: auto;
  font-size: 12px;
}
/* 整页由页面壳定高收进一屏后，主体按交叉轴拉满，卡片列表在面板内滚，分类栏只占自身高度。
   这三条不设视口闸门：页面壳用「定高 + 下限」兜住矮屏（视口不够高时只溢出那段差值，
   由 .main 承接），闸门本身只会让内部滚动在临界高度上整片消失。
   常驻区块实测约 340px（阶段导航 41 + 页头 30 + 工具条 58 + 搜索行 34 + 批量条 41
   + 分页 25 + 剧集栏 51 + 间距与内边距），所以列表窗全靠下面的矮屏档从这 340px 里省 */
.lib-body {
  flex: 1;
  min-height: 0;
  align-items: stretch;
}
.lib-side {
  align-self: flex-start;
}
/* 矮屏档：把常驻区块的间距与内边距压到最小，省下的每一像素都给列表窗。
   剧集栏改单行横向滚动——集数一多，换行会把整条栏撑到两三行高，列表窗跟着被吃掉 */
@media (max-height: 720px) {
  .lib-view {
    gap: 8px;
  }
  .lib-main {
    padding: 8px 10px;
    gap: 6px;
  }
  .batch-bar {
    padding: 5px 8px;
  }
  .lib-episodes {
    padding: 6px 10px;
    gap: 8px;
    flex-wrap: nowrap;
  }
  .ep-buttons {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  .ep-note {
    display: none;
  }
}
@media (max-width: 900px) {
  .lib-body {
    flex-direction: column;
    align-items: stretch;
  }
  .lib-side {
    width: auto;
    position: static;
    /* 单栏堆叠时交叉轴变成水平，沿用吸顶档的 flex-start 会把分类栏压成内容宽度 */
    align-self: auto;
  }
  .cat-list {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .cat-item {
    width: auto;
  }
  .ep-hint {
    margin-left: 0;
    flex-basis: 100%;
  }
  /* 单栏堆叠时剧集栏回到换行：窄屏上没有横向余量可滚，撑成一排会把标签和按钮挤出可视区 */
  .lib-episodes {
    flex-wrap: wrap;
  }
  .ep-buttons {
    flex-wrap: wrap;
    overflow-x: visible;
  }
}
</style>
