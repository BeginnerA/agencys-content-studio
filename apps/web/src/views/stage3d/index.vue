<script setup lang="ts">
/**
 * 3D 导演台列表页：项目内舞台文档的入口。
 * 卡片展示最近一次渲染封面，可新建 / 打开 / 重命名 / 删除舞台。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import { projectApi, stage3dApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { fmtTime } from '../../lib/format'
import type { Stage3dStageView } from '../../lib/types'

const route = useRoute()
const router = useRouter()

const projectId = computed(() => Number(route.params.id))
const projectName = ref('')
const stages = ref<Stage3dStageView[]>([])
const loading = ref(false)
const err = ref('')
const notice = ref('')
const duplicatingId = ref<number | null>(null)
const brokenCovers = ref<Record<number, boolean>>({})

const showCreate = ref(false)
const newName = ref('')
const creating = ref(false)
const createErr = ref('')

const showRename = ref(false)
const renameTarget = ref<Stage3dStageView | null>(null)
const renameName = ref('')
const renaming = ref(false)
const renameErr = ref('')

async function load(): Promise<void> {
  if (!Number.isInteger(projectId.value) || projectId.value <= 0) {
    err.value = '项目 id 非法'
    return
  }
  loading.value = true
  err.value = ''
  try {
    const [pr, sr] = await Promise.all([
      projectApi.detail(projectId.value).catch(() => null),
      stage3dApi.list(projectId.value),
    ])
    if (pr?.project) projectName.value = pr.project.name
    stages.value = sr.items
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  newName.value = ''
  createErr.value = ''
  showCreate.value = true
}

async function submitCreate(): Promise<void> {
  if (creating.value) return
  creating.value = true
  createErr.value = ''
  try {
    const name = newName.value.trim() || `舞台 ${stages.value.length + 1}`
    const r = await stage3dApi.create(projectId.value, name)
    showCreate.value = false
    void router.push(`/projects/${projectId.value}/stage3d/${r.stage.id}`)
  } catch (e) {
    createErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    creating.value = false
  }
}

function openRename(stage: Stage3dStageView): void {
  renameTarget.value = stage
  renameName.value = stage.name
  renameErr.value = ''
  showRename.value = true
}

async function submitRename(): Promise<void> {
  const target = renameTarget.value
  if (!target || renaming.value) return
  const name = renameName.value.trim()
  if (!name) {
    renameErr.value = '名称不能为空'
    return
  }
  renaming.value = true
  renameErr.value = ''
  try {
    const r = await stage3dApi.update(target.id, { name })
    const idx = stages.value.findIndex((s) => s.id === target.id)
    if (idx >= 0) stages.value[idx] = r.stage
    showRename.value = false
    notice.value = `已重命名为「${r.stage.name}」`
  } catch (e) {
    renameErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    renaming.value = false
  }
}

async function removeStage(stage: Stage3dStageView): Promise<void> {
  const ok = await confirmDialog({
    title: '删除舞台',
    message: `确认删除舞台「${stage.name}」？舞台文档将被移除，已渲染的图片资产保留在资产库。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await stage3dApi.remove(stage.id)
    stages.value = stages.value.filter((s) => s.id !== stage.id)
    notice.value = `已删除舞台「${stage.name}」`
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  }
}

function coverUrl(stage: Stage3dStageView): string | null {
  if (stage.coverAssetId == null || brokenCovers.value[stage.id]) return null
  return `/api/v1/assets/${stage.coverAssetId}/thumb?v=2`
}

async function duplicateStage(stage: Stage3dStageView): Promise<void> {
  if (duplicatingId.value != null) return
  duplicatingId.value = stage.id
  try {
    const name = `${stage.name} 副本`.slice(0, 100)
    const r = await stage3dApi.create(projectId.value, name, stage.doc)
    stages.value = [r.stage, ...stages.value.filter((s) => s.id !== r.stage.id)]
    notice.value = `已复制为「${r.stage.name}」`
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    duplicatingId.value = null
  }
}

function markBroken(stageId: number): void {
  brokenCovers.value = { ...brokenCovers.value, [stageId]: true }
}

onMounted(() => void load())
watch(projectId, () => void load())
</script>

<template>
  <div class="page stage3d-page">
    <div class="page-h">
      <RouterLink :to="`/projects/${projectId}`" class="back">
        <Icon name="arrow-left" :size="14" /> 项目
      </RouterLink>
      <h1>3D 导演台</h1>
      <span class="sub"
        >{{ projectName || `项目 #${projectId}` }} · 摆位 / 布光 / 定机位 /
        出预演图</span
      >
      <div class="head-actions">
        <button type="button" class="btn sm" :disabled="loading" @click="load">
          <Icon name="refresh" :size="14" /> 刷新
        </button>
        <button type="button" class="btn primary" @click="openCreate">
          <Icon name="plus" :size="14" /> 新建舞台
        </button>
      </div>
    </div>

    <div v-if="notice" class="banner ok" role="status">
      <Icon name="check" :size="14" />
      <span class="banner-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="notice = ''">
        <Icon name="x" :size="13" /> 关闭
      </button>
    </div>

    <div v-if="err" class="err-text">
      {{ err }}
      <button type="button" class="btn sm" @click="load">重试</button>
    </div>

    <div v-if="loading && stages.length === 0" class="empty">加载中…</div>
    <div
      v-else-if="!loading && !err && stages.length === 0"
      class="empty stage-empty"
    >
      <p>
        还没有 3D
        舞台。新建一个舞台，摆放角色、设置灯光与机位，就能从任意机位拍照出图。
      </p>
      <button type="button" class="btn primary" @click="openCreate">
        <Icon name="plus" :size="14" /> 新建舞台
      </button>
    </div>

    <div v-else class="stage-grid">
      <article v-for="s in stages" :key="s.id" class="stage-card panel">
        <RouterLink
          class="cover"
          :to="`/projects/${projectId}/stage3d/${s.id}`"
          :title="`打开舞台「${s.name}」`"
        >
          <img
            v-if="coverUrl(s)"
            :src="coverUrl(s)!"
            :alt="`${s.name} 渲染封面`"
            loading="lazy"
            @error="markBroken(s.id)"
          />
          <div v-else class="cover-empty">
            <Icon name="video" :size="28" />
            <span>暂无渲染图</span>
          </div>
        </RouterLink>
        <div class="card-body">
          <div class="card-title">
            <RouterLink
              :to="`/projects/${projectId}/stage3d/${s.id}`"
              class="name"
              >{{ s.name }}</RouterLink
            >
            <span class="muted meta"
              >{{ s.actorCount }} 角色 · {{ s.cameraCount }} 机位</span
            >
          </div>
          <div class="muted meta">更新于 {{ fmtTime(s.updatedAt) }}</div>
          <div class="card-actions">
            <RouterLink
              class="btn sm primary"
              :to="`/projects/${projectId}/stage3d/${s.id}`"
            >
              <Icon name="edit" :size="13" /> 打开
            </RouterLink>
            <button type="button" class="btn sm" @click="openRename(s)">
              <Icon name="pencil" :size="13" /> 重命名
            </button>
            <button
              type="button"
              class="btn sm"
              :disabled="duplicatingId != null"
              title="复制舞台文档创建新舞台"
              @click="duplicateStage(s)"
            >
              <Icon name="copy" :size="13" />
              {{ duplicatingId === s.id ? '复制中…' : '复制' }}
            </button>
            <button type="button" class="btn sm danger" @click="removeStage(s)">
              <Icon name="trash" :size="13" /> 删除
            </button>
          </div>
        </div>
      </article>
    </div>

    <Modal
      v-if="showCreate"
      title="新建 3D 舞台"
      :width="420"
      @close="showCreate = false"
    >
      <form class="form" @submit.prevent="submitCreate">
        <label for="stage3d-new-name">舞台名称</label>
        <input
          id="stage3d-new-name"
          v-model="newName"
          type="text"
          maxlength="100"
          placeholder="例如：雨夜街头对峙"
          autofocus
        />
        <div v-if="createErr" class="err-text" role="alert">
          {{ createErr }}
        </div>
        <div class="form-foot">
          <button type="button" class="btn" @click="showCreate = false">
            取消
          </button>
          <button type="submit" class="btn primary" :disabled="creating">
            {{ creating ? '创建中…' : '创建并打开' }}
          </button>
        </div>
      </form>
    </Modal>

    <Modal
      v-if="showRename && renameTarget"
      title="重命名舞台"
      :width="420"
      @close="showRename = false"
    >
      <form class="form" @submit.prevent="submitRename">
        <label for="stage3d-rename-name">舞台名称</label>
        <input
          id="stage3d-rename-name"
          v-model="renameName"
          type="text"
          maxlength="100"
        />
        <div v-if="renameErr" class="err-text" role="alert">
          {{ renameErr }}
        </div>
        <div class="form-foot">
          <button type="button" class="btn" @click="showRename = false">
            取消
          </button>
          <button type="submit" class="btn primary" :disabled="renaming">
            {{ renaming ? '保存中…' : '保存' }}
          </button>
        </div>
      </form>
    </Modal>
  </div>
</template>

<style scoped>
.head-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--panel);
  font-size: 13px;
}

.banner.ok {
  border-color: var(--ok);
}

.banner-text {
  flex: 1;
}

.stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 16px;
  text-align: center;
}

.stage-grid {
  display: grid;
  /* 最小列宽按「打开 / 重命名 / 复制 / 删除」四枚按钮单排所需宽度定，窄于此会把删除挤到第二排 */
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}

.stage-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 12px;
}

.cover {
  display: block;
  aspect-ratio: 16 / 9;
  background: var(--img-ph);
  overflow: hidden;
  text-decoration: none;
}

.cover:hover {
  text-decoration: none;
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-2);
  font-size: 12px;
}

.card-body {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.card-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.card-title .name {
  font-weight: 600;
  font-size: 14px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-decoration: none;
}

.card-title .name:hover {
  text-decoration: none;
}

.meta {
  font-size: 12px;
}

.card-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.card-actions .btn {
  padding-inline: 8px;
  gap: 4px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}

.form input {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--code-bg);
  color: var(--text);
}

.form-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
</style>
