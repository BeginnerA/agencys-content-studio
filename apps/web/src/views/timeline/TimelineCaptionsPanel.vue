<script setup lang="ts">
/**
 * 剪辑器左侧字幕面板：按时间列出文档里全部文字片段，点条目选中并跳转播放头，
 * 选中项可就地改文案（写回走宿主统一的历史与校验）。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { EditClip, EditDoc } from '../../lib/types'
import { clipEnd, fmtShortTime } from './timeline-ops'

const props = defineProps<{
  doc: EditDoc
  selection: { trackId: string; clipId: string } | null
}>()

const emit = defineEmits<{
  select: [trackId: string, clipId: string, startSec: number]
  updateText: [trackId: string, clipId: string, text: string]
}>()

interface CaptionRow {
  trackId: string
  trackName: string
  clip: EditClip
}

const rows = computed<CaptionRow[]>(() => {
  const out: CaptionRow[] = []
  for (const track of props.doc.tracks) {
    if (track.kind !== 'text') continue
    for (const clip of track.clips)
      out.push({ trackId: track.id, trackName: track.name, clip })
  }
  return out.sort((a, b) => a.clip.startSec - b.clip.startSec)
})

const selectedRow = computed(() => {
  const sel = props.selection
  if (!sel) return null
  return (
    rows.value.find(
      (r) => r.trackId === sel.trackId && r.clip.id === sel.clipId,
    ) ?? null
  )
})

function isSelected(row: CaptionRow): boolean {
  return (
    props.selection?.trackId === row.trackId &&
    props.selection?.clipId === row.clip.id
  )
}

function onTextChange(ev: Event): void {
  const row = selectedRow.value
  if (!row) return
  emit(
    'updateText',
    row.trackId,
    row.clip.id,
    (ev.target as HTMLTextAreaElement).value,
  )
}
</script>

<template>
  <div class="side-panel">
    <div class="side-head">
      <span class="side-title">字幕</span>
      <span class="side-count">{{ rows.length }}</span>
    </div>

    <div class="side-list cap-list">
      <button
        v-for="row in rows"
        :key="row.clip.id"
        type="button"
        class="cap-row"
        :class="{ active: isSelected(row) }"
        :title="`跳转到 ${fmtShortTime(row.clip.startSec)}`"
        @click="emit('select', row.trackId, row.clip.id, row.clip.startSec)"
      >
        <span class="cap-time"
          >{{ fmtShortTime(row.clip.startSec) }} –
          {{ fmtShortTime(clipEnd(row.clip)) }}</span
        >
        <span class="cap-text">{{
          row.clip.text?.trim() || '（空字幕）'
        }}</span>
        <span class="cap-track">{{ row.trackName }}</span>
      </button>
      <div v-if="rows.length === 0" class="side-empty">
        还没有字幕片段。切到「文本」面板点预设，即可在播放头处添加。
      </div>
    </div>

    <div v-if="selectedRow" class="cap-edit">
      <span class="cap-edit-label">
        <Icon name="edit" :size="12" /> 编辑所选字幕
      </span>
      <textarea
        rows="3"
        maxlength="2000"
        placeholder="字幕文字"
        :value="selectedRow.clip.text ?? ''"
        @change="onTextChange"
      />
    </div>
  </div>
</template>
