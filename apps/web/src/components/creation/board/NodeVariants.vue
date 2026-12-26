<script setup lang="ts">
/**
 * 角色卡展开的形象列表（每个实体参考图一行：缩略 / 摘要 / 放到画布）
 * —— 卡片局部状态由 NodeLayer 持有，这里只渲染并上报 referenceId
 */
import type { CanvasEntityVariant } from '../../../lib/types'
import { variantCaption } from '../../../lib/format'
import Icon from '../../common/Icon.vue'
import { assetThumb } from './internals'

defineProps<{ variants: CanvasEntityVariant[] }>()
const emit = defineEmits<{ add: [referenceId: number] }>()
</script>

<template>
  <div class="cn-variants">
    <div v-if="!variants.length" class="cn-meta">暂无形象</div>
    <div
      v-for="v in variants"
      :key="v.referenceId"
      class="cn-var"
      :class="{ off: !v.enabled }"
    >
      <span class="cn-var-thumb">
        <img
          v-if="assetThumb(v.asset)"
          :src="assetThumb(v.asset)!"
          draggable="false"
          alt=""
          loading="lazy"
        />
        <Icon v-else name="users" :size="14" />
      </span>
      <span class="cn-var-meta">
        <span class="cn-var-cap" :title="variantCaption(v)">{{
          variantCaption(v)
        }}</span>
        <span v-if="!v.enabled" class="cn-var-off">已停用</span>
      </span>
      <button
        type="button"
        class="cn-var-add"
        :title="
          v.enabled
            ? '新建形象节点放到画布'
            : '已停用的形象仍可放到画布，下游执行不会选用'
        "
        @pointerdown.stop
        @dblclick.stop
        @click.stop="emit('add', v.referenceId)"
      >
        放到画布
      </button>
    </div>
  </div>
</template>

<style scoped>
.cn-variants {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 2px;
  border-top: 1px solid var(--border);
}

.cn-var {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 3px 0;
}

.cn-var.off {
  opacity: 0.6;
}

.cn-var-thumb {
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
  color: var(--text-3);
}

.cn-var-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cn-var-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cn-var-cap {
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cn-var-off {
  font-size: 10px;
  color: var(--warn);
}

.cn-var-add {
  flex: none;
  padding: 2px 6px;
  font-size: 10px;
  font-family: inherit;
  line-height: 1.4;
  color: var(--text-2);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 5px;
  cursor: pointer;
}

.cn-var-add:hover {
  color: var(--text);
  border-color: var(--accent);
}

.cn-meta {
  font-size: 10.5px;
  color: var(--text-3);
}
</style>
