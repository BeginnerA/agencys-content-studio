<script setup lang="ts">
/** 3D 导演台节点卡内容：舞台封面 / 角色机位计数 / 打开入口。 */
import type { CanvasDocNode } from '../../../lib/types'
import Icon from '../../common/Icon.vue'
import { assetThumb, stage3dEditorLink } from './internals'

const props = defineProps<{ node: CanvasDocNode }>()
const node = props.node
</script>

<template>
  <div class="s3">
    <div class="s3-head">
      <span v-if="node.seq != null" class="s3-seq">#{{ node.seq }}</span>
      <Icon name="cube" :size="13" />
      <span class="s3-title">{{ node.title }}</span>
      <span class="s3-kind">3D 导演台</span>
    </div>
    <template v-if="node.stage3d">
      <div class="s3-media">
        <img
          v-if="assetThumb(node.stage3d.cover)"
          :src="assetThumb(node.stage3d.cover)!"
          draggable="false"
          alt=""
          loading="lazy"
        />
        <span v-else class="s3-ph">
          <Icon name="cube" :size="22" />
          <em>空白舞台</em>
        </span>
      </div>
      <div class="s3-meta mono">
        {{ node.stage3d.actorCount }} 角色 · {{ node.stage3d.cameraCount }} 机位
      </div>
      <RouterLink
        v-if="stage3dEditorLink(node)"
        class="s3-open"
        :to="stage3dEditorLink(node)!"
        title="打开 3D 导演台（双击节点同效）"
        @pointerdown.stop
        @dblclick.stop
        @click.stop
      >
        <Icon name="external" :size="12" /> 打开导演台
      </RouterLink>
    </template>
    <div
      v-else
      class="s3-warn"
      :title="node.readiness?.problems.join('；') || '舞台数据缺失'"
    >
      <Icon name="alert" :size="11" /> 舞台缺失或已删除
    </div>
  </div>
</template>

<style scoped>
.s3 {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.s3-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-2);
}

.s3-seq {
  flex: none;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--accent-weak);
  color: var(--accent-h);
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.s3-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.s3-kind {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--text-3);
  font-size: 10px;
}

.s3-media {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 108px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
}

.s3-media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.s3-ph {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  color: var(--text-3);
}

.s3-ph em {
  max-width: 180px;
  overflow: hidden;
  font-size: 10.5px;
  font-style: normal;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.s3-meta {
  color: var(--text-3);
  font-size: 10.5px;
}

.s3-open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--code-bg);
  color: var(--text-2);
  font-size: 11.5px;
  text-decoration: none;
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.s3-open:hover {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  color: var(--text);
  text-decoration: none;
}

.s3-warn {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--warn);
  font-size: 11px;
}
</style>
