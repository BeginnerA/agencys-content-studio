<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import RefGenPanel from './RefGenPanel.vue'
import EntityCard from './EntityCard.vue'
import EntityFormModal from './EntityFormModal.vue'
import RefGenModal from './RefGenModal.vue'
import { useEntitiesPage } from './use-entities'

const s = useEntitiesPage()
const {
  KINDS,
  kind,
  cfg,
  items,
  projects,
  loading,
  err,
  projectFilter,
  selected,
  polishing,
  notice,
  switchKind,
  onFilterChange,
  openNew,
  polishSelected,
  REFGEN_MAX_ITEMS,
  openRefGen,
} = s

const filterOptions = computed(() => [
  { value: '', label: '全部归属' },
  { value: 'global', label: '仅全局' },
  ...projects.value.map((p) => ({
    value: String(p.id),
    label: `项目#${p.id} ${p.name}`,
  })),
])
</script>

<template>
  <div class="entities-page">
    <div class="page-h">
      <h1>素材</h1>
      <div class="tabs" role="tablist" aria-label="素材类型">
        <button
          v-for="k in KINDS"
          :key="k.kind"
          class="tab"
          :class="{ on: kind === k.kind }"
          role="tab"
          :aria-selected="kind === k.kind"
          @click="switchKind(k.kind)"
        >
          <Icon :name="k.icon" :size="14" /> {{ k.label }}
        </button>
      </div>
      <span class="sub">{{ items.length }} 项</span>
      <Select
        v-model="projectFilter"
        :options="filterOptions"
        style="width: 180px"
        aria-label="按归属筛选"
        @change="onFilterChange"
      />
      <button
        class="btn"
        style="margin-left: auto"
        :disabled="polishing || !selected.size"
        :title="
          selected.size
            ? `已选素材批量出参考图（≤${REFGEN_MAX_ITEMS} 项，完成后自动挂接）`
            : '先勾选素材卡片'
        "
        @click="openRefGen"
      >
        <Icon name="imageplus" :size="14" /> 生成参考图（{{ selected.size }}）
      </button>
      <button
        class="btn"
        :disabled="polishing || !selected.size"
        :title="
          selected.size
            ? `对已选 ${selected.size} 项润色 appearance（≤10 项/次）`
            : '先勾选素材卡片'
        "
        @click="polishSelected"
      >
        <Icon name="sparkles" :size="14" />
        {{ polishing ? '润色中…' : `批量润色（${selected.size}）` }}
      </button>
      <button class="btn primary" @click="openNew">
        <Icon name="plus" :size="14" :stroke-width="2.2" /> 新建{{ cfg.label }}
      </button>
    </div>

    <div v-if="err" class="err-text">{{ err }}</div>
    <div v-if="notice" class="notice-box">{{ notice }}</div>

    <RefGenPanel :s="s" />
    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="!items.length" class="empty">{{ cfg.empty }}</div>

    <div v-else class="grid">
      <EntityCard v-for="c in items" :key="c.id" :s="s" :c="c" />
    </div>

    <EntityFormModal :s="s" />

    <RefGenModal :s="s" />
  </div>
</template>

<style scoped>
/* 整页收进一屏：滚动落在下面的卡片网格，页头、提示条与参考图进度面板不动。
   定高 + 下限（与制作资产库同一形状，不用视口硬闸门）：
   44 = 布局层 .main 的上下内边距；下限 640 = 页头 55 + 一张素材卡 585（1280 宽以上实测），
   素材卡本身近 600px 高，两行在笔记本视口里放不下，所以下限按一行取；
   再矮才把这段差值让给整页滚动，避免列表窗被压到只剩半张卡。
   页面滚动真源仍是 .main */
.entities-page {
  display: flex;
  flex-direction: column;
  height: calc(100dvh - 44px);
  min-height: 640px;
}

/* 常驻区块不参与压缩，余量整块给卡片网格 */
.page-h,
.err-text,
.notice-box,
.refgen,
.empty {
  flex: none;
}

/* 轨道下限取 min(240px, 100%)：窄容器下不硬撑出 240px 的列，
   否则纵向收进一屏后卡片右缘会被滚动区的 overflow-x 裁掉。
   grid-auto-rows: max-content：容器一旦被定高，自定行轨会先平分撑满余量再做对齐
   （align-content 接手时已没有余量），卡片便凭空被拉长；按内容取行高才保住原形状 */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  grid-auto-rows: max-content;
  gap: 14px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* 只写 overflow-y 时 overflow-x 会被提升为 auto，凭空多出一条横向滚动条 */
  overflow-x: hidden;
  overscroll-behavior: contain;
  /* 滚动条槽宽 10px 且真占位：滚动区外扩进 .main 的内边距再补同宽右内边距，
     卡片宽度与不外扩时逐位一致，轨道挪进内边距区、不再紧贴卡片右缘 */
  margin-right: -10px;
  padding-right: 10px;
}
/* 批量润色结果 notice */
.notice-box {
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px solid rgb(34 197 94 / 35%);
  border-radius: 9px;
  background: var(--ok-weak);
  color: var(--ok);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-line;
}
</style>
