<script setup lang="ts">
// 资产预览器 · 内嵌舞台：复用统一舞台分支做页面内展示，不挂遮罩/顶栏，也不锁页面滚动与键盘
import type { Asset } from '../../../lib/types'
import AssetStage from './AssetStage.vue'
import { useAssetPreviewer } from './use-asset-previewer'

const props = defineProps<{
  assets: Asset[]
  index?: number
  readonly?: boolean
}>()
const emit = defineEmits<{
  close: []
  changed: [asset: Asset]
  removed: [asset: Asset]
  appended: [asset: Asset]
}>()

const {
  MIN_SCALE,
  MAX_SCALE,
  cur,
  vkind,
  isTextLike,
  tooBig,
  linkInfo,
  openHref,
  linkFetching,
  linkMsg,
  linkErr,
  fetchLinkBody,
  copyLink,
  text,
  textLoading,
  textErr,
  jsonHtml,
  jsonBad,
  copied,
  scale,
  tx,
  ty,
  dragging,
  imgErr,
  stageEl,
  onImgLoad,
  onWheel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  zoomBy,
  toggleDouble,
  resetImage,
  downloadHref,
  draft,
  editing,
  editSaving,
} = useAssetPreviewer(props, emit, { inline: true })
</script>

<template>
  <div ref="stageEl" class="ias" :class="`ias-${vkind}`">
    <AssetStage
      v-if="cur"
      v-model:draft="draft"
      v-model:img-err="imgErr"
      :cur="cur"
      :vkind="vkind"
      :is-text-like="isTextLike"
      :too-big="tooBig"
      :editing="editing"
      :edit-saving="editSaving"
      :text="text"
      :text-loading="textLoading"
      :text-err="textErr"
      :json-html="jsonHtml"
      :json-bad="jsonBad"
      :scale="scale"
      :tx="tx"
      :ty="ty"
      :dragging="dragging"
      :MIN_SCALE="MIN_SCALE"
      :MAX_SCALE="MAX_SCALE"
      :link-info="linkInfo"
      :open-href="openHref"
      :link-fetching="linkFetching"
      :link-msg="linkMsg"
      :link-err="linkErr"
      :copied="copied"
      :readonly="!!readonly"
      :download-href="downloadHref"
      :on-img-load="onImgLoad"
      :on-wheel="onWheel"
      :on-pointer-down="onPointerDown"
      :on-pointer-move="onPointerMove"
      :on-pointer-up="onPointerUp"
      :zoom-by="zoomBy"
      :toggle-double="toggleDouble"
      :reset-image="resetImage"
      :on-copy-link="copyLink"
      :on-fetch-link-body="fetchLinkBody"
    />
  </div>
</template>

<style scoped>
.ias {
  position: relative;
  flex: 1 1 auto;
  align-self: stretch;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

/* 文本类比媒体更易超宽超高：左上对齐并允许内部滚动 */
.ias-markdown,
.ias-json,
.ias-text {
  overflow-y: auto;
  align-items: flex-start;
  justify-content: flex-start;
  padding: 14px 18px;
}
</style>
