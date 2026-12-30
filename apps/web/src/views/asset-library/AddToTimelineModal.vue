<script setup lang="ts">
/**
 * 资产库「加入时间轴」弹窗：把所选图片/视频/音频资产追加到某份多轨剪辑文档的目标轨道尾部。
 * 目标文档可选已有文档或新建标准四轨文档；已有文档保存带 rev，遇 409 重取一次重试。
 */
import { computed, onMounted, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import Select from '../../components/common/Select.vue'
import { ApiError, timelineApi } from '../../lib/api'
import type { AssetLibraryItem, EditDocumentSummary } from '../../lib/types'
import {
  appendMediaClips,
  type AppendMediaItem,
} from '../timeline/timeline-ops'

const props = defineProps<{
  projectId: number
  items: AssetLibraryItem[]
  defaultEpisodeId?: number | null
}>()

const emit = defineEmits<{
  close: []
  done: [summary: string, documentId: number]
}>()

type TrackTarget = 'video' | 'overlay' | 'audio'

const mediaItems = computed<AppendMediaItem[]>(() => {
  const out: AppendMediaItem[] = []
  for (const it of props.items) {
    const a = it.asset
    if (it.kind !== 'asset' || !a) continue
    if (a.kind !== 'image' && a.kind !== 'video' && a.kind !== 'audio') continue
    out.push({ assetId: a.id, kind: a.kind, duration: a.duration })
  }
  return out
})

const docs = ref<EditDocumentSummary[]>([])
const docsLoading = ref(false)
const docsErr = ref('')
const targetDoc = ref<string>('new')
const trackKind = ref<TrackTarget>('video')
const saving = ref(false)
const err = ref('')

const docOptions = computed(() => [
  {
    value: 'new',
    label: '新建时间轴文档（标准四轨）',
    icon: 'plus',
    detail: props.defaultEpisodeId
      ? '自动归属当前集，包含视频/叠加/字幕/音频四轨'
      : '包含视频/叠加/字幕/音频四轨',
  },
  ...docs.value.map((d) => ({
    value: String(d.id),
    label: d.name,
    detail: `${d.width}×${d.height} · ${d.trackCount} 轨 / ${d.clipCount} 片段 · rev ${d.docRev}`,
  })),
])

const trackOptions = computed(() => [
  {
    value: 'video',
    label: '视频轨',
    icon: 'video',
    detail: '接收图片与视频素材',
  },
  {
    value: 'overlay',
    label: '叠加轨',
    icon: 'layers',
    detail: '接收图片与视频素材',
  },
  { value: 'audio', label: '音频轨', icon: 'music', detail: '只接收音频素材' },
])

const compatibleCount = computed(
  () =>
    mediaItems.value.filter((it) =>
      trackKind.value === 'audio'
        ? it.kind === 'audio'
        : it.kind === 'image' || it.kind === 'video',
    ).length,
)
const skippedCount = computed(() => props.items.length - compatibleCount.value)

function guessTrackKind(): TrackTarget {
  const hasVisual = mediaItems.value.some(
    (it) => it.kind === 'image' || it.kind === 'video',
  )
  const hasAudio = mediaItems.value.some((it) => it.kind === 'audio')
  if (hasAudio && !hasVisual) return 'audio'
  return 'video'
}

async function loadDocs(): Promise<void> {
  docsLoading.value = true
  docsErr.value = ''
  try {
    const r = await timelineApi.list(props.projectId)
    docs.value = r.items
    const preferred =
      (props.defaultEpisodeId != null
        ? docs.value.find((d) => d.episodeId === props.defaultEpisodeId)
        : undefined) ?? docs.value[0]
    targetDoc.value = preferred ? String(preferred.id) : 'new'
  } catch (e) {
    docsErr.value = e instanceof Error ? e.message : String(e)
    targetDoc.value = 'new'
  } finally {
    docsLoading.value = false
  }
}

function onDocChange(v: string | number | null): void {
  targetDoc.value = String(v ?? 'new')
}

function onTrackChange(v: string | number | null): void {
  if (v === 'video' || v === 'overlay' || v === 'audio') trackKind.value = v
}

async function submit(): Promise<void> {
  if (saving.value) return
  if (mediaItems.value.length === 0) {
    err.value = '所选条目中没有图片/视频/音频资产'
    return
  }
  if (compatibleCount.value === 0) {
    err.value = '所选素材与目标轨道类型不匹配，换一个轨道类型或取消勾选'
    return
  }
  saving.value = true
  err.value = ''
  try {
    if (targetDoc.value === 'new') {
      const created = await timelineApi.create(props.projectId, {
        template: 'standard',
        episodeId: props.defaultEpisodeId ?? null,
      })
      const res = appendMediaClips(
        created.document.doc,
        created.document.fps,
        mediaItems.value,
        trackKind.value,
      )
      const saved = await timelineApi.save(created.document.id, {
        doc: res.doc,
        rev: created.document.docRev,
      })
      emit(
        'done',
        `已新建剪辑文档「${saved.document.name}」并加入 ${res.added} 个片段`,
        saved.document.id,
      )
      return
    }
    const id = Number(targetDoc.value)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const r = await timelineApi.get(id)
      const res = appendMediaClips(
        r.document.doc,
        r.document.fps,
        mediaItems.value,
        trackKind.value,
      )
      if (res.added === 0) throw new Error('所选素材与目标轨道类型不匹配')
      try {
        const saved = await timelineApi.save(id, {
          doc: res.doc,
          rev: r.document.docRev,
        })
        emit(
          'done',
          `已向剪辑文档「${saved.document.name}」加入 ${res.added} 个片段`,
          saved.document.id,
        )
        return
      } catch (e) {
        if (attempt === 0 && e instanceof ApiError && e.status === 409) continue
        throw e
      }
    }
    throw new Error('剪辑文档刚被其他操作更新，请重试')
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  trackKind.value = guessTrackKind()
  void loadDocs()
})
</script>

<template>
  <Modal title="加入时间轴" :width="520" @close="emit('close')">
    <form class="form" @submit.prevent="submit">
      <p class="muted hint-line">
        将把所选 {{ mediaItems.length }} 项中的
        <strong>{{ compatibleCount }}</strong>
        个片段追加到目标轨道末尾；另
        {{ skippedCount }} 项非图片/视频/音频资产或与轨道类型不匹配将跳过。
      </p>

      <div class="field">
        <span class="label">目标剪辑文档</span>
        <Select
          :model-value="targetDoc"
          :options="docOptions"
          :disabled="docsLoading || saving"
          @change="onDocChange"
        />
        <span v-if="docsLoading" class="muted sub">加载剪辑文档…</span>
        <span v-else-if="docsErr" class="err-line">
          剪辑文档列表加载失败：{{ docsErr }}
          <button type="button" class="btn sm" @click="loadDocs">重试</button>
        </span>
        <span v-else class="muted sub">
          选择已有文档会保留其版本冲突保护（rev 冲突自动重取一次）。
        </span>
      </div>

      <div class="field">
        <span class="label">目标轨道类型</span>
        <Select
          :model-value="trackKind"
          :options="trackOptions"
          :disabled="saving"
          @change="onTrackChange"
        />
        <span class="muted sub">
          已有未锁定同类型轨则追加到其末尾；没有则新建一条同类型轨道。
        </span>
      </div>

      <div v-if="err" class="err-text" role="alert">
        <Icon name="alert" :size="14" /> {{ err }}
      </div>

      <div class="form-foot">
        <button
          type="button"
          class="btn"
          :disabled="saving"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          type="submit"
          class="btn primary"
          :disabled="saving || docsLoading || compatibleCount === 0"
        >
          {{ saving ? '加入中…' : `加入 ${compatibleCount} 个片段` }}
        </button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
}

.hint-line {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.sub {
  font-size: 11.5px;
  line-height: 1.45;
}

.err-line {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--bad);
}

.err-text {
  display: flex;
  align-items: center;
  gap: 6px;
}

.form-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
</style>
