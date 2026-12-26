<script setup lang="ts">
import type { CanvasDocNode } from '../../../lib/types'
import { KIND_TEXT, variantCaption } from '../../../lib/format'
import { assetThumb } from './internals'

defineProps<{
  node: CanvasDocNode
  openPreview: (assetId: number | null) => Promise<void>
}>()
</script>

<template>
  <!-- ===== variant 节点：形象直通（实体参考图行 + 对应资产） ===== -->
  <section class="sec">
    <div class="sec-h">形象</div>
    <template v-if="node.variant">
      <button
        v-if="node.variant.asset"
        type="button"
        class="resbox"
        title="点击预览形象图"
        @click="openPreview(node.variant.asset.id)"
      >
        <img
          v-if="assetThumb(node.variant.asset)"
          :src="assetThumb(node.variant.asset)!"
          alt=""
        />
        <span v-else class="muted">{{
          KIND_TEXT[node.variant.asset.kind] ?? node.variant.asset.kind
        }}</span>
      </button>
      <div v-else class="resbox muted">形象图缺失</div>
      <div class="kvs">
        <div class="kv">
          <span class="k">形象</span
          ><span class="v">{{ variantCaption(node.variant) }}</span>
        </div>
        <div class="kv">
          <span class="k">实体</span
          ><span class="v mono">#{{ node.variant.entityId }}</span>
        </div>
        <div class="kv">
          <span class="k">引用</span
          ><span class="v mono">#{{ node.variant.referenceId }}</span>
        </div>
        <div class="kv">
          <span class="k">状态</span
          ><span class="v" :class="{ off: !node.variant.enabled }">
            {{ node.variant.enabled ? '启用' : '已停用' }}
          </span>
        </div>
      </div>
      <div v-if="!node.variant.enabled" class="warn-text">
        该形象已停用，下游执行不会选用。
      </div>
      <div
        v-if="node.readiness && node.readiness.problems.length"
        class="plist"
      >
        <div
          v-for="(p, i) in node.readiness.problems"
          :key="i"
          class="err-text"
        >
          {{ p }}
        </div>
      </div>
      <div class="muted mini">
        形象节点引用实体参考图；可在右侧连线接入下游生成节点。
      </div>
    </template>
    <div v-else class="err-text">形象数据缺失（可能已被引用删除）</div>
  </section>
</template>

<style scoped>
.sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}

.sec-h {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
  letter-spacing: 0.4px;
}

.mini {
  font-size: 11px;
}

.resbox {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--code-bg);
  overflow: hidden;
  cursor: pointer;
  padding: 0;
  min-height: 84px;
}

.resbox:hover {
  border-color: var(--accent);
}

.resbox img {
  display: block;
  width: 100%;
  max-height: 190px;
  object-fit: contain;
}

.kvs {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.kv {
  display: flex;
  gap: 8px;
  font-size: 12px;
}

.kv .k {
  flex: none;
  width: 48px;
  color: var(--text-3);
}

.kv .v {
  min-width: 0;
  color: var(--text-2);
  word-break: break-all;
}

.kv .v.off {
  color: var(--warn);
}

.warn-text {
  font-size: 11.5px;
  color: var(--warn);
}

.plist {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
