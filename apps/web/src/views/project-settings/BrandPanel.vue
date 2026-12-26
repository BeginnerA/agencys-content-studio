<script setup lang="ts">
import { ref } from 'vue'
import BrandSettings from '../../components/brand/BrandSettings.vue'
import BrandPreview from '../../components/brand/BrandPreview.vue'
import type { BrandConfig } from '../../lib/types'

defineProps<{ projectId: number }>()

// 预览取的是表单当前草稿，不是库里的已存值：改一笔即重算，无需回读服务端
const brandSnap = ref<BrandConfig>({})
const wmFileSnap = ref('')
const introFileSnap = ref('')
const outroFileSnap = ref('')
const wmPreviewTs = ref(0)

function onPreview(data: { brand: BrandConfig; wmFile: string }) {
  brandSnap.value = data.brand
  wmFileSnap.value = data.wmFile
  introFileSnap.value = (data.brand.intro?.file as string) || ''
  outroFileSnap.value = (data.brand.outro?.file as string) || ''
  wmPreviewTs.value = Date.now()
}
</script>

<template>
  <section class="proj-brand">
    <div class="proj-brand-form">
      <BrandSettings
        scope="project"
        :project-id="projectId"
        @preview="onPreview"
      />
    </div>
    <aside class="proj-brand-preview">
      <BrandPreview
        :brand="brandSnap"
        :wm-file="wmFileSnap"
        :wm-preview-ts="wmPreviewTs"
        :intro-file="introFileSnap"
        :outro-file="outroFileSnap"
      />
    </aside>
  </section>
</template>

<style scoped>
.proj-brand {
  display: grid;
  grid-template-columns: 1fr 340px;
  gap: 24px;
  align-items: start;
}

.proj-brand-form {
  min-width: 0;
}

.proj-brand-preview {
  position: sticky;
  top: 16px;
}

@media (max-width: 960px) {
  .proj-brand {
    grid-template-columns: 1fr;
  }
  .proj-brand-preview {
    position: static;
  }
}
</style>
