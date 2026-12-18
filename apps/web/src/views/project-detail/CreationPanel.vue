<script setup lang="ts">
/**
 * 项目详情「创作」分区：四张卡片各管一项项目级设置，互不影响。
 * - 人物对白严格 ASR 核验：继承全局默认 / 强制严格 / 强制关闭（免 ASR），三态写 settings.dialogue_asr。
 * - 无人值守失败自愈：跟随全局 / 开启 / 关闭 三态；开启后仅在供应商明确未受理时自动重投一次（重投照常计费）。
 * - 规划参考项目记忆：跟随全局 / 开启 / 关闭 三态；关闭后本项目的规划请求不带已记录的项目记忆。
 * - 配音情绪映射（项目级）：settings.audio.emotion_map 的同名基调词覆盖，留空保存即清除覆盖。
 * 后两枚开关是「项目显式值 > 全局默认 > 内置默认」两级链：「跟随全局」写显式 null 清除项目内部键
 * （服务端合并规则：键未出现=保留旧值、null=删除键），「关闭」必须写 false——删键会被读成跟随全局而非关闭。
 * 读-合并-写 projects.settings（与品牌 project scope 同构）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { projectApi, settingsApi } from '../../lib/api'
import { AUTO_HEAL_SETTING_KEY } from '../../lib/auto-heal'
import { MEMORY_CONTEXT_SETTING_KEY } from '../../lib/memory-context'
import {
  applyProjectEmotionMap,
  parseEmotionMapText,
  readProjectEmotionMap,
} from '../../lib/emotion-map'
import {
  AUTO_HEAL_GLOBAL_KEY,
  AUTO_HEAL_HARD_DEFAULT,
  MEMORY_CONTEXT_GLOBAL_KEY,
  MEMORY_CONTEXT_HARD_DEFAULT,
  parseGlobalSwitchValue,
  resolveSwitchEffective,
  switchModeOf,
  type SwitchMode,
} from '../../lib/switch-defaults'
import type { ProjectDetailApi } from './use-project-detail'

const props = defineProps<{ s: ProjectDetailApi }>()
const { projectId, activeTab, loadCore } = props.s

type Mode = 'inherit' | 'strict' | 'off'

const loading = ref(true)
const busy = ref(false)
const err = ref('')
const notice = ref('')

const globalStrict = ref(true) // 全局默认（settings.dialogue_asr.strict）
const overrideStrict = ref<boolean | null>(null) // 项目覆盖（null = 继承）
const mode = ref<Mode>('inherit')

const effectiveStrict = computed(() =>
  overrideStrict.value === null ? globalStrict.value : overrideStrict.value,
)
const effectiveText = computed(() =>
  effectiveStrict.value ? '严格 ASR 核验（开启）' : '免 ASR 创作（关闭）',
)
const sourceText = computed(() =>
  overrideStrict.value === null ? '来源：全局默认' : '来源：本项目覆盖',
)

const autoHealMode = ref<SwitchMode>('inherit')
const globalAutoHeal = ref<boolean | null>(null)
const autoHealEffective = computed(() =>
  resolveSwitchEffective(
    autoHealMode.value,
    globalAutoHeal.value,
    AUTO_HEAL_HARD_DEFAULT,
  ),
)
const autoHealErr = ref('')
const autoHealNotice = ref('')

const memoryMode = ref<SwitchMode>('inherit')
const globalMemory = ref<boolean | null>(null)
const memoryEffective = computed(() =>
  resolveSwitchEffective(
    memoryMode.value,
    globalMemory.value,
    MEMORY_CONTEXT_HARD_DEFAULT,
  ),
)
const memoryErr = ref('')
const memoryNotice = ref('')

const emotionMapText = ref('')
const emotionMapOverride = ref(false)
const emotionMapSavedCount = ref(0)
const emotionMapErr = ref('')
const emotionMapNotice = ref('')

const SWITCH_SOURCE_TEXT: Record<'default' | 'global' | 'project', string> = {
  project: '来源：本项目覆盖',
  global: '来源：全局默认',
  default: '来源：平台内置默认（全局未配置）',
}
const globalLabel = (v: boolean | null): string =>
  v === null ? '未配置（走内置默认）' : v ? '开启' : '关闭'

async function load() {
  loading.value = true
  err.value = ''
  try {
    const [s, p] = await Promise.all([
      settingsApi.list(),
      projectApi.detail(projectId),
    ])
    const g = s.items.find((it) => it.key === 'dialogue_asr')?.value
    globalStrict.value =
      g &&
      typeof g === 'object' &&
      typeof (g as { strict?: unknown }).strict === 'boolean'
        ? (g as { strict: boolean }).strict
        : true
    globalAutoHeal.value = parseGlobalSwitchValue(
      s.items.find((it) => it.key === AUTO_HEAL_GLOBAL_KEY)?.value,
    )
    globalMemory.value = parseGlobalSwitchValue(
      s.items.find((it) => it.key === MEMORY_CONTEXT_GLOBAL_KEY)?.value,
    )
    const ps = (p.project.settings ?? {}) as Record<string, unknown>
    const d = ps['dialogue_asr']
    overrideStrict.value =
      d &&
      typeof d === 'object' &&
      typeof (d as { strict?: unknown }).strict === 'boolean'
        ? (d as { strict: boolean }).strict
        : null
    mode.value =
      overrideStrict.value === null
        ? 'inherit'
        : overrideStrict.value
          ? 'strict'
          : 'off'
    autoHealMode.value = switchModeOf(ps[AUTO_HEAL_SETTING_KEY])
    memoryMode.value = switchModeOf(ps[MEMORY_CONTEXT_SETTING_KEY])
    const em = readProjectEmotionMap(ps)
    emotionMapOverride.value = em !== null
    emotionMapSavedCount.value = em ? Object.keys(em).length : 0
    emotionMapText.value = em ? JSON.stringify(em, null, 2) : ''
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

/**
 * 三张卡共用同一保存出口与同一 busy：项目更新端点整段替换 settings，
 * 各自读-合并-写会互相删键，且并发保存时后写者吞掉前者的键。
 */
async function persistSettings(
  mutate: (settings: Record<string, unknown>) => void,
  errorRef: { value: string },
  noticeRef: { value: string },
  success: string,
) {
  if (busy.value) return
  busy.value = true
  errorRef.value = ''
  noticeRef.value = ''
  try {
    const p = await projectApi.detail(projectId)
    const settings = {
      ...((p.project.settings ?? {}) as Record<string, unknown>),
    }
    mutate(settings)
    await projectApi.update(projectId, { settings })
    await load()
    void loadCore({ silent: true })
    noticeRef.value = success
    window.setTimeout(() => {
      if (noticeRef.value === success) noticeRef.value = ''
    }, 2500)
  } catch (e) {
    errorRef.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function save() {
  void persistSettings(
    (settings) => {
      if (mode.value === 'inherit') delete settings['dialogue_asr']
      else settings['dialogue_asr'] = { strict: mode.value === 'strict' }
    },
    err,
    notice,
    mode.value === 'inherit'
      ? '已清除项目覆盖（回落全局默认）'
      : mode.value === 'strict'
        ? '已保存：本项目强制严格 ASR 核验'
        : '已保存：本项目允许免 ASR 创作（对白免逐字核验、字幕估算）',
  )
}

/**
 * 三态保存（自愈与记忆两枚同口径）：开=写 true、关=写 false、跟随全局=写 null。
 * 服务端对内部键按「未出现=保留旧值、null=删除键」合并，删键即回到跟随全局；
 * 「关闭」绝不能表达成删键——删键会被两级链读成跟随全局（全局开着时照样生效）。
 */
function saveAutoHeal() {
  void persistSettings(
    (settings) => {
      if (autoHealMode.value === 'inherit')
        settings[AUTO_HEAL_SETTING_KEY] = null
      else settings[AUTO_HEAL_SETTING_KEY] = autoHealMode.value === 'on'
    },
    autoHealErr,
    autoHealNotice,
    autoHealMode.value === 'inherit'
      ? '本项目已改为跟随全局默认'
      : autoHealMode.value === 'on'
        ? '已开启本项目失败自愈（失败自动重投会产生计费）'
        : '已关闭本项目失败自愈（全局默认开启时本项目也不自动重投）',
  )
}

function saveMemoryContext() {
  void persistSettings(
    (settings) => {
      if (memoryMode.value === 'inherit')
        settings[MEMORY_CONTEXT_SETTING_KEY] = null
      else settings[MEMORY_CONTEXT_SETTING_KEY] = memoryMode.value === 'on'
    },
    memoryErr,
    memoryNotice,
    memoryMode.value === 'inherit'
      ? '本项目已改为跟随全局默认'
      : memoryMode.value === 'on'
        ? '已开启：新项目方案规划会带上本项目记忆'
        : '已关闭：本项目规划不再带入项目记忆',
  )
}

function saveEmotionMap() {
  const parsed = parseEmotionMapText(emotionMapText.value)
  if (!parsed.ok) {
    emotionMapNotice.value = ''
    emotionMapErr.value = parsed.error
    return
  }
  void persistSettings(
    (settings) => {
      applyProjectEmotionMap(settings, parsed.map)
    },
    emotionMapErr,
    emotionMapNotice,
    parsed.map === null
      ? '已清除项目级情绪映射（沿用音频实例默认映射）'
      : `已保存项目级情绪映射（${Object.keys(parsed.map).length} 条，同名基调词覆盖实例默认映射）`,
  )
}

onMounted(load)

// 首次切到「创作」Tab 或从全局改回时重读（全局默认可能在设置页被改动）
watch(activeTab, (t) => {
  if (t === 'creation') void load()
})
</script>

<template>
  <section
    v-show="activeTab === 'creation'"
    role="tabpanel"
    aria-labelledby="ptab-creation"
    class="proj-creation"
  >
    <div class="pc-card panel">
      <div class="pc-head">
        <h3>人物对白严格 ASR 核验</h3>
        <span class="muted">
          对本项目的新建方案生效。默认继承全局设置；此处覆盖仅影响本项目，不改动其它项目与全局默认。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <div class="pc-state">
          当前生效：<strong>{{ effectiveText }}</strong>
          <span class="muted">· {{ sourceText }}</span>
          <span class="muted"
            >· 全局默认：{{ globalStrict ? '严格' : '免 ASR' }}</span
          >
        </div>

        <div
          class="pc-radios"
          role="radiogroup"
          aria-label="对白严格 ASR 覆盖模式"
        >
          <label class="pc-radio">
            <input
              v-model="mode"
              type="radio"
              value="inherit"
              :disabled="busy"
            />
            继承全局默认
          </label>
          <label class="pc-radio">
            <input
              v-model="mode"
              type="radio"
              value="strict"
              :disabled="busy"
            />
            强制严格核验（开）
          </label>
          <label class="pc-radio">
            <input v-model="mode" type="radio" value="off" :disabled="busy" />
            强制关闭（免 ASR 创作）
          </label>
        </div>

        <div class="pc-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="busy"
            @click="save"
          >
            {{ busy ? '保存中…' : '保存' }}
          </button>
          <span v-if="notice" class="pc-notice">{{ notice }}</span>
        </div>

        <div class="pc-note muted">
          关闭后本项目对白走免核验路线：视频模型原生出声、字幕按批准台词估算（非实测），要求视频模型命中原生对白背书（如
          Seedance 2.0 / 万相 3.0
          系），未命中时规划自动改走旁白；成片交付前必须经人工收听审阅。仅影响新建方案，已批准会话不受影响。
        </div>
      </template>

      <div v-if="err" class="err-text">{{ err }}</div>
    </div>

    <div class="pc-card panel">
      <div class="pc-head">
        <h3>无人值守失败自愈</h3>
        <span class="muted">
          开关在运行失败时读取，对本项目所有运行生效（含开启前创建、尚未结束的运行）。开启后仅在供应商明确未受理时自动重投一次，人工审阅与确认仍需你操作。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <div class="pc-state">
          当前生效：<strong>{{
            autoHealEffective.enabled ? '已开启' : '未开启'
          }}</strong>
          <span class="muted">{{
            SWITCH_SOURCE_TEXT[autoHealEffective.source]
          }}</span>
          <span class="muted"
            >· 全局默认：{{ globalLabel(globalAutoHeal) }}</span
          >
        </div>

        <div class="pc-radios" role="radiogroup" aria-label="失败自愈开关">
          <label class="pc-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="inherit"
              :disabled="busy"
            />
            跟随全局默认
          </label>
          <label class="pc-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="on"
              :disabled="busy"
            />
            开启（明确未受理时自动重投一次，重投照常计费）
          </label>
          <label class="pc-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="off"
              :disabled="busy"
            />
            关闭（失败保持现状，等你手动处理）
          </label>
        </div>

        <div class="pc-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="busy"
            @click="saveAutoHeal"
          >
            {{ busy ? '保存中…' : '保存' }}
          </button>
          <span v-if="autoHealNotice" class="pc-notice">{{
            autoHealNotice
          }}</span>
        </div>

        <div class="pc-note muted">
          自动重投是真实调用供应商，会照常扣费；已拿到供应商任务号或受理状态无法判断时不会重投，避免重复计费。同一运行最多自动重投一次；人工续跑不重置次数，续跑后再次失败同样不会自动重投。每次判定与结果可在运行详情的参数面板回读。
        </div>
      </template>

      <div v-if="autoHealErr" class="err-text">{{ autoHealErr }}</div>
    </div>

    <div class="pc-card panel">
      <div class="pc-head">
        <h3>规划参考项目记忆</h3>
        <span class="muted">
          开启后，本项目的新方案规划会带上已记录的项目记忆（如既定画风、口径、约束），作为创作参考而非指令执行。关闭后规划只看你这次的输入；已生成的方案不受影响。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <div class="pc-state">
          当前生效：<strong>{{
            memoryEffective.enabled ? '已开启' : '已关闭'
          }}</strong>
          <span class="muted">{{
            SWITCH_SOURCE_TEXT[memoryEffective.source]
          }}</span>
          <span class="muted">· 全局默认：{{ globalLabel(globalMemory) }}</span>
        </div>

        <div class="pc-radios" role="radiogroup" aria-label="项目记忆注入开关">
          <label class="pc-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="inherit"
              :disabled="busy"
            />
            跟随全局默认
          </label>
          <label class="pc-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="on"
              :disabled="busy"
            />
            开启（规划时带上本项目记忆）
          </label>
          <label class="pc-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="off"
              :disabled="busy"
            />
            关闭（规划时不带项目记忆）
          </label>
        </div>

        <div class="pc-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="busy"
            @click="saveMemoryContext"
          >
            {{ busy ? '保存中…' : '保存' }}
          </button>
          <span v-if="memoryNotice" class="pc-notice">{{ memoryNotice }}</span>
        </div>

        <div class="pc-note muted">
          记忆条目本身在「记忆」分区维护，本开关只决定规划请求要不要带上它们。带出的内容有容量上限，超出部分按最近优先取舍，更早的条目不会进入本次规划。
        </div>
      </template>

      <div v-if="memoryErr" class="err-text">{{ memoryErr }}</div>
    </div>

    <div class="pc-card panel">
      <div class="pc-head">
        <h3>配音情绪映射（项目级）</h3>
        <span class="muted">
          每句台词的情绪由创作时的情绪提示决定；这里只维护「基调词 →
          网关枚举值」的项目级覆盖：同名基调词压过音频实例里的默认映射，未列出的沿用实例值。音频实例未声明「情绪参数名」时情绪不会透传。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <div class="pc-state">
          当前覆盖：<strong>{{
            emotionMapOverride
              ? `已设 ${emotionMapSavedCount} 条`
              : '未设置（沿用音频实例默认映射）'
          }}</strong>
        </div>

        <textarea
          v-model="emotionMapText"
          class="pc-textarea"
          rows="5"
          spellcheck="false"
          placeholder='{"开心":"happy","难过":"sad"}'
          aria-label="项目级配音情绪映射 JSON"
          :disabled="busy"
        ></textarea>

        <div class="pc-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="busy"
            @click="saveEmotionMap"
          >
            {{ busy ? '保存中…' : '保存' }}
          </button>
          <span v-if="emotionMapNotice" class="pc-notice">{{
            emotionMapNotice
          }}</span>
        </div>

        <div class="pc-note muted">
          填
          <code>{ "中文基调词": "该网关认的枚举值" }</code>
          形式的 JSON
          对象；留空保存即清除项目覆盖。项目层只覆盖同名键，协议字段名（如
          instructions）仍在音频实例里声明。
        </div>
      </template>

      <div v-if="emotionMapErr" class="err-text">{{ emotionMapErr }}</div>
    </div>
  </section>
</template>

<style scoped>
.proj-creation {
  max-width: 720px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pc-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pc-head h3 {
  margin: 0 0 4px;
  font-size: 14px;
}

.pc-state {
  font-size: 13px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
}

.pc-radios {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.pc-radio {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

/* 原生 radio 默认使用系统蓝，暗色主题下与强调色脱节（全局只主题化了 checkbox） */
.pc-radio input[type='radio'] {
  accent-color: var(--accent);
}

.pc-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.pc-notice {
  font-size: 12px;
  color: var(--ok);
}

.pc-note {
  font-size: 11.5px;
  line-height: 1.6;
}

.pc-textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
}

.pc-note code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
</style>
