<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import BudgetGuardNote from '../../components/common/BudgetGuardNote.vue'
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import InlineAssetPreview from '../../components/asset/previewer/InlineAssetPreview.vue'
import { assetApi } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import {
  buildHistoryBlocks,
  buildTrace,
  fieldLabel,
  type HistoryBlock,
} from './timeline-turn-history'
import {
  useAttachmentAssets,
  type AttachmentChip,
} from './use-attachment-assets'
import type { Asset, BudgetGuard, WorkspaceTurn } from '../../lib/types'

interface VersionCard {
  id: number
  versionNo: number
  summary?: string | null
  changeNote?: string | null
  createdAt?: number | null
  assetIds?: number[]
}

const props = defineProps<{
  turn: WorkspaceTurn
  liveText: string
  selectedVersionId: number | null
  currentVersionId?: number | null
  budgetGuard?: BudgetGuard | null
  resuming?: boolean
}>()

const emit = defineEmits<{
  (
    e: 'answer',
    turnId: number,
    callId: string,
    payload: {
      answer?: string
      approved?: boolean
      note?: string
      textOverride?: string
    },
  ): void
  (e: 'cancel', turnId: number): void
  (e: 'resume', turnId: number): void
  (e: 'select-version', versionId: number): void
}>()

const running = computed(
  () => props.turn.status === 'queued' || props.turn.status === 'running',
)
const waiting = computed(
  () => props.turn.status === 'waiting_user' && !!props.turn.pending,
)
const failed = computed(() => props.turn.status === 'failed')
const awaitingDelivery = computed(
  () => props.turn.status === 'completed_awaiting_delivery',
)
const cancelled = computed(() => props.turn.status === 'cancelled')
const completed = computed(() => props.turn.status === 'completed')

const turnTime = computed(
  () => props.turn.completedAt ?? props.turn.startedAt ?? props.turn.createdAt,
)

const pendingCallId = computed(() => props.turn.pending?.callId ?? '')
const trace = computed(() =>
  buildTrace(props.turn.events, pendingCallId.value, waiting.value),
)
/** 按事件顺序还原对话过程：叙述、已完成的提问与回答、已裁剪过的改动预览与模板审阅闸（含决定结果） */
const historyBlocks = computed<HistoryBlock[]>(() =>
  buildHistoryBlocks(props.turn.events, pendingCallId.value, waiting.value),
)

const versionCard = computed<VersionCard | null>(() => {
  const events = props.turn.events.filter((ev) => ev.type === 'version_created')
  const last = events[events.length - 1]
  if (!last) return null
  const version = last.payload.version as VersionCard | undefined
  return version ?? null
})

const versionIsCurrent = computed(
  () =>
    !!versionCard.value &&
    versionCard.value.id === (props.currentVersionId ?? null),
)
const versionIsSelected = computed(
  () => !!versionCard.value && props.selectedVersionId === versionCard.value.id,
)

const streaming = computed(() => (running.value ? props.liveText : ''))
const waitingHint = computed(() => {
  if (props.turn.status === 'queued') return '已排队，马上开始…'
  return '正在思考…'
})

const freeAnswer = ref('')
const answering = ref(false)
const gateNote = ref('')
/** 审阅闸待审文本：原件与用户改写稿（只在预览产物是文本时可编辑） */
const gateTextOriginal = ref<string | null>(null)
const gateTextDraft = ref('')
watch(
  () => props.turn.pending?.callId,
  () => {
    answering.value = false
    freeAnswer.value = ''
    gateNote.value = ''
    gateTextOriginal.value = null
    gateTextDraft.value = ''
  },
)

function submitAsk(ask: string): void {
  const value = ask.trim()
  const pending = props.turn.pending
  if (!value || !pending || answering.value) return
  answering.value = true
  emit('answer', props.turn.id, pending.callId, { answer: value })
}
function decide(approved: boolean): void {
  const pending = props.turn.pending
  if (!pending || answering.value) return
  answering.value = true
  emit('answer', props.turn.id, pending.callId, { approved })
}
function decideGate(approved: boolean): void {
  const pending = props.turn.pending
  if (!pending || answering.value) return
  answering.value = true
  const note = gateNote.value.trim()
  const changed =
    gateTextOriginal.value !== null &&
    gateTextDraft.value !== gateTextOriginal.value
  const textOverride =
    approved && changed && gateTextDraft.value.trim() ? gateTextDraft.value : ''
  emit('answer', props.turn.id, pending.callId, {
    approved,
    ...(note ? { note } : {}),
    ...(textOverride ? { textOverride } : {}),
  })
}

// 审阅闸预览：按待审产物编号取完整资产字段喂给内嵌舞台；取不到时留空，不妨碍批准/驳回
const gatePreviewAsset = ref<Asset | null>(null)
let gatePreviewReq = 0
watch(
  () =>
    [
      props.turn.id,
      props.turn.pending?.kind ?? '',
      props.turn.pending?.callId ?? '',
      (props.turn.pending?.previewAssetIds ?? []).join(','),
    ].join('|'),
  async () => {
    const first =
      props.turn.pending?.kind === 'gate'
        ? (props.turn.pending.previewAssetIds ?? [])[0]
        : undefined
    const req = ++gatePreviewReq
    gatePreviewAsset.value = null
    gateTextOriginal.value = null
    gateTextDraft.value = ''
    if (!first) return
    try {
      const res = await assetApi.detail(first)
      if (req !== gatePreviewReq) return
      gatePreviewAsset.value = res.asset
      if (res.asset.kind === 'text') {
        const textRes = await fetch(res.asset.urls.file)
        if (req === gatePreviewReq && textRes.ok) {
          const text = await textRes.text()
          gateTextOriginal.value = text
          gateTextDraft.value = text
        }
      }
    } catch {
      /* 预览资产取不到：卡片仍可批准/驳回 */
    }
  },
  { immediate: true },
)

// ===== 长输入缩略 =====
// 是否真的被裁不看字数（中英字宽不同、少字数多换行也会超行），而是钳行后量出来的；
// 查看全文复用统一资产查看弹窗：正文包成 blob: 地址喂给一条合成的文本资产，走它的 Markdown 渲染路径。
const utextEl = ref<HTMLElement | null>(null)
const userOverflowed = ref(false)
let userRo: ResizeObserver | null = null
function measureUserText(): void {
  const el = utextEl.value
  userOverflowed.value = !!el && el.scrollHeight > el.clientHeight + 1
}
onMounted(() => {
  const el = utextEl.value
  if (!el) return
  measureUserText()
  userRo = new ResizeObserver(measureUserText)
  userRo.observe(el)
})

// 统一资产查看器的一次打开：正文合成资产与参考素材共用同一个弹窗实例，同一时刻只可能开着一条
interface ViewerState {
  assets: Asset[]
  index: number
  hideDownload: boolean
}

const viewer = ref<ViewerState | null>(null)
let msgBlobUrl = ''
function openMessage(): void {
  if (!userOverflowed.value || viewer.value) return
  const blob = new Blob([props.turn.userContent], { type: 'text/markdown' })
  msgBlobUrl = URL.createObjectURL(blob)
  const now = Date.now()
  const msgAsset: Asset = {
    id: 0,
    projectId: 0,
    stepId: null,
    taskId: null,
    kind: 'text',
    purpose: '',
    name: '完整消息',
    mime: 'text/markdown',
    ext: 'md',
    fileSize: blob.size,
    width: null,
    height: null,
    duration: null,
    prompt: null,
    params: null,
    tags: [],
    isFavorite: 0,
    createdAt: now,
    updatedAt: now,
    urls: { file: msgBlobUrl, thumb: null },
  }
  viewer.value = { assets: [msgAsset], index: 0, hideDownload: true }
}
function closeViewer(): void {
  viewer.value = null
  if (msgBlobUrl) {
    URL.revokeObjectURL(msgBlobUrl)
    msgBlobUrl = ''
  }
}

// 随消息附带的参考素材：气泡下方直接铺缩略图，点开进同一个查看器并按编号定位
const {
  chips: refChips,
  previewAssets: refAssets,
  markThumbBad,
} = useAttachmentAssets(() => props.turn.attachments)

function openAttachment(chip: AttachmentChip): void {
  const assets = refAssets.value
  const index = assets.findIndex((a) => a.id === chip.id)
  if (index < 0) return
  viewer.value = { assets, index, hideDownload: false }
}
function refTip(chip: AttachmentChip): string {
  if (chip.gone) return `参考素材 #${chip.id} 已删除，无法查看`
  if (chip.loading) return '参考素材加载中…'
  return `${chip.name}（点击查看）`
}

onBeforeUnmount(() => {
  userRo?.disconnect()
  userRo = null
  closeViewer()
})
</script>

<template>
  <div class="turn">
    <div class="msg user">
      <div class="ucol">
        <div
          class="bubble"
          :class="{ trunc: userOverflowed }"
          :role="userOverflowed ? 'button' : undefined"
          :tabindex="userOverflowed ? 0 : undefined"
          :title="userOverflowed ? '点击查看完整消息' : undefined"
          @click="openMessage"
          @keydown.enter.prevent="openMessage"
          @keydown.space.prevent="openMessage"
        >
          <div ref="utextEl" class="utext">{{ turn.userContent }}</div>
          <div v-if="userOverflowed" class="umore">
            <Icon name="doc" :size="12" /> 查看完整消息
          </div>
        </div>
        <div v-if="refChips.length" class="urefs">
          <button
            v-for="chip in refChips"
            :key="chip.id"
            class="uref"
            :class="{ load: chip.loading, gone: chip.gone }"
            type="button"
            :disabled="chip.loading || chip.gone"
            :title="refTip(chip)"
            :aria-label="refTip(chip)"
            @click="openAttachment(chip)"
          >
            <img
              v-if="chip.thumb"
              class="uref-img"
              :src="chip.thumb"
              :alt="chip.name"
              loading="lazy"
              decoding="async"
              @error="markThumbBad(chip.id)"
            />
            <span v-else class="uref-ph">
              <Icon v-if="!chip.loading" :name="chip.icon" :size="17" />
            </span>
            <span
              v-if="chip.kind === 'video' && chip.thumb"
              class="uref-tag"
              aria-hidden="true"
            >
              <Icon name="play" :size="9" :stroke-width="2.6" />
            </span>
          </button>
        </div>
      </div>
    </div>

    <div class="msg assistant">
      <span class="avatar" aria-hidden="true">
        <Icon name="sparkles" :size="14" />
      </span>
      <div class="mcol">
        <div class="who">
          <span class="who-name">轻松创作助手</span>
          <span class="who-time mono">{{ fmtTime(turnTime) }}</span>
        </div>

        <!-- 过程回顾：叙述、已回答的提问、卡片挂起期间补充的话、已决定的改动预览（挂起中的当前卡片由下方交互模板渲染） -->
        <div v-if="historyBlocks.length" class="hist">
          <template v-for="b in historyBlocks" :key="b.key">
            <div v-if="b.kind === 'narration'" class="bubble hist-narr">
              {{ b.text }}
            </div>
            <template v-else-if="b.kind === 'ask'">
              <div class="bubble">{{ b.question }}</div>
              <div class="hist-answer">
                <span class="ha-tag">你的回答</span>
                <span>{{ b.answer || '（未回答）' }}</span>
              </div>
            </template>
            <template v-else-if="b.kind === 'change'">
              <div class="bubble">{{ b.reason }}</div>
              <div class="changecard hist-change">
                <div class="cc-head">
                  <span class="cc-title">改动预览</span>
                  <span class="cc-pill">
                    {{
                      b.approved === true
                        ? '已批准'
                        : b.approved === false
                          ? '已拒绝'
                          : '已处理'
                    }}
                  </span>
                </div>
                <div
                  v-for="(t, i) in b.targets ?? []"
                  :key="i"
                  class="cc-target"
                >
                  <div class="cc-where">
                    镜头 {{ t.shot_id }} · {{ fieldLabel(t.field) }}
                  </div>
                  <div class="cc-from">
                    <span>原</span>{{ t.from || '（空）' }}
                  </div>
                  <div class="cc-to"><span>新</span>{{ t.to }}</div>
                </div>
                <p
                  v-for="(n, i) in b.notes ?? []"
                  :key="`hn${i}`"
                  class="cc-note"
                >
                  {{ n }}
                </p>
              </div>
            </template>
            <div v-else-if="b.kind === 'note'" class="hist-note">
              <span class="hn-tag">{{ b.tag || '你又说了' }}</span>
              <span>{{ b.text }}</span>
            </div>
            <template v-else-if="b.kind === 'gate'">
              <div class="bubble">{{ b.reason }}</div>
              <div class="hist-answer">
                <span class="ha-tag">{{ b.title || '人工审阅' }}</span>
                <span>
                  {{
                    b.approved === true
                      ? '已批准'
                      : b.approved === false
                        ? '已驳回'
                        : '已处理'
                  }}<template v-if="b.note">：{{ b.note }}</template>
                </span>
              </div>
            </template>
          </template>
        </div>

        <!-- 进行中：流式叙述 + 动作轨迹 -->
        <template v-if="running">
          <div v-if="streaming" class="bubble stream">
            {{ streaming }}<span class="cursor" aria-hidden="true" />
          </div>
          <div v-else-if="!historyBlocks.length" class="bubble wait">
            <span class="dot" /><span class="dot" /><span class="dot" />
            {{ waitingHint }}
          </div>
          <div v-if="trace.length" class="trace">
            <div
              v-for="line in trace"
              :key="line.callId"
              class="tline"
              :class="line.state"
            >
              <span class="tic" aria-hidden="true">
                <span v-if="line.state === 'running'" class="spinner" />
                <span v-else-if="line.state === 'fail'" class="mark bad"
                  >!</span
                >
                <span v-else class="mark ok">✓</span>
              </span>
              <span class="ttitle">{{ line.title }}</span>
              <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
              <span v-if="line.error" class="terr">{{ line.error }}</span>
            </div>
          </div>
          <button
            class="btn sm ghost cancel"
            type="button"
            @click="emit('cancel', turn.id)"
          >
            取消本轮
          </button>
        </template>

        <!-- 挂起：向用户提问 -->
        <template v-else-if="waiting && turn.pending?.kind === 'ask'">
          <div class="bubble">{{ turn.pending.question }}</div>
          <div v-if="trace.length" class="trace">
            <div
              v-for="line in trace"
              :key="line.callId"
              class="tline"
              :class="line.state"
            >
              <span class="tic" aria-hidden="true">
                <span v-if="line.state === 'waiting'" class="mark wait">?</span>
                <span v-else-if="line.state === 'fail'" class="mark bad"
                  >!</span
                >
                <span v-else class="mark ok">✓</span>
              </span>
              <span class="ttitle">{{ line.title }}</span>
              <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
            </div>
          </div>
          <div class="askcard">
            <div class="opts">
              <button
                v-for="(opt, i) in turn.pending.options ?? []"
                :key="i"
                class="btn sm opt"
                type="button"
                :disabled="answering"
                @click="submitAsk(opt)"
              >
                {{ opt }}
              </button>
            </div>
            <form
              v-if="turn.pending.allow_free_text !== false"
              class="free"
              @submit.prevent="submitAsk(freeAnswer)"
            >
              <input
                v-model="freeAnswer"
                class="free-input"
                type="text"
                placeholder="也可以直接写下你的回答…"
                maxlength="2000"
                :disabled="answering"
              />
              <button
                class="btn sm primary"
                type="submit"
                :disabled="answering || !freeAnswer.trim()"
              >
                回答
              </button>
            </form>
          </div>
        </template>

        <!-- 挂起：改动预览待批准 -->
        <template v-else-if="waiting && turn.pending?.kind === 'approval'">
          <div class="bubble">{{ turn.pending.reason }}</div>
          <div class="changecard">
            <div class="cc-head">
              <span class="cc-title">改动预览</span>
              <span class="cc-pill">待确认</span>
            </div>
            <div
              v-for="(t, i) in turn.pending.targets ?? []"
              :key="i"
              class="cc-target"
            >
              <div class="cc-where">
                镜头 {{ t.shot_id }} · {{ fieldLabel(t.field) }}
              </div>
              <div class="cc-from"><span>原</span>{{ t.from || '（空）' }}</div>
              <div class="cc-to"><span>新</span>{{ t.to }}</div>
            </div>
            <p
              v-for="(n, i) in turn.pending.notes ?? []"
              :key="`n${i}`"
              class="cc-note"
            >
              {{ n }}
            </p>
            <div v-if="props.budgetGuard" class="cc-guard">
              <BudgetGuardNote :guard="props.budgetGuard" />
            </div>
            <div class="cc-actions">
              <button
                class="btn sm primary"
                type="button"
                :disabled="answering"
                @click="decide(true)"
              >
                批准并重做
              </button>
              <button
                class="btn sm ghost"
                type="button"
                :disabled="answering"
                @click="decide(false)"
              >
                拒绝
              </button>
            </div>
          </div>
        </template>

        <!-- 挂起：模板人工审阅闸 -->
        <template v-else-if="waiting && turn.pending?.kind === 'gate'">
          <div class="bubble">{{ turn.pending.message }}</div>
          <div class="gatecard">
            <div class="cc-head">
              <span class="cc-title">{{
                turn.pending.title || '人工审阅'
              }}</span>
              <span class="cc-pill">待审阅</span>
            </div>
            <div v-if="gatePreviewAsset" class="gate-preview">
              <InlineAssetPreview
                :key="`gate-${gatePreviewAsset.id}`"
                :assets="[gatePreviewAsset]"
                readonly
              />
            </div>
            <p
              v-else-if="!(turn.pending.previewAssetIds ?? []).length"
              class="cc-note"
            >
              本次审阅没有可预览的产物。
            </p>
            <p v-else class="cc-note">预览加载中…</p>
            <details v-if="gateTextOriginal !== null" class="gate-edit">
              <summary>
                审阅修改（可选：改完批准即以改后的内容定稿，不改则原样通过）
              </summary>
              <textarea
                v-model="gateTextDraft"
                class="free-input gate-editor"
                rows="8"
                maxlength="100000"
                :disabled="answering"
              />
            </details>
            <div class="gate-note">
              <input
                v-model="gateNote"
                class="free-input"
                type="text"
                placeholder="审阅意见（选填，批准或驳回都会带给助手）"
                maxlength="2000"
                :disabled="answering"
              />
            </div>
            <div class="cc-actions">
              <button
                class="btn sm primary"
                type="button"
                :disabled="answering"
                @click="decideGate(true)"
              >
                批准交付
              </button>
              <button
                class="btn sm ghost"
                type="button"
                :disabled="answering"
                @click="decideGate(false)"
              >
                驳回
              </button>
            </div>
          </div>
        </template>

        <!-- 已完成 -->
        <template v-else-if="completed">
          <div v-if="turn.summary" class="bubble">{{ turn.summary }}</div>
          <details v-if="trace.length" class="trace-fold">
            <summary class="fold-sum">
              <Icon name="sparkles" :size="13" />
              <span>过程 {{ trace.length }} 步</span>
              <Icon class="fold-chev" name="chevron-down" :size="14" />
            </summary>
            <div class="trace">
              <div
                v-for="line in trace"
                :key="line.callId"
                class="tline"
                :class="line.state"
              >
                <span class="tic" aria-hidden="true">
                  <span v-if="line.state === 'fail'" class="mark bad">!</span>
                  <span v-else class="mark ok">✓</span>
                </span>
                <span class="ttitle">{{ line.title }}</span>
                <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
                <span v-if="line.error" class="terr">{{ line.error }}</span>
              </div>
            </div>
          </details>
        </template>

        <!-- 已完成待交付：成片已产出但交付收尾未完成 -->
        <template v-else-if="awaitingDelivery">
          <div class="bubble">
            成片已产出，交付收尾未完成{{ turn.error ? `：${turn.error}` : '' }}
          </div>
          <div class="resume-row">
            <button
              class="btn sm primary"
              type="button"
              :disabled="resuming"
              @click="emit('resume', turn.id)"
            >
              <Icon name="refresh" :size="13" />
              {{ resuming ? '恢复中…' : '恢复' }}
            </button>
            <span class="resume-hint">也可在下方输入「继续」接着完成交付</span>
          </div>
          <details v-if="trace.length" class="trace-fold">
            <summary class="fold-sum">
              <Icon name="sparkles" :size="13" />
              <span>过程 {{ trace.length }} 步</span>
              <Icon class="fold-chev" name="chevron-down" :size="14" />
            </summary>
            <div class="trace">
              <div
                v-for="line in trace"
                :key="line.callId"
                class="tline"
                :class="line.state"
              >
                <span class="tic" aria-hidden="true">
                  <span v-if="line.state === 'fail'" class="mark bad">!</span>
                  <span v-else class="mark ok">✓</span>
                </span>
                <span class="ttitle">{{ line.title }}</span>
                <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
                <span v-if="line.error" class="terr">{{ line.error }}</span>
              </div>
            </div>
          </details>
        </template>

        <!-- 失败 -->
        <template v-else-if="failed">
          <div class="bubble failure">
            制作未完成：{{ turn.error || '未知原因' }}
          </div>
          <div class="resume-row">
            <button
              class="btn sm primary"
              type="button"
              :disabled="resuming"
              @click="emit('resume', turn.id)"
            >
              <Icon name="refresh" :size="13" />
              {{ resuming ? '恢复中…' : '恢复' }}
            </button>
            <span class="resume-hint">也可在下方输入「继续」接着做</span>
          </div>
          <details v-if="trace.length" class="trace-fold">
            <summary class="fold-sum">
              <Icon name="sparkles" :size="13" />
              <span>过程 {{ trace.length }} 步</span>
              <Icon class="fold-chev" name="chevron-down" :size="14" />
            </summary>
            <div class="trace">
              <div
                v-for="line in trace"
                :key="line.callId"
                class="tline"
                :class="line.state"
              >
                <span class="tic" aria-hidden="true">
                  <span v-if="line.state === 'fail'" class="mark bad">!</span>
                  <span v-else class="mark ok">✓</span>
                </span>
                <span class="ttitle">{{ line.title }}</span>
                <span v-if="line.brief" class="tbrief">{{ line.brief }}</span>
                <span v-if="line.error" class="terr">{{ line.error }}</span>
              </div>
            </div>
          </details>
        </template>

        <!-- 已取消 -->
        <template v-else-if="cancelled">
          <div class="bubble muted">本轮已取消。</div>
          <div class="resume-row">
            <button
              class="btn sm primary"
              type="button"
              :disabled="resuming"
              @click="emit('resume', turn.id)"
            >
              <Icon name="refresh" :size="13" />
              {{ resuming ? '恢复中…' : '恢复' }}
            </button>
            <span class="resume-hint">也可在下方输入「继续」接着做</span>
          </div>
        </template>

        <!-- 版本卡 -->
        <div
          v-if="versionCard"
          class="vcard"
          :class="{ selected: versionIsSelected }"
        >
          <div class="vc-head">
            <span class="vc-no">版本 v{{ versionCard.versionNo }}</span>
            <span class="vc-badge" :class="versionIsCurrent ? 'cur' : 'old'">
              {{ versionIsCurrent ? '当前版本' : '历史版本' }}
            </span>
          </div>
          <span class="vc-time mono">{{
            fmtTime(versionCard.createdAt ?? turnTime)
          }}</span>
          <p v-if="versionCard.summary" class="vc-sum">
            {{ versionCard.summary }}
          </p>
          <p v-if="versionCard.changeNote" class="vc-note">
            变更：{{ versionCard.changeNote }}
          </p>
          <button
            class="vc-btn"
            :class="{ on: versionIsSelected }"
            type="button"
            @click="emit('select-version', versionCard.id)"
          >
            {{ versionIsSelected ? '当前查看' : '查看此版本' }}
          </button>
        </div>
      </div>
    </div>

    <AssetPreviewer
      v-if="viewer"
      :assets="viewer.assets"
      :index="viewer.index"
      readonly
      :hide-download="viewer.hideDownload"
      @close="closeViewer"
    />
  </div>
</template>

<style scoped src="./timeline-turn.css"></style>
