<script setup lang="ts">
/**
 * 3D 导演台编辑器：左侧素材面板 / 中部 WebGL 视口 / 右侧对象与属性双面板（两栏高度配比可拖）。
 * 舞台文档（doc）是唯一真源：所有属性编辑都改 doc，由引擎增量同步到三维场景。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import type { Asset, Stage3dActor, Stage3dPoseAdjust } from '../../lib/types'
import Stage3dAiPanel from './Stage3dAiPanel.vue'
import Stage3dLeftPanel from './Stage3dLeftPanel.vue'
import Stage3dObjectsPanel from './Stage3dObjectsPanel.vue'
import Stage3dPosePresetModal from './Stage3dPosePresetModal.vue'
import Stage3dPropertiesPanel from './Stage3dPropertiesPanel.vue'
import { clonePoseAdjust } from './stage3d-pose'
import { useStage3dEditor } from './use-stage3d-editor'
import { useStage3dSplit } from './use-stage3d-split'
import type { Stage3dAspectKey } from './stage3d-presets'
import {
  createStage3dEngine,
  fitAspectRect,
  pipRect,
  type Stage3dEngine,
  type Stage3dLabelPoint,
  type Stage3dTransformMode,
} from './use-stage3d-engine'
import { createStage3dMotionBridge } from './use-stage3d-motion'
import type { Stage3dCameraMovePreset } from './stage3d-camera-moves'
import { useStage3dShortcuts } from './use-stage3d-shortcuts'
import Stage3dViewportOverlay from './Stage3dViewportOverlay.vue'

const ed = useStage3dEditor()
const {
  projectId,
  stageId,
  doc,
  name,
  models,
  renders,
  loadingRenders,
  loadRenders,
  loading,
  err,
  notice,
  noticeBad,
  saving,
  rendering,
  uploading,
  selection,
  transformMode,
  cameraView,
  aspect,
  aspectOptions,
  aspectMeta,
  envPreset,
  envPresetOptions,
  lastRender,
  dirty,
  canUndo,
  canRedo,
  selectedActor,
  selectedCamera,
  activeCamera,
  load,
  save,
  renderPhoto,
  undo,
  redo,
  addActor,
  addActorFromModel,
  addActorFromCharacter,
  importCharacter,
  addActorFromLibrary,
  setActorMotion,
  setActorMotionTime,
  removeActor,
  setActorVisible,
  setActorLocked,
  setCameraLocked,
  duplicateActor,
  removeSelected,
  addCamera,
  addCameraFromPreset,
  removeCamera,
  setActiveCamera,
  usePreviewAsCamera,
  addLight,
  removeLight,
  applyEnvPreset,
  addActorModel,
  uploadModels,
  setNotice,
} = ed

/** 「与 AI 对话」面板开关 */
const showAi = ref(false)
let stageSyncing = false
let syncQueued = false

function pruneSelection(): void {
  const cur = selection.value
  if (!cur || !doc.value) return
  const alive =
    cur.kind === 'actor'
      ? doc.value.actors.some((a) => a.id === cur.id)
      : doc.value.cameras.some((c) => c.id === cur.id)
  if (!alive) selection.value = null
}

/** 助手写工具落库后重新拉取舞台文档：本地有未保存修改时跳过，避免覆盖用户正在编辑的内容 */
async function onStageChanged(): Promise<void> {
  if (dirty.value) {
    setNotice(
      '助手已修改舞台，但本地有未保存的修改，已跳过自动同步；请先保存或刷新',
      true,
    )
    return
  }
  if (stageSyncing) {
    syncQueued = true
    return
  }
  stageSyncing = true
  try {
    do {
      syncQueued = false
      await load()
      pruneSelection()
    } while (syncQueued && !dirty.value)
  } finally {
    stageSyncing = false
  }
}

/** 发起一轮前先把本地未保存的舞台改动落库，助手随后读到的是同一份文档 */
async function onBeforeAgentSend(): Promise<boolean> {
  if (!dirty.value) return true
  return await save(engine ?? undefined)
}

const viewportEl = ref<HTMLDivElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
let engine: Stage3dEngine | null = null
let vpObserver: ResizeObserver | null = null
const vpSize = ref({ w: 0, h: 0 })
const pipOn = ref(true)
const actorLabels = ref<Stage3dLabelPoint[]>([])
const previewOpen = ref(false)
const previewIndex = ref(0)
/** 正在预览的运镜预设（引擎侧播完自动清空）；再点同一张卡或换一张即停/重播 */
const cameraMove = ref<{ id: string; name: string } | null>(null)
/** 角色属性停在「姿势」页签时，视口显示该角色的骨架叠加层 */
const poseMode = ref(false)
/** 「预设动作姿势」弹窗开关 */
const posePresetOpen = ref(false)
/** 姿势页签打开且角色有骨架时，视口提示可直接拖拽关节编辑 */
const poseDragHint = computed(() => {
  const a = selectedActor.value
  return (
    poseMode.value &&
    !!a &&
    (a.presetKind === 'character' || a.modelKind === 'fbx')
  )
})

// 右列两块面板的高度配比：把手只改对象面板那一档占比，属性面板吃剩下的空间
const rightEl = ref<HTMLDivElement | null>(null)
const objectsCollapsed = ref(false)
const {
  dragging: splitDragging,
  splitStyle,
  valueNow: splitValue,
  valueText: splitValueText,
  ariaMin: splitMin,
  ariaMax: splitMax,
  onPointerDown: onSplitDown,
  onPointerMove: onSplitMove,
  onPointerUp: onSplitUp,
  onKeyDown: onSplitKey,
  onDoubleClick: onSplitDblClick,
} = useStage3dSplit({ container: rightEl, objectsCollapsed })

// 动作控制条的读数、动作 id→中文名、文档写入全在桥里，外壳只接线不持有动作状态
const motion = createStage3dMotionBridge({
  doc,
  selection,
  selectedActor: () => selectedActor.value,
  getEngine: () => engine,
  setNotice,
  setActorMotion,
  setActorMotionTime,
})
const { motionInfo, motionName } = motion

function openRenderPreview(asset: Asset): void {
  const idx = renders.value.findIndex((r) => r.id === asset.id)
  if (idx < 0) return
  previewIndex.value = idx
  previewOpen.value = true
}

// 取景框与小窗预览矩形由同一组算法给出：外壳叠加层与引擎渲染矩形逐像素对齐
const frameBox = computed(() =>
  fitAspectRect(vpSize.value.w, vpSize.value.h, aspectMeta.value.ratio),
)
const pipBox = computed(() =>
  pipRect(vpSize.value.w, vpSize.value.h, aspectMeta.value.ratio),
)

function initEngine(): void {
  if (engine || !viewportEl.value || !canvasEl.value) return
  engine = createStage3dEngine(viewportEl.value, canvasEl.value, {
    onSelect: (sel) => {
      selection.value = sel
    },
    onActorTransform: (id, transform) => {
      const actor = doc.value?.actors.find((a) => a.id === id)
      if (actor) actor.transform = transform
    },
    onCameraPosition: (id, position) => {
      const cam = doc.value?.cameras.find((c) => c.id === id)
      if (cam) cam.position = position
    },
    onPoseAdjust: (id, group, angles) => {
      const actor = doc.value?.actors.find((a) => a.id === id)
      if (actor) actor.poseAdjust[group] = angles
    },
    onLabels: (points) => {
      actorLabels.value = points
    },
    onError: (msg) => setNotice(msg, true),
    onMotionTime: motion.onMotionTime,
    onCameraMoveEnd: () => {
      cameraMove.value = null
    },
  })
  if (doc.value) engine.setDoc(doc.value)
  engine.setTransformMode(transformMode.value)
  engine.setSelection(selection.value)
  engine.setCameraView(cameraView.value)
  engine.setViewAspect(aspectMeta.value.ratio)
  engine.setPip(pipOn.value)
  syncPoseOverlay()
  const vp = viewportEl.value
  if (vp && !vpObserver) {
    vpSize.value = { w: vp.clientWidth, h: vp.clientHeight }
    vpObserver = new ResizeObserver(() => {
      vpSize.value = { w: vp.clientWidth, h: vp.clientHeight }
    })
    vpObserver.observe(vp)
  }
}

async function boot(): Promise<void> {
  await load()
  if (!err.value) {
    initEngine()
    void motion.ensureLabels()
  }
}

function onPoseMode(on: boolean): void {
  poseMode.value = on
}

function onApplyPose(adjust: Stage3dPoseAdjust): void {
  if (selectedActor.value)
    selectedActor.value.poseAdjust = clonePoseAdjust(adjust)
}

function syncPoseOverlay(): void {
  const id =
    poseMode.value && selectedActor.value ? selectedActor.value.id : null
  engine?.setPoseOverlay(id)
}

watch([poseMode, () => selectedActor.value?.id ?? ''], syncPoseOverlay)

function setMode(mode: Stage3dTransformMode): void {
  // 机位只有位置参与运动，旋转 / 缩放对机位无意义
  if (selection.value?.kind === 'camera' && mode !== 'translate') return
  transformMode.value = mode
}

useStage3dShortcuts({
  dirty,
  selection,
  cameraView,
  undo,
  redo,
  save: onSave,
  resetView: onResetView,
  duplicateActor,
  removeSelected,
  setMode,
})

onMounted(() => void boot())
onBeforeUnmount(() => {
  vpObserver?.disconnect()
  vpObserver = null
  engine?.dispose()
  engine = null
})

watch(
  doc,
  (d) => {
    if (engine && d) engine.setDoc(d)
  },
  { deep: true },
)
watch(selection, (sel) => {
  engine?.setSelection(sel)
  // 机位只支持平移（朝向由 lookAt 决定），选中机位时把 gizmo 切回移动
  if (sel?.kind === 'camera' && transformMode.value !== 'translate')
    transformMode.value = 'translate'
})
watch(transformMode, (m) => engine?.setTransformMode(m))
watch(cameraView, (on) => engine?.setCameraView(on))
watch(pipOn, (on) => engine?.setPip(on))
watch(
  () => aspectMeta.value.ratio,
  (ratio) => engine?.setViewAspect(ratio),
)

function onAspectChange(value: Stage3dAspectKey): void {
  const hit = aspectOptions.find((o) => o.value === value)
  if (hit) aspect.value = value
}

function onResetView(): void {
  engine?.resetView()
}

function onSave(): void {
  void save(engine ?? undefined)
}

function onPhoto(): void {
  if (engine) void renderPhoto(engine)
}

function onAddCamera(): void {
  if (engine) addCamera(engine)
}

function onPlayCameraMove(preset: Stage3dCameraMovePreset): void {
  if (!engine) return
  if (cameraMove.value?.id === preset.id) {
    engine.stopCameraMove()
    cameraMove.value = null
    return
  }
  if (!engine.startCameraMove(preset.id, preset.durationSec)) {
    setNotice('当前舞台没有可用机位', true)
    return
  }
  cameraMove.value = { id: preset.id, name: preset.name }
  setNotice(`正在预览运镜「${preset.name}」：${preset.desc}`)
}

function onUsePreview(): void {
  const cam = selectedCamera.value
  if (engine && cam) usePreviewAsCamera(cam.id, engine)
}

function onModelChange(actor: Stage3dActor, value: string): void {
  addActorModel(actor, value)
}

function onToggleActorVisible(id: string): void {
  const actor = doc.value?.actors.find((a) => a.id === id)
  if (actor) setActorVisible(id, actor.visible === false)
}

function onToggleActorLocked(id: string): void {
  const actor = doc.value?.actors.find((a) => a.id === id)
  if (actor) setActorLocked(id, !actor.locked)
}

function onToggleCameraLocked(id: string): void {
  const camera = doc.value?.cameras.find((c) => c.id === id)
  if (camera) setCameraLocked(id, !camera.locked)
}
</script>

<template>
  <div class="s3d-editor">
    <header class="s3d-bar panel">
      <div class="bar-tools">
        <RouterLink :to="`/projects/${projectId}/stage3d`" class="btn sm">
          <Icon name="arrow-left" :size="13" /> 舞台列表
        </RouterLink>
        <input
          v-model="name"
          class="name-input"
          type="text"
          maxlength="100"
          aria-label="舞台名称"
          placeholder="舞台名称"
        />
        <span v-if="dirty" class="dirty" title="有未保存的修改">未保存</span>
        <div class="seg" role="group" aria-label="变换模式">
          <button
            type="button"
            :class="{ on: transformMode === 'translate' }"
            title="移动选中对象（W）"
            @click="setMode('translate')"
          >
            移动
          </button>
          <button
            type="button"
            :class="{ on: transformMode === 'rotate' }"
            :disabled="selection?.kind === 'camera'"
            title="旋转选中对象（E）"
            @click="setMode('rotate')"
          >
            旋转
          </button>
          <button
            type="button"
            :class="{ on: transformMode === 'scale' }"
            :disabled="selection?.kind === 'camera'"
            title="缩放选中对象（R）"
            @click="setMode('scale')"
          >
            缩放
          </button>
        </div>
        <div class="seg" role="group" aria-label="撤销重做">
          <button
            type="button"
            :disabled="!canUndo"
            title="撤销（Ctrl+Z）"
            aria-label="撤销"
            @click="undo"
          >
            <Icon name="undo" :size="13" />
          </button>
          <button
            type="button"
            :disabled="!canRedo"
            title="重做（Ctrl+Shift+Z）"
            aria-label="重做"
            @click="redo"
          >
            <Icon name="redo" :size="13" />
          </button>
        </div>
        <button
          type="button"
          class="btn sm"
          :class="{ primary: cameraView }"
          :title="
            cameraView ? '回到可自由旋转的编辑视角' : '从当前机位观察取景'
          "
          @click="cameraView = !cameraView"
        >
          <Icon name="eye" :size="13" />
          {{ cameraView ? '回到编辑视角' : '机位视角' }}
        </button>
        <span class="cur-cam muted"
          >当前机位：{{ activeCamera?.name ?? '无' }}</span
        >
        <button
          type="button"
          class="btn sm"
          :class="{ primary: showAi }"
          title="打开与 AI 对话（导演台 Agent）"
          @click="showAi = !showAi"
        >
          <Icon name="sparkles" :size="13" /> 与 AI 对话
        </button>
      </div>
      <div class="bar-right">
        <Select
          class="aspect-select"
          :model-value="aspect"
          :options="aspectOptions"
          aria-label="出图画幅"
          @change="onAspectChange"
        />
        <button
          type="button"
          class="btn sm"
          :disabled="saving || !dirty"
          @click="onSave"
        >
          <Icon name="check" :size="13" /> {{ saving ? '保存中…' : '保存' }}
        </button>
        <button
          type="button"
          class="btn sm primary"
          :disabled="rendering"
          :title="`从当前机位按 ${aspectMeta.label}（${aspectMeta.width}×${aspectMeta.height}）渲染静帧并登记为图片资产`"
          @click="onPhoto"
        >
          <Icon name="photo" :size="13" /> {{ rendering ? '出图中…' : '拍照' }}
        </button>
      </div>
    </header>

    <div v-if="err" class="err-text s3d-err">
      {{ err }}
      <button type="button" class="btn sm" @click="boot">重试</button>
    </div>

    <div v-else-if="loading && !doc" class="empty">加载中…</div>

    <div v-else-if="doc" class="s3d-main">
      <!-- 左：素材面板（顶部页签 + 搜索 + 分类卡） -->
      <Stage3dLeftPanel
        :models="models"
        :renders="renders"
        :uploading="uploading"
        :loading-renders="loadingRenders"
        :camera-move-id="cameraMove?.id ?? null"
        :import-character="importCharacter"
        @play-camera-move="onPlayCameraMove"
        @add-actor="addActor"
        @add-model="addActorFromModel"
        @add-character="addActorFromCharacter"
        @add-library="addActorFromLibrary"
        @upload="uploadModels"
        @add-camera="onAddCamera"
        @add-camera-preset="addCameraFromPreset"
        @preview-render="openRenderPreview"
        @reload-renders="loadRenders"
      />

      <!-- 中：WebGL 视口 -->
      <div ref="viewportEl" class="s3d-viewport">
        <canvas ref="canvasEl" class="s3d-canvas" />
        <Stage3dViewportOverlay
          :camera-view="cameraView"
          :pip-on="pipOn"
          :active-camera="activeCamera"
          :aspect="aspect"
          :frame-box="frameBox"
          :pip-box="pipBox"
          :labels="actorLabels"
          :last-render="lastRender"
          :pose-hint="poseDragHint"
          @enter-camera-view="cameraView = true"
          @close-pip="pipOn = false"
          @toggle-pip="pipOn = !pipOn"
          @reset-view="onResetView"
        />
      </div>

      <!-- 右：对象树 + 分隔把手 + 属性面板，把手决定两块面板各占多高 -->
      <div
        ref="rightEl"
        class="s3d-right"
        :class="{ dragging: splitDragging }"
        :style="splitStyle"
      >
        <Stage3dObjectsPanel
          v-model:collapsed="objectsCollapsed"
          :actors="doc.actors"
          :cameras="doc.cameras"
          :active-camera-id="doc.activeCameraId"
          :selection="selection"
          @select-actor="(id: string) => (selection = { kind: 'actor', id })"
          @select-camera="(id: string) => (selection = { kind: 'camera', id })"
          @set-active-camera="setActiveCamera"
          @toggle-actor-visible="onToggleActorVisible"
          @toggle-actor-locked="onToggleActorLocked"
          @toggle-camera-locked="onToggleCameraLocked"
        />
        <div
          class="s3d-vsplit"
          role="separator"
          aria-orientation="horizontal"
          tabindex="0"
          aria-label="调整对象与属性面板的高度占比"
          :aria-valuenow="splitValue"
          :aria-valuemin="splitMin"
          :aria-valuemax="splitMax"
          :aria-valuetext="splitValueText"
          title="拖动调整对象与属性面板的高度占比：上下键微调，双击复位"
          @pointerdown="onSplitDown"
          @pointermove="onSplitMove"
          @pointerup="onSplitUp"
          @pointercancel="onSplitUp"
          @keydown="onSplitKey"
          @dblclick="onSplitDblClick"
        />
        <Stage3dPropertiesPanel
          :doc="doc"
          :selected-actor="selectedActor"
          :selected-camera="selectedCamera"
          :models="models"
          :env-preset="envPreset"
          :env-preset-options="envPresetOptions"
          :aspect="aspect"
          :aspect-options="aspectOptions"
          @model-change="onModelChange"
          @duplicate-actor="duplicateActor"
          @remove-actor="removeActor"
          @set-active-camera="setActiveCamera"
          @use-preview="onUsePreview"
          @remove-camera="removeCamera"
          @aspect-change="onAspectChange"
          @apply-env-preset="applyEnvPreset"
          @add-light="addLight"
          @remove-light="removeLight"
          @pose-mode="onPoseMode"
          @open-pose-presets="posePresetOpen = true"
        />
      </div>
    </div>

    <Stage3dAiPanel
      v-if="showAi && doc"
      :stage-id="stageId"
      :before-send="onBeforeAgentSend"
      @close="showAi = false"
      @changed="onStageChanged"
    />

    <div
      v-if="notice"
      class="s3d-notice"
      :class="{ bad: noticeBad }"
      role="status"
    >
      <Icon :name="noticeBad ? 'alert' : 'check'" :size="14" />
      <span class="notice-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="notice = ''">
        <Icon name="x" :size="12" /> 关闭
      </button>
    </div>

    <AssetPreviewer
      v-if="previewOpen"
      :assets="renders"
      :index="previewIndex"
      @close="previewOpen = false"
    />

    <Stage3dPosePresetModal
      v-if="posePresetOpen && selectedActor"
      :actor="selectedActor"
      :motion-name="motionName"
      :motion-info="motionInfo"
      @close="posePresetOpen = false"
      @apply="motion.applyMotion"
      @play="motion.setPlaying"
      @seek="motion.seek"
      @clear="motion.clear"
      @apply-pose="onApplyPose"
    />
  </div>
</template>

<style scoped src="./editor.css" />
