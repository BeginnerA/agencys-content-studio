<script setup lang="ts">
import { ref } from 'vue'
import type { CanvasDocNode } from '../../../lib/types'
import { KIND_TEXT, variantCaption } from '../../../lib/format'
import VersionHistoryPanel from '../../version/VersionHistoryPanel.vue'
import { assetThumb, entKindText } from './internals'

const props = defineProps<{
  node: CanvasDocNode
  openPreview: (assetId: number | null) => Promise<void>
  addVariant?: (p: {
    entityId: number
    referenceId: number
  }) => void | Promise<void>
}>()

const adding = ref<number | null>(null)
const addErr = ref('')

async function onAddVariant(referenceId: number): Promise<void> {
  const ent = props.node.entity
  if (!ent || !props.addVariant || adding.value != null) return
  addErr.value = ''
  adding.value = referenceId
  try {
    await props.addVariant({ entityId: ent.id, referenceId })
  } catch (e) {
    addErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    adding.value = null
  }
}
</script>

<template>
  <!-- ===== entity 节点：实体直通 ===== -->
  <template v-if="node.kind === 'entity'">
    <section class="sec">
      <div class="sec-h">实体</div>
      <template v-if="node.entity">
        <button
          v-if="node.entity.asset"
          type="button"
          class="resbox"
          title="点击预览参考图"
          @click="openPreview(node.entity.asset.id)"
        >
          <img
            v-if="assetThumb(node.entity.asset)"
            :src="assetThumb(node.entity.asset)!"
            alt=""
          />
          <span v-else class="muted">{{
            KIND_TEXT[node.entity.asset.kind] ?? node.entity.asset.kind
          }}</span>
        </button>
        <div class="kvs">
          <div class="kv">
            <span class="k">名称</span
            ><span class="v">{{ node.entity.name }}</span>
          </div>
          <div class="kv">
            <span class="k">类型</span
            ><span class="v">{{ entKindText(node.entity.kind) }}</span>
          </div>
          <div class="kv">
            <span class="k">参考图</span
            ><span class="v mono">{{ node.entity.refCount }} 张</span>
          </div>
        </div>
        <div class="muted mini">
          下游节点执行时按实体参考图注入（受实体截断策略约束）。
        </div>
        <!-- 实体档案「历史 · 影响」（版本快照可还原；影响仅报告不生成） -->
        <details class="verbox">
          <summary>历史 · 影响</summary>
          <VersionHistoryPanel kind="entity" :obj-id="node.entity.id" />
        </details>
      </template>
      <div v-else class="err-text">实体数据缺失（可能已被删除）</div>
    </section>

    <!-- 形象列表：每个实体参考图可单独放到画布成形象卡 -->
    <section v-if="node.entity" class="sec">
      <div class="sec-h">形象（{{ node.entity.variants.length }}）</div>
      <div v-if="node.entity.variants.length" class="vlist">
        <div
          v-for="v in node.entity.variants"
          :key="v.referenceId"
          class="vrow"
          :class="{ off: !v.enabled }"
        >
          <button
            v-if="v.asset"
            type="button"
            class="vthumb"
            title="点击预览形象图"
            @click="openPreview(v.asset.id)"
          >
            <img
              v-if="assetThumb(v.asset)"
              :src="assetThumb(v.asset)!"
              alt=""
            />
            <span v-else class="muted">{{
              KIND_TEXT[v.asset.kind] ?? v.asset.kind
            }}</span>
          </button>
          <div v-else class="vthumb muted">无图</div>
          <div class="vmeta">
            <div class="vcap">{{ variantCaption(v) }}</div>
            <div class="vsub mono">
              引用 #{{ v.referenceId }}
              <template v-if="!v.enabled"> · 已停用</template>
            </div>
          </div>
          <button
            v-if="addVariant"
            type="button"
            class="btn sm"
            :disabled="adding != null"
            :title="
              v.enabled
                ? '新建形象节点放到画布'
                : '已停用的形象仍可放到画布，下游执行不会选用'
            "
            @click="onAddVariant(v.referenceId)"
          >
            {{ adding === v.referenceId ? '添加中…' : '放到画布' }}
          </button>
        </div>
      </div>
      <div v-else class="muted mini">暂无形象</div>
      <div v-if="addErr" class="err-text">{{ addErr }}</div>
    </section>
  </template>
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

/* 实体版本面板（折叠，避免撑高默认视图） */
.verbox {
  border-top: 1px solid var(--border);
  padding-top: 8px;
}

.verbox > summary {
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
  list-style: none;
}

.verbox > summary::-webkit-details-marker {
  display: none;
}

.verbox > summary::before {
  content: '▸ ';
  color: var(--text-3);
}

.verbox[open] > summary::before {
  content: '▾ ';
}

.verbox[open] > summary {
  margin-bottom: 8px;
}

.vlist {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.vrow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--code-bg);
}

.vrow.off {
  opacity: 0.68;
}

.vthumb {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  font-size: 10px;
  cursor: pointer;
}

.vthumb:hover {
  border-color: var(--accent);
}

.vthumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.vmeta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.vcap {
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vsub {
  font-size: 10.5px;
  color: var(--text-3);
}
</style>
