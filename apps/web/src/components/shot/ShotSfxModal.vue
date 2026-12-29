<script setup lang="ts">
/**
 * 镜头音效（SFX）绑定弹窗（④）
 * - 当前绑定：名称/时长/试听/移除（每镜 ≤1 条；重绑即替换）
 * - 候选：项目音频素材（点击绑定，复制行不动源资产）+ 上传音频绑定
 * - 全部操作不触发执行：提示「重新合成后生效」；操作成功 emit changed
 * - 轻松创作 run 自守：链种由合成配置回显判定，冻结时只说明「不做逐镜音效」，
 *   不渲染绑定/上传/移除（正常入口已隐藏，此自守防其他入口打开时说假话）
 */
import { computed, onMounted, ref } from 'vue'
import { composeApi, projectApi } from '../../lib/api'
import {
  BGM_BINDING_ROW_EXPLAIN,
  BGM_BINDING_ROW_LABEL,
  audioCandidatesEmptyHint,
  filterAudioCandidates,
  isBgmBindingAsset,
} from '../../lib/audio-candidates'
import type { Asset } from '../../lib/types'
import Icon from '../common/Icon.vue'
import AudioPlayer from '../common/AudioPlayer.vue'
import Modal from '../common/Modal.vue'

const props = defineProps<{
  runId: number
  projectId: number
  shotId: string
  bound: Asset | null
}>()
const emit = defineEmits<{ close: []; changed: [] }>()

const candidates = ref<Asset[]>([])
const hiddenBgmBindings = ref(0)
/** 轻松创作 run：不做逐镜音效（服务端同口径拒绝绑定），本弹层只渲染冻结说明 */
const easyChain = ref(false)
const loading = ref(true)
const busy = ref(false)
const err = ref('')
const notice = ref('')
const previewId = ref<number | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const current = ref<Asset | null>(props.bound)

onMounted(async () => {
  try {
    const c = await composeApi.getConfig(props.runId)
    easyChain.value = c.easyChain === true
  } catch {
    // 探测失败保持 false：候选加载与渲染回到未引入链种探测前的行为，绑定仍由服务端守卫兜底拒绝
  }
  try {
    // 冻结时不渲染候选列表，无需拉取项目音频
    if (!easyChain.value && props.projectId > 0) {
      const r = await projectApi.assets(props.projectId, '?kind=audio&limit=50')
      const filtered = filterAudioCandidates(r.items)
      candidates.value = filtered.candidates
      hiddenBgmBindings.value = filtered.hiddenBgmBindings
    }
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
})

/** 操作封装：busy → 执行 → notice + emit changed / 失败 err */
async function wrap(fn: () => Promise<void>, okMsg: string) {
  if (busy.value) return
  busy.value = true
  err.value = ''
  notice.value = ''
  try {
    await fn()
    notice.value = okMsg
    emit('changed')
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

/** 当前绑定命中候选（复制行经 params.source_asset_id 回指源资产） */
function isBound(a: Asset): boolean {
  const p = current.value?.params
  if (!p || typeof p !== 'object') return false
  return (p as Record<string, unknown>)['source_asset_id'] === a.id
}

const emptyHint = computed(() =>
  audioCandidatesEmptyHint(hiddenBgmBindings.value),
)
const currentBindingRow = computed(() => isBgmBindingAsset(current.value))

function bind(a: Asset) {
  void wrap(async () => {
    const r = await composeApi.bindSfx(props.runId, props.shotId, a.id)
    current.value = r.item.asset
  }, '音效已绑定（重新合成后生效）')
}

function remove() {
  void wrap(async () => {
    await composeApi.removeSfx(props.runId, props.shotId)
    current.value = null
    previewId.value = null
  }, '音效已移除（重新合成后生效）')
}

function pickUpload() {
  uploadInput.value?.click()
}

async function onUploadPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await wrap(async () => {
    const r = await composeApi.uploadSfx(props.runId, props.shotId, file)
    current.value = r.item.asset
  }, '音效已上传并绑定（重新合成后生效）')
}

function togglePreview(a: Asset) {
  previewId.value = previewId.value === a.id ? null : a.id
}

function fmtDur(sec: number | null): string {
  if (!sec) return '—'
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
</script>

<template>
  <Modal :title="`镜头音效 · ${shotId}`" :width="520" @close="emit('close')">
    <div class="bg">
      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <!-- 轻松创作自守：该 run 不做逐镜音效，只说明去向，不渲染绑定/上传/移除 -->
        <p v-if="easyChain" class="ec-locked-note">
          轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作。
        </p>
        <!-- ===== 当前绑定 ===== -->
        <div v-if="!easyChain" class="bg-sec">
          <div class="bg-lb">
            <Icon name="speaker-wave" :size="12" /> 当前绑定
          </div>
          <div v-if="current" class="bg-cur">
            <div class="bg-row">
              <Icon name="speaker-wave" :size="13" />
              <span class="bg-nm" :title="current.name">{{
                current.name
              }}</span>
              <span
                v-if="currentBindingRow"
                class="muted bg-lb-tip"
                :title="BGM_BINDING_ROW_EXPLAIN"
                >{{ BGM_BINDING_ROW_LABEL }}（保留当前选择）</span
              >
              <span class="muted mono">{{ fmtDur(current.duration) }}</span>
              <span class="grow" />
              <button class="btn sm danger" :disabled="busy" @click="remove">
                <Icon name="trash" :size="12" /> 移除
              </button>
            </div>
            <AudioPlayer
              class="bg-audio"
              preload="none"
              :src="current.urls.file"
              :label="`当前音效 ${current.name}`"
            />
          </div>
          <div v-else class="muted bg-none">
            未绑定——从下方候选选择或上传新文件
          </div>
        </div>

        <div v-if="!easyChain" class="bg-sep" />

        <!-- ===== 候选与上传 ===== -->
        <div v-if="!easyChain" class="bg-sec">
          <div class="bg-lb">
            项目音频素材<span class="muted bg-lb-tip"
              >点击「绑定」使用（复制行，不动源资产）</span
            >
          </div>
          <div v-if="candidates.length" class="bg-list">
            <div v-for="a in candidates" :key="a.id" class="bg-item">
              <div class="bg-row">
                <Icon name="speaker-wave" :size="13" />
                <span class="bg-nm" :title="a.name">{{ a.name }}</span>
                <span class="muted mono">{{ fmtDur(a.duration) }}</span>
                <span class="grow" />
                <button
                  class="bg-mini"
                  :disabled="busy"
                  @click="togglePreview(a)"
                >
                  {{ previewId === a.id ? '收起' : '试听' }}
                </button>
                <button
                  class="btn sm"
                  :class="{ primary: !isBound(a) }"
                  :disabled="busy || isBound(a)"
                  @click="bind(a)"
                >
                  {{ isBound(a) ? '已绑定' : '绑定' }}
                </button>
              </div>
              <AudioPlayer
                v-if="previewId === a.id"
                class="bg-audio"
                preload="none"
                :src="a.urls.file"
                :label="`候选音效 ${a.name}`"
              />
            </div>
          </div>
          <div v-else class="muted bg-none">{{ emptyHint }}</div>

          <div class="bg-row">
            <button class="btn sm" :disabled="busy" @click="pickUpload">
              <Icon name="upload" :size="12" /> 上传音频并绑定
            </button>
            <span class="muted bg-lb-tip"
              >mp3 / wav / aac / m4a / flac，≤200MB</span
            >
          </div>
          <input
            ref="uploadInput"
            type="file"
            class="bg-file"
            accept="audio/*,.mp3,.wav,.aac,.m4a,.flac"
            @change="onUploadPicked"
          />
        </div>

        <div v-if="err" class="err-text">{{ err }}</div>
        <div v-if="notice" class="bg-notice">
          <Icon name="check" :size="12" /> {{ notice }}
        </div>
      </template>
    </div>

    <template #footer>
      <span v-if="!easyChain" class="muted bg-tip"
        >音效从该镜起点播放，叠加在配音 /
        配乐之上；需「重新合成」后进入成片</span
      >
      <button class="btn" @click="emit('close')">关闭</button>
    </template>
  </Modal>
</template>

<style scoped>
.bg {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 13px;
}

.bg-sec {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bg-sep {
  border-top: 1px dashed var(--border);
}

.bg-lb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 12.5px;
}

.bg-lb-tip {
  margin-left: 8px;
  font-weight: 400;
  font-size: 11.5px;
}

.bg-cur {
  display: flex;
  flex-direction: column;
  gap: 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px 11px;
}

.bg-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.grow {
  flex: 1;
}

.bg-nm {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bg-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.bg-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 7px 10px;
}

.bg-audio {
  width: 100%;
}

.bg-none {
  font-size: 12px;
}

/* 试听按钮（本地化，不依赖父组件 scoped 类） */
.bg-mini {
  border: none;
  background: none;
  color: var(--accent-h);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 6px;
  transition: background 0.15s;
}

.bg-mini:hover:not(:disabled) {
  background: var(--accent-weak);
}

.bg-mini:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bg-file {
  display: none;
}

.bg-notice {
  display: flex;
  align-items: center;
  gap: 7px;
  background: var(--ok-weak);
  color: var(--ok);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
}

.bg-tip {
  margin-right: auto;
  font-size: 11.5px;
}

/* 轻松创作冻结说明：与既有 .muted 同族（同一弱化文字令牌），仅补间距 */
.ec-locked-note {
  margin: 0 0 12px;
  color: var(--text-3);
  font-size: 13px;
  line-height: 1.6;
}
</style>
