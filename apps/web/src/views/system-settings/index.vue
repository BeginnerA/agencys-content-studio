<script setup lang="ts">
/**
 * 系统设置页
 * 平台级统一设置入口：含「AI 配置」（由独立菜单迁入）与「品牌」「通知」「运行」「数据」Tab。
 * 支持 ?tab= 直达指定分类（旧 /settings 深链经路由重定向至 ?tab=ai）。
 */
import { ref, computed, onBeforeUnmount, watch } from 'vue'
import { useRoute } from 'vue-router'
import AiConfigPanel from '../settings/index.vue'
import BrandPreview from '../../components/brand/BrandPreview.vue'
import BrandSettings from '../../components/brand/BrandSettings.vue'
import Icon from '../../components/common/Icon.vue'
import RoleEditor from '../../components/role/RoleEditor.vue'
import CreationDefaults from './CreationDefaults.vue'
import { settingsApi, systemApi, type SystemHealthView } from '../../lib/api'
import {
  DEFAULT_NOTIFY_PREFS,
  invalidateNotifyPrefs,
  notifyPermission,
  requestNotifyPermission,
  type NotifyPrefs,
} from '../../lib/notify'
import type { BrandConfig } from '../../lib/types'
// 与侧栏页脚同源：版本号取仓库根 package.json 的 version，页面内不写死字面量
import { version as appVersion } from '../../../../../package.json'

// Tab 定义（后续新增设置类别只需追加到数组）
const TABS = [
  {
    key: 'ai',
    label: 'AI 配置',
    icon: 'sliders',
  },
  {
    key: 'brand',
    label: '品牌',
    icon: 'brush',
  },
  {
    key: 'creation',
    label: '创作',
    icon: 'sliders',
  },
  {
    key: 'roles',
    label: '角色',
    icon: 'users',
  },
  {
    key: 'notify',
    label: '通知',
    icon: 'bell',
  },
  {
    key: 'run',
    label: '运行',
    icon: 'sliders',
  },
  {
    key: 'data',
    label: '数据',
    icon: 'trash',
  },
  {
    key: 'about',
    label: '关于',
    icon: 'info',
  },
] as const
type TabKey = (typeof TABS)[number]['key']

const route = useRoute()
const TAB_KEYS = TABS.map((t) => t.key) as readonly string[]
/** 从 ?tab= 解析初始分类（非法/缺省回退首个 Tab「AI 配置」） */
function tabFromQuery(): TabKey {
  const q = route.query.tab
  const v = Array.isArray(q) ? q[0] : q
  return TAB_KEYS.includes(v as string) ? (v as TabKey) : 'ai'
}

const activeTab = ref<TabKey>(tabFromQuery())
// 页内已切换时，外部再次导航携带 ?tab= 仍能联动（如 /settings 重定向）
watch(
  () => route.query.tab,
  () => {
    if (route.path === '/system') activeTab.value = tabFromQuery()
  },
)

// 品牌配置快照（用于预览联动）
const brandSnapshot = ref<BrandConfig>({})
const wmFileSnapshot = ref('')
const introFileSnapshot = ref('')
const outroFileSnapshot = ref('')
const wmPreviewTs = ref(0)

/** 从 API 读取已保存的品牌配置，刷新预览快照 */
async function refreshPreview() {
  try {
    const r = await settingsApi.list()
    const raw = r.items.find((it) => it.key === 'brand')?.value
    const b = (raw && typeof raw === 'object' ? raw : {}) as BrandConfig
    brandSnapshot.value = b
    const wf = b.watermark?.file
    wmFileSnapshot.value = typeof wf === 'string' ? wf : ''
    const inf = b.intro?.file
    introFileSnapshot.value = typeof inf === 'string' ? inf : ''
    const outf = b.outro?.file
    outroFileSnapshot.value = typeof outf === 'string' ? outf : ''
    wmPreviewTs.value = Date.now()
  } catch {
    /* 预览加载失败静默 */
  }
}

/** 表单实时预览：BrandSettings 表单变化时直接更新预览快照 */
function onPreviewForm(data: { brand: BrandConfig; wmFile: string }) {
  brandSnapshot.value = data.brand
  wmFileSnapshot.value = data.wmFile
  introFileSnapshot.value = (data.brand.intro?.file as string) || ''
  outroFileSnapshot.value = (data.brand.outro?.file as string) || ''
  wmPreviewTs.value = Date.now()
}

// ---------- 通知设置（settings key 'notify'；变更即存） ----------

const PERM_TEXT: Record<string, string> = {
  granted: '已授权',
  default: '未授权',
  denied: '已拒绝',
  unsupported: '当前环境不支持',
}

const notifyPerm = ref(notifyPermission())
const notifyPrefs = ref<NotifyPrefs>({ ...DEFAULT_NOTIFY_PREFS })
const notifySaving = ref(false)
const notifyHint = ref('')

async function loadNotify() {
  try {
    const r = await settingsApi.list()
    const raw = r.items.find((it) => it.key === 'notify')?.value
    notifyPrefs.value = {
      ...DEFAULT_NOTIFY_PREFS,
      ...(raw && typeof raw === 'object' ? raw : {}),
    }
  } catch {
    /* 读取失败默认全开 */
  }
}

async function saveNotify() {
  notifySaving.value = true
  notifyHint.value = ''
  try {
    await settingsApi.put('notify', { ...notifyPrefs.value })
    invalidateNotifyPrefs() // 失效推送侧缓存，下一事件重读
    notifyHint.value = '已保存'
    window.setTimeout(() => {
      if (notifyHint.value === '已保存') notifyHint.value = ''
    }, 2000)
  } catch (err) {
    notifyHint.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    notifySaving.value = false
  }
}

async function askPermission() {
  await requestNotifyPermission()
  notifyPerm.value = notifyPermission()
}

// ---------- 运行设置（settings key 'concurrency'） ----------

const CONC_LO = 1
const CONC_HI = 6
const concMax = ref(3)
const concSaving = ref(false)
const concHint = ref('')

async function loadRun() {
  try {
    const r = await settingsApi.list()
    const raw = r.items.find((it) => it.key === 'concurrency')?.value
    const n = Number(
      raw && typeof raw === 'object'
        ? (raw as { max?: unknown }).max
        : undefined,
    )
    concMax.value = Number.isFinite(n)
      ? Math.min(CONC_HI, Math.max(CONC_LO, Math.round(n)))
      : 3
  } catch {
    /* 读取失败保持默认 3 */
  }
}

async function saveRun() {
  concSaving.value = true
  concHint.value = ''
  // 前端先行归一（与服务端读取链 clamp 语义对齐：0→1 / 99→6 / 非法→默认 3）
  const raw = Number(concMax.value)
  const n = Number.isFinite(raw)
    ? Math.min(CONC_HI, Math.max(CONC_LO, Math.round(raw)))
    : 3
  concMax.value = n
  try {
    await settingsApi.put('concurrency', { max: n })
    concHint.value = '已保存（对后续调度生效）'
    window.setTimeout(() => {
      if (concHint.value.startsWith('已保存')) concHint.value = ''
    }, 2500)
  } catch (err) {
    concHint.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    concSaving.value = false
  }
}

// ---------- 数据设置（settings key 'trash'：回收站保留期 + 自动清理） ----------

const TRASH_LO = 1
const TRASH_HI = 365
const trashDays = ref(30)
const trashAuto = ref(true)
const trashSaving = ref(false)
const trashHint = ref('')

async function loadData() {
  try {
    const r = await settingsApi.list()
    const raw = r.items.find((it) => it.key === 'trash')?.value
    const o =
      raw && typeof raw === 'object'
        ? (raw as { retentionDays?: unknown; autoPurge?: unknown })
        : {}
    const n = Number(o.retentionDays)
    trashDays.value = Number.isFinite(n)
      ? Math.min(TRASH_HI, Math.max(TRASH_LO, Math.round(n)))
      : 30
    trashAuto.value = typeof o.autoPurge === 'boolean' ? o.autoPurge : true
  } catch {
    /* 读取失败保持默认（30 天 / 开启） */
  }
}

async function saveData() {
  trashSaving.value = true
  trashHint.value = ''
  // 前端先行归一（与服务端读取链 clamp 语义对齐：0→1 / 999→365 / 非法→默认 30）
  const raw = Number(trashDays.value)
  const n = Number.isFinite(raw)
    ? Math.min(TRASH_HI, Math.max(TRASH_LO, Math.round(raw)))
    : 30
  trashDays.value = n
  try {
    await settingsApi.put('trash', {
      retentionDays: n,
      autoPurge: trashAuto.value,
    })
    trashHint.value = '已保存（启动时与每 6 小时扫描生效）'
    window.setTimeout(() => {
      if (trashHint.value.startsWith('已保存')) trashHint.value = ''
    }, 2500)
  } catch (err) {
    trashHint.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    trashSaving.value = false
  }
}

// ---------- 创作设置（settings key 'dialogue_asr'：人物对白严格 ASR 核验开关） ----------
// 默认 ON = 维持现状（人物对白强制逐字核验 + 毫秒分段字幕）；OFF 为逃生阀，允许无 ASR 后端时创作。
// 仅影响新建方案（已批准会话 recipe 冻结不受影响）；项目级可覆盖本全局默认。
const asrStrict = ref(true)
const asrSaving = ref(false)
const asrHint = ref('')

async function loadCreation() {
  try {
    const r = await settingsApi.list()
    const raw = r.items.find((it) => it.key === 'dialogue_asr')?.value
    const o =
      raw && typeof raw === 'object' ? (raw as { strict?: unknown }) : {}
    // 缺失/损坏 → 默认严格（true），与后端 resolveDialogueAsrPolicy 回落口径一致
    asrStrict.value = typeof o.strict === 'boolean' ? o.strict : true
  } catch {
    /* 读取失败保持默认严格 */
  }
}

async function saveCreation() {
  asrSaving.value = true
  asrHint.value = ''
  try {
    await settingsApi.put('dialogue_asr', { strict: asrStrict.value })
    asrHint.value = asrStrict.value
      ? '已保存（人物对白维持严格 ASR 核验）'
      : '已保存（免核验对白已放行：模型原生出声 + 估算字幕，需视频模型命中原生对白背书）'
    window.setTimeout(() => {
      if (asrHint.value.startsWith('已保存')) asrHint.value = ''
    }, 2500)
  } catch (err) {
    asrHint.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    asrSaving.value = false
  }
}

// ---------- 关于（本机运行实况：只读探测，无写面） ----------

/** 便携版打包命令：展示与复制同一真源，改这里即两处同步 */
const PORTABLE_CMD = 'pnpm package:portable'
const RELEASE_URL =
  'https://github.com/BeginnerA/agencys-content-studio/releases'

const health = ref<SystemHealthView | null>(null)
/** loading / ready / error 三态分开渲染：探测失败要显式落到「未取到」，不拿默认值冒充正常 */
const healthState = ref<'loading' | 'ready' | 'error'>('loading')

async function loadHealth() {
  healthState.value = 'loading'
  try {
    health.value = await systemApi.health()
    healthState.value = 'ready'
  } catch {
    // 服务未起（直开静态产物 / 进程未运行）时，这里就是唯一可见的说明位置
    health.value = null
    healthState.value = 'error'
  }
}

const statusRows = computed(() => {
  const h = health.value
  if (!h) return []
  return [
    {
      key: 'db',
      label: '数据库',
      tone: h.db === 'ok' ? 'ok' : 'bad',
      text: h.db === 'ok' ? '已连通（本机 SQLite）' : `异常：${h.db}`,
    },
    {
      key: 'ffmpeg',
      label: 'FFmpeg',
      tone: h.ffmpeg === 'ok' ? 'ok' : 'warn',
      text:
        h.ffmpeg === 'ok'
          ? '已就绪，合成 / 字幕 / 精确返修可用'
          : '未找到 —— 合成、字幕与精确返修会失败',
    },
  ]
})

const pathRows = computed(() => {
  const h = health.value
  if (!h) return []
  const rows = [{ key: 'ws', label: '工作目录', value: h.workspace }]
  if (h.ffmpegPath)
    rows.push({ key: 'ff', label: 'FFmpeg 路径', value: h.ffmpegPath })
  return rows
})

/** 复制回执：按钮文字换「已复制 / 复制失败」，到点回落，失败不能静默咽掉点击 */
const copyState = ref<{ key: string; ok: boolean } | null>(null)
let copyTimer: number | undefined

function copyLabel(key: string, fallback: string): string {
  const s = copyState.value
  if (!s || s.key !== key) return fallback
  return s.ok ? '已复制' : '复制失败'
}

async function copyAbout(key: string, text: string) {
  if (!text) return
  let ok = true
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    ok = false
  }
  copyState.value = { key, ok }
  if (copyTimer) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copyState.value = null
    copyTimer = undefined
  }, 2000)
}

onBeforeUnmount(() => {
  if (copyTimer) {
    window.clearTimeout(copyTimer)
    copyTimer = undefined
  }
})

// 初始加载
refreshPreview()
loadNotify()
loadRun()
loadData()
loadCreation()
loadHealth()
</script>

<template>
  <div>
    <div class="page-h">
      <h1>设置</h1>
      <div class="tabs" role="tablist" aria-label="设置分类">
        <button
          v-for="t in TABS"
          :key="t.key"
          class="tab"
          role="tab"
          :aria-selected="activeTab === t.key"
          :class="{ on: activeTab === t.key }"
          @click="activeTab = t.key"
        >
          <Icon :name="t.icon" :size="13" :stroke-width="1.8" />
          {{ t.label }}
        </button>
      </div>
    </div>

    <!-- AI 配置 Tab（由独立菜单迁入；保留能力子 Tab：文本/图片/视频/语音/音色库 + 定价） -->
    <AiConfigPanel v-if="activeTab === 'ai'" />
    <!-- 品牌 Tab -->
    <div v-if="activeTab === 'brand'" class="sys-brand">
      <div class="sys-brand-form">
        <BrandSettings
          scope="platform"
          @changed="refreshPreview"
          @preview="onPreviewForm"
        />
      </div>
      <aside class="sys-brand-preview">
        <BrandPreview
          :brand="brandSnapshot"
          :wm-file="wmFileSnapshot"
          :wm-preview-ts="wmPreviewTs"
          :intro-file="introFileSnapshot"
          :outro-file="outroFileSnapshot"
        />
      </aside>
    </div>
    <!-- 通知 Tab（ C2：权限 + 三类开关，变更即存） -->
    <div v-if="activeTab === 'notify'" class="sys-notify">
      <div class="panel nf-card">
        <div class="nf-head">
          <h3>浏览器通知</h3>
          <span class="muted">
            run 终态 / 闸门到达 /
            批次收敛时推送系统通知（仅后台标签页；权限未授予时静默跳过，不影响前台使用）
          </span>
        </div>

        <div class="nf-row">
          <span class="nf-lb">通知权限</span>
          <span class="nf-perm" :class="notifyPerm">{{
            PERM_TEXT[notifyPerm]
          }}</span>
          <button
            v-if="notifyPerm === 'default'"
            class="btn"
            type="button"
            @click="askPermission"
          >
            请求权限
          </button>
          <span v-else-if="notifyPerm === 'denied'" class="muted">
            已在浏览器中拒绝，请在地址栏「站点设置 → 通知」中恢复
          </span>
        </div>

        <label class="nf-ck">
          <input
            v-model="notifyPrefs.enabled"
            type="checkbox"
            @change="saveNotify"
          />
          <span>启用通知</span>
        </label>
        <div class="nf-sub" :class="{ off: !notifyPrefs.enabled }">
          <label class="nf-ck">
            <input
              v-model="notifyPrefs.run_terminal"
              type="checkbox"
              :disabled="!notifyPrefs.enabled"
              @change="saveNotify"
            />
            <span class="muted">运行终态（完成 / 失败）</span>
          </label>
          <label class="nf-ck">
            <input
              v-model="notifyPrefs.gate"
              type="checkbox"
              :disabled="!notifyPrefs.enabled"
              @change="saveNotify"
            />
            <span class="muted">闸门到达（等待审阅）</span>
          </label>
          <label class="nf-ck">
            <input
              v-model="notifyPrefs.batch"
              type="checkbox"
              :disabled="!notifyPrefs.enabled"
              @change="saveNotify"
            />
            <span class="muted">批次收敛（完成 / 部分失败 / 失败）</span>
          </label>
        </div>

        <div class="nf-foot muted">
          <span v-if="notifySaving">保存中…</span>
          <span v-else-if="notifyHint">{{ notifyHint }}</span>
        </div>
      </div>
    </div>
    <!-- 运行 Tab（ C6：全局并发上限） -->
    <div v-if="activeTab === 'run'" class="sys-run">
      <div class="panel rc-card">
        <div class="rc-head">
          <h3>全局并发上限</h3>
          <span class="muted">
            跨批次与多开任务的总闸门：同时处于执行中的 run
            数不超过该值；超出部分留「排队中」等待，运行结束后自动补位
          </span>
        </div>

        <div class="rc-row">
          <span class="rc-lb">并发上限</span>
          <input
            v-model.number="concMax"
            class="rc-num"
            type="number"
            :min="CONC_LO"
            :max="CONC_HI"
            step="1"
            aria-label="全局并发上限（1–6）"
            @keydown.enter="saveRun"
          />
          <span class="muted">（1–6，默认 3）</span>
          <button
            class="btn primary"
            type="button"
            :disabled="concSaving"
            @click="saveRun"
          >
            {{ concSaving ? '保存中…' : '保存' }}
          </button>
        </div>

        <div class="rc-note muted">
          配置存于 settings「concurrency」；环境变量
          CSTUDIO_GLOBAL_MAX_CONCURRENT
          可在未配置时兜底。批次内并发仍由批次自身的
          max_concurrent（1–3）控制，批内 run 同样受全局闸门约束。
        </div>
        <div class="rc-foot muted">
          <span v-if="concHint">{{ concHint }}</span>
        </div>
      </div>
    </div>
    <!-- 创作 Tab（人物对白严格 ASR 核验全局默认；项目可覆盖） -->
    <div v-if="activeTab === 'creation'" class="sys-creation">
      <div class="panel rc-card">
        <div class="rc-head">
          <h3>人物对白严格 ASR 核验</h3>
          <span class="muted">
            开启时：人物对白必须由已核实的 whisper-1 分段时间戳 ASR
            逐字核验并据真实音轨生成字幕（该核验执行链仍在接线，暂不可开始制作）。
            关闭后作为逃生阀（免核验对白模式）：对白由视频模型原生生成人声与口型、字幕按批准台词估算（非实测），仍强制视频自带原声，交付前必须人工收听审阅；要求当前视频模型命中原生对白背书（如
            Seedance 2.0 / 万相 3.0 系），未命中时规划自动改走旁白。
          </span>
        </div>

        <label class="rc-ck">
          <input
            v-model="asrStrict"
            type="checkbox"
            :disabled="asrSaving"
            @change="saveCreation"
          />
          <span>强制严格 ASR 核验（默认开启）</span>
        </label>

        <div class="rc-note muted">
          配置存于
          settings「dialogue_asr」；为全局默认，单个项目可在项目详情「创作」分区覆盖。仅影响新建方案，已批准的会话不受影响。
        </div>
        <div class="rc-foot muted">
          <span v-if="asrSaving">保存中…</span>
          <span v-else-if="asrHint">{{ asrHint }}</span>
        </div>
      </div>
      <!-- 失败自愈 / 规划记忆注入的全局默认卡（两级链：项目显式值 > 全局 > 内置默认） -->
      <CreationDefaults />
    </div>
    <!-- 角色 Tab：人设文件引用编辑 -->
    <div v-if="activeTab === 'roles'" class="sys-roles">
      <RoleEditor />
    </div>
    <!-- 数据 Tab（ ⑥：回收站保留期自动清理） -->
    <div v-if="activeTab === 'data'" class="sys-data">
      <div class="panel rc-card">
        <div class="rc-head">
          <h3>回收站自动清理</h3>
          <span class="muted"
            >过期软删画布将连同节点/连线/分组/快照一并彻底清理（生成任务留痕保留）</span
          >
        </div>

        <div class="rc-row">
          <span class="rc-lb">保留期</span>
          <input
            v-model.number="trashDays"
            class="rc-num"
            type="number"
            :min="TRASH_LO"
            :max="TRASH_HI"
            step="1"
            aria-label="回收站保留期（1–365 天）"
            @keydown.enter="saveData"
          />
          <span class="muted">天（1–365，默认 30）</span>
        </div>

        <label class="rc-ck">
          <input v-model="trashAuto" type="checkbox" />
          <span>启用自动清理（服务启动时 + 每 6 小时扫描一次）</span>
        </label>

        <div class="rc-row">
          <button
            class="btn primary"
            type="button"
            :disabled="trashSaving"
            @click="saveData"
          >
            {{ trashSaving ? '保存中…' : '保存' }}
          </button>
        </div>

        <div class="rc-note muted">
          配置存于
          settings「trash」；回收站弹窗内的「彻底删除」手动操作不受影响。关闭自动清理后，过期画布将一直保留至手动处理。
        </div>
        <div class="rc-foot muted">
          <span v-if="trashHint">{{ trashHint }}</span>
        </div>
      </div>
    </div>
    <!-- 关于：身份 → 本机实况 → 升级路径（三张卡，行式列表同一节奏） -->
    <div v-if="activeTab === 'about'" class="sys-about">
      <div class="panel ab-card">
        <div class="ab-id">
          <img
            class="ab-mark"
            src="/logo-mark.svg"
            width="52"
            height="52"
            alt=""
          />
          <div class="ab-id-text">
            <h3 class="ab-name">百工工作室</h3>
            <span class="ab-slug">agencys-content-studio</span>
          </div>
          <button
            class="ab-ver"
            type="button"
            title="点击复制版本号"
            @click="copyAbout('ver', appVersion)"
          >
            {{ copyLabel('ver', 'v' + appVersion) }}
          </button>
        </div>
        <p class="ab-lede">
          本地单机运行的内容创作工作台：项目数据、密钥与产物都留在本机工作目录，只有调用你配置的云端模型时，必要的提示词与参考素材才发给该供应商。
        </p>
      </div>

      <div class="panel ab-card">
        <div class="rc-head ab-head">
          <div>
            <h3>本机运行实况</h3>
            <span class="muted"
              >打开本页时向本机服务探测一次，只读不改配置</span
            >
          </div>
          <button
            class="btn sm"
            type="button"
            :disabled="healthState === 'loading'"
            @click="loadHealth"
          >
            <Icon name="refresh" :size="13" :stroke-width="1.8" />
            {{ healthState === 'loading' ? '探测中…' : '重新探测' }}
          </button>
        </div>

        <p v-if="healthState === 'error'" class="ab-wait muted">
          未取到：本机服务未响应。若你是直接打开静态页面，启动服务端后点这里「重新探测」。
        </p>
        <template v-else>
          <div v-for="r in statusRows" :key="r.key" class="ab-line">
            <span class="ab-dot" :class="r.tone" aria-hidden="true" />
            <span class="ab-k">{{ r.label }}</span>
            <span class="ab-v">{{ r.text }}</span>
          </div>
          <!-- 状态行带状态点、位置行不带：两组各占一种左缘，混排会让标签列错位 -->
          <div v-if="pathRows.length" class="ab-grp">本机位置</div>
          <div v-for="r in pathRows" :key="r.key" class="ab-line">
            <span class="ab-k">{{ r.label }}</span>
            <code class="ab-mono" :title="r.value">{{ r.value }}</code>
            <button
              class="ab-copy"
              type="button"
              :aria-label="`复制${r.label}`"
              @click="copyAbout(r.key, r.value)"
            >
              {{ copyLabel(r.key, '复制') }}
            </button>
          </div>
          <div v-if="healthState === 'loading'" class="ab-wait muted">
            正在探测数据库与合成工具链…
          </div>
        </template>
      </div>

      <div class="panel ab-card">
        <div class="rc-head">
          <h3>版本与升级</h3>
          <span class="muted">版本号与发布版本同源，程序自身不联网</span>
        </div>
        <div class="ab-line">
          <span class="ab-k">版本真源</span>
          <span class="ab-v"
            >仓库根 package.json 的 version（与发布 tag 同步递增）</span
          >
        </div>
        <div class="ab-line">
          <span class="ab-k">升级方式</span>
          <span class="ab-v">
            不检查更新；替换本机程序目录即完成升级（便携版解压覆盖）
          </span>
        </div>
        <div class="ab-line">
          <span class="ab-k">许可</span>
          <span class="ab-v">Apache-2.0</span>
        </div>
        <div class="ab-cmd">
          <code>{{ PORTABLE_CMD }}</code>
          <button
            class="ab-copy"
            type="button"
            aria-label="复制便携版打包命令"
            @click="copyAbout('cmd', PORTABLE_CMD)"
          >
            {{ copyLabel('cmd', '复制') }}
          </button>
        </div>
        <span class="ab-sub muted">
          上面这条命令产出 dist-portable/百工工作室-便携版/，自带 Node
          运行时与全部依赖，可直接分发给没有开发环境的机器。
        </span>
        <a class="ab-link" :href="RELEASE_URL" target="_blank" rel="noreferrer">
          <Icon name="external" :size="12" :stroke-width="1.8" />
          查看发布记录
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sys-brand {
  display: grid;
  grid-template-columns: 1fr 340px;
  gap: 24px;
  align-items: start;
}

.sys-brand-form {
  min-width: 0;
}

.sys-brand-preview {
  position: sticky;
  top: 16px;
}

@media (max-width: 960px) {
  .sys-brand {
    grid-template-columns: 1fr;
  }
  .sys-brand-preview {
    position: static;
  }
}

/* 各设置 Tab 的卡片随可用屏幕铺满（不设表单宽度上限）：卡片顺序与竖排保持原样 */
.nf-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.nf-head h3 {
  margin: 0 0 4px;
  font-size: 14px;
}

.nf-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.nf-lb {
  font-size: 12.5px;
  color: var(--text-2);
}

.nf-perm {
  font-size: 12px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-2);
}

.nf-perm.granted {
  color: var(--ok);
  border-color: var(--ok);
  background: var(--ok-weak);
}

.nf-perm.denied {
  color: var(--bad);
  border-color: var(--bad);
  background: rgb(248 113 113 / 12%);
}

.nf-perm.default {
  color: var(--warn);
  border-color: var(--warn);
  background: var(--warn-weak);
}

.nf-ck {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

.nf-sub {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 0 2px 24px;
  border-top: 1px dashed var(--border);
}

.nf-sub.off {
  opacity: 0.55;
}

.nf-foot {
  min-height: 16px;
  font-size: 11.5px;
}

.rc-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rc-head h3 {
  margin: 0 0 4px;
  font-size: 14px;
}

.rc-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.rc-lb {
  font-size: 12.5px;
  color: var(--text-2);
}

.rc-num {
  width: 72px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 13px;
  color: var(--text);
  font-family: inherit;
}

.rc-num:focus {
  outline: none;
  border-color: var(--accent);
}

.rc-note {
  font-size: 11.5px;
  line-height: 1.6;
}

.rc-foot {
  min-height: 16px;
  font-size: 11.5px;
}

/* 关于页：身份 / 本机实况 / 升级路径三张卡，共用一套行式列表原语（ab-line + ab-k + ab-copy） */
.sys-about {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ab-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 只有身份卡是浮起的主容器；下面两张次级卡按基线退成发丝描边，避免三块阴影叠在一起 */
.ab-card + .ab-card {
  box-shadow: none;
}

.ab-id {
  display: flex;
  align-items: center;
  gap: 16px;
}

.ab-mark {
  width: 52px;
  height: 52px;
  flex: none;
}

.ab-id-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ab-name {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.ab-slug {
  font-family: var(--mono);
  font-size: 11.5px;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.ab-ver {
  margin-left: auto;
  flex: none;
  font-family: var(--mono);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 6px 10px;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background 0.16s ease;
}

.ab-ver:hover {
  border-color: var(--border-strong);
  background: var(--img-ph);
}

.ab-lede {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-2);
}

.ab-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.ab-line {
  display: flex;
  align-items: center;
  gap: 12px;
  /* 行内件（纯文字 / 文字+复制钮）高度不同，靠 min-height 统一列表节奏 */
  min-height: 48px;
  padding: 12px 0;
  font-size: 13px;
}

/* 分隔线只画在行与行之间：分组标题自带顶线，避免与上一行的底线叠成双线 */
.ab-line + .ab-line {
  border-top: 1px solid var(--border);
}

.ab-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}

.ab-dot.ok {
  background: var(--ok);
}

.ab-dot.warn {
  background: var(--warn);
}

.ab-dot.bad {
  background: var(--bad);
}

.ab-k {
  flex: none;
  width: 88px;
  font-size: 12.5px;
  color: var(--text-2);
}

.ab-v {
  min-width: 0;
  color: var(--text);
}

.ab-mono {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ab-copy {
  flex: none;
  font-size: 11.5px;
  color: var(--text-3);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  /* 竖向留 2px：超过 3px 就会把 ab-line 顶到 min-height 之外，行高不再一致 */
  padding: 2px 8px;
  cursor: pointer;
  transition:
    color 0.16s ease,
    border-color 0.16s ease;
}

.ab-copy:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.ab-wait {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}

.ab-grp {
  padding-top: 12px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.ab-cmd {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 8px 8px 12px;
}

.ab-cmd code {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--text);
  overflow-x: auto;
  white-space: nowrap;
}

.ab-sub {
  font-size: 11.5px;
  line-height: 1.6;
}

.ab-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  font-size: 12.5px;
  color: var(--accent-h);
  text-decoration: none;
}

.ab-link:hover {
  text-decoration: underline;
}

/* 创作 Tab 的三张卡（对白核验 + 两张全局默认）同处一条竖排，间距与关于页一致取 16px */
.sys-creation {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 角色 Tab 由 RoleEditor 自带并排卡片网格：列数按卡片单列下限（272px）随容器自适应 */

.rc-ck {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
  padding: 2px;
}
</style>
