<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import StagePanel from './StagePanel.vue'
import TimelineTurn from './TimelineTurn.vue'
import Workbench from './Workbench.vue'
import {
  pickPrimaryAssetId,
  pickPrimaryKind,
  pickSelectedVersion,
} from './selected-version'
import { useVersionAssets } from './use-version-assets'
import { useWorkspace } from './use-workspace'
import { useWorkspaceLive } from './use-workspace-live'
import { pickLiveFocusAssetId } from './live-turn'
import type { Asset } from '../../lib/types'

const ws = useWorkspace()
const route = useRoute()
const draft = ref('')
const scroller = ref<HTMLElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const focusShotId = ref<string | null>(null)

const id = computed(() => Number(route.params.id) || 0)
const detail = computed(() => ws.state.detail)
// 服务端对非工作区运行时的会话只回身份桩：这类会话没有轮次与版本可渲染，页面给去向提示
const legacySession = computed(
  () => !!detail.value && detail.value.runtimeVersion !== 2,
)
const turns = computed(() => detail.value?.turns ?? [])
const activeTurn = computed(
  () =>
    turns.value.find(
      (t) =>
        t.status === 'queued' ||
        t.status === 'running' ||
        t.status === 'waiting_user',
    ) ?? null,
)
const busyRunning = computed(
  () =>
    !!activeTurn.value &&
    (activeTurn.value.status === 'queued' ||
      activeTurn.value.status === 'running'),
)
const waitingInput = computed(() => activeTurn.value?.status === 'waiting_user')
const inputDisabled = computed(
  () =>
    ws.state.sending ||
    ws.state.resumingTurnId !== null ||
    busyRunning.value ||
    waitingInput.value,
)
const lastTurn = computed(() => turns.value[turns.value.length - 1] ?? null)
const processTurn = computed(() => activeTurn.value ?? lastTurn.value)
const resumableLast = computed(
  () =>
    !!lastTurn.value &&
    (lastTurn.value.status === 'failed' ||
      lastTurn.value.status === 'cancelled' ||
      lastTurn.value.status === 'completed_awaiting_delivery') &&
    !busyRunning.value &&
    !waitingInput.value,
)

const statusBadge = computed(() => {
  const d = detail.value
  if (!d) return { label: '', tone: 'pending' }
  if (d.session.status === 'working')
    return { label: '制作中', tone: 'running' }
  if (d.session.status === 'waiting_user')
    return { label: '等你确认', tone: 'waiting_input' }
  if (lastTurn.value?.status === 'completed_awaiting_delivery')
    return { label: '已完成待交付', tone: 'completed_awaiting_delivery' }
  if (resumableLast.value) return { label: '已中断', tone: 'failed' }
  if (d.versions.length) return { label: '可继续修改', tone: 'completed' }
  return { label: '待开始', tone: 'pending' }
})

const selectedVersion = computed(() =>
  pickSelectedVersion(detail.value, ws.state.selectedVersionId),
)
const projectId = computed(() => detail.value?.project?.id ?? 0)
const { assets: versionAssets } = useVersionAssets(selectedVersion, projectId)

// 实时过程取数：当前轮次（或最近一轮）的步骤与已产出产物，模板制作期间轮询模板运行步骤
const live = useWorkspaceLive({ activeTurn, processTurn, projectId })
const { liveAssets, processSteps, templateRunId } = live
const livePick = ref<number | null>(null)
const stageView = ref<'live' | 'version' | null>(null)
const autoLiveAssetId = computed(() =>
  pickLiveFocusAssetId(processSteps.value, liveAssets.value),
)
const focusedLiveAsset = computed(
  () =>
    liveAssets.value.find((a) => a.id === livePick.value) ??
    liveAssets.value.find((a) => a.id === autoLiveAssetId.value) ??
    null,
)
const showLive = computed(() => {
  const hasVersion = !!selectedVersion.value
  if (stageView.value === 'version' && hasVersion) return false
  if (stageView.value === 'live' && processTurn.value) return true
  if (activeTurn.value) return true
  return !hasVersion && !!processTurn.value
})

const preview = ref<{ assets: Asset[]; index: number } | null>(null)
function openPreviewer(assets: Asset[], assetId: number): void {
  const index = assets.findIndex((a) => a.id === assetId)
  if (index >= 0) preview.value = { assets, index }
}
function openVersionAsset(assetId: number): void {
  openPreviewer(versionAssets.value, assetId)
}
function onExpandLive(assetId: number): void {
  openPreviewer(liveAssets.value, assetId)
}
function onExpandVersion(assetId: number): void {
  openPreviewer(versionAssets.value, assetId)
}
function onSelectLiveAsset(assetId: number): void {
  livePick.value = assetId
  stageView.value = 'live'
}
function onShowLive(): void {
  stageView.value = 'live'
}
function onShowVersion(): void {
  stageView.value = 'version'
}

// 执行中每秒推进一次时钟，用于耗时与当前步骤计时；轮次结束即停表
const now = ref(Date.now())
let nowTimer: number | undefined
watch(
  () => activeTurn.value?.id ?? null,
  (id) => {
    now.value = Date.now()
    stageView.value = null
    livePick.value = null
    if (id !== null && nowTimer === undefined) {
      nowTimer = window.setInterval(() => {
        now.value = Date.now()
      }, 1000)
    } else if (id === null && nowTimer !== undefined) {
      window.clearInterval(nowTimer)
      nowTimer = undefined
    }
  },
  { immediate: true },
)
const exportAssetId = computed(() => pickPrimaryAssetId(selectedVersion.value))
const exportUrl = computed(() =>
  exportAssetId.value
    ? `/api/v1/assets/${exportAssetId.value}/file?download=1`
    : '',
)
const exportLabel = computed(() => {
  const v = selectedVersion.value
  return v ? `v${v.versionNo} 结果` : '结果'
})

function scrollToBottom(): void {
  void nextTick(() => {
    const el = scroller.value
    if (!el) return
    // 自然文档流档不再内滚，跟读改由整页滚动承担
    if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight
    else el.lastElementChild?.scrollIntoView({ block: 'end' })
  })
}

watch(
  () => [
    turns.value.length,
    turns.value.reduce((n, t) => n + t.events.length, 0),
    Object.values(ws.state.liveText).reduce((n, s) => n + s.length, 0),
  ],
  scrollToBottom,
)

function load(): void {
  if (id.value) void ws.load(id.value).then(scrollToBottom)
}

onMounted(() => {
  ws.load(id.value).then(scrollToBottom)
})
watch(
  () => route.params.id,
  () => {
    draft.value = ''
    focusShotId.value = null
    preview.value = null
    stageView.value = null
    livePick.value = null
    load()
  },
)
watch(
  () => ws.state.selectedVersionId,
  () => {
    preview.value = null
  },
)
onUnmounted(() => {
  ws.leave()
  live.leave()
  if (nowTimer !== undefined) window.clearInterval(nowTimer)
})

async function submit(): Promise<void> {
  const text = draft.value.trim()
  if (!text || inputDisabled.value) return
  const ok = await ws.send(text)
  // 被 409 挡下但服务端已把这句记进本轮补充账时也要清空：留着会让用户以为没送达而重发，模型那边收到两句一样的
  if (ok || ws.state.noteRecorded) draft.value = ''
}

function pickFiles(): void {
  fileInput.value?.click()
}
async function onFiles(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  for (const f of files) await ws.addFile(f)
}

function onAnswer(
  turnId: number,
  callId: string,
  payload: {
    answer?: string
    approved?: boolean
    note?: string
    textOverride?: string
  },
): void {
  void ws.answer(turnId, callId, payload)
}
function onCancel(turnId: number): void {
  void ws.cancel(turnId)
}
function onResume(turnId: number): void {
  void ws.resume(turnId)
}
function onSelectVersion(versionId: number): void {
  focusShotId.value = null
  ws.selectVersion(versionId)
  stageView.value = 'version'
}
function onFocusShot(shotId: string): void {
  if (focusShotId.value === shotId) {
    focusShotId.value = null
    void nextTick(() => {
      focusShotId.value = shotId
    })
    return
  }
  focusShotId.value = shotId
}

/**
 * 输入框示例按当前版本的产物形态分档。
 * 「第三镜」「配乐」这类指称只在有分镜序列或成片的版本上成立，文本/图片产物需要各自的示例。
 * 示例里不出现数量：占位符中的数字会被读成输入框自身的字数或时长上限。
 */
const COMPOSER_HINTS: Record<string, string> = {
  shot: '继续说你想怎么改，比如「这一镜改成夜景」「配乐换轻快一点」',
  image: '继续说你想怎么改，比如「换个更暖的光线」「背景里的杂物去掉」',
  text: '继续说你想怎么改，比如「语气再口语一点」「再出一版更简洁的」',
  audio: '继续说你想怎么改，比如「语速慢一点」「换个人声」',
}
const COMPOSER_HINT_FALLBACK = '继续说你想改哪里，说清要改的对象和想要的效果'

const composerHintKey = computed(() => {
  const version = selectedVersion.value
  if (!version) return ''
  if ((version.manifest?.shots?.length ?? 0) > 0) return 'shot'
  const kind = pickPrimaryKind(version, versionAssets.value)
  return kind === 'video' ? 'shot' : kind
})

const composerPlaceholder = computed(() => {
  if (waitingInput.value) return '请先在左侧对话中回答或确认，再继续对话'
  if (busyRunning.value) return '正在制作中，完成后可继续提出修改…'
  if (resumableLast.value)
    return lastTurn.value?.status === 'completed_awaiting_delivery'
      ? '输入「继续」完成成片交付，或直接描述新的修改'
      : '输入「继续」从断点恢复上次中断的制作，或直接描述新的修改'
  if (!detail.value?.versions.length)
    return '描述你想做的内容，或回答助手的问题'
  return COMPOSER_HINTS[composerHintKey.value] ?? COMPOSER_HINT_FALLBACK
})
</script>

<template>
  <!-- 分档要看三栏实际可用宽而不是视口宽，查询容器只能挂在 .ws 的父级：容器查不到自己的尺寸 -->
  <div class="ws-shell">
    <div class="ws">
      <header class="appbar panel">
        <RouterLink class="back" to="/create">
          <Icon name="chevron-left" :size="16" /> 轻松创作
        </RouterLink>
        <span class="sep" aria-hidden="true" />
        <div class="wt">
          <span
            v-if="statusBadge.label"
            class="badge"
            :class="statusBadge.tone"
          >
            {{ statusBadge.label }}
          </span>
          <span class="wname">{{ detail?.project?.name || '创作会话' }}</span>
          <span
            v-if="busyRunning || waitingInput"
            class="live"
            :class="{ on: ws.state.connected }"
            :title="ws.state.connected ? '实时连接中' : '连接重连中'"
          >
            <span class="live-dot" />{{
              ws.state.connected ? '实时' : '重连中'
            }}
          </span>
        </div>
        <nav class="wlinks" aria-label="工作台入口">
          <RouterLink
            v-if="detail?.project?.id"
            class="wl"
            :to="`/projects/${detail.project.id}`"
          >
            <Icon name="folder" :size="13" /> 项目
          </RouterLink>
          <RouterLink class="wl" to="/settings">
            <Icon name="sliders" :size="13" /> AI 配置
          </RouterLink>
          <a
            v-if="exportUrl"
            class="wl wl-export"
            :href="exportUrl"
            target="_blank"
            rel="noopener"
            :title="`导出 ${exportLabel}`"
          >
            <Icon name="download" :size="13" /> 导出
          </a>
          <span
            v-else
            class="wl disabled"
            aria-disabled="true"
            title="当前版本暂无可导出的成片"
          >
            <Icon name="download" :size="13" /> 导出
          </span>
        </nav>
      </header>

      <div v-if="ws.state.loading && !detail" class="empty pad">加载中…</div>

      <div v-else-if="legacySession" class="panel legacy-note">
        <p class="ln-t">这条会话由旧版创作流程建立，工作台不再渲染它</p>
        <p class="ln-s">
          旧版流程已停用，工作台的对话与版本只服务新版会话。已产出的成片仍按运行记录保存在项目里，
          从「项目」进入对应项目即可查看该次运行的资产与导出。
        </p>
        <RouterLink class="wl" to="/">
          <Icon name="folder" :size="13" /> 去项目列表
        </RouterLink>
      </div>

      <div v-else class="cols">
        <section class="col conv panel" aria-label="创作对话">
          <div class="conv-head">
            <span class="conv-ava" aria-hidden="true">
              <Icon name="sparkles" :size="13" />
            </span>
            <span>轻松创作助手</span>
          </div>
          <div ref="scroller" class="msgs" role="log" aria-live="polite">
            <div v-if="!turns.length" class="hello">
              <span class="hello-ic"><Icon name="sparkles" :size="20" /></span>
              <p class="hello-t">用一句话描述你想做的视频</p>
              <p class="muted">
                助手会边做边说明，做完可以接着说要改哪里；随时可以补充参考素材。
              </p>
            </div>
            <TimelineTurn
              v-for="t in turns"
              :key="t.id"
              :turn="t"
              :live-text="ws.state.liveText[t.id] ?? ''"
              :selected-version-id="ws.state.selectedVersionId"
              :current-version-id="detail?.currentVersionId ?? null"
              :budget-guard="detail?.budgetGuard"
              :resuming="ws.state.resumingTurnId === t.id"
              @answer="onAnswer"
              @cancel="onCancel"
              @resume="onResume"
              @select-version="onSelectVersion"
            />
          </div>
        </section>

        <section class="col stage panel" aria-label="结果预览">
          <StagePanel
            :detail="detail"
            :version-assets="versionAssets"
            :selected-version-id="ws.state.selectedVersionId"
            :focus-shot-id="focusShotId"
            :show-live="showLive"
            :live-assets="liveAssets"
            :focused-live-asset="focusedLiveAsset"
            :process-turn="processTurn"
            :process-steps="processSteps"
            :active-turn="activeTurn"
            :now="now"
            @focus-shot="onFocusShot"
            @select-live-asset="onSelectLiveAsset"
            @show-live="onShowLive"
            @show-version="onShowVersion"
            @expand-live="onExpandLive"
            @expand-version="onExpandVersion"
          />

          <p v-if="ws.state.error" class="err-text" role="alert">
            {{ ws.state.error }}
          </p>

          <form class="composer" @submit.prevent="submit">
            <div
              class="composer-dock"
              :class="{ busy: ws.state.sending || busyRunning }"
            >
              <label class="sr-only" for="ws-input">创作需求</label>
              <textarea
                id="ws-input"
                v-model="draft"
                rows="2"
                maxlength="6000"
                class="input"
                :disabled="inputDisabled"
                :placeholder="composerPlaceholder"
                aria-label="创作需求"
                @keydown.enter.exact.prevent="submit"
              />
              <div v-if="ws.state.attachments.length" class="att-tray">
                <div
                  v-for="(a, i) in ws.state.attachments"
                  :key="`${a.name}-${i}`"
                  class="att-chip"
                  :class="{ bad: !!a.error }"
                >
                  <img
                    v-if="a.thumbUrl"
                    class="att-thumb"
                    :src="a.thumbUrl"
                    alt=""
                  />
                  <span class="att-name">{{ a.name }}</span>
                  <span v-if="a.uploading" class="att-state">上传中…</span>
                  <span v-else-if="a.error" class="att-state bad">{{
                    a.error
                  }}</span>
                  <button
                    class="att-x"
                    type="button"
                    title="移除参考"
                    aria-label="移除参考"
                    @click="ws.removeAttachment(i)"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div class="crow">
                <div class="crow-tools">
                  <input
                    ref="fileInput"
                    class="file-in"
                    type="file"
                    accept="image/*,video/*,audio/*"
                    multiple
                    @change="onFiles"
                  />
                  <button
                    class="tool-btn"
                    type="button"
                    :disabled="ws.state.sending || busyRunning"
                    @click="pickFiles"
                  >
                    <Icon name="upload" :size="14" /> 添加参考
                  </button>
                  <span v-if="waitingInput" class="tool-hint"
                    >请先在左侧对话处理</span
                  >
                  <span v-else-if="busyRunning" class="tool-hint">制作中…</span>
                  <span v-else class="tool-hint">可随消息附带参考素材</span>
                </div>
                <div class="crow-actions">
                  <span v-if="!inputDisabled" class="kbd-hint">
                    <kbd>Enter</kbd> 发送
                  </span>
                  <button
                    class="btn primary send-cta"
                    type="submit"
                    :disabled="inputDisabled || !draft.trim()"
                    :title="!draft.trim() ? '先写下你的想法' : ''"
                  >
                    <Icon name="send" :size="13" />
                    {{ ws.state.sending ? '发送中…' : '发送' }}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </section>

        <Workbench
          v-if="detail"
          class="col ws-side"
          :detail="detail"
          :version-assets="versionAssets"
          :selected-version-id="ws.state.selectedVersionId"
          :focus-shot-id="focusShotId"
          :process-turn="processTurn"
          :process-steps="processSteps"
          :active-turn="activeTurn"
          :live-assets="liveAssets"
          :live-asset-id="focusedLiveAsset?.id ?? null"
          :now="now"
          :template-run-id="templateRunId"
          @select-version="onSelectVersion"
          @open-asset="openVersionAsset"
          @select-live-asset="onSelectLiveAsset"
        />
      </div>
    </div>

    <AssetPreviewer
      v-if="preview"
      :assets="preview.assets"
      :index="preview.index"
      readonly
      @close="preview = null"
    />
  </div>
</template>

<style scoped src="./detail.css"></style>
