<script setup lang="ts">
/**
 * 「导入角色」弹窗：挑一个用 Mixamo 骨架的 FBX，本地检查通过后再存进项目素材。
 *
 * 检查只能在前端做：服务端看不到骨架，只有 three 的 FBX 加载器能判定「能不能解析、有没有骨架、
 * 是不是 Mixamo 命名、量出来多高」。保存走宿主注入的通道，因为素材列表要在编辑器侧同步。
 * 高度默认填正文量出来的米数，用户可改；保存时把选定身高与原始身高一起记账，
 * 放置按两者比值等比例缩放，换身高不必重下正文。
 */
import { computed, ref } from 'vue'
import Modal from '../../components/common/Modal.vue'
import Icon from '../../components/common/Icon.vue'
import type { Stage3dModelAsset } from '../../lib/types'
import { inspectStage3dCharacterFile } from './stage3d-fbx'

const props = defineProps<{
  /** 宿主保存通道：文件与量测结果落进项目素材，回执是新建的资产行 */
  save: (input: {
    file: File
    name: string
    heightM: number
    detectedM: number | null
    bones: number
  }) => Promise<Stage3dModelAsset>
}>()

const emit = defineEmits<{
  close: []
}>()

/** 与服务端 readHeightM 同一口径：超出这个区间服务端会拒（bad_height） */
const HEIGHT_MIN = 0.05
const HEIGHT_MAX = 30

const file = ref<File | null>(null)
const checking = ref(false)
const saving = ref(false)
const passed = ref(false)
const detectedM = ref<number | null>(null)
const bones = ref(0)
const nameText = ref('')
const heightText = ref('')
const nameTouched = ref(false)
const dragOver = ref(false)
const hint = ref('')
const fileInput = ref<HTMLInputElement | null>(null)

const heightNum = computed(() => {
  const v = Number(heightText.value)
  if (!Number.isFinite(v) || v < HEIGHT_MIN || v > HEIGHT_MAX) return null
  return v
})
const canSave = computed(
  () =>
    !!file.value &&
    passed.value &&
    !checking.value &&
    !saving.value &&
    heightNum.value !== null &&
    nameText.value.trim().length > 0,
)

function baseName(name: string): string {
  return name.replace(/\.fbx$/i, '').slice(0, 80) || '导入角色'
}

async function pickFile(next: File | null): Promise<void> {
  if (!next) return
  file.value = next
  passed.value = false
  detectedM.value = null
  bones.value = 0
  heightText.value = ''
  hint.value = ''
  if (!nameTouched.value) nameText.value = baseName(next.name)
  if (!/\.fbx$/i.test(next.name)) {
    hint.value = '只能选 .fbx 角色文件。'
    return
  }
  checking.value = true
  try {
    const res = await inspectStage3dCharacterFile(next)
    passed.value = res.ok
    bones.value = res.bones
    detectedM.value = res.heightM
    hint.value = res.ok ? '' : res.reason
    if (res.ok && res.heightM !== null) heightText.value = String(res.heightM)
  } catch (err) {
    hint.value = `检查失败：${err instanceof Error ? err.message : String(err)}`
  } finally {
    checking.value = false
  }
}

function onPick(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const picked = input.files?.[0] ?? null
  input.value = ''
  void pickFile(picked)
}

function onDrop(ev: DragEvent): void {
  dragOver.value = false
  void pickFile(ev.dataTransfer?.files?.[0] ?? null)
}

function onNameInput(): void {
  nameTouched.value = true
}

async function doSave(): Promise<void> {
  const picked = file.value
  const height = heightNum.value
  if (!picked || height === null) return
  saving.value = true
  hint.value = ''
  try {
    await props.save({
      file: picked,
      name: nameText.value.trim(),
      heightM: height,
      detectedM: detectedM.value,
      bones: bones.value,
    })
    emit('close')
  } catch (err) {
    hint.value = `保存失败：${err instanceof Error ? err.message : String(err)}`
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Modal title="导入角色" :width="760" @close="emit('close')">
    <div class="ic-lead">
      选择使用 Mixamo 骨架的 FBX 角色文件，检查通过后即可保存。
    </div>

    <div class="ic-cols">
      <div class="ic-preview">
        <div class="ic-stage" :class="{ on: passed }">
          <Icon name="user" :size="64" :stroke-width="1.4" />
          <span v-if="checking" class="ic-stage-note">正在检查骨架…</span>
          <span v-else-if="passed" class="ic-stage-note pass">
            检查通过 · {{ bones }} 根骨骼
          </span>
        </div>
        <button
          type="button"
          class="ic-pick"
          :disabled="checking || saving"
          @click="fileInput?.click()"
        >
          <Icon name="upload" :size="14" /> 选择 FBX 文件
        </button>
        <div class="ic-note">
          若文件不符合要求，请按提示调整，或选择其他文件。
        </div>
      </div>

      <div class="ic-form">
        <label class="ic-fld">
          <span class="ic-label">素材名称</span>
          <input
            v-model="nameText"
            type="text"
            placeholder="输入素材名称"
            maxlength="80"
            @input="onNameInput"
          />
        </label>

        <label class="ic-fld">
          <span class="ic-label">高度（米）</span>
          <span class="ic-unit">
            <input
              v-model="heightText"
              type="number"
              step="0.01"
              :min="HEIGHT_MIN"
              :max="HEIGHT_MAX"
              placeholder="输入高度"
            />
            <i class="ic-suffix">m</i>
          </span>
        </label>
        <div class="ic-note">
          选择模型后会自动识别高度，保存时按此高度等比例缩放。
        </div>

        <button
          type="button"
          class="ic-drop"
          :class="{ over: dragOver, pass: passed, bad: !!hint }"
          @click="fileInput?.click()"
          @dragover.prevent="dragOver = true"
          @dragleave.prevent="dragOver = false"
          @drop.prevent="onDrop"
        >
          <template v-if="checking">
            <Icon name="refresh" :size="20" />
            <span>正在按 Mixamo 骨架要求检查「{{ file?.name }}」…</span>
          </template>
          <template v-else-if="hint">
            <Icon name="alert" :size="20" />
            <span>{{ hint }}</span>
          </template>
          <template v-else-if="passed">
            <Icon name="check" :size="20" />
            <span>
              「{{ file?.name }}」检查通过，填好名称与高度即可保存到我的素材。
            </span>
          </template>
          <template v-else>
            <Icon name="cube" :size="20" />
            <span>选择 FBX 文件以检查角色是否可用</span>
          </template>
        </button>
      </div>
    </div>

    <input ref="fileInput" type="file" accept=".fbx" hidden @change="onPick" />

    <template #footer>
      <div class="ic-foot">
        <span class="ic-foot-note">保存后可在"我的"中找到素材。</span>
        <button
          type="button"
          class="btn primary"
          :disabled="!canSave"
          :title="canSave ? '' : '先选一个通过检查的 FBX 角色'"
          @click="doSave"
        >
          {{ saving ? '保存中…' : '保存到我的素材' }}
        </button>
      </div>
    </template>
  </Modal>
</template>

<style scoped src="./stage3d-import-character.css" />
