<script setup lang="ts">
/** 步骤产物网格:asset_ids → 资产详情 → 复用资产列表卡片(只读、内联预览)。 */
import { ref, watch } from 'vue'
import AssetGrid from '../../components/asset/AssetGrid.vue'
import { assetApi } from '../../lib/api'
import type { Asset } from '../../lib/types'

/** 单步骤最多渲染的产物数,避免异常长列表拖慢详情页 */
const ASSET_CAP = 24

const props = defineProps<{ assetIds: number[] }>()

const assets = ref<Asset[]>([])
const missing = ref<number[]>([])
const loading = ref(false)

/** 请求序号:步骤重跑后 asset_ids 变化时丢弃过期响应 */
let epoch = 0

async function load(): Promise<void> {
  const ids = props.assetIds.slice(0, ASSET_CAP)
  const current = ++epoch
  assets.value = []
  missing.value = []
  if (!ids.length) return
  loading.value = true
  try {
    const settled = await Promise.allSettled(
      ids.map((id) => assetApi.detail(id).then((r) => r.asset)),
    )
    if (current !== epoch) return
    const loaded: Asset[] = []
    const lost: number[] = []
    settled.forEach((result, i) => {
      const id = ids[i]
      if (result.status === 'fulfilled') loaded.push(result.value)
      else if (id !== undefined) lost.push(id)
    })
    assets.value = loaded
    missing.value = lost
  } finally {
    if (current === epoch) loading.value = false
  }
}

watch(() => props.assetIds.join(','), load, { immediate: true })
</script>

<template>
  <div class="artifacts">
    <div v-if="loading" class="muted note">产物加载中…</div>
    <AssetGrid
      v-else-if="assets.length"
      :assets="assets"
      :removable="false"
      :show-favorite="false"
    />
    <div v-if="missing.length" class="muted note">
      无法读取的产物：{{ missing.map((id) => `资产 #${id}`).join('、') }}
    </div>
    <div v-if="assetIds.length > ASSET_CAP" class="muted note">
      仅展示前 {{ ASSET_CAP }} 项（共 {{ assetIds.length }} 项）
    </div>
  </div>
</template>

<style scoped>
.artifacts {
  margin-top: 10px;
}

.note {
  font-size: 11.5px;
  margin-top: 6px;
}
</style>
