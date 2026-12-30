<script setup lang="ts">
/**
 * 合成设置弹窗（由既有 BgmModal 升级扩展）
 * - 配乐（BGM）：绑定/移除/音量/上传（原功能逐字保留）
 * - 字幕样式：run 级 brand.subtitle 覆盖（开关 + 9 字段表单）
 *   · 百分比字段显示 ×100（size_pct 0.018 → 1.8%），保存 ÷100
 *   · 开关关闭保存 → brand.subtitle = null（清除 run 级覆盖，回落项目/平台/默认）
 * - 水印/片头/片尾：复用 BrandSettings scope='run'（三态覆盖 + 继承值与来源摘要）
 * - 镜头音效（SFX）：汇总条数 + 全局音量（绑定入口在剪辑阶段页镜头序列）
 * - 字幕样式节拆至 SubtitleStyleSection.vue（提交经共享 wrap）
 * - 多画幅原生渲染（B 路径）：勾选启用 + 画幅多选（≤3）+ 策略；关闭 = 清除配置（合成链逐字节不变）
 * - 镜头原声档位节拆至 ComposeLiveAudioSection.vue（提交经共享 wrap）
 * - 全部操作不触发执行：提示「重新合成后生效」；操作成功 emit changed
 */
import { computed, onMounted, ref } from 'vue'
import {
  isKnownAspect,
  ASPECT_OPTIONS,
  ASPECT_STRATEGY_OPTIONS,
} from '../../lib/aspect'
import { composeApi, projectApi } from '../../lib/api'
import {
  BGM_BINDING_ROW_EXPLAIN,
  BGM_BINDING_ROW_LABEL,
  BGM_LIBRARY_ENTRY,
  audioCandidatesEmptyHint,
  filterAudioCandidates,
  isBgmBindingAsset,
} from '../../lib/audio-candidates'
import type {
  Asset,
  AspectStrategy,
  AspectValue,
  SubtitleStyleConfig,
  LiveAudioMode,
} from '../../lib/types'
import BrandSettings from '../brand/BrandSettings.vue'
import Icon from '../common/Icon.vue'
import AudioPlayer from '../common/AudioPlayer.vue'
import Modal from '../common/Modal.vue'
import RangeField from '../common/RangeField.vue'
import Select from '../common/Select.vue'
import SubtitleStyleSection from './SubtitleStyleSection.vue'
import { pickLiveAudio } from './compose-live-audio'
import ComposeLiveAudioSection from './ComposeLiveAudioSection.vue'
import SubtitleBurnToggle from './SubtitleBurnToggle.vue'
import ComposeInputReworkEntry from './compose-input-rework/ComposeInputReworkEntry.vue'

const props = defineProps<{ runId: number; projectId: number }>()
const emit = defineEmits<{ close: []; changed: [] }>()

const bgm = ref<Asset | null>(null)
/** 轻松创作 run：配乐随批准方案冻结，工作台不渲染绑定/上传/移除（服务端同口径 409 拒绝） */
const easyChain = ref(false)
const candidates = ref<Asset[]>([])
const hiddenBgmBindings = ref(0)
const loading = ref(true)
const busy = ref(false)
const err = ref('')
const notice = ref('')
const volume = ref(25)
const previewId = ref<number | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)

// ---------- 镜头音效（SFX 汇总；绑定入口在剪辑阶段页镜头序列） ----------

const sfxCount = ref(0)
const sfxVolume = ref(100)

// ---------- 多画幅原生渲染（B 路径：合成内多路输出） ----------

const maOn = ref(false)
const maAspects = ref<AspectValue[]>([])
const maStrategy = ref<AspectStrategy>('crop')
/** run 级是否已持久化 multi_aspect（决定「清除」按钮可用态） */
const maPersisted = ref(false)

/** 字幕样式节初值（状态真源已拆至 SubtitleStyleSection，此处仅下发 config 拉取结果） */
const brandSub = ref<SubtitleStyleConfig | null | undefined>(undefined)

/** 镜头原声节初值（档位状态真源已拆至 ComposeLiveAudioSection，此处仅下发 config 拉取结果） */
const liveAudioCfg = ref<LiveAudioMode | undefined>(undefined)

onMounted(async () => {
  try {
    const b = await composeApi.getBgm(props.runId)
    bgm.value = b.bgm
    const c = await composeApi.getConfig(props.runId)
    easyChain.value = c.easyChain === true
    const v = c.config.bgm_volume
    volume.value = Math.round((typeof v === 'number' ? v : 0.25) * 100)
    const sv = c.config.sfx_volume
    sfxVolume.value = Math.round((typeof sv === 'number' ? sv : 1) * 100)
    const brand = c.config.brand
    brandSub.value =
      brand && typeof brand === 'object' ? brand.subtitle : undefined
    const ma = c.config.multi_aspect
    maPersisted.value = !!ma && typeof ma === 'object'
    maOn.value = ma?.enabled === true
    maAspects.value = Array.isArray(ma?.aspects)
      ? ma.aspects.filter(isKnownAspect).slice(0, 3)
      : []
    maStrategy.value = ma?.strategy === 'pad' ? 'pad' : 'crop'
    liveAudioCfg.value = pickLiveAudio(c.config)
    if (props.projectId > 0) {
      const r = await projectApi.assets(props.projectId, '?kind=audio&limit=50')
      const filtered = filterAudioCandidates(r.items)
      candidates.value = filtered.candidates
      hiddenBgmBindings.value = filtered.hiddenBgmBindings
    }
    const s = await composeApi.listSfx(props.runId)
    sfxCount.value = s.items.length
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
  const p = bgm.value?.params
  if (!p || typeof p !== 'object') return false
  return (p as Record<string, unknown>)['source_asset_id'] === a.id
}

const emptyHint = computed(() =>
  audioCandidatesEmptyHint(hiddenBgmBindings.value),
)
const currentBindingRow = computed(() => isBgmBindingAsset(bgm.value))

/** BGM 写操作成功文案后缀：轻松创作下绑定/上传/移除入口已隐藏（此值不可达）；非轻松链保留原文案 */
const bgmEffectNote = computed(() =>
  easyChain.value ? '' : '（重新合成后生效）',
)

function bind(a: Asset) {
  void wrap(async () => {
    const r = await composeApi.bindBgm(props.runId, a.id)
    bgm.value = r.bgm
  }, `BGM 已绑定${bgmEffectNote.value}`)
}

function remove() {
  void wrap(async () => {
    await composeApi.removeBgm(props.runId)
    bgm.value = null
    previewId.value = null
  }, `BGM 已移除${bgmEffectNote.value}`)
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
    const r = await composeApi.uploadBgm(props.runId, file)
    bgm.value = r.bgm
  }, `BGM 已上传并绑定${bgmEffectNote.value}`)
}

function saveVolume() {
  const v = Math.min(1, Math.max(0, volume.value / 100))
  void wrap(async () => {
    await composeApi.updateConfig(props.runId, { bgm_volume: v })
  }, '音量已保存（重新合成后生效）')
}

/** SFX 全局音量（显示百分数；存储 0–2，服务端同口径 clamp） */
function saveSfxVolume() {
  const v = Math.min(2, Math.max(0, sfxVolume.value / 100))
  void wrap(async () => {
    await composeApi.updateConfig(props.runId, { sfx_volume: v })
    sfxVolume.value = Math.round(v * 100)
  }, '音效音量已保存（重新合成后生效）')
}

/** 画幅勾选切换（去重；上限 3 项——编码耗时 ×(1+k)，与服务端 normalizeMultiAspect 同口径） */
function toggleAspect(v: AspectValue) {
  err.value = ''
  const i = maAspects.value.indexOf(v)
  if (i >= 0) {
    maAspects.value.splice(i, 1)
    return
  }
  if (maAspects.value.length >= 3) {
    err.value = '最多勾选 3 个画幅（每多一路 = 多一遍完整编码）'
    return
  }
  maAspects.value.push(v)
}

/** 保存多画幅：开 → 提交配置；关 → 清除 multi_aspect（合成回到单路，filter 链与现行为一致） */
function saveMultiAspect() {
  void wrap(
    async () => {
      if (!maOn.value) {
        await composeApi.updateConfig(props.runId, { multi_aspect: null })
        maPersisted.value = false
        maAspects.value = []
        return
      }
      if (maAspects.value.length === 0)
        throw new Error('启用多画幅时请至少勾选 1 个画幅')
      const cfg = {
        enabled: true,
        aspects: [...maAspects.value],
        strategy: maStrategy.value,
      }
      await composeApi.updateConfig(props.runId, { multi_aspect: cfg })
      maPersisted.value = true
      maAspects.value = cfg.aspects
      maStrategy.value = cfg.strategy
    },
    maOn.value
      ? '多画幅原生渲染已保存（重新合成后生效）'
      : '多画幅原生渲染已关闭（重新合成后回落单路）',
  )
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
  <Modal title="合成设置" :width="720" @close="emit('close')">
    <div class="bg">
      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <!-- ===== 合成返修（双模入口，自治探测）：有可返修成片且依赖可复验时出现受控返修闸（本地收集→预览→确认→本地重合成，零付费）；无成片/不可返修时本入口自动隐藏，下方各节仍为原「直写草稿 + 重新合成后生效」语义，逐字节不变 ===== -->
        <div class="bg-sec">
          <div class="bg-row">
            <ComposeInputReworkEntry
              :run-id="runId"
              :project-id="projectId"
              :disabled="busy"
              @applied="emit('changed')"
            />
            <span class="muted bg-lb-tip"
              >成片已产出后改配置/换配乐请用「合成返修」：预览逐处旧→新、零模型费用、旧批准必复审</span
            >
          </div>
        </div>

        <div class="bg-sep" />

        <!-- ===== 配乐（BGM） ===== -->
        <div class="bg-sec">
          <div class="bg-lb">
            <Icon name="speaker-wave" :size="12" /> 配乐（BGM）
            <RouterLink
              class="bg-lib-entry"
              :to="BGM_LIBRARY_ENTRY.to"
              :title="BGM_LIBRARY_ENTRY.hint"
              >{{ BGM_LIBRARY_ENTRY.label }}</RouterLink
            >
          </div>
          <p v-if="easyChain" class="ec-locked-note">
            轻松创作的背景音乐随批准方案冻结：请在对话里把音频挂为参考（批准后生效），或在确认卡改配乐方式；
            如需逐次调整请用专业链模板。下面的混音音量仍可调，BGM
            淡入时长在上方「合成返修」里改（合成确实读取这两项）。
          </p>
          <div v-if="bgm" class="bg-cur">
            <div class="bg-row">
              <Icon name="speaker-wave" :size="13" />
              <span class="bg-nm" :title="bgm.name">{{ bgm.name }}</span>
              <span
                v-if="currentBindingRow"
                class="muted bg-lb-tip"
                :title="BGM_BINDING_ROW_EXPLAIN"
                >{{ BGM_BINDING_ROW_LABEL }}（保留当前选择）</span
              >
              <span class="muted mono">{{ fmtDur(bgm.duration) }}</span>
              <span class="grow" />
              <button
                v-if="!easyChain"
                class="btn sm danger"
                :disabled="busy"
                @click="remove"
              >
                <Icon name="trash" :size="12" /> 移除
              </button>
            </div>
            <AudioPlayer
              class="bg-audio"
              preload="none"
              :src="bgm.urls.file"
              :label="`当前配乐 ${bgm.name}`"
            />
          </div>
          <div v-else-if="!easyChain" class="muted bg-none">
            未绑定 BGM——从下方候选选择或上传新文件
          </div>

          <div class="bg-lb bg-lb-sub">
            混音音量（{{ volume }}%）<span class="muted bg-lb-tip"
              >语音为主轨，BGM 默认 25%</span
            >
          </div>
          <div class="bg-vol">
            <RangeField
              v-model="volume"
              :max="100"
              :step="5"
              :disabled="busy"
              aria-label="混音音量百分比"
            />
            <button class="btn sm" :disabled="busy" @click="saveVolume">
              保存音量
            </button>
          </div>

          <!-- 绑定/上传面：轻松创作下整体不渲染（服务端同口径拒绝，避免假承诺入口） -->
          <template v-if="!easyChain">
            <div class="bg-lb bg-lb-sub">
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
                  :label="`候选配乐 ${a.name}`"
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
          </template>
        </div>

        <div class="bg-sep" />

        <!-- ===== 镜头音效（SFX）：轻松创作不做逐镜音效，整节隐藏并说明去向 ===== -->
        <div v-if="!easyChain" class="bg-sec">
          <div class="bg-lb">
            <Icon name="bolt" :size="12" /> 镜头音效（SFX）
          </div>
          <div class="muted bg-none">
            已绑定 {{ sfxCount }} 镜{{
              sfxCount
                ? '（各镜起点叠加配音/配乐之上）'
                : '——在剪辑阶段页镜头序列点「音效」绑定（上传或选项目音频）'
            }}
          </div>
          <div class="bg-lb bg-lb-sub">
            音效音量（{{ sfxVolume }}%）<span class="muted bg-lb-tip"
              >默认 100%，上限 200%</span
            >
          </div>
          <div class="bg-vol">
            <RangeField
              v-model="sfxVolume"
              :max="200"
              :step="5"
              :disabled="busy"
              aria-label="音效音量百分比"
            />
            <button class="btn sm" :disabled="busy" @click="saveSfxVolume">
              保存音效音量
            </button>
          </div>
        </div>
        <p v-if="easyChain" class="ec-locked-note">
          轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作。
        </p>

        <div class="bg-sep" />

        <!-- ===== 成片字幕开关（有无硬字幕）：与剪辑阶段页同一 _compose 真源，重新合成后生效 ===== -->
        <div class="bg-sec">
          <SubtitleBurnToggle :run-id="runId" :disabled="busy" />
          <div class="muted bg-none">
            关闭后重新合成：成片画面不含字幕；字幕文件（.srt）仍生成，可在成果页单独下载。
          </div>
        </div>

        <div class="bg-sep" />

        <!-- ===== 字幕样式（拆至 SubtitleStyleSection.vue；提交经共享 wrap，busy/notice/changed 同源） ===== -->
        <SubtitleStyleSection
          :run-id="runId"
          :busy="busy"
          :wrap="wrap"
          :subtitle="brandSub"
        />

        <div class="bg-sep" />

        <!-- ===== 水印 / 片头 / 片尾（run 级覆盖；显示继承值与来源） ===== -->
        <BrandSettings
          scope="run"
          :run-id="runId"
          :project-id="projectId"
          @changed="emit('changed')"
        />

        <div class="bg-sep" />

        <!-- ===== 多画幅原生渲染（B 路径） ===== -->
        <div class="bg-sec">
          <label class="bg-ck">
            <input v-model="maOn" type="checkbox" :disabled="busy" />
            <span class="bg-lb"
              ><Icon name="crop" :size="12" /> 多画幅原生渲染<span
                class="muted bg-lb-tip"
                >合成时一次输出多路（各画幅独立重算字幕尺寸与水印定位）</span
              ></span
            >
          </label>
          <div class="ma-chips" :class="{ off: !maOn }">
            <button
              v-for="o in ASPECT_OPTIONS"
              :key="o.value"
              type="button"
              class="ma-chip"
              :class="{ on: maAspects.includes(o.value) }"
              :disabled="busy || !maOn"
              :title="o.label"
              @click="toggleAspect(o.value)"
            >
              {{ o.short }}
            </button>
          </div>
          <div class="bg-row">
            <span class="st-lb">策略</span>
            <Select
              v-model="maStrategy"
              class="st-sel"
              :options="ASPECT_STRATEGY_OPTIONS"
              :disabled="busy || !maOn"
            />
            <span class="muted bg-lb-tip">{{
              ASPECT_STRATEGY_OPTIONS.find((o) => o.value === maStrategy)?.hint
            }}</span>
          </div>
          <div class="bg-row">
            <button
              class="btn sm ma-save-btn"
              :class="{ primary: maOn }"
              :disabled="busy || (!maOn && !maPersisted)"
              @click="saveMultiAspect"
            >
              <Icon name="check" :size="12" />
              {{ maOn ? '保存多画幅' : '清除多画幅配置' }}
            </button>
            <span class="muted bg-lb-tip">
              已勾 {{ maAspects.length }}/3{{
                maOn
                  ? ` · 编码 ×${maAspects.length + 1}（与主画幅同比例项自动跳过）`
                  : ''
              }}； 只想补一份其他比例请用剪辑阶段页「派生画幅」（A 路径）
            </span>
          </div>
        </div>

        <div class="bg-sep" />

        <!-- ===== 镜头原声档位（默认档与未声明同效；清除声明即回落） ===== -->
        <ComposeLiveAudioSection
          :run-id="runId"
          :busy="busy"
          :wrap="wrap"
          :live-audio="liveAudioCfg"
        />

        <div v-if="err" class="err-text">{{ err }}</div>
        <div v-if="notice" class="bg-notice">
          <Icon name="check" :size="12" /> {{ notice }}
        </div>
      </template>
    </div>

    <template #footer>
      <span class="muted bg-tip"
        >绑定 / 音量 / 样式 / 画幅均不触发生成，需「重新合成」后进入成片</span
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

.bg-lb-sub {
  margin-top: 4px;
}

.bg-lb-tip {
  margin-left: 8px;
  font-weight: 400;
  font-size: 11.5px;
}

/* 小节标题行尾的去曲库链接：字号与提示语同级（行内文本链接的着色与下划线由全局 a 负责） */
.bg-lib-entry {
  margin-left: 8px;
  font-weight: 400;
  font-size: 11.5px;
  white-space: nowrap;
}

.ma-save-btn {
  flex-shrink: 0;
  white-space: nowrap;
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

.bg-vol {
  display: flex;
  align-items: center;
  gap: 10px;
}

.bg-vol input[type='range'] {
  flex: 1;
  max-width: 320px;
}

.bg-ck {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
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

/* 多画幅节沿用（字幕节已拆出，其 .st-* 副本在 SubtitleStyleSection.vue 自带） */
.st-lb {
  min-width: 44px;
  font-size: 12px;
  color: var(--text-2);
}

.st-sel {
  /* 覆盖全局下拉 width:100%：按内容宽收缩 */
  width: auto;
  max-width: 140px;
  font-size: 12.5px;
}

.st-sel :deep(.u-select-trigger) {
  padding: 3px 8px;
}

/* ===== 多画幅勾选 chips ===== */

.ma-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  transition: opacity 0.15s;
}

.ma-chips.off {
  opacity: 0.55;
}

.ma-chip {
  padding: 4px 12px;
  font-size: 12.5px;
  color: var(--text-2);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    color 0.15s,
    background 0.15s;
}

.ma-chip:hover:not(:disabled) {
  border-color: rgb(99 102 241 / 55%);
  color: var(--text);
}

.ma-chip.on {
  color: #fff;
  background: var(--accent-h);
  border-color: var(--accent-h);
}

.ma-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 轻松创作冻结说明：与既有 .muted 同族（同一弱化文字令牌），仅补间距 */
.ec-locked-note {
  margin: 0 0 12px;
  color: var(--text-3);
  font-size: 13px;
  line-height: 1.6;
}
</style>
