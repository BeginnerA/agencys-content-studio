<script setup lang="ts">
/**
 * 3D 导演台节点选择弹窗：
 * 列出项目已有 3D 舞台（封面 / 角色数 / 机位数），点击即作为画布节点加入；
 * 也可在这里新建舞台并直接落成画布节点。舞台文档本身保留在项目 3D 导演台列表。
 */
import { onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import { stage3dApi } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import type { Stage3dStageView } from '../../lib/types'

const props = defineProps<{ projectId: number }>()
const emit = defineEmits<{ add: [stageId: number]; close: [] }>()

const stages = ref<Stage3dStageView[]>([])
const loading = ref(false)
const err = ref('')
const busyId = ref<number | null>(null)
const creating = ref(false)
const createErr = ref('')
const newName = ref('')
const brokenCovers = ref<Record<number, boolean>>({})

async function load(): Promise<void> {
  const pid = props.projectId
  if (!Number.isInteger(pid) || pid <= 0) {
    err.value = '项目 id 非法'
    return
  }
  loading.value = true
  err.value = ''
  try {
    const r = await stage3dApi.list(pid)
    if (pid !== props.projectId) return
    stages.value = r.items
  } catch (e) {
    if (pid !== props.projectId) return
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (pid === props.projectId) loading.value = false
  }
}

function coverUrl(s: Stage3dStageView): string | null {
  if (s.coverAssetId == null || brokenCovers.value[s.id]) return null
  return `/api/v1/assets/${s.coverAssetId}/thumb?v=2`
}

function markBroken(id: number): void {
  brokenCovers.value = { ...brokenCovers.value, [id]: true }
}

function addExisting(s: Stage3dStageView): void {
  if (busyId.value != null || creating.value) return
  busyId.value = s.id
  emit('add', s.id)
}

async function submitCreate(): Promise<void> {
  if (creating.value) return
  creating.value = true
  createErr.value = ''
  try {
    const name =
      newName.value.trim() || `舞台 ${stages.value.length + 1}`.slice(0, 100)
    const r = await stage3dApi.create(props.projectId, name)
    emit('add', r.stage.id)
  } catch (e) {
    createErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    creating.value = false
  }
}

watch(
  () => props.projectId,
  () => void load(),
)
onMounted(() => void load())
</script>

<template>
  <Modal title="3D 导演台节点" :width="820" @close="emit('close')">
    <div class="sp-shell">
      <section class="sp-new" aria-label="新建 3D 舞台">
        <div class="sp-new-h">
          <Icon name="cube" :size="16" />
          <strong>新建舞台并加入画布</strong>
        </div>
        <div class="sp-new-row">
          <label class="sp-field">
            <Icon name="edit" :size="14" />
            <input
              v-model="newName"
              type="text"
              maxlength="100"
              placeholder="舞台名称（留空自动命名）"
              aria-label="新建 3D 舞台名称"
              :disabled="creating"
              @keydown.enter.stop.prevent="submitCreate"
            />
          </label>
          <button
            type="button"
            class="btn primary sp-create-btn"
            :disabled="creating"
            title="新建舞台文档并作为节点加入当前画布"
            @click="submitCreate"
          >
            <Icon name="plus" :size="14" />
            {{ creating ? '创建中…' : '新建并加入画布' }}
          </button>
        </div>
        <p class="sp-hint">
          舞台文档保存在项目 3D
          导演台列表；画布节点只引用它，双击节点或点卡片下方按钮可打开编辑器。
        </p>
        <div v-if="createErr" class="sp-err" role="alert">
          <Icon name="alert" :size="14" />
          <span>{{ createErr }}</span>
        </div>
      </section>

      <div class="sp-list-h">
        <span>项目已有舞台</span>
        <span v-if="!loading && !err" class="sp-count"
          >{{ stages.length }} 个</span
        >
      </div>

      <div v-if="loading" class="sp-state">
        <Icon name="clock" :size="15" /> 正在加载舞台…
      </div>
      <div v-else-if="err" class="sp-state bad" role="alert">
        <span class="sp-err-text">{{ err }}</span>
        <button type="button" class="btn sm quiet" @click="load">重试</button>
      </div>
      <div v-else-if="!stages.length" class="sp-state">
        <Icon name="cube" :size="24" />
        <span
          >项目还没有 3D
          舞台，在上方输入名称新建一个即可直接落成画布节点。</span
        >
      </div>
      <div v-else class="sp-grid">
        <div v-for="s in stages" :key="s.id" class="sp-item">
          <button
            type="button"
            class="sp-card"
            :disabled="busyId != null || creating"
            :class="{ busy: busyId === s.id }"
            :title="`点击加入画布：${s.name}`"
            @click="addExisting(s)"
          >
            <span class="sp-cover">
              <img
                v-if="coverUrl(s)"
                :src="coverUrl(s)!"
                :alt="`${s.name} 封面`"
                loading="lazy"
                @error="markBroken(s.id)"
              />
              <span v-else class="sp-ph">
                <Icon name="cube" :size="26" />
                <em>暂无渲染图</em>
              </span>
            </span>
            <span class="sp-meta">
              <span class="sp-name">{{ s.name }}</span>
              <span class="sp-sub">
                {{ s.actorCount }} 角色 · {{ s.cameraCount }} 机位
              </span>
              <span class="sp-sub">更新于 {{ fmtTime(s.updatedAt) }}</span>
            </span>
            <span class="sp-add">
              <Icon :name="busyId === s.id ? 'clock' : 'plus'" :size="13" />
              {{ busyId === s.id ? '加入中…' : '加入画布' }}
            </span>
          </button>
        </div>
      </div>
    </div>

    <template #footer>
      <span class="sp-foot-note"
        >加入画布后成为 3D 导演台节点，可连续选择多个舞台。</span
      >
      <button type="button" class="btn" @click="emit('close')">取消</button>
    </template>
  </Modal>
</template>

<style scoped>
.sp-shell {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sp-new {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--panel-2);
}

.sp-new-h {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: 13px;
}

.sp-new-h .ic {
  color: var(--accent-h);
}

.sp-new-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sp-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 200px;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--text-3);
}

.sp-field:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent);
}

.sp-field input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
}

.sp-field input::placeholder {
  color: var(--text-3);
}

.sp-create-btn {
  flex: none;
  min-height: 36px;
  font-family: inherit;
  white-space: nowrap;
}

.sp-hint {
  margin: 0;
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.6;
}

.sp-err {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--bad) 38%, transparent);
  border-radius: 9px;
  background: var(--bad-weak);
  color: var(--bad);
  font-size: 12px;
  line-height: 1.5;
}

.sp-list-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
}

.sp-count {
  color: var(--text-3);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.sp-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 160px;
  padding: 20px;
  color: var(--text-3);
  font-size: 12.5px;
  text-align: center;
  line-height: 1.6;
}

.sp-state.bad {
  color: var(--bad);
}

.sp-err-text {
  word-break: break-word;
}

.sp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
  max-height: 46vh;
  overflow-y: auto;
  padding: 2px;
}

.sp-item {
  min-width: 0;
}

.sp-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  height: 100%;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--panel-2);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.sp-card:hover:not(:disabled),
.sp-card:focus-visible {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--raised);
}

.sp-card:disabled {
  cursor: wait;
  opacity: 0.72;
}

.sp-card.busy {
  cursor: progress;
}

.sp-cover {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 108px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.sp-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.sp-ph {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  color: var(--text-3);
}

.sp-ph em {
  font-size: 10.5px;
  font-style: normal;
}

.sp-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 0 2px;
}

.sp-name {
  overflow: hidden;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sp-sub {
  overflow: hidden;
  color: var(--text-3);
  font-size: 10.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sp-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  margin-top: auto;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--text-2);
  font-size: 11.5px;
}

.sp-card:hover:not(:disabled) .sp-add,
.sp-card:focus-visible .sp-add,
.sp-card.busy .sp-add {
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}

.sp-foot-note {
  margin-right: auto;
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.5;
}

@media (pointer: coarse) {
  .sp-create-btn,
  .sp-card {
    min-height: 44px;
  }

  .sp-field {
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sp-card {
    transition: none;
  }
}
</style>
