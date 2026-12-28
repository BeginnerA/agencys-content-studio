<script setup lang="ts">
import Icon from '../../components/common/Icon.vue'
import { computed, ref, toRef } from 'vue'
import ActionMenu, {
  type ActionMenuItem,
} from '../../components/common/ActionMenu.vue'
import Select from '../../components/common/Select.vue'
import type { CanvasViewState } from './use-canvas-view'
import type { NodePreset } from './use-canvas-commands'

const props = defineProps<{
  cv: Pick<
    CanvasViewState,
    | 'canvasNameInput'
    | 'projSel'
    | 'projects'
    | 'renamingCanvas'
    | 'canvasNameDraft'
    | 'saveCanvasName'
    | 'canvases'
    | 'canvasSel'
    | 'canvasId'
    | 'episode'
    | 'setEpisode'
    | 'startRenameCanvas'
    | 'projectId'
    | 'createCanvas'
    | 'duplicateCanvas'
    | 'removeCanvas'
    | 'openTrash'
    | 'openSnaps'
    | 'onCreateNode'
    | 'doc'
    | 'listErr'
    | 'loading'
    | 'canUndo'
    | 'undoTitle'
    | 'onUndo'
    | 'canRedo'
    | 'redoTitle'
    | 'onRedo'
    | 'boardRef'
    | 'runAssetIds'
    | 'openSendRun'
    | 'draftBusy'
    | 'openDraft'
    | 'batchBusy'
    | 'nodes'
    | 'arrangeAll'
    | 'exportBusy'
    | 'onExportZip'
    | 'imageBusy'
    | 'onExportSvg'
    | 'onExportPng'
    | 'hasLiveTasks'
    | 'cancelAllBusy'
    | 'onCancelAllTasks'
    | 'showOverview'
    | 'showAdvice'
    | 'openAdvice'
  >
  showPalette: boolean
  showAi: boolean
}>()
const emit = defineEmits<{ togglePalette: []; toggleAi: [] }>()
const cv = props.cv
const canvasNameInput = toRef(cv, 'canvasNameInput')

const adding = ref(false)
const episodeOptions = computed(() => {
  const list = cv.doc?.episodes ?? []
  const cur = cv.episode
  if (cur != null && !list.some((e) => e.episodeId === cur)) {
    return [
      ...list,
      {
        episodeId: cur,
        number: null as number | null,
        title: null,
        nodeCount: 0,
      },
    ]
  }
  return list
})
function onEpisodeChange(raw: string): void {
  const n = Number(raw)
  cv.setEpisode(raw !== '' && Number.isInteger(n) && n > 0 ? n : null)
}
const projectOptions = computed(() =>
  cv.projects.length
    ? cv.projects.map((p) => ({ value: String(p.id), label: p.name }))
    : [{ value: '', label: '暂无项目' }],
)
const canvasOptions = computed(() =>
  cv.canvases.length
    ? cv.canvases.map((c) => ({ value: String(c.id), label: c.name }))
    : [{ value: '', label: '暂无画布' }],
)
const episodeSelectOptions = computed(() => [
  { value: '', label: '全集' },
  ...episodeOptions.value.map((ep) => ({
    value: String(ep.episodeId),
    label:
      ep.number != null
        ? `第 ${ep.number} 集（${ep.nodeCount}）`
        : `剧集 #${ep.episodeId}`,
  })),
])
const NODE_KIND_ORDER: Array<[string, string]> = [
  ['asset', '资产'],
  ['gen', '生成'],
  ['text', '文本'],
  ['entity', '实体'],
  ['variant', '形象'],
  ['run', '运行'],
]
const statsTitle = computed(() => {
  const by = cv.doc?.stats?.byKind ?? {}
  const parts = NODE_KIND_ORDER.filter(([k]) => (by[k] ?? 0) > 0).map(
    ([k, l]) => `${l} ${by[k]}`,
  )
  return parts.length ? `节点分布：${parts.join(' · ')}` : undefined
})
const documentItems = computed<ActionMenuItem[]>(() => [
  {
    id: 'new',
    label: '新建画布',
    icon: 'plus',
    disabled: cv.projectId == null,
    action: cv.createCanvas,
  },
  {
    id: 'rename',
    label: '重命名画布',
    icon: 'pencil',
    disabled: !cv.doc,
    action: cv.startRenameCanvas,
  },
  {
    id: 'duplicate',
    label: '复制整张画布',
    icon: 'copy',
    detail: '保留节点与连线',
    disabled: !cv.doc,
    action: cv.duplicateCanvas,
  },
  {
    id: 'snapshots',
    label: '文档快照',
    icon: 'clock',
    detail: '保存或恢复画布状态',
    separator: true,
    disabled: !cv.doc,
    action: cv.openSnaps,
  },
  {
    id: 'trash',
    label: '回收站',
    icon: 'inbox',
    disabled: cv.projectId == null,
    action: cv.openTrash,
  },
  {
    id: 'delete',
    label: '删除当前画布',
    icon: 'trash',
    detail: '移入回收站，可恢复',
    separator: true,
    danger: true,
    disabled: !cv.doc,
    action: cv.removeCanvas,
  },
])
const layoutItems = computed<ActionMenuItem[]>(() => [
  {
    id: 'layered',
    label: '按连接关系分层',
    icon: 'arrange',
    detail: '上下游分层排列，可撤销',
    action: () => cv.arrangeAll('layered'),
  },
  {
    id: 'grid',
    label: '按故事板序号排列',
    icon: 'flow',
    detail: '优先按序号排列为网格',
    action: () => cv.arrangeAll('grid'),
  },
  {
    id: 'force',
    label: '力导向排列',
    icon: 'wand',
    detail: '按连线关系自动调整疏密',
    action: () => cv.arrangeAll('force'),
  },
])
const exportItems = computed<ActionMenuItem[]>(() => [
  {
    id: 'zip',
    label: '打包产物 ZIP',
    icon: 'download',
    detail: '包含产物文件与清单',
    action: cv.onExportZip,
  },
  {
    id: 'png',
    label: '导出布局图 PNG',
    icon: 'photo',
    detail: '2 倍清晰度',
    action: cv.onExportPng,
  },
  {
    id: 'svg',
    label: '导出布局图 SVG',
    icon: 'photo',
    detail: '可缩放的矢量布局图',
    action: cv.onExportSvg,
  },
  {
    id: 'draft',
    label: cv.draftBusy ? '生成草案中…' : '导出模板草案',
    icon: 'doc',
    separator: true,
    detail: '生成 YAML 草案并校验',
    disabled: cv.draftBusy,
    action: cv.openDraft,
  },
])
async function addNodeOf(preset: NodePreset): Promise<void> {
  if (!cv.boardRef || adding.value || !cv.doc) return
  adding.value = true
  try {
    await cv.onCreateNode(cv.boardRef.centerWorld(), preset)
  } finally {
    adding.value = false
  }
}
// 「添加节点」菜单：一次覆盖文本 + 5 种生成类型（素材/实体/运行节点走各自专属入口）
const nodeItems = computed<ActionMenuItem[]>(() => [
  {
    id: 'text',
    label: '文本节点',
    icon: 'doc',
    detail: '提示词 / 旁白 / LLM 指令来源',
    action: () => addNodeOf('text'),
  },
  {
    id: 'image',
    label: '图片生成',
    icon: 'photo',
    separator: true,
    action: () => addNodeOf('image'),
  },
  {
    id: 'video',
    label: '视频生成',
    icon: 'video',
    action: () => addNodeOf('video'),
  },
  {
    id: 'audio',
    label: '音频配音（TTS）',
    icon: 'speaker-wave',
    action: () => addNodeOf('audio'),
  },
  {
    id: 'llm',
    label: 'LLM 文本处理',
    icon: 'sparkles',
    action: () => addNodeOf('llm'),
  },
  {
    id: 'compose',
    label: '音视频合成',
    icon: 'film',
    separator: true,
    action: () => addNodeOf('compose'),
  },
])
</script>

<template>
  <header class="canvas-header" @keydown.space.stop>
    <div class="document-bar" aria-label="画布文档">
      <div class="document-location">
        <span class="canvas-mark"><Icon name="flow" :size="19" /></span>
        <label class="location-field project-field">
          <span>项目</span>
          <Select
            v-model="cv.projSel"
            :options="projectOptions"
            aria-label="项目"
            :disabled="!cv.projects.length"
          />
        </label>
        <Icon class="location-separator" name="chevron-right" :size="13" />
        <label class="location-field canvas-field">
          <span>创作画布</span>
          <input
            v-if="cv.renamingCanvas"
            ref="canvasNameInput"
            v-model="cv.canvasNameDraft"
            aria-label="画布名称"
            @keydown.enter.stop.prevent="cv.saveCanvasName"
            @keydown.esc.stop.prevent="cv.renamingCanvas = false"
            @blur="cv.saveCanvasName"
          />
          <Select
            v-else
            v-model="cv.canvasSel"
            :options="canvasOptions"
            aria-label="画布"
            :disabled="!cv.canvases.length"
          />
        </label>
      </div>
      <div class="document-actions">
        <RouterLink
          v-if="cv.projectId != null"
          class="btn lib-link"
          :to="{
            path: `/projects/${cv.projectId}/library`,
            query: cv.episode != null ? { episode: String(cv.episode) } : {},
          }"
          title="返回该项目的制作资产库（列表视图）"
        >
          <Icon name="folder" :size="14" /> 资产库
        </RouterLink>
        <ActionMenu
          :key="`document-${cv.projectId}-${cv.canvasId}`"
          label="画布管理"
          icon="doc"
          :items="documentItems"
        />
        <ActionMenu
          :key="`export-${cv.canvasId}`"
          :label="cv.exportBusy ? '打包中…' : cv.imageBusy ? '导出中…' : '导出'"
          icon="download"
          align="end"
          :items="exportItems"
          :disabled="!cv.doc || cv.exportBusy || cv.imageBusy"
        />
        <button
          type="button"
          class="btn send-run"
          :disabled="!cv.doc || !cv.runAssetIds.length"
          title="将画布素材预填到运行表单，确认后再运行"
          @click="cv.openSendRun"
        >
          <Icon name="play" :size="14" /> 送去运行
        </button>
      </div>
    </div>
    <div class="editing-bar" aria-label="画布编辑工具">
      <div class="editing-tools">
        <ActionMenu
          :key="`addnode-${cv.canvasId}`"
          :label="adding ? '添加中…' : '添加节点'"
          icon="plus"
          :items="nodeItems"
          :disabled="!cv.doc || cv.loading || adding"
        />
        <div class="history-tools" role="group" aria-label="编辑历史">
          <button
            type="button"
            class="btn icon-tool"
            :disabled="!cv.canUndo"
            :title="cv.undoTitle"
            aria-label="撤销"
            @click="cv.onUndo"
          >
            <Icon name="undo" :size="16" />
          </button>
          <button
            type="button"
            class="btn icon-tool"
            :disabled="!cv.canRedo"
            :title="cv.redoTitle"
            aria-label="重做"
            @click="cv.onRedo"
          >
            <Icon name="redo" :size="16" />
          </button>
        </div>
        <ActionMenu
          :key="`layout-${cv.canvasId}`"
          label="整理布局"
          icon="arrange"
          :items="layoutItems"
          :disabled="!cv.doc || cv.batchBusy || !cv.nodes.length"
        />
        <span
          class="document-state"
          :class="{ error: cv.listErr }"
          role="status"
          :title="cv.listErr || statsTitle"
        >
          {{
            cv.listErr
              ? '目录加载失败'
              : cv.loading
                ? '加载中…'
                : cv.doc
                  ? `${cv.nodes.length} 个节点`
                  : '选择或新建画布'
          }}
        </span>
        <label
          v-if="cv.doc"
          class="episode-field"
          title="按剧集过滤节点；无集关联的节点只在全集视图出现"
        >
          <span>剧集</span>
          <Select
            :model-value="cv.episode == null ? '' : String(cv.episode)"
            :options="episodeSelectOptions"
            aria-label="按集过滤画布节点"
            @change="onEpisodeChange"
          />
        </label>
      </div>
      <div class="view-tools" role="group" aria-label="面板与辅助工具">
        <button
          v-if="cv.hasLiveTasks"
          type="button"
          class="btn danger"
          :disabled="cv.cancelAllBusy"
          @click="cv.onCancelAllTasks"
        >
          <Icon name="stop" :size="14" />
          {{ cv.cancelAllBusy ? '停止中…' : '停止全部' }}
        </button>
        <button
          type="button"
          class="btn quiet"
          :class="{ active: showPalette }"
          :aria-pressed="showPalette"
          :disabled="!cv.doc"
          title="展开或收起项目素材"
          @click="emit('togglePalette')"
        >
          <Icon name="photo" :size="15" /> 素材
        </button>
        <button
          type="button"
          class="btn quiet"
          :class="{ active: cv.showOverview }"
          :aria-pressed="cv.showOverview"
          :disabled="!cv.doc"
          title="查看节点状态并定位"
          @click="cv.showOverview = !cv.showOverview"
        >
          <Icon name="eye" :size="15" /> 总览
        </button>
        <button
          type="button"
          class="btn quiet"
          :class="{ active: showAi }"
          :aria-pressed="showAi"
          :disabled="cv.projectId == null"
          title="打开与 AI 对话侧面板（复用轻松创作工作区）"
          @click="emit('toggleAi')"
        >
          <Icon name="chat" :size="15" /> 与 AI 对话
        </button>
        <button
          type="button"
          class="btn quiet"
          :disabled="!cv.doc"
          title="查看 AI 编排建议，不自动执行"
          @click="cv.openAdvice"
        >
          <Icon name="sparkles" :size="15" /> AI 建议
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.lib-link {
  text-decoration: none;
}
.canvas-header {
  flex: none;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
}
.document-bar,
.editing-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 14px;
}
.document-bar {
  border-bottom: 1px solid var(--border);
}
.document-location,
.document-actions,
.editing-tools,
.view-tools,
.history-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.document-location {
  flex: 1;
}
.document-actions,
.view-tools {
  flex: none;
}
.canvas-mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 10px;
  background: var(--accent-weak);
  color: var(--run);
}
.location-field {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}
.location-field > span {
  font-size: 11px;
  color: var(--text-2);
  padding-left: 6px;
  white-space: nowrap;
}
.project-field {
  flex: 0 1 174px;
}
.canvas-field {
  flex: 0 1 240px;
}
.location-field input {
  font-size: 13px;
  min-height: 30px;
  padding: 3px 6px;
  background: transparent;
  border-color: transparent;
}
.location-field .u-select {
  font-size: 13px;
}
.location-field :deep(.u-select-trigger) {
  min-height: 30px;
  padding: 3px 6px;
  background: transparent;
  border-color: transparent;
}
.canvas-field .u-select {
  font-weight: 600;
}
.episode-field {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
}
.episode-field > span {
  font-size: 12px;
  color: var(--text-2);
  /* 中文可在任意字间断行，min-content 只有一个字宽；工具条挤压时不设 nowrap 就会竖排成两行 */
  flex: none;
  white-space: nowrap;
}
.episode-field .u-select {
  /* 全局下拉是 width: 100%，在 flex 行里会占满整格宽度，把标签挤到只剩一字宽 */
  width: auto;
  min-width: 104px;
  max-width: 168px;
  font-size: 12.5px;
}
.episode-field :deep(.u-select-trigger) {
  min-height: 30px;
  padding: 3px 6px;
}
.location-field :deep(.u-select-trigger:hover),
.location-field input {
  border-color: var(--border-strong);
  background: var(--code-bg);
}
.location-separator {
  color: var(--text-2);
}
.canvas-header .btn {
  min-height: 36px;
  padding: 7px 10px;
  white-space: nowrap;
  font-family: inherit;
}
.history-tools {
  gap: 2px;
  padding: 0 8px;
  border-right: 1px solid var(--border);
}
.canvas-header .icon-tool {
  width: 36px;
  justify-content: center;
  padding: 0;
  border-color: transparent;
  background: transparent;
}
.canvas-header .quiet {
  border-color: transparent;
  background: transparent;
  color: var(--text-2);
}
.canvas-header .quiet:hover {
  background: var(--hover);
  color: var(--text);
}
.canvas-header .quiet.active {
  background: var(--accent-weak);
  color: var(--text);
  border-color: var(--border-strong);
}
.send-run {
  border-color: var(--accent);
}
.document-state {
  color: var(--text-2);
  font-size: 12px;
  white-space: nowrap;
  padding-left: 4px;
}
.document-state.error {
  color: var(--bad);
}
@container creation (max-width: 1050px) {
  .canvas-mark {
    display: none;
  }
  .document-bar,
  .editing-bar {
    gap: 8px;
    padding: 10px;
  }
  .document-state {
    display: none;
  }
}
@container creation (max-width: 760px) {
  .document-bar {
    flex-wrap: wrap;
  }
  .document-location {
    flex-basis: 100%;
  }
  .project-field,
  .canvas-field {
    flex: 1;
  }
  .document-actions {
    margin-left: auto;
    flex-wrap: wrap;
  }
  .editing-bar {
    flex-wrap: wrap;
  }
  .view-tools {
    margin-left: auto;
    flex-wrap: wrap;
  }
}
@container creation (max-width: 520px) {
  .document-location {
    flex-wrap: wrap;
  }
  .location-separator {
    display: none;
  }
  .project-field,
  .canvas-field {
    flex: 1 1 100%;
  }
}
@container creation (max-width: 420px) {
  .document-bar,
  .editing-bar {
    flex-wrap: wrap;
  }
  .document-actions,
  .view-tools {
    flex: 1 1 100%;
    margin-left: 0;
    flex-wrap: wrap;
  }
  .editing-tools {
    flex-wrap: wrap;
  }
}
@media (pointer: coarse) {
  .canvas-header .btn {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .canvas-header .btn {
    transition: none;
  }
}
</style>
