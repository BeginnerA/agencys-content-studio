<script setup lang="ts">
/**
 * 项目详情「创作」分区：三张卡片各管一个项目级开关，互不影响。
 * - 人物对白严格 ASR 核验：继承全局默认 / 强制严格 / 强制关闭（免 ASR），三态写 settings.dialogue_asr。
 * - 无人值守失败自愈：默认关闭，开启后仅在供应商明确未受理时自动重投一次。
 * - 规划参考项目记忆：默认开启，关闭后本项目的规划请求不带已记录的项目记忆。
 * 读-合并-写 projects.settings（与品牌 project scope 同构）；未设 = 删除该键（继承）。
 * 分片①：仅落配置读写，尚未接线门禁（实际放行 preflight/dialogue 属后续分片），保存不改变现有出片行为。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { projectApi, settingsApi } from '../../lib/api'
import { AUTO_HEAL_SETTING_KEY, readAutoHealEnabled } from '../../lib/auto-heal'
import {
  MEMORY_CONTEXT_SETTING_KEY,
  readMemoryContextEnabled,
} from '../../lib/memory-context'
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

const autoHealMode = ref<'off' | 'on'>('off')
const autoHealOn = computed(() => autoHealMode.value === 'on')
const autoHealErr = ref('')
const autoHealNotice = ref('')

const memoryMode = ref<'off' | 'on'>('on')
const memoryOn = computed(() => memoryMode.value === 'on')
const memoryErr = ref('')
const memoryNotice = ref('')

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
    autoHealMode.value = readAutoHealEnabled(ps) ? 'on' : 'off'
    memoryMode.value = readMemoryContextEnabled(ps) ? 'on' : 'off'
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

function saveAutoHeal() {
  void persistSettings(
    (settings) => {
      if (autoHealMode.value === 'on') settings[AUTO_HEAL_SETTING_KEY] = true
      // 关掉开关是显式动作：服务端对内部键按「未出现=保留旧值」合并，漏传不会再被当成关闭
      else settings[AUTO_HEAL_SETTING_KEY] = null
    },
    autoHealErr,
    autoHealNotice,
    autoHealMode.value === 'on'
      ? '已开启本项目失败自愈'
      : '已关闭本项目失败自愈',
  )
}

/**
 * 关闭要显式写 false：服务端把「键未出现」与「null」都读成默认开启（合并规则见项目设置服务），
 * 写 null 只会清掉键，界面显示已关而规划照旧注入。
 */
function saveMemoryContext() {
  void persistSettings(
    (settings) => {
      settings[MEMORY_CONTEXT_SETTING_KEY] = memoryMode.value === 'on'
    },
    memoryErr,
    memoryNotice,
    memoryMode.value === 'on'
      ? '已开启：新项目方案规划会带上本项目记忆'
      : '已关闭：本项目规划不再带入项目记忆',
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
          开关在运行失败时读取，对本项目所有运行生效（含开启前创建、尚未结束的运行）。默认关闭；开启后仅在供应商明确未受理时自动重投一次，人工审阅与确认仍需你操作。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <template v-else>
        <div class="pc-state">
          当前状态：<strong>{{
            autoHealOn ? '已开启' : '未开启（默认）'
          }}</strong>
        </div>

        <div class="pc-radios" role="radiogroup" aria-label="失败自愈开关">
          <label class="pc-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="off"
              :disabled="busy"
            />
            关闭（失败保持现状，等你手动处理）
          </label>
          <label class="pc-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="on"
              :disabled="busy"
            />
            开启（明确未受理时自动重投一次）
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
          已拿到供应商任务号或受理状态无法判断时不会重投，避免重复计费；同一运行最多自动重投一次。人工续跑不重置次数，续跑后再次失败同样不会自动重投。每次判定与结果可在运行详情的参数面板回读。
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
          当前状态：<strong>{{
            memoryOn ? '已开启（默认）' : '已关闭'
          }}</strong>
        </div>

        <div class="pc-radios" role="radiogroup" aria-label="项目记忆注入开关">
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
</style>
