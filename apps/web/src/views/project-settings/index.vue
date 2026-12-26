<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import { projectApi } from '../../lib/api'
import type { ProjectDetail } from '../../lib/types'
import BrandPanel from './BrandPanel.vue'
import CreationPanel from './CreationPanel.vue'

const route = useRoute()
const projectId = Number(route.params.id)

const project = ref<ProjectDetail | null>(null)
const loading = ref(true)
const err = ref('')

onMounted(async () => {
  try {
    const { project: p } = await projectApi.detail(projectId)
    project.value = p
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="proj-settings">
    <ProjectStageNav :project-id="projectId" :stage="null" />

    <div class="page-h">
      <h1>{{ project?.name ?? `项目 #${projectId}` }}</h1>
      <span class="sub">项目设置</span>
      <div class="page-h-actions">
        <RouterLink :to="`/projects/${projectId}`" class="btn">
          返回项目总览
        </RouterLink>
      </div>
    </div>

    <div v-if="err" class="err-text">{{ err }}</div>
    <div v-if="loading" class="empty">加载中…</div>

    <template v-else>
      <p class="ps-note muted">
        这里的每一项默认跟随平台设置，改动只作用于本项目；清空覆盖即回到跟随。
      </p>

      <section class="ps-block">
        <header class="ps-head">
          <h2>成片外观</h2>
          <p class="muted">
            字幕样式、水印、片头片尾与合规角标。表单显示的是覆盖平台后的生效值，
            保存时只写入与平台真正偏离的项，其余继续跟随平台默认。
          </p>
        </header>
        <BrandPanel :project-id="projectId" />
      </section>

      <section class="ps-block">
        <header class="ps-head">
          <h2>创作开关</h2>
          <p class="muted">
            对白核验、失败自愈、项目记忆与配音情绪映射，对本项目后续新建的方案生效。
          </p>
        </header>
        <CreationPanel :project-id="projectId" />
      </section>
    </template>
  </div>
</template>

<style scoped>
.proj-settings {
  max-width: 1180px;
}

/* 说明行紧贴页头，与首块标题之间不留第二层留白 */
.ps-note {
  margin: -8px 0 22px;
  font-size: 12.5px;
}

.ps-block + .ps-block {
  margin-top: 28px;
}

.ps-head {
  margin-bottom: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.ps-head h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.2px;
}

.ps-head p {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
