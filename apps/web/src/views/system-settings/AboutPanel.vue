<script setup lang="ts">
/**
 * 「关于」Tab：身份 / 本机运行实况 / 版本与升级三张卡。
 * 本机实况为只读探测（system health），页面不写配置；复制回执到点回落。
 * 更新状态由服务端自动巡检并暂存更新包，本页只展示状态、提供手动检查与立即重启更新。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import {
  systemApi,
  type SystemHealthView,
  type SystemUpdateView,
} from '../../lib/api'
// 与侧栏页脚同源：版本号取仓库根 package.json 的 version，页面内不写死字面量
import { version as appVersion } from '../../../../../package.json'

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
loadHealth()

// ===== 更新状态：服务端自动检查并下载，页面按阶段轮询 =====

const upd = ref<SystemUpdateView | null>(null)
const updState = ref<'loading' | 'ready' | 'error'>('loading')
const updateBusy = ref(false)
const applying = ref(false)
const updateActionError = ref('')
let updPollTimer: number | undefined

function shouldPoll(): boolean {
  if (applying.value) return true
  if (updateBusy.value) return true
  const s = upd.value
  if (!s) return false
  // 便携版启动后的首次自动检查发生在页面打开之后：检查完成前持续轮询，避免状态停在「尚未检查」
  if (s.portable && s.phase === 'idle' && !s.lastCheckAt) return true
  return (
    s.phase === 'checking' ||
    s.phase === 'available' ||
    s.phase === 'downloading'
  )
}

function syncUpdatePolling() {
  if (updPollTimer) {
    window.clearTimeout(updPollTimer)
    updPollTimer = undefined
  }
  if (!shouldPoll()) return
  updPollTimer = window.setTimeout(async () => {
    updPollTimer = undefined
    if (applying.value) {
      await waitForNewVersion()
      return
    }
    await loadUpdate()
  }, 1500)
}

async function loadUpdate() {
  try {
    upd.value = await systemApi.updateStatus()
    updState.value = 'ready'
  } catch {
    updState.value = 'error'
  }
  syncUpdatePolling()
}

async function checkUpdate() {
  if (updateBusy.value || applying.value) return
  updateBusy.value = true
  updateActionError.value = ''
  try {
    upd.value = await systemApi.updateCheck()
    updState.value = 'ready'
  } catch (err) {
    updateActionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    updateBusy.value = false
    syncUpdatePolling()
  }
}

async function applyUpdate() {
  if (applying.value) return
  applying.value = true
  updateActionError.value = ''
  try {
    await systemApi.updateApply()
    void waitForNewVersion()
  } catch (err) {
    applying.value = false
    updateActionError.value = err instanceof Error ? err.message : String(err)
  }
}

/** apply 后服务端退出、启动器换入新版本并重新拉起：轮询 health 直到版本号变化再刷新页面 */
async function waitForNewVersion() {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 180_000) {
    await new Promise((r) => window.setTimeout(r, 1200))
    try {
      const h = await systemApi.health()
      if (h.ok && h.version && h.version !== appVersion) {
        window.location.reload()
        return
      }
    } catch {
      /* 服务重启中，继续等 */
    }
  }
  applying.value = false
  updateActionError.value =
    '等待新版本启动超时，请关闭窗口后重新双击「启动.bat」'
  syncUpdatePolling()
}

const updateTone = computed(() => {
  if (updState.value === 'error') return 'warn'
  const s = upd.value
  if (!s) return ''
  if (s.phase === 'ready') return 'ok'
  if (s.phase === 'error') return 'bad'
  if (
    s.phase === 'available' ||
    s.phase === 'downloading' ||
    s.phase === 'checking'
  )
    return 'warn'
  return ''
})

const updateStatusText = computed(() => {
  if (applying.value) return '正在重启并换入新版本…'
  if (updState.value === 'loading') return '正在读取更新状态…'
  if (updState.value === 'error' || !upd.value) return '未取到：本机服务未响应'
  const s = upd.value
  switch (s.phase) {
    case 'checking':
      return '正在检查更新…'
    case 'available':
      return s.portable
        ? `发现新版本 v${s.latestVersion ?? ''}，准备下载…`
        : `发现新版本 v${s.latestVersion ?? ''}（仅便携版支持自动更新）`
    case 'downloading': {
      const total = s.assetSize ?? 0
      const mb = (n: number) => (n / 1048576).toFixed(1)
      if (total > 0) {
        const pct = Math.min(100, Math.round((s.downloadedBytes / total) * 100))
        return `正在下载 v${s.latestVersion ?? ''}（${pct}% · ${mb(s.downloadedBytes)} / ${mb(total)} MB）`
      }
      return `正在下载 v${s.latestVersion ?? ''}（${mb(s.downloadedBytes)} MB）`
    }
    case 'ready':
      return s.portable
        ? `新版本 v${s.latestVersion ?? ''} 已下载，重启后自动生效（下次启动也会自动应用）`
        : `发现新版本 v${s.latestVersion ?? ''}`
    case 'error':
      return s.error ?? '检查更新失败'
    default: {
      if (s.latestVersion && s.lastCheckAt)
        return `已是最新版本（v${s.currentVersion}）`
      if (!s.portable) return '开发模式不参与自动更新'
      return '尚未检查（启动后自动检查，每 6 小时一次）'
    }
  }
})

const canCheckUpdate = computed(
  () =>
    !applying.value &&
    !updateBusy.value &&
    updState.value !== 'loading' &&
    upd.value?.phase !== 'ready',
)

loadUpdate()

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
  if (updPollTimer) {
    window.clearTimeout(updPollTimer)
    updPollTimer = undefined
  }
})
</script>

<template>
  <!-- 关于：身份 → 本机实况 → 升级路径（三张卡，行式列表同一节奏） -->
  <div class="sys-about">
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
        本地单机运行的内容创作工作台：项目数据、密钥与产物都留在本机工作目录，只有调用你配置的云端模型时，必要的提示词与参考素材才发给该供应商；检查程序更新时会访问
        GitHub 发布页。
      </p>
    </div>

    <div class="panel ab-card">
      <div class="rc-head ab-head">
        <div>
          <h3>本机运行实况</h3>
          <span class="muted">打开本页时向本机服务探测一次，只读不改配置</span>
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
        <span class="muted"
          >版本号与发布版本同源；便携版自动检查并下载新版本</span
        >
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
          有新版本时自动检查并下载，重启后自动完成升级（保留本机数据）
        </span>
      </div>
      <div class="ab-line">
        <span class="ab-k">更新状态</span>
        <span class="ab-upd">
          <span class="ab-v" :class="updateTone">{{ updateStatusText }}</span>
        </span>
        <button
          v-if="upd?.canApply && !applying"
          class="btn sm ab-upd-btn"
          type="button"
          @click="applyUpdate"
        >
          <Icon name="refresh" :size="13" :stroke-width="1.8" />
          立即重启并更新
        </button>
        <button
          v-else-if="canCheckUpdate"
          class="btn sm ab-upd-btn"
          type="button"
          :disabled="updateBusy"
          @click="checkUpdate"
        >
          <Icon name="refresh" :size="13" :stroke-width="1.8" />
          {{ updateBusy ? '检查中…' : '检查更新' }}
        </button>
      </div>
      <p v-if="updateActionError" class="ab-wait ab-err">
        {{ updateActionError }}
      </p>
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
</template>

<style scoped>
.rc-head h3 {
  margin: 0 0 4px;
  font-size: 14px;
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

.ab-err {
  color: var(--bad);
}

/* 更新状态占满行宽：文案在值列内贴左，操作按钮靠右；状态用文字色区分（不另加状态点，避免值列左缘错位） */
.ab-upd {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.ab-v.ok {
  color: var(--ok);
}

.ab-v.warn {
  color: var(--warn);
}

.ab-v.bad {
  color: var(--bad);
}

.ab-upd-btn {
  flex: none;
  margin-left: auto;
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
</style>
