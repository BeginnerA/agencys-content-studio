<script setup lang="ts">
/**
 * 剪辑器左侧素材面板：搜索、拖拽/选择文件导入项目素材，点卡片把素材一步加入时间轴。
 * 素材列表直接读项目资产，导入完成后由宿主重新拉取（面板不缓存第二份）。
 */
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { uploadFiles } from '../../lib/api'
import type { Asset } from '../../lib/types'
import { fmtShortTime } from './timeline-ops'

const props = defineProps<{
  projectId: number
  assets: Asset[]
  mode?: 'all' | 'audio'
}>()

const emit = defineEmits<{
  add: [asset: Asset]
  uploaded: []
}>()

const q = ref('')
const uploading = ref(false)
const progressText = ref('')
const uploadErr = ref('')
const dragOver = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const isAudioOnly = computed(() => props.mode === 'audio')
const title = computed(() => (isAudioOnly.value ? '音频' : '素材'))
const emptyHint = computed(() =>
  isAudioOnly.value
    ? '项目里还没有音频素材，拖拽或导入音频文件'
    : '项目里还没有图片 / 视频 / 音频素材，拖拽或导入文件',
)

const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase()
  return props.assets.filter((a) => {
    const kindOk = isAudioOnly.value
      ? a.kind === 'audio'
      : a.kind === 'image' || a.kind === 'video' || a.kind === 'audio'
    if (!kindOk) return false
    return !kw || a.name.toLowerCase().includes(kw)
  })
})

function thumbOf(asset: Asset): string {
  if (asset.kind === 'audio') return ''
  return (
    asset.urls.thumb ?? (asset.kind === 'image' ? asset.urls.file : '') ?? ''
  )
}

function kindLabel(kind: string): string {
  if (kind === 'video') return '视频'
  if (kind === 'audio') return '音频'
  if (kind === 'image') return '图片'
  return kind
}

function durLabel(asset: Asset): string {
  if (typeof asset.duration === 'number' && asset.duration > 0)
    return fmtShortTime(asset.duration)
  return asset.kind === 'image' ? fmtShortTime(4) : ''
}

const MEDIA_EXT =
  /\.(mp4|mov|mkv|webm|m4v|png|jpe?g|webp|gif|bmp|mp3|wav|m4a|aac|flac|ogg)$/i

function isMediaFile(file: File): boolean {
  return /^(video|image|audio)\//.test(file.type) || MEDIA_EXT.test(file.name)
}

async function upload(list: File[]): Promise<void> {
  if (uploading.value) return
  const media = list.filter(isMediaFile)
  if (media.length === 0) {
    uploadErr.value = '只支持导入图片、视频、音频文件'
    return
  }
  uploading.value = true
  uploadErr.value = ''
  progressText.value = `上传中 0 / ${media.length}`
  try {
    await uploadFiles(props.projectId, 'source', media, (done, total) => {
      const pct = Math.max(
        0,
        Math.min(100, Math.round((done / Math.max(1, total)) * 100)),
      )
      progressText.value = `上传中 ${pct}%`
    })
    progressText.value = ''
    emit('uploaded')
  } catch (e) {
    uploadErr.value = e instanceof Error ? e.message : String(e)
    progressText.value = ''
  } finally {
    uploading.value = false
  }
}

function pickFiles(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) void upload(files)
}

function onDrop(ev: DragEvent): void {
  dragOver.value = false
  const files = Array.from(ev.dataTransfer?.files ?? [])
  if (files.length > 0) void upload(files)
}
</script>

<template>
  <div class="side-panel">
    <div class="side-head">
      <span class="side-title">{{ title }}</span>
      <span class="side-count">{{ filtered.length }}</span>
      <span v-if="uploading" class="side-progress">{{ progressText }}</span>
      <button
        type="button"
        class="btn sm side-primary-btn"
        :disabled="uploading"
        title="导入图片 / 视频 / 音频到项目素材"
        @click="fileInput?.click()"
      >
        <Icon name="upload" :size="12" /> {{ uploading ? '导入中…' : '导入' }}
      </button>
      <input
        ref="fileInput"
        type="file"
        multiple
        accept="video/*,image/*,audio/*"
        class="side-file-input"
        aria-label="选择媒体文件导入"
        @change="pickFiles"
      />
    </div>

    <div class="side-search">
      <Icon name="search" :size="13" />
      <input
        v-model="q"
        type="search"
        placeholder="搜索素材"
        aria-label="搜索素材"
      />
    </div>

    <div
      class="side-drop"
      :class="{ over: dragOver, compact: filtered.length > 0 }"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
      @click="fileInput?.click()"
    >
      <Icon name="upload" :size="filtered.length ? 16 : 24" />
      <span v-if="filtered.length === 0">拖拽视频、图片、音频到这里导入</span>
      <span v-else>拖入文件快速导入</span>
    </div>

    <div v-if="uploadErr" class="side-err" role="alert">
      <Icon name="alert" :size="13" /> {{ uploadErr }}
    </div>

    <div class="side-list">
      <button
        v-for="a in filtered"
        :key="a.id"
        type="button"
        class="asset-card"
        :title="`加入时间轴：${a.name}`"
        @click="emit('add', a)"
      >
        <span class="asset-thumb">
          <img v-if="thumbOf(a)" :src="thumbOf(a)" alt="" />
          <Icon
            v-else
            :name="a.kind === 'audio' ? 'music' : 'film'"
            :size="20"
          />
          <span class="asset-badge">{{ kindLabel(a.kind) }}</span>
          <span v-if="durLabel(a)" class="asset-dur">{{ durLabel(a) }}</span>
        </span>
        <span class="asset-name">{{ a.name }}</span>
        <span class="asset-add"><Icon name="plus" :size="12" /></span>
      </button>
      <div v-if="filtered.length === 0" class="side-empty">
        {{ q ? '没有匹配的素材' : emptyHint }}
      </div>
    </div>
  </div>
</template>
