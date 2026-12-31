<script setup lang="ts">
/**
 * 画布工作台顶栏：左侧项目 / 画布切换与资产库入口，中部集筛选与项目钉住，
 * 右侧撤销重做、总览、快照、导出、送去运行与更多菜单（画布管理 / 布局 / 阶段跳转）。
 * 顶栏浮在画面上方，不占画布高度；选项与菜单由 use-canvas-topbar 装配。
 */
import { toRef } from 'vue'
import ActionMenu from '../../components/common/ActionMenu.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import { useCanvasTopbar, type CanvasTopBarDeps } from './use-canvas-topbar'

const props = defineProps<{ cv: CanvasTopBarDeps }>()
const emit = defineEmits<{ toggleOverview: [] }>()

const cv = props.cv
const canvasNameInput = toRef(cv, 'canvasNameInput')
const {
  projectOptions,
  canvasOptions,
  episodeSelectOptions,
  onEpisodeChange,
  statsTitle,
  pinnedAspect,
  pinnedStyleCount,
  libraryLink,
  projectSettingsLink,
  sendRunTitle,
  exportItems,
  moreItems,
} = useCanvasTopbar(cv)
</script>

<template>
  <header class="cb-top" @keydown.space.stop>
    <div class="cb-top-left">
      <RouterLink
        class="cb-brand"
        to="/"
        title="百工工作室 · 返回项目列表"
        aria-label="返回项目列表"
      >
        <svg viewBox="0 0 84 84" aria-hidden="true">
          <defs>
            <linearGradient id="cbmkbg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="var(--accent-h)" />
              <stop offset=".62" stop-color="var(--accent)" />
              <stop offset="1" stop-color="var(--indigo-deep)" />
            </linearGradient>
            <linearGradient id="cbmkg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="var(--ok)" />
              <stop offset="1" stop-color="var(--ok)" />
            </linearGradient>
          </defs>
          <rect width="84" height="84" rx="19" fill="url(#cbmkbg)" />
          <rect
            x="22"
            y="33"
            width="13"
            height="24"
            rx="3.5"
            fill="var(--code-bg)"
          />
          <rect
            x="22"
            y="33"
            width="6.5"
            height="24"
            rx="3"
            fill="var(--img-ph)"
          />
          <rect
            x="41.5"
            y="28.5"
            width="25"
            height="33"
            rx="8.5"
            fill="url(#cbmkg)"
          />
          <rect
            x="34.5"
            y="38"
            width="7"
            height="14"
            rx="2.4"
            fill="url(#cbmkg)"
          />
        </svg>
      </RouterLink>

      <div class="cb-doc">
        <Select
          v-model="cv.projSel"
          :options="projectOptions"
          class="cb-select cb-project-select"
          placeholder="选择项目"
          aria-label="切换项目"
          :disabled="!cv.projects.length"
        />
        <span class="cb-doc-sep" aria-hidden="true">/</span>
        <input
          v-if="cv.renamingCanvas"
          ref="canvasNameInput"
          v-model="cv.canvasNameDraft"
          class="cb-name-input"
          aria-label="画布名称"
          @keydown.enter.stop.prevent="cv.saveCanvasName"
          @keydown.esc.stop.prevent="cv.renamingCanvas = false"
          @blur="cv.saveCanvasName"
        />
        <Select
          v-else
          v-model="cv.canvasSel"
          :options="canvasOptions"
          class="cb-select cb-canvas-select"
          placeholder="选择画布"
          aria-label="切换画布"
          :disabled="!cv.canvases.length"
        />
      </div>

      <RouterLink
        class="cb-asset-link"
        :to="libraryLink"
        title="切换到资产库列表视图"
      >
        <Icon name="list" :size="15" />
        <span>资产管理</span>
      </RouterLink>

      <span
        v-if="cv.listErr"
        class="cb-list-warn"
        role="status"
        :title="cv.listErr"
      >
        <Icon name="alert" :size="14" />
      </span>
    </div>

    <div class="cb-top-center">
      <template v-if="cv.doc">
        <div
          class="cb-chip cb-episode"
          title="按剧集过滤节点；无集关联的节点只在全集视图出现"
        >
          <Icon name="film" :size="13" />
          <Select
            :model-value="cv.episode == null ? '' : String(cv.episode)"
            :options="episodeSelectOptions"
            class="cb-episode-select"
            aria-label="按集过滤画布节点"
            @change="onEpisodeChange"
          />
        </div>
        <RouterLink
          v-if="pinnedAspect"
          class="cb-chip cb-pin"
          :to="projectSettingsLink"
          title="项目钉住的画幅；生成节点缺省继承，点击去项目设置修改"
        >
          <Icon name="crop" :size="13" />
          <span>{{ pinnedAspect }}</span>
        </RouterLink>
        <RouterLink
          v-if="pinnedStyleCount"
          class="cb-chip cb-pin"
          :to="projectSettingsLink"
          :title="`项目钉住 ${pinnedStyleCount} 个风格预设；生成继承，点击去项目设置修改`"
        >
          <Icon name="palette" :size="13" />
          <span>风格 ×{{ pinnedStyleCount }}</span>
        </RouterLink>
      </template>
    </div>

    <div class="cb-top-right">
      <span v-if="cv.doc" class="cb-count" :title="statsTitle">
        {{ cv.nodes.length }} 个节点
      </span>

      <div class="cb-tool-group" role="group" aria-label="文档与视图操作">
        <button
          type="button"
          class="cb-iconbtn"
          :disabled="!cv.canUndo"
          :title="cv.undoTitle"
          aria-label="撤销"
          @click="cv.onUndo"
        >
          <Icon name="undo" :size="16" />
        </button>
        <button
          type="button"
          class="cb-iconbtn"
          :disabled="!cv.canRedo"
          :title="cv.redoTitle"
          aria-label="重做"
          @click="cv.onRedo"
        >
          <Icon name="redo" :size="16" />
        </button>
        <span class="cb-tool-sep" aria-hidden="true" />
        <button
          type="button"
          class="cb-iconbtn"
          :class="{ on: cv.showOverview }"
          :aria-pressed="cv.showOverview"
          :disabled="!cv.doc"
          title="节点总览：查看状态并定位"
          aria-label="节点总览"
          @click="emit('toggleOverview')"
        >
          <Icon name="search" :size="16" />
        </button>
        <button
          type="button"
          class="cb-iconbtn"
          :disabled="!cv.doc"
          title="文档快照：保存或恢复画布状态"
          aria-label="文档快照"
          @click="cv.openSnaps"
        >
          <Icon name="clock" :size="16" />
        </button>
      </div>

      <ActionMenu
        :key="`export-${cv.canvasId}`"
        :label="cv.exportBusy ? '打包中…' : cv.imageBusy ? '导出中…' : '导出'"
        icon="download"
        align="end"
        :items="exportItems"
        :disabled="!cv.doc || cv.exportBusy || cv.imageBusy"
      />

      <button
        v-if="cv.failedGenIds.length"
        type="button"
        class="cb-send cb-rerun-failed"
        :disabled="cv.batchBusy"
        :title="`只重跑最新任务失败的 ${cv.failedGenIds.length} 个节点（已成功节点复用产物，不重新生成）`"
        @click="cv.rerunFailed"
      >
        <Icon name="refresh" :size="13" />
        <span>重跑失败 {{ cv.failedGenIds.length }}</span>
      </button>

      <button
        type="button"
        class="cb-send"
        :disabled="!cv.doc || !cv.runAssetIds.length"
        :title="sendRunTitle"
        @click="cv.openSendRun"
      >
        <Icon name="play" :size="14" />
        <span>送去运行</span>
      </button>

      <ActionMenu
        :key="`more-${cv.projectId}-${cv.canvasId}`"
        label="更多"
        icon="more"
        align="end"
        :items="moreItems"
      />
    </div>
  </header>
</template>

<style scoped>
.cb-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 20;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  height: 72px;
  padding: 14px 16px 18px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--stage) 97%, transparent) 0%,
    color-mix(in srgb, var(--stage) 82%, transparent) 58%,
    transparent 100%
  );
  pointer-events: none;
}

.cb-top > * {
  pointer-events: auto;
}

.cb-top-left,
.cb-top-right,
.cb-top-center,
.cb-doc {
  display: flex;
  align-items: center;
  min-width: 0;
}

.cb-top-left {
  justify-self: start;
  gap: 6px;
}

.cb-top-center {
  justify-self: center;
  gap: 6px;
}

.cb-top-right {
  justify-self: end;
  gap: 6px;
}

.cb-brand {
  display: block;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 7px;
  box-shadow: 0 4px 14px -4px color-mix(in srgb, var(--accent) 60%, transparent);
}

.cb-brand svg {
  display: block;
  width: 100%;
  height: 100%;
}

.cb-doc {
  gap: 2px;
}

.cb-doc-sep {
  color: var(--text-3);
  font-size: 13px;
  user-select: none;
}

.cb-select :deep(.u-select-trigger) {
  min-height: 34px;
  padding: 6px 8px;
  border-color: transparent;
  background: transparent;
  border-radius: 10px;
}

.cb-select :deep(.u-select-trigger:hover) {
  background: var(--hover);
  border-color: transparent;
}

.cb-select.is-open :deep(.u-select-trigger) {
  background: var(--raised);
  border-color: var(--border-strong);
  box-shadow: none;
}

.cb-project-select {
  width: clamp(110px, 12vw, 180px);
}

.cb-project-select :deep(.u-select-value) {
  font-weight: 600;
  font-size: 14px;
}

.cb-canvas-select {
  width: clamp(140px, 18vw, 260px);
}

.cb-canvas-select :deep(.u-select-value) {
  color: var(--text-2);
  font-size: 13px;
}

.cb-name-input {
  width: 140px;
  height: 34px;
  padding: 0 8px;
  border: 1px solid var(--accent);
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}

.cb-asset-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  color: var(--text-2);
  font-size: 13px;
  white-space: nowrap;
  text-decoration: none;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-asset-link:hover {
  background: var(--hover);
  color: var(--text);
  text-decoration: none;
}

.cb-list-warn {
  display: inline-flex;
  align-items: center;
  color: var(--warn);
}

.cb-count {
  margin-right: 2px;
  color: var(--text-3);
  font-size: 11.5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.cb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--panel) 86%, transparent);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
  text-decoration: none;
  backdrop-filter: blur(12px);
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}

.cb-chip:hover {
  border-color: var(--border-strong);
  background: var(--raised);
  color: var(--text);
  text-decoration: none;
}

.cb-episode {
  padding-left: 8px;
  padding-right: 2px;
}

.cb-episode .ic {
  color: var(--text-3);
  flex: none;
}

.cb-episode-select {
  width: 92px;
}

.cb-episode-select :deep(.u-select-trigger) {
  min-height: 26px;
  padding: 2px 4px;
  border-color: transparent;
  background: transparent;
  font-size: 11.5px;
}

.cb-episode-select :deep(.u-select-trigger:hover) {
  background: var(--hover);
  border-color: transparent;
}

.cb-episode-select.is-open :deep(.u-select-trigger) {
  background: var(--raised);
  border-color: var(--border-strong);
  box-shadow: none;
}

.cb-tool-group {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: color-mix(in srgb, var(--panel) 88%, transparent);
  backdrop-filter: blur(12px);
}

.cb-tool-sep {
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--border);
}

.cb-iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-iconbtn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.cb-iconbtn.on {
  background: var(--accent-weak);
  color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent);
}

.cb-iconbtn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.cb-top-right :deep(.action-menu-trigger),
.cb-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--panel) 88%, transparent);
  color: var(--text-2);
  font-family: inherit;
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  backdrop-filter: blur(12px);
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.cb-top-right :deep(.action-menu-trigger:hover:not(:disabled)),
.cb-send:hover:not(:disabled) {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text);
}

.cb-top-right :deep(.action-menu-trigger.is-open) {
  background: var(--raised);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  color: var(--text);
}

.cb-top-right :deep(.action-menu-trigger:disabled),
.cb-send:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.cb-send {
  padding: 0 12px;
}

.cb-send:disabled {
  pointer-events: auto;
}

.cb-rerun-failed {
  border-color: color-mix(in srgb, var(--bad) 45%, var(--border));
  color: color-mix(in srgb, var(--bad) 82%, var(--text));
}

.cb-rerun-failed:hover:not(:disabled) {
  background: color-mix(in srgb, var(--bad) 14%, var(--panel));
  border-color: color-mix(in srgb, var(--bad) 62%, var(--border));
  color: var(--text);
}

@media (max-width: 1280px) {
  .cb-pin {
    display: none;
  }

  .cb-count {
    display: none;
  }
}

@media (max-width: 1040px) {
  .cb-asset-link span {
    display: none;
  }

  .cb-project-select {
    width: clamp(100px, 18vw, 160px);
  }

  .cb-canvas-select {
    width: clamp(88px, 14vw, 128px);
  }
}

@media (max-width: 900px) {
  .cb-top-center {
    display: none;
  }

  .cb-top {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .cb-send span {
    display: none;
  }

  .cb-send {
    width: 34px;
    padding: 0;
  }

  .cb-top-right :deep(.action-menu-trigger span) {
    display: none;
  }

  .cb-top-right :deep(.action-menu-trigger) {
    width: 34px;
    padding: 0;
  }
}

@media (pointer: coarse) {
  .cb-iconbtn {
    width: 44px;
    height: 44px;
  }

  .cb-top-right :deep(.action-menu-trigger),
  .cb-send {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cb-asset-link,
  .cb-chip,
  .cb-iconbtn,
  .cb-top-right :deep(.action-menu-trigger),
  .cb-send {
    transition: none;
  }
}
</style>
