<script setup lang="ts">
/**
 * 剪辑阶段导出面板：成片下载、字幕文件下载、剪辑工程交换（FCPXML / EDL / OTIO，复用 edit-exchange 契约）
 * 与单 run 打包导出向导（复用 ExportWizardModal）。能力探测结果由阶段页下发，不在此重复探测。
 */
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ExportWizardModal from '../../components/run/ExportWizardModal.vue'
import {
  EDIT_EX_FORMATS,
  editExEnabled,
  editExTitle,
  editExUnavailableText,
} from '../../lib/edit-exchange'
import { fmtDur, fmtSize } from '../../lib/format'
import type {
  EditExchangeFormat,
  EditExchangeFormatsResult,
} from '../../lib/api'
import type { RunAssetLite } from '../../lib/types'

const props = defineProps<{
  runId: number
  finalVideos: RunAssetLite[]
  subtitleAssets: RunAssetLite[]
  editExFormats: EditExchangeFormatsResult | null
  editExBusy: boolean
  active: boolean
  editable: boolean
}>()

const emit = defineEmits<{
  'export-exchange': [format: EditExchangeFormat]
  refresh: []
}>()

const wizardOpen = ref(false)

const wizardDisabled = computed(() => !props.editable || props.active)
const wizardTitle = computed(() => {
  if (props.active) return 'run 执行中，完成后再打包导出'
  if (!props.editable) return '当前运行状态不可打包导出'
  return '选择本 run 产物打包为导出包（发布前打包，便于整体分发）'
})

const exHint = computed(() => {
  const r = props.editExFormats
  if (r === null) return '正在探测剪辑工程导出能力…'
  if (!r.available) return editExUnavailableText(r)
  const extra = r.timeline_source === 'recomputed' ? '（时间轴按分镜重算）' : ''
  return `多轨工程包可导入剪映 / Final Cut / Premiere / DaVinci Resolve 继续精剪${extra}。`
})

function assetMeta(a: RunAssetLite): string {
  const parts: string[] = []
  if (a.width && a.height) parts.push(`${a.width}×${a.height}`)
  if (a.duration) parts.push(fmtDur(a.duration))
  if (a.fileSize) parts.push(fmtSize(a.fileSize))
  if (a.ext) parts.push(a.ext.replace(/^\./, '').toUpperCase())
  return parts.join(' · ')
}

function exTitle(key: EditExchangeFormat): string {
  if (props.active) return 'run 执行中，完成后再导出剪辑工程'
  return (
    editExTitle(props.editExFormats, key, props.editExBusy) ||
    '正在探测剪辑工程导出能力'
  )
}

function onWizardDone(): void {
  wizardOpen.value = false
  emit('refresh')
}
</script>

<template>
  <section class="panel ex-card">
    <div class="ex-head">
      <div class="ex-title">
        <h2><Icon name="download" :size="15" /> 导出</h2>
        <span class="muted ex-sub">成片 / 字幕 / 剪辑工程 / 发布包</span>
      </div>
      <button
        type="button"
        class="btn sm quiet"
        :disabled="wizardDisabled"
        :title="wizardTitle"
        @click="wizardOpen = true"
      >
        <Icon name="inbox" :size="12" /> 打包导出…
      </button>
    </div>

    <div class="ex-grid">
      <div class="ex-sec">
        <div class="ex-sec-t"><Icon name="film" :size="12" /> 成片</div>
        <div v-if="!finalVideos.length" class="ex-muted">
          尚未产出成片（合成完成后在此下载）
        </div>
        <div v-else class="ex-list">
          <a
            v-for="a in finalVideos"
            :key="a.id"
            class="btn sm ex-item"
            :href="`/api/v1/assets/${a.id}/file?download=1`"
            download
            :title="`下载 ${a.name}`"
          >
            <Icon name="download" :size="12" />
            <span class="ex-name">{{ a.name }}</span>
            <span class="muted ex-meta">{{ assetMeta(a) }}</span>
          </a>
        </div>
      </div>

      <div class="ex-sec">
        <div class="ex-sec-t"><Icon name="doc" :size="12" /> 字幕</div>
        <div v-if="!subtitleAssets.length" class="ex-muted">
          尚无字幕文件（合成时生成 .srt，可单独下载）
        </div>
        <div v-else class="ex-list">
          <a
            v-for="a in subtitleAssets"
            :key="a.id"
            class="btn sm ex-item"
            :href="`/api/v1/assets/${a.id}/file?download=1`"
            download
            :title="`下载 ${a.name}`"
          >
            <Icon name="download" :size="12" />
            <span class="ex-name">{{ a.name }}</span>
            <span class="muted ex-meta">{{ fmtSize(a.fileSize) }}</span>
          </a>
        </div>
      </div>

      <div class="ex-sec">
        <div class="ex-sec-t"><Icon name="cube" :size="12" /> 剪辑工程交换</div>
        <div class="ex-formats">
          <button
            v-for="f in EDIT_EX_FORMATS"
            :key="f.key"
            type="button"
            class="btn sm"
            :aria-busy="editExBusy"
            :disabled="
              active || editExBusy || !editExEnabled(editExFormats, f.key)
            "
            :title="exTitle(f.key)"
            @click="emit('export-exchange', f.key)"
          >
            <Icon name="cube" :size="12" /> {{ f.label }}
          </button>
        </div>
        <p class="ex-hint">{{ exHint }}</p>
      </div>
    </div>

    <ExportWizardModal
      v-if="wizardOpen"
      :run-id="runId"
      @done="onWizardDone"
      @close="wizardOpen = false"
    />
  </section>
</template>

<style scoped>
.ex-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
}

.ex-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  flex-wrap: wrap;
}

.ex-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.ex-title h2 {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 15px;
}

.ex-sub {
  font-size: 11.5px;
}

.ex-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.ex-sec {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.ex-sec-t {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
}

.ex-muted {
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.55;
}

.ex-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ex-item {
  justify-content: flex-start;
  gap: 6px;
  width: 100%;
  min-width: 0;
  text-decoration: none;
}

.ex-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ex-meta {
  flex: none;
  font-size: 11px;
}

.ex-formats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ex-hint {
  margin: 0;
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.55;
}

@media (max-width: 900px) {
  .ex-grid {
    grid-template-columns: 1fr;
  }
}

@media (pointer: coarse), (max-width: 600px) {
  .ex-item,
  .ex-formats .btn {
    min-height: 44px;
  }
}
</style>
