<script setup lang="ts">
import { computed, ref } from 'vue'
import Modal from '../../components/common/Modal.vue'
import type { StylePresetItem } from '../../lib/types'

const props = defineProps<{
  presets: StylePresetItem[]
  initialIds: number[]
  saving: boolean
  err: string
  presetsErr: string
}>()

const emit = defineEmits<{
  close: []
  save: [ids: number[]]
  retry: []
}>()

const selected = ref<number[]>([...props.initialIds])

const activePresets = computed(() =>
  [...props.presets]
    .filter((s) => !!s.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
)

const missingBound = computed(() =>
  selected.value
    .filter((id) => !props.presets.some((s) => s.id === id && !!s.isActive))
    .map((id) => {
      const p = props.presets.find((s) => s.id === id)
      return { id, label: p ? `${p.name}（已停用）` : `预设#${id}（已删除）` }
    }),
)
</script>

<template>
  <Modal title="钉住风格预设" :width="540" @close="emit('close')">
    <div class="hint muted">
      项目钉住后，画布生成节点会按勾选顺序拼接画风词块；未勾选任何项表示不钉住。
    </div>
    <div v-if="presetsErr" class="err-text">
      预设列表加载失败：{{ presetsErr }}
      <button
        type="button"
        class="btn sm"
        :disabled="saving"
        @click="emit('retry')"
      >
        重试
      </button>
    </div>
    <div class="preset-box">
      <label v-for="s in activePresets" :key="s.id" class="prow">
        <input v-model="selected" type="checkbox" :value="s.id" />
        <span class="pnm">{{ s.name }}</span>
        <span class="psnip muted">{{ s.snippet }}</span>
      </label>
      <label v-for="m in missingBound" :key="`m${m.id}`" class="prow">
        <input v-model="selected" type="checkbox" :value="m.id" />
        <span class="pnm">{{ m.label }}</span>
      </label>
      <div
        v-if="!activePresets.length && !missingBound.length && !presetsErr"
        class="muted empty-presets"
      >
        预设库为空：先到「风格预设」页新建画风词块
      </div>
    </div>
    <div v-if="err" class="err-text">{{ err }}</div>
    <template #footer>
      <span class="muted foot-count">已选 {{ selected.length }} 个预设</span>
      <button
        type="button"
        class="btn"
        :disabled="saving"
        @click="emit('close')"
      >
        取消
      </button>
      <button
        type="button"
        class="btn primary"
        :disabled="saving"
        @click="emit('save', selected)"
      >
        {{ saving ? '保存中…' : '保存钉住' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.hint {
  margin-bottom: 10px;
  line-height: 1.5;
}
.preset-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
  max-height: 260px;
  overflow-y: auto;
}
.prow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 400;
  cursor: pointer;
}
.prow .pnm {
  flex: none;
  font-size: 13px;
  color: var(--text);
}
.prow .psnip {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.empty-presets {
  padding: 4px 0;
}
.foot-count {
  margin-right: auto;
}
</style>
