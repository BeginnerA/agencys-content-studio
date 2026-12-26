<script setup lang="ts">
/**
 * 剪辑阶段合成面板：收拢合成设置入口、重新合成、转场、音轨摘要、字幕、画面与品牌、派生画幅。
 * 全部写操作都只改 run 级配置、不触发模型计费；「重新合成」经确认后走既有 recompose 端点。
 * 轻松创作链与在途运行按服务端同口径锁写，只展示现状并说明原因。
 */
import { computed, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import AspectDeriveModal from '../../components/run/AspectDeriveModal.vue'
import ComposeSettingsModal from '../../components/run/ComposeSettingsModal.vue'
import ComposeInputReworkEntry from '../../components/run/compose-input-rework/ComposeInputReworkEntry.vue'
import SubtitleBurnToggle from '../../components/run/SubtitleBurnToggle.vue'
import SubtitleReworkEntry from '../../components/run/subtitle-rework/SubtitleReworkEntry.vue'
import {
  asTransition,
  TRANSITIONS,
} from '../../components/shot/board/internals'
import { fmtTime } from '../../lib/format'
import {
  echoLiveAudioMode,
  liveAudioLabel,
} from '../../components/run/compose-live-audio'
import type {
  Asset,
  ComposeConfig,
  ComposeTransition,
  RunAssetLite,
  ShotBoardCompose,
} from '../../lib/types'

const props = defineProps<{
  runId: number
  projectId: number
  config: ComposeConfig | null
  easyChain: boolean
  bgm: Asset | null
  sfxCount: number
  composeInfo: ShotBoardCompose | null
  stepKey?: string
  active: boolean
  editable: boolean
  recomposing: boolean
  savingCfg: boolean
  configLoading: boolean
  hasFinalVideo: boolean
  runAssets: RunAssetLite[]
  transition: ComposeTransition
  transitionDuration: number
}>()

const emit = defineEmits<{
  'save-transition': [transition: ComposeTransition, duration: number]
  recompose: []
  'settings-changed': []
  'assets-changed': []
  'rework-applied': []
}>()

const cfgTransition = ref<ComposeTransition>(props.transition)
const cfgDur = ref<number>(props.transitionDuration)
const settingsOpen = ref(false)
const deriveOpen = ref(false)

watch(
  () => [props.transition, props.transitionDuration] as const,
  ([t, d]) => {
    cfgTransition.value = t
    cfgDur.value = d
  },
  { immediate: true },
)

const dirty = computed(
  () =>
    cfgTransition.value !== props.transition ||
    (cfgTransition.value !== 'none' &&
      Math.abs(cfgDur.value - props.transitionDuration) > 1e-6),
)

const controlLocked = computed(
  () =>
    props.active || props.easyChain || !props.editable || props.config === null,
)

const lockReason = computed(() => {
  if (props.active) return 'run 执行中，完成后再调整合成设置'
  if (props.easyChain) return '轻松创作不做合成设置；需要调整请用专业链模板制作'
  if (!props.editable) return '当前运行状态不可调整合成设置'
  if (props.configLoading) return '合成配置读取中…'
  if (props.config === null) return '暂无可用合成配置'
  return ''
})

const settingsDisabled = computed(
  () =>
    props.active ||
    props.easyChain ||
    !props.editable ||
    props.config === null ||
    props.projectId <= 0,
)

const settingsTitle = computed(() => {
  if (props.projectId <= 0) return '项目编号无效，无法打开合成设置'
  if (props.easyChain) return '轻松创作不做合成设置；需要调整请用专业链模板制作'
  if (props.active) return 'run 执行中，完成后再打开合成设置'
  if (!props.editable) return '当前运行状态不可打开合成设置'
  if (props.config === null)
    return props.configLoading ? '合成配置读取中…' : '暂无可用合成配置'
  return '配乐 / 字幕样式 / 品牌素材 / 多画幅 / 镜头原声设置'
})

const recomposeDisabled = computed(
  () =>
    props.active ||
    props.recomposing ||
    props.easyChain ||
    !props.editable ||
    !props.composeInfo,
)

const recomposeTitle = computed(() => {
  if (props.active) return 'run 执行中，完成后再重新合成'
  if (props.recomposing) return '正在重新入队合成…'
  if (props.easyChain) return '轻松创作不做重新合成；历史产物可下载导出'
  if (!props.editable) return '当前运行状态不可重新合成'
  if (!props.composeInfo) return '本运行不含合成步骤'
  return '重新执行合成步骤：镜头选择 / 分镜 / 时长最新值生效，已成功的镜头步骤跳过（本地合成零模型费用）'
})

const bgmVolumePct = computed(() => {
  const v = props.config?.bgm_volume
  return typeof v === 'number' ? Math.round(v * 100) : 25
})

const sfxVolumePct = computed(() => {
  const v = props.config?.sfx_volume
  return typeof v === 'number' ? Math.round(v * 100) : 100
})

const liveAudioLabelText = computed(() =>
  liveAudioLabel(echoLiveAudioMode(props.config?.live_audio)),
)

const aspectSummary = computed(() => {
  const ma = props.config?.multi_aspect
  if (!ma?.enabled) return '单画幅（沿用模板 / 项目设置）'
  const list = ma.aspects.length ? ma.aspects.join(' / ') : '未选画幅'
  return `多画幅：${list}（${ma.strategy === 'pad' ? '补边' : '裁切'}）`
})

const brandSummary = computed(() => {
  const b = props.config?.brand
  if (!b) return '沿用项目 / 平台品牌设置'
  const parts: string[] = []
  if (b.watermark)
    parts.push(b.watermark.enabled === false ? '水印关' : '水印开')
  if (b.intro) parts.push(b.intro.enabled === false ? '片头关' : '片头开')
  if (b.outro) parts.push(b.outro.enabled === false ? '片尾关' : '片尾开')
  return parts.length ? parts.join(' · ') : '沿用项目 / 平台品牌设置'
})

const burnReadonlyLabel = computed(() =>
  props.config?.subtitleBurn === false
    ? '成片不含硬字幕（字幕文件仍单独生成）'
    : '成片烧录硬字幕',
)

const deriveDisabled = computed(
  () => !props.editable || props.active || !props.hasFinalVideo,
)

const deriveTitle = computed(() => {
  if (!props.hasFinalVideo) return '尚未合成成片，无法派生'
  if (props.active) return 'run 执行中，完成后再派生'
  if (!props.editable) return '当前运行状态不可派生'
  return '从成片再编码一份 9:16 / 1:1 / 4:5 / 16:9 产物（不动原片）'
})

function onTransitionChange(e: Event): void {
  cfgTransition.value = asTransition((e.target as HTMLSelectElement).value)
}

function onDurInput(e: Event): void {
  const v = (e.target as HTMLInputElement).valueAsNumber
  cfgDur.value = Number.isFinite(v) ? v : 0.5
}

function onSaveTransition(): void {
  if (controlLocked.value || props.savingCfg || !dirty.value) return
  const dur = Math.min(2, Math.max(0.1, Number(cfgDur.value) || 0.5))
  emit('save-transition', cfgTransition.value, dur)
}
</script>

<template>
  <section class="panel cp-card">
    <div class="cp-head">
      <div class="cp-title">
        <h2><Icon name="sliders" :size="15" /> 合成与画面</h2>
        <span
          v-if="composeInfo?.stale === true"
          class="badge warn-c"
          title="镜头选择 / 分镜 / 时长有更新，重新合成后生效"
        >
          <Icon name="alert" :size="11" /> 待重新合成
        </span>
        <span
          v-else-if="composeInfo?.stale === false"
          class="badge ok-c"
          title="成片与当前选择一致"
        >
          合成已最新
        </span>
        <span
          v-else-if="composeInfo"
          class="muted cp-stale"
          title="旧产物未记录输入快照，无法判断是否需要重新合成"
        >
          新鲜度待判定
        </span>
        <span v-if="composeInfo?.composedAt" class="muted cp-time">
          合成于 {{ fmtTime(composeInfo.composedAt) }}
        </span>
      </div>
      <div class="cp-acts">
        <button
          type="button"
          class="btn sm quiet"
          :disabled="settingsDisabled"
          :title="settingsTitle"
          @click="settingsOpen = true"
        >
          <Icon name="cog" :size="12" /> 合成设置
        </button>
        <button
          type="button"
          class="btn sm primary"
          :disabled="recomposeDisabled"
          :title="recomposeTitle"
          :aria-busy="recomposing"
          @click="emit('recompose')"
        >
          <Icon name="refresh" :size="12" />
          {{ recomposing ? '正在入队…' : '重新合成' }}
        </button>
      </div>
    </div>

    <div v-if="easyChain" class="cp-lock">
      <Icon name="alert" :size="13" />
      本运行来自轻松创作链，配乐 / 音效 /
      合成设置随批准方案冻结，仅可预览与导出。
    </div>
    <div v-else-if="active" class="cp-lock">
      <Icon name="clock" :size="13" />
      run 执行中：完成或失败后可调整合成设置；重新合成需等运行收敛。
    </div>
    <div v-else-if="config === null && configLoading" class="cp-lock">
      <Icon name="clock" :size="13" /> 正在读取合成配置…
    </div>
    <div v-else-if="config === null" class="cp-lock">
      <Icon name="info" :size="13" /> 暂无合成配置（运行未收敛或读取失败）。
    </div>

    <div class="cp-sec">
      <div class="cp-sec-t"><Icon name="film" :size="12" /> 转场</div>
      <div class="cp-row">
        <select
          class="cp-sel"
          :value="cfgTransition"
          :disabled="controlLocked || savingCfg"
          :title="lockReason || '镜头之间的转场效果'"
          aria-label="镜头转场"
          @change="onTransitionChange"
        >
          <option v-for="t in TRANSITIONS" :key="t.value" :value="t.value">
            {{ t.label }}
          </option>
        </select>
        <span class="cp-dur">
          <input
            class="cp-num"
            type="number"
            min="0.1"
            max="2"
            step="0.1"
            :value="cfgDur"
            :disabled="controlLocked || savingCfg || cfgTransition === 'none'"
            :title="
              cfgTransition === 'none'
                ? '当前为硬切，无需转场时长'
                : '转场时长（0.1–2 秒）'
            "
            aria-label="转场时长（秒）"
            @input="onDurInput"
          />
          <span class="muted">s</span>
        </span>
        <button
          type="button"
          class="btn sm"
          :class="{ primary: dirty }"
          :disabled="controlLocked || savingCfg || !dirty"
          :title="
            controlLocked
              ? lockReason
              : dirty
                ? '保存转场设置（重新合成后生效）'
                : '转场设置未改动'
          "
          @click="onSaveTransition"
        >
          {{ savingCfg ? '保存中…' : dirty ? '保存转场' : '已保存' }}
        </button>
      </div>
      <p class="cp-hint">转场与时长保存后需重新合成才进入成片。</p>
    </div>

    <div class="cp-sec">
      <div class="cp-sec-t"><Icon name="music" :size="12" /> 音轨</div>
      <div class="cp-kv">
        <span class="cp-k">背景音乐</span>
        <span class="cp-v" :title="bgm?.name || ''">
          {{
            config === null ? '响应运行状态后读取' : bgm ? bgm.name : '未绑定'
          }}
        </span>
        <span v-if="config" class="muted cp-extra">
          音量 {{ bgmVolumePct }}%
        </span>
      </div>
      <div class="cp-kv">
        <span class="cp-k">镜头音效</span>
        <span class="cp-v">
          {{
            config === null
              ? '响应运行状态后读取'
              : sfxCount
                ? `已绑定 ${sfxCount} 个镜头`
                : '未绑定'
          }}
        </span>
        <span v-if="config" class="muted cp-extra">
          音量 {{ sfxVolumePct }}%
        </span>
      </div>
      <div class="cp-kv">
        <span class="cp-k">镜头原声</span>
        <span class="cp-v">{{ liveAudioLabelText }}</span>
      </div>
      <p class="cp-hint">
        配乐绑定、上传与音量在「合成设置」中调整；逐镜音效在下方镜头序列轨操作。
      </p>
    </div>

    <div class="cp-sec">
      <div class="cp-sec-t"><Icon name="doc" :size="12" /> 字幕</div>
      <div v-if="easyChain" class="cp-kv">
        <span class="cp-k">烧录</span>
        <span class="cp-v">{{ burnReadonlyLabel }}</span>
      </div>
      <div v-else class="cp-row">
        <SubtitleBurnToggle
          v-if="runId > 0"
          :run-id="runId"
          :disabled="!editable || active"
        />
        <SubtitleReworkEntry
          v-if="runId > 0 && editable && !easyChain"
          :run-id="runId"
          :step-key="stepKey"
          :disabled="active"
          @applied="emit('rework-applied')"
        />
      </div>
      <p class="cp-hint">
        字幕样式（字体 / 字号 / 颜色 /
        位置）在「合成设置」中调整；关闭烧录后字幕文件仍单独生成，可在导出区下载。
      </p>
    </div>

    <div class="cp-sec">
      <div class="cp-sec-t"><Icon name="layers" :size="12" /> 画面与品牌</div>
      <div class="cp-kv">
        <span class="cp-k">画幅</span>
        <span class="cp-v">{{ aspectSummary }}</span>
      </div>
      <div class="cp-kv">
        <span class="cp-k">品牌素材</span>
        <span class="cp-v">{{ brandSummary }}</span>
      </div>
      <div class="cp-row">
        <button
          type="button"
          class="btn sm"
          :disabled="deriveDisabled"
          :title="deriveTitle"
          @click="deriveOpen = true"
        >
          <Icon name="crop" :size="12" /> 派生画幅
        </button>
        <ComposeInputReworkEntry
          v-if="runId > 0 && projectId > 0 && editable && !easyChain"
          :run-id="runId"
          :project-id="projectId"
          :step-key="stepKey"
          :disabled="active"
          @applied="emit('rework-applied')"
        />
      </div>
      <p class="cp-hint">
        片头 / 片尾 /
        水印与多画幅原生渲染在「合成设置」中配置；派生画幅从成片二次编码，不动原片。
      </p>
    </div>

    <ComposeSettingsModal
      v-if="settingsOpen && runId > 0 && projectId > 0"
      :run-id="runId"
      :project-id="projectId"
      @close="settingsOpen = false"
      @changed="emit('settings-changed')"
    />

    <AspectDeriveModal
      v-if="deriveOpen && runId > 0 && projectId > 0"
      :run-id="runId"
      :project-id="projectId"
      :run-assets="runAssets"
      @close="deriveOpen = false"
      @changed="emit('assets-changed')"
    />
  </section>
</template>

<style scoped>
.cp-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
}

.cp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 12px;
  flex-wrap: wrap;
}

.cp-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.cp-title h2 {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 15px;
}

.cp-stale,
.cp-time {
  font-size: 11.5px;
}

.cp-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cp-lock {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.55;
}

.cp-lock :deep(.ic) {
  flex: none;
  margin-top: 2px;
}

.cp-sec {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}

.cp-sec-t {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
}

.cp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cp-sel {
  width: auto;
  max-width: 132px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 7px;
  color: inherit;
  font-size: 12px;
  padding: 4px 6px;
  outline: none;
}

.cp-sel:disabled {
  opacity: 0.5;
}

.cp-dur {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}

.cp-num {
  width: 64px;
  background: var(--bg);
  border: 1px solid var(--border-strong);
  color: var(--text);
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 12px;
  font-family: inherit;
}

.cp-num:disabled {
  opacity: 0.5;
}

.cp-kv {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}

.cp-k {
  flex: none;
  min-width: 56px;
  color: var(--text-3);
}

.cp-v {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.cp-extra {
  flex: none;
  font-size: 11.5px;
}

.cp-hint {
  margin: 0;
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.55;
}

@media (pointer: coarse), (max-width: 600px) {
  .cp-sel,
  .cp-num {
    min-height: 34px;
  }
}
</style>
