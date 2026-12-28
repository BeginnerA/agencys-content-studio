<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import AssetGrid from '../../components/asset/AssetGrid.vue'
import AssetTrashModal from '../../components/asset/AssetTrashModal.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import { tagText } from '../../lib/format'
import type { ProjectDetailApi } from './use-project-detail'
const props = defineProps<{ s: ProjectDetailApi }>()
const route = useRoute()
// 影响面板的「版本 #N」深链接携带真实 asset/version；本页无独立版本查看器，至少显式定位到该版本。
const linkedVersion = computed(() => {
  const assetId = Number(route.query.asset)
  const versionId = Number(route.query.version)
  return Number.isSafeInteger(assetId) &&
    assetId > 0 &&
    Number.isSafeInteger(versionId) &&
    versionId > 0
    ? { assetId, versionId }
    : null
})
const {
  activeTab,
  assets,
  assetLoading,
  assetTotal,
  assetErr,
  loadAssets,
  showAddAsset,
  purposeFilter,
  purposes,
  tagFilter,
  allTags,
  tagSelectMode,
  checkedIds,
  bulkTagInput,
  bulkBusy,
  onToggleCheck,
  toggleTagSelect,
  applyBulkTag,
  filteredAssets,
  favOnly,
  assetNotice,
  assetBusy,
  onFavorite,
  onAssetChanged,
  onAssetRemoved,
  onAssetAppended,
  doCleanupVersions,
  doEmptyTrash,
  showTrash,
  trashLoading,
  trashItems,
  trashActing,
  openTrash,
  restoreTrashed,
  purgeTrashed,
} = props.s

const purposeOptions = computed(() => [
  { value: 'all', label: '全部用途' },
  ...purposes.value
    .filter((p) => p !== 'all')
    .map((p) => ({ value: p, label: tagText(p) })),
])
const tagOptions = computed(() => [
  { value: 'all', label: '全部标签' },
  ...allTags.value.map((t) => ({ value: t, label: tagText(t) })),
])
</script>

<template>
  <section
    v-show="activeTab === 'assets'"
    role="tabpanel"
    aria-labelledby="ptab-assets"
  >
    <div class="panel block">
      <div class="bh">
        <span class="bt">资产</span>
        <span class="muted">{{ filteredAssets.length }} 个</span>
        <div class="bh-actions">
          <button
            class="btn sm"
            title="上传文件，或抓取网页正文入库（按 sha256 去重）"
            @click="showAddAsset = true"
          >
            <Icon name="plus" :size="13" /> 添加素材
          </button>
          <label class="fav-ck muted">
            <input v-model="favOnly" type="checkbox" /> 仅收藏
          </label>
          <Select
            v-model="purposeFilter"
            :options="purposeOptions"
            style="width: 150px"
            aria-label="按用途筛选资产"
          />
          <Select
            v-model="tagFilter"
            :options="tagOptions"
            style="width: 130px"
            aria-label="按标签筛选资产"
          />
          <button
            class="btn sm"
            :class="{ danger: tagSelectMode }"
            :disabled="bulkBusy"
            :title="
              tagSelectMode
                ? '退出批量选择（已选自动清空）'
                : '选择多个资产批量追加标签'
            "
            @click="toggleTagSelect"
          >
            {{ tagSelectMode ? '退出批量' : '批量打标' }}
          </button>
          <button
            class="btn sm"
            :disabled="assetBusy"
            title="每组保留最新 / 收藏 / 在用版本，其余移入回收站（可还原）"
            @click="doCleanupVersions"
          >
            清理历史版本
          </button>
          <button
            class="btn sm"
            title="浏览已删除资产：逐条还原或彻底删除（清空回收站入口在弹窗内）"
            @click="openTrash"
          >
            回收站
          </button>
          <button class="btn sm" @click="loadAssets()">刷新</button>
        </div>
      </div>
      <div v-if="assetErr" class="err-text">{{ assetErr }}</div>
      <div v-if="linkedVersion" class="asset-notice" role="status">
        已定位：资产 #{{ linkedVersion.assetId }} 版本 #{{
          linkedVersion.versionId
        }}（来自影响面板链接）
      </div>
      <div v-if="assetNotice" class="asset-notice">{{ assetNotice }}</div>
      <!-- 批量打标工具条（选择模式下展示；应用 = 追加去重） -->
      <div v-if="tagSelectMode" class="bulk">
        <span class="muted">已选 {{ checkedIds.length }} 项</span>
        <input
          v-model="bulkTagInput"
          type="text"
          placeholder="输入标签（追加去重）"
          aria-label="批量标签"
          style="width: 200px"
          :disabled="bulkBusy"
          @keydown.enter.prevent="applyBulkTag"
        />
        <button
          class="btn sm primary"
          :disabled="bulkBusy || !checkedIds.length || !bulkTagInput.trim()"
          @click="applyBulkTag"
        >
          {{ bulkBusy ? '应用中…' : '应用' }}
        </button>
        <button class="btn sm" :disabled="bulkBusy" @click="toggleTagSelect">
          取消
        </button>
        <span class="muted">点击卡片切换选中（不打开预览）</span>
      </div>
      <AssetGrid
        :assets="filteredAssets"
        :loading="assetLoading"
        :selectable="tagSelectMode"
        :checked-ids="checkedIds"
        @toggle-check="onToggleCheck"
        @favorite="onFavorite"
        @changed="onAssetChanged"
        @removed="onAssetRemoved"
        @appended="onAssetAppended"
      />
      <div v-if="assetTotal > assets.length" class="muted trunc">
        仅显示前 {{ assets.length }} 个资产（共 {{ assetTotal }} 个）
      </div>
    </div>
    <AssetTrashModal
      v-if="showTrash"
      :loading="trashLoading"
      :items="trashItems"
      :acting="trashActing"
      :empty-busy="assetBusy"
      @close="showTrash = false"
      @restore="restoreTrashed"
      @purge="purgeTrashed"
      @empty="doEmptyTrash"
    />
  </section>
</template>

<style scoped>
/* ---------- 区块 ---------- */
.block {
  padding: 12px 16px 16px;
  margin-bottom: 18px;
}
.bh {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.bt {
  font-weight: 600;
  font-size: 14px;
}

/* 动作组自己也要能折：控件多到一行装不下时整组落行，而不是把右侧裁掉 */
.bh-actions {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.trunc {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}
/* 资产维护（收藏筛选 / 清理 / 回收） */
.fav-ck {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.asset-notice {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--ok);
  background: var(--ok-weak);
  border: 1px solid rgb(34 197 94 / 24%);
  border-radius: 8px;
  padding: 7px 10px;
}

/* 批量打标工具条 */
.bulk {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0 0 12px;
  padding: 8px 12px;
  border: 1px solid rgb(99 102 241 / 32%);
  border-radius: 8px;
  background: var(--accent-weak);
}
</style>
