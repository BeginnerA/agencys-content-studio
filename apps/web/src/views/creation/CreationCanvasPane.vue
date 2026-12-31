<script setup lang="ts">
/**
 * 项目生产画布工作台（/projects/:id/library?view=canvas）。
 * 沉浸式全屏布局：顶栏浮在画面上，左侧快捷轨道、左下视图控制、右下 AI 对话入口；
 * 完整「新建节点」菜单由双击画布空白处弹出并锚在指针位置；
 * 数据与写操作全部沿用 useCanvasView（socket 对账 / 命令栈 / 检查器 / 弹窗）。
 */
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import CreationInspector from '../../components/creation/inspector/index.vue'
import Icon from '../../components/common/Icon.vue'
import CanvasAdviceModal from './CanvasAdviceModal.vue'
import CanvasAiPanel from './CanvasAiPanel.vue'
import CanvasAssetPicker from './CanvasAssetPicker.vue'
import CanvasBoardArea from './CanvasBoardArea.vue'
import CanvasCopyToModal from './CanvasCopyToModal.vue'
import CanvasCreateRail from './CanvasCreateRail.vue'
import CanvasEstimateModal from './CanvasEstimateModal.vue'
import CanvasNodeMenu from './CanvasNodeMenu.vue'
import CanvasOutputModals from './CanvasOutputModals.vue'
import CanvasOverview from './CanvasOverview.vue'
import CanvasRefModal from './CanvasRefModal.vue'
import CanvasSnapshotsModal from './CanvasSnapshotsModal.vue'
import CanvasStage3dPicker from './CanvasStage3dPicker.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import CanvasTrashModal from './CanvasTrashModal.vue'
import { useCanvasView } from './use-canvas-view'
import type { NodePreset } from './use-canvas-commands'
import { computed, ref, toRef, watch } from 'vue'

const cv = useCanvasView()
const showAi = ref(false)
const showAssetPicker = ref(false)
const showStage3dPicker = ref(false)
const adding = ref(false)
const stageEl = ref<HTMLElement | null>(null)
/** 双击空白弹出的「新建节点」菜单：x/y 为菜单锚点（容器像素），wx/wy 为节点落点（世界坐标） */
const nodeMenu = ref<{
  x: number
  y: number
  wx: number
  wy: number
} | null>(null)
/** 舞台选择后节点的落点；导轨入口不设，回退视口中心 */
const stage3dAt = ref<{ x: number; y: number } | null>(null)
const fileInput = toRef(cv, 'fileInput')
const canAdd = computed(
  () => cv.canvasId != null && cv.doc != null && !cv.loading,
)
const pickerProjectId = computed(
  () => cv.doc?.canvas.projectId ?? cv.projectId ?? 0,
)

watch(showAi, (open) => {
  if (!open) return
  cv.showOverview = false
  showAssetPicker.value = false
  showStage3dPicker.value = false
})
watch(
  () => cv.showOverview,
  (open) => {
    if (open) showAi.value = false
  },
)
watch(showAssetPicker, (open) => {
  if (!open) return
  showAi.value = false
  showStage3dPicker.value = false
})
watch(showStage3dPicker, (open) => {
  if (!open) return
  showAi.value = false
  showAssetPicker.value = false
  cv.showOverview = false
})

async function addNode(
  preset: NodePreset,
  at?: { x: number; y: number },
): Promise<void> {
  if (adding.value || !cv.doc || !cv.boardRef) return
  adding.value = true
  try {
    let point = at
    if (!point) {
      const base = cv.boardRef.centerWorld()
      const offset = (cv.nodes.length % 5) * 24
      point = { x: base.x + offset, y: base.y + offset }
    }
    await cv.onCreateNode(point, preset)
  } finally {
    adding.value = false
  }
}

/** 双击空白：把菜单锚到指针处（容器像素），并记住世界坐标作为节点落点 */
function onBoardCreateNode(p: {
  x: number
  y: number
  clientX: number
  clientY: number
}): void {
  const host = stageEl.value
  if (!canAdd.value || !host) return
  const rect = host.getBoundingClientRect()
  nodeMenu.value = {
    x: p.clientX - rect.left,
    y: p.clientY - rect.top,
    wx: p.x,
    wy: p.y,
  }
}

function onMenuAdd(preset: NodePreset): void {
  const m = nodeMenu.value
  nodeMenu.value = null
  void addNode(preset, m ? { x: m.wx, y: m.wy } : undefined)
}
function onMenuPicker(kind: 'image' | 'video' | 'audio' | 'entity'): void {
  nodeMenu.value = null
  openPicker(kind)
}
function onMenuStage3d(): void {
  const m = nodeMenu.value
  nodeMenu.value = null
  openStage3dPicker(m ? { x: m.wx, y: m.wy } : undefined)
}
function onMenuUpload(): void {
  nodeMenu.value = null
  cv.pickFiles()
}
function onMenuOverview(): void {
  nodeMenu.value = null
  cv.showOverview = true
}
function onMenuSnaps(): void {
  nodeMenu.value = null
  cv.openSnaps()
}
function onMenuTrash(): void {
  nodeMenu.value = null
  cv.openTrash()
}
function onMenuSendRun(): void {
  nodeMenu.value = null
  cv.openSendRun()
}

function openPicker(kind: 'image' | 'video' | 'audio' | 'entity'): void {
  if (cv.canvasId == null || !cv.doc) return
  showAssetPicker.value = true
  if (cv.palKind !== kind) cv.palKind = kind
  else void cv.loadPalette()
}

function openStage3dPicker(at?: { x: number; y: number }): void {
  if (cv.canvasId == null || !cv.doc) return
  stage3dAt.value = at ?? null
  showStage3dPicker.value = true
}

async function onStage3dPicked(stageId: number): Promise<void> {
  showStage3dPicker.value = false
  const at = stage3dAt.value
  stage3dAt.value = null
  await cv.onAddStage3dNode(at ? { stageId, x: at.x, y: at.y } : { stageId })
}

/** 检查器 refresh（抽帧等改节点数操作）：静默重拉文档 + 刷画布目录（下拉计数） */
function onInspectorRefresh(): void {
  void cv.loadDoc(true)
  void cv.loadCanvases()
}
</script>

<template>
  <div class="cb-shell">
    <CanvasToolbar
      :cv="cv"
      @toggle-overview="cv.showOverview = !cv.showOverview"
    />

    <div v-if="cv.err" class="cb-errbar" role="alert">
      <Icon name="alert" :size="14" />
      <span class="cb-errbar-t">{{ cv.err }}</span>
      <button type="button" class="btn sm" @click="cv.loadDoc()">重试</button>
    </div>

    <div ref="stageEl" class="cb-stage">
      <CanvasBoardArea :cv="cv" @create-node="onBoardCreateNode">
        <CreationInspector
          v-if="cv.canvasId != null && (cv.selNode || cv.selEdge)"
          :node="cv.selNode"
          :edge="cv.selEdge"
          :nodes="cv.nodes"
          :edges="cv.edges"
          :canvas-id="cv.canvasId"
          :project-id="cv.activeProjectId"
          :apply-patch="cv.applyNodePatch"
          :apply-run="cv.applyNodeRun"
          :apply-extract="cv.applyNodeExtract"
          :apply-delete="cv.applyDeleteFromInspector"
          :apply-remove-edge="cv.applyRemoveEdge"
          :apply-add-variant="cv.onAddVariant"
          @refresh="onInspectorRefresh"
          @clear="cv.onClearSelection"
          @notice="cv.toast"
        />

        <CanvasOverview :cv="cv" />
      </CanvasBoardArea>

      <CanvasCreateRail
        :can-add="canAdd"
        @add="addNode"
        @picker="openPicker"
        @stage3d="openStage3dPicker()"
        @upload="cv.pickFiles"
      />

      <CanvasNodeMenu
        v-if="nodeMenu"
        :x="nodeMenu.x"
        :y="nodeMenu.y"
        :can-add="canAdd"
        :can-send-run="cv.runAssetIds.length > 0"
        @add="onMenuAdd"
        @picker="onMenuPicker"
        @stage3d="onMenuStage3d"
        @upload="onMenuUpload"
        @overview="onMenuOverview"
        @snaps="onMenuSnaps"
        @trash="onMenuTrash"
        @send-run="onMenuSendRun"
        @close="nodeMenu = null"
      />

      <button
        v-if="
          !showAi &&
          !cv.showOverview &&
          !cv.selNode &&
          !cv.selEdge &&
          cv.canvasId != null
        "
        type="button"
        class="cb-ai-fab"
        title="打开与 AI 对话（画布创作 Agent）"
        @click="showAi = true"
      >
        <Icon name="sparkles" :size="16" />
        <span>与 AI 对话</span>
      </button>

      <CanvasAiPanel
        v-if="showAi && cv.canvasId != null"
        :canvas-id="cv.canvasId"
        @close="showAi = false"
      />
    </div>

    <Transition name="toast">
      <div v-if="cv.toastMsg" class="cb-toast" role="status">
        {{ cv.toastMsg }}
      </div>
    </Transition>

    <CanvasOutputModals :cv="cv" />
    <CanvasEstimateModal :cv="cv" />
    <CanvasRefModal :cv="cv" />
    <CanvasTrashModal :cv="cv" />
    <CanvasSnapshotsModal :cv="cv" />
    <CanvasCopyToModal :cv="cv" />
    <CanvasAdviceModal :cv="cv" />

    <CanvasAssetPicker
      v-if="showAssetPicker && cv.canvasId != null"
      :cv="cv"
      @close="showAssetPicker = false"
    />

    <CanvasStage3dPicker
      v-if="showStage3dPicker && pickerProjectId > 0"
      :project-id="pickerProjectId"
      @add="onStage3dPicked"
      @close="showStage3dPicker = false"
    />

    <AssetPreviewer
      v-if="cv.previewIdx !== null && cv.previewAssets.length"
      :assets="cv.previewAssets"
      :index="cv.previewIdx"
      @close="cv.closePreview()"
      @changed="cv.onPreviewChanged"
      @appended="cv.onPreviewAppended"
    />

    <input
      ref="fileInput"
      type="file"
      multiple
      accept="image/*,video/*,audio/*,.md,.txt,.json"
      class="cb-hidden-file"
      @change="cv.onFilePicked"
    />
  </div>
</template>

<style scoped>
.cb-shell {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: var(--stage);
}

.cb-stage {
  position: absolute;
  inset: 0;
  display: flex;
  min-width: 0;
  min-height: 0;
  background-color: var(--stage);
  background-image: radial-gradient(
    circle,
    color-mix(in srgb, var(--text-3) 26%, transparent) 1px,
    transparent 1.4px
  );
  background-size: 28px 28px;
}

.cb-errbar {
  position: absolute;
  top: 80px;
  left: 50%;
  z-index: 24;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(640px, calc(100% - 32px));
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--bad) 38%, transparent);
  border-radius: 12px;
  background: var(--bad-weak);
  color: var(--bad);
  font-size: 12.5px;
  box-shadow: var(--shadow);
  transform: translateX(-50%);
  backdrop-filter: blur(12px);
}

.cb-errbar-t {
  flex: 1;
  min-width: 0;
  color: var(--text);
  word-break: break-word;
}

.cb-ai-fab {
  position: absolute;
  right: 16px;
  bottom: 16px;
  z-index: 14;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 40px;
  padding: 0 16px;
  border: 1px solid color-mix(in srgb, var(--accent) 46%, var(--border));
  border-radius: 14px;
  background: color-mix(in srgb, var(--accent) 15%, var(--panel));
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.cb-ai-fab .ic {
  color: var(--accent-h);
}

.cb-ai-fab:hover,
.cb-ai-fab:focus-visible {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 24%, var(--panel));
}

.cb-toast {
  position: fixed;
  left: 50%;
  bottom: 72px;
  z-index: 40;
  max-width: 72vw;
  padding: 9px 18px;
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--panel-2);
  color: var(--text);
  font-size: 12.5px;
  box-shadow: var(--shadow-lg);
  transform: translateX(-50%);
  /* 纯文本状态气泡，不承载操作；悬在画布上方时不能吞掉底部区域的双击建节点手势 */
  pointer-events: none;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px);
}

.cb-hidden-file {
  display: none;
}

@media (pointer: coarse) {
  .cb-ai-fab {
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cb-ai-fab,
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
