<script setup lang="ts">
/** stage3d 节点检查器面板：展示舞台摘要与封面，入口跳转 3D 导演台编辑器。 */
import type { CanvasDocNode } from '../../../lib/types'
import { fmtTime } from '../../../lib/format'
import Icon from '../../common/Icon.vue'

const props = defineProps<{ node: CanvasDocNode }>()
const node = props.node
</script>

<template>
  <section v-if="node.kind === 'stage3d'" class="sec">
    <div class="sec-h">3D 导演台</div>
    <template v-if="node.stage3d">
      <div v-if="node.stage3d.cover" class="cover">
        <img
          :src="node.stage3d.cover.urls.thumb ?? node.stage3d.cover.urls.file"
          :alt="`${node.stage3d.name} 封面`"
          loading="lazy"
        />
      </div>
      <div class="kvs">
        <div class="kv">
          <span class="k">舞台</span>
          <span class="v">{{ node.stage3d.name }}</span>
        </div>
        <div class="kv">
          <span class="k">编号</span>
          <span class="v mono">#{{ node.stage3d.id }}</span>
        </div>
        <div class="kv">
          <span class="k">内容</span>
          <span class="v"
            >{{ node.stage3d.actorCount }} 角色 ·
            {{ node.stage3d.cameraCount }} 机位</span
          >
        </div>
        <div class="kv">
          <span class="k">更新</span>
          <span class="v mono">{{ fmtTime(node.stage3d.updatedAt) }}</span>
        </div>
      </div>
      <div class="ops">
        <RouterLink
          class="btn sm primary"
          :to="`/projects/${node.stage3d.projectId}/stage3d/${node.stage3d.id}`"
          title="打开 3D 导演台编辑器"
        >
          <Icon name="cube" :size="12" /> 打开导演台
        </RouterLink>
      </div>
      <div class="muted mini">
        舞台文档保存在项目 3D 导演台列表；删除画布节点只移除引用，不删除舞台。
      </div>
    </template>
    <div v-else class="err-text">舞台数据缺失或已删除（画布节点保留引用）</div>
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

.cover {
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  max-height: 150px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.cover img {
  display: block;
  width: 100%;
  max-height: 150px;
  object-fit: cover;
}

.ops {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ops :deep(.btn) {
  text-decoration: none;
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

.mini {
  font-size: 11px;
  line-height: 1.6;
}
</style>
