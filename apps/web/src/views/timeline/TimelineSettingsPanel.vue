<script setup lang="ts">
/**
 * 剪辑器左侧设置面板：只读画布读数（分辨率/帧率/版本）与轨道管理（增删、静音、锁定）。
 */
import Icon from '../../components/common/Icon.vue'
import type { EditDoc, EditTrackKind } from '../../lib/types'

defineProps<{
  doc: EditDoc
  width: number
  height: number
  fps: number
  rev: number
  totalSec: number
}>()

const emit = defineEmits<{
  addTrack: [kind: EditTrackKind]
  removeTrack: [trackId: string]
  toggleMute: [trackId: string]
  toggleLock: [trackId: string]
}>()

const ADD_KINDS: Array<{ kind: EditTrackKind; label: string; icon: string }> = [
  { kind: 'video', label: '视频轨', icon: 'video' },
  { kind: 'overlay', label: '叠加轨', icon: 'layers' },
  { kind: 'text', label: '字幕轨', icon: 'doc' },
  { kind: 'audio', label: '音频轨', icon: 'music' },
]

function kindIcon(kind: EditTrackKind): string {
  if (kind === 'video') return 'video'
  if (kind === 'overlay') return 'layers'
  if (kind === 'text') return 'doc'
  return 'music'
}
</script>

<template>
  <div class="side-panel">
    <div class="side-head">
      <span class="side-title">设置</span>
      <span class="side-count">rev {{ rev }}</span>
    </div>

    <div class="side-body">
      <div class="set-section">
        <span class="set-label">画布</span>
        <dl class="set-grid">
          <div>
            <dt>分辨率</dt>
            <dd>{{ width }} × {{ height }}</dd>
          </div>
          <div>
            <dt>帧率</dt>
            <dd>{{ fps }} fps</dd>
          </div>
          <div>
            <dt>时长</dt>
            <dd>{{ totalSec.toFixed(2) }} s</dd>
          </div>
          <div>
            <dt>轨道</dt>
            <dd>{{ doc.tracks.length }} 条</dd>
          </div>
        </dl>
      </div>

      <div class="set-section">
        <span class="set-label">轨道</span>
        <div class="set-tracks">
          <div
            v-for="t in doc.tracks"
            :key="t.id"
            class="set-track"
            :class="{ locked: t.locked, muted: t.muted }"
          >
            <span class="set-track-ic"
              ><Icon :name="kindIcon(t.kind)" :size="13"
            /></span>
            <span class="set-track-name">{{ t.name }}</span>
            <span class="set-track-count">{{ t.clips.length }} 段</span>
            <button
              type="button"
              class="tl-ic-btn"
              :class="{ on: t.muted }"
              :aria-pressed="t.muted"
              :title="t.muted ? '取消静音' : '静音该轨'"
              @click="emit('toggleMute', t.id)"
            >
              <Icon :name="t.muted ? 'speaker-x' : 'speaker-wave'" :size="13" />
            </button>
            <button
              type="button"
              class="tl-ic-btn"
              :class="{ on: t.locked }"
              :aria-pressed="t.locked"
              :title="t.locked ? '解锁该轨' : '锁定该轨'"
              @click="emit('toggleLock', t.id)"
            >
              <Icon :name="t.locked ? 'lock' : 'lock-open'" :size="13" />
            </button>
            <button
              type="button"
              class="tl-ic-btn"
              :disabled="t.clips.length > 0"
              :title="
                t.clips.length > 0 ? '轨道仍有片段，先清空再移除' : '移除空轨'
              "
              @click="emit('removeTrack', t.id)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>
          <div v-if="doc.tracks.length === 0" class="side-empty">
            还没有轨道
          </div>
        </div>

        <div class="set-add">
          <button
            v-for="k in ADD_KINDS"
            :key="k.kind"
            type="button"
            class="btn sm"
            :title="`添加${k.label}`"
            @click="emit('addTrack', k.kind)"
          >
            <Icon :name="k.icon" :size="12" /> {{ k.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
