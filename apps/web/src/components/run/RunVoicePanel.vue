<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { projectApi, templateApi } from '../../lib/api'
import {
  audioBlockedDesc,
  effectiveVoiceDisplay,
  genderBlockedNote,
  genderEchoSuffix,
  ghostInstDesc as describeGhostInst,
  isGhostInstanceVoice,
  manualVoiceIssue,
} from '../../lib/voice-echo'
import type { VoiceOverride } from '../../lib/types'

/**
 * 启动表单的配音声线面板（自 RunFormModal 拆出，行为逐字不变）：
 * 生效值/来源可解释，人设性别推荐与「上次使用」快捷采用，「设为项目默认」显式写
 * settings.audio.voice（读-合并-写，只在点击时发生，绝不自动污染项目默认）。
 * 静默落平台默认的拦截提示与确认勾选在此呈现；闸的权威判定在服务端启动链。
 * 父级传入当前表单草稿（draft）时，草稿变化即重取声线块：手播出镜人物立刻得到
 * 性别推荐回显，不必先有历史 run；被拦成因与池空说明走 voice-echo 单一真源。
 */
const props = defineProps<{
  projectId: number
  templateKey: string
  /** 服务端声线预填块（null = 预填失败/无信息 → 回退自由文本手填） */
  info: VoiceOverride | null
  busy: boolean
  /** 表单当前草稿（面板过滤标量入料）：变化即防抖重取声线块 */
  draft?: Record<string, unknown>
}>()
const emit = defineEmits<{
  notice: [text: string]
  error: [text: string]
  /** 「设为项目默认」后重取声线块：父级 voiceOverride 是唯一真源，刷新结果回抛 */
  info: [v: VoiceOverride | null]
}>()
const voice = defineModel<string>('voice', { required: true })
const ack = defineModel<boolean>('ack', { required: true })

const settingDefault = ref(false)
const VOICE_SOURCE_LABEL: Record<string, string> = {
  run: '本集覆盖',
  template: '模板默认',
  settings: '项目设置',
  instance: '全局实例',
  unset: '未设置',
}
/** 手输声线即时改判为「本集覆盖」：服务端预填只反映已保存状态，不随输入变化，来源标签由前端按实际提交口径判 */
const voiceSourceLabel = computed(() => {
  if (voice.value.trim()) return VOICE_SOURCE_LABEL.run
  return VOICE_SOURCE_LABEL[props.info?.source ?? 'unset']
})
/** 全局实例来源时的描述（警示语里指明声音到底来自哪个实例） */
const voiceInstDesc = computed(() => {
  const v = props.info
  if (!v?.providerKey) return '尚未配置默认音频实例'
  return `${v.providerKey}/${v.model ?? '?'}（${v.instanceVoice ?? '实例未设 extra.voice'}）`
})
/** 实例现配音色是音色库核验未通过的克隆引用：确认通道在服务端同样被拒，警示语不再展示该令牌（它实际不会被使用） */
const instanceGhost = computed(
  () => !!props.info && isGhostInstanceVoice(props.info),
)
const ghostInstDesc = computed(() =>
  props.info ? describeGhostInst(props.info) : '默认音频实例',
)
/** 「本集生效」展示值：判定与措辞走 voice-echo 单一真源（幽灵令牌改说「无效引用」） */
const effectiveDisplay = computed(() =>
  effectiveVoiceDisplay(props.info, voice.value),
)
/** 性别自动选用尾注：与一句话面板同源措辞，闸将按该值注入放行 */
const genderEcho = computed(() => genderEchoSuffix(props.info, voice.value))
/** 配音池空（活跃实例全是转写登记）：成因措辞走 voice-echo 真源；此时确认通道无效 */
const audioBlockedText = computed(() => audioBlockedDesc(props.info))
/** 性别注入被拦的成因说明（池空时不叠放，避免双成因打架） */
const genderNote = computed(() =>
  props.info?.audioBlocked ? '' : genderBlockedNote(props.info),
)
/** 手输声线即时预警（与服务端显式档核验同判据的本地子集） */
const manualIssue = computed(() => manualVoiceIssue(props.info, voice.value))
/** 人设性别推荐话术：仅当声线将静默落全局/未设置、且候选里有同性别标注时出现 */
const genderHint = computed(() => {
  const v = props.info
  if (!v?.genderVoice || !v.gender || !v.genderCharacter) return ''
  if (voice.value.trim() === v.genderVoice) return ''
  const g = v.gender === 'female' ? '女声' : '男声'
  const c = v.candidates.find((x) => x.value === v.genderVoice)
  return `人设「${v.genderCharacter}」为${g}，候选中有 ${c ? c.label : v.genderVoice}`
})
/** 「设为项目默认」仅在输入了声线且与当前项目设置值不同时出现（避免无效写） */
const canSetProjectDefault = computed(() => {
  const v = voice.value.trim()
  if (!v) return false
  const vo = props.info
  return vo ? vo.source !== 'settings' || vo.voice !== v : true
})
function adoptGenderVoice(): void {
  if (props.info?.genderVoice) voice.value = props.info.genderVoice
}
function useLastRunVoice(): void {
  if (props.info?.lastRunVoice) voice.value = props.info.lastRunVoice
}
/** 显式写入 settings.audio.voice（读-合并-写；只在点击时发生，绝不自动污染项目默认） */
async function setVoiceAsProjectDefault(): Promise<void> {
  const v = voice.value.trim()
  if (!v || settingDefault.value) return
  settingDefault.value = true
  emit('error', '')
  try {
    const p = await projectApi.detail(props.projectId)
    const settings = {
      ...((p.project.settings ?? {}) as Record<string, unknown>),
    }
    const audio = {
      ...((settings.audio ?? {}) as Record<string, unknown>),
      voice: v,
    }
    settings.audio = audio
    await projectApi.update(props.projectId, { settings })
    // 重取声线块：来源标注即时改为「项目设置」
    try {
      const pf = await templateApi.prefill(props.projectId, props.templateKey)
      emit('info', pf.overrides?.voice ?? null)
    } catch {
      /* 刷新失败不致命：下次打开表单自然更正 */
    }
    emit('notice', `已将声线 ${v} 设为项目默认（本项目后续 run 默认使用）`)
  } catch (e) {
    emit('error', e instanceof Error ? e.message : String(e))
  } finally {
    settingDefault.value = false
  }
}
/** 草稿入料过滤：下划线键与容器值不进草稿（run 级覆盖与素材选择不属草稿语义），只送标量 */
const voiceDraft = computed(() => {
  const o: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(props.draft ?? {})) {
    if (k.startsWith('_') || v === null || typeof v === 'object') continue
    o[k] = v
  }
  return o
})
/** 草稿变化 → 防抖重取声线块（人设一改即得性别推荐，不等历史 run）；父级 voiceOverride 仍是唯一真源 */
let draftTimer: ReturnType<typeof setTimeout> | null = null
watch(voiceDraft, () => {
  if (!props.info) return
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = setTimeout(async () => {
    try {
      const pf = await templateApi.prefill(
        props.projectId,
        props.templateKey,
        voiceDraft.value,
      )
      emit('info', pf.overrides?.voice ?? null)
    } catch {
      /* 草稿回显刷新失败不致命：下次打开表单自然更正 */
    }
  }, 400)
})
</script>

<template>
  <div class="voice">
    <div class="voice-h">
      <span class="voice-t">配音声线</span>
      <span v-if="info" class="voice-src">{{ voiceSourceLabel }}</span>
    </div>
    <div class="voice-row">
      <input
        v-model="voice"
        list="voice-candidates"
        :placeholder="
          info?.candidates.length
            ? '从候选选择或手输 voice 令牌（留空 = 用「本集生效」提示的声线）'
            : '如 Cherry（留空 = 用「本集生效」提示的声线）'
        "
      />
      <datalist id="voice-candidates">
        <option
          v-for="c in info?.candidates ?? []"
          :key="c.value"
          :value="c.value"
        >
          {{ c.label }}
        </option>
      </datalist>
      <button
        v-if="canSetProjectDefault"
        type="button"
        class="btn"
        :disabled="busy || settingDefault"
        @click="setVoiceAsProjectDefault"
      >
        {{ settingDefault ? '写入中…' : '设为项目默认' }}
      </button>
    </div>
    <p v-if="manualIssue" class="voice-bad">{{ manualIssue }}</p>
    <p v-if="info" class="muted voice-eff">
      本集生效：{{ effectiveDisplay }}
      <template v-if="genderEcho">{{ genderEcho }}</template>
      <template v-if="info.providerKey">
        （实例 {{ info.providerKey
        }}<template v-if="info.model">/{{ info.model }}</template
        >）</template
      >
    </p>
    <p v-if="genderHint" class="cap-hint">
      {{ genderHint }}
      <button type="button" class="lnk" @click="adoptGenderVoice">采用</button>
    </p>
    <p v-else-if="info?.lastRunVoice && !voice.trim()" class="cap-hint">
      上次本模板用过 {{ info.lastRunVoice }}
      <button type="button" class="lnk" @click="useLastRunVoice">使用</button>
    </p>
    <!-- 手输声线后闸已满足：警示与确认行不再呈现（避免残留误导） -->
    <div v-if="info?.needsAck && !voice.trim()" class="voice-warn">
      <template v-if="info?.audioBlocked">{{ audioBlockedText }}</template>
      <template v-else-if="instanceGhost"
        >平台默认实例（{{
          ghostInstDesc
        }}）的当前配音声线是无效克隆引用，勾选确认也无法启动——请先到系统设置 →
        API 实例修正该声线，或在本集显式选择配音声线。</template
      >
      <template v-else-if="info.source === 'instance'"
        >当前声音来自平台默认实例（{{
          voiceInstDesc
        }}），可能与出镜人设不符；需显式选声线或确认后才可启动。</template
      >
      <template v-else
        >尚未确定配音声线（无项目/模板设置，也无可用默认实例）；需显式选声线或确认放行后才可启动。</template
      >
      <p v-if="genderNote" class="voice-gnote">{{ genderNote }}</p>
      <!-- 池空/幽灵态没有可确认的有效对象：确认勾选不再呈现 -->
      <label v-if="!instanceGhost && !info.audioBlocked" class="voice-ack">
        <input v-model="ack" type="checkbox" :disabled="busy" />
        确认使用平台默认声线
      </label>
    </div>
  </div>
</template>

<style scoped>
.voice {
  margin-top: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.voice-h {
  display: flex;
  align-items: center;
  gap: 8px;
}

.voice-t {
  font-size: 13px;
  font-weight: 600;
}

.voice-src {
  font-size: 11px;
  color: var(--text-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
}

.voice-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.voice-row input {
  flex: 1;
  min-width: 0;
}

.voice-eff {
  margin: 0;
  font-size: 12px;
}

.voice-warn {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 0;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--warn);
  background: var(--warn-weak);
}

.voice-ack {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text);
  cursor: pointer;
}

.voice-gnote {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-2);
}

.voice-bad {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--warn);
}

.lnk {
  border: none;
  background: none;
  padding: 0;
  color: var(--accent-h);
  font-size: 12.5px;
  font-family: inherit;
  cursor: pointer;
}

.lnk:hover {
  text-decoration: underline;
}

.cap-hint {
  margin-top: 2px;
  font-size: 11px;
  font-style: normal;
  color: var(--accent-h);
}
</style>
