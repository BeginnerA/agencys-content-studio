<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import InlineAssetPreview from '../../components/asset/previewer/InlineAssetPreview.vue'
import { KIND_TEXT, fmtDur, fmtSize, tagText } from '../../lib/format'
import {
  fmtDuration,
  fmtTurnElapsed,
  stepDurationMs,
  turnStatusMeta,
  type ProcessStep,
} from './live-turn'
import {
  pickPrimaryAssetId,
  pickPrimaryKind,
  pickSelectedVersion,
} from './selected-version'
import { shotLabel } from './shot-utils'
import type { Asset, WorkspaceDetail, WorkspaceTurn } from '../../lib/types'

const props = defineProps<{
  detail: WorkspaceDetail | null
  versionAssets: Asset[]
  selectedVersionId: number | null
  focusShotId?: string | null
  showLive: boolean
  liveAssets: Asset[]
  focusedLiveAsset: Asset | null
  processTurn: WorkspaceTurn | null
  processSteps: ProcessStep[]
  activeTurn: WorkspaceTurn | null
  now: number
}>()

const emit = defineEmits<{
  (e: 'focus-shot', shotId: string): void
  (e: 'select-live-asset', assetId: number): void
  (e: 'show-live'): void
  (e: 'show-version'): void
  (e: 'expand-live', assetId: number): void
  (e: 'expand-version', assetId: number): void
}>()

const version = computed(() =>
  pickSelectedVersion(props.detail, props.selectedVersionId),
)
const manifest = computed(() => version.value?.manifest ?? {})
const shots = computed(() => manifest.value.shots ?? [])
const primaryId = computed(() =>
  pickPrimaryAssetId(version.value, props.versionAssets[0]?.id),
)
const primaryAsset = computed(
  () => props.versionAssets.find((a) => a.id === primaryId.value) ?? null,
)
const primaryKind = computed(() =>
  pickPrimaryKind(version.value, props.versionAssets),
)
const kindLabel = computed(
  () => KIND_TEXT[primaryKind.value] ?? primaryKind.value,
)

const turnMeta = computed(() => turnStatusMeta(props.processTurn?.status))
const turnTone = computed(() => turnMeta.value.tone)
const busy = computed(() => {
  const status = props.activeTurn?.status
  return status === 'queued' || status === 'running'
})
const stepTotal = computed(() => props.processSteps.length)
const stepDone = computed(
  () => props.processSteps.filter((s) => s.state === 'ok').length,
)
const pct = computed(() =>
  stepTotal.value ? Math.round((stepDone.value / stepTotal.value) * 100) : 0,
)
const currentStep = computed(
  () =>
    props.processSteps.find((s) => s.state === 'running') ??
    props.processSteps.find((s) => s.state === 'waiting') ??
    null,
)
const currentStepDur = computed(() => {
  const s = currentStep.value
  if (!s) return ''
  const ms = stepDurationMs(s, props.now)
  return ms === null ? '' : fmtDuration(ms)
})

const liveKindLabel = computed(() => {
  const asset = props.focusedLiveAsset
  if (!asset) return ''
  const raw = asset.purpose || ''
  const mapped = tagText(raw)
  return (
    (raw && mapped !== raw ? mapped : '') || KIND_TEXT[asset.kind] || asset.kind
  )
})

const waitingTurn = computed(() => props.processTurn?.status === 'waiting_user')
const showRing = computed(() => stepTotal.value > 0 && !waitingTurn.value)
const stepSummary = computed(() => {
  if (!stepTotal.value) return ''
  return waitingTurn.value
    ? `共 ${stepTotal.value} 步`
    : `已完成 ${stepDone.value} / ${stepTotal.value} 步`
})

const pendingTitle = computed(() => {
  const turn = props.processTurn
  if (!turn) return ''
  if (turn.status === 'waiting_user') {
    const p = turn.pending
    return p?.question || p?.reason || p?.title || '等待你的确认'
  }
  if (turn.status === 'failed') return turn.error || '本轮未完成'
  if (turn.status === 'completed_awaiting_delivery')
    return '成片已产出，等待交付'
  if (turn.status === 'cancelled') return '本轮已取消'
  if (turn.status === 'queued') return '已排队，马上开始…'
  if (turn.status === 'completed')
    return currentStep.value?.title || '本轮已结束'
  return currentStep.value?.title || '助手正在思考…'
})

const pendingSub = computed(() => {
  const turn = props.processTurn
  if (!turn) return ''
  const elapsed = fmtTurnElapsed(turn, props.now)
  if (turn.status === 'waiting_user') return `已等待 ${elapsed}`
  if (
    turn.status === 'failed' ||
    turn.status === 'cancelled' ||
    turn.status === 'completed_awaiting_delivery'
  ) {
    return `用时 ${elapsed}`
  }
  return `已用时 ${elapsed}${
    currentStep.value &&
    currentStep.value.state === 'running' &&
    currentStepDur.value
      ? ` · 当前步骤 ${currentStepDur.value}`
      : ''
  }`
})

const pendingNote = computed(() => {
  const status = props.processTurn?.status
  if (status === 'waiting_user')
    return '请在左侧对话中回答或确认，处理后这里会自动继续。'
  if (status === 'failed')
    return '可在左侧对话点「恢复」或发送「继续」，从断点接着做；已产出的中间结果也会保留。'
  if (status === 'completed_awaiting_delivery')
    return '成片已留在本轮产物中，可在左侧对话点「恢复」或发送「继续」完成交付。'
  if (status === 'cancelled')
    return '可在左侧对话重新描述要改的内容，或点「恢复」继续。'
  if (status === 'queued') return '排到后立即开始，过程结果会实时出现在这里。'
  if (status === 'completed')
    return '本轮没有可预览的产物，可在右侧查看过程记录。'
  return '文本、配音、画面等中间结果产出后会陆续显示在这里。'
})

const thumbFailed = ref<Record<number, boolean>>({})

const cardEls = new Map<number, HTMLElement>()
function setCardRef(id: number, el: unknown): void {
  if (el instanceof HTMLElement) cardEls.set(id, el)
  else cardEls.delete(id)
}
// 聚焦产物可能是刚从右侧步骤产物点选或在长列表末尾新产生的，把过程产物条滚到对应卡片
watch(
  () => props.focusedLiveAsset?.id ?? null,
  (id) => {
    if (id === null) return
    void nextTick(() => {
      cardEls.get(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  },
  { immediate: true },
)

function thumbSrc(a: Asset): string {
  if (a.kind === 'image') return a.urls.thumb || a.urls.file || ''
  if (a.kind === 'video') return a.urls.thumb || ''
  return ''
}

function artifactIcon(a: Asset): string {
  if (a.kind === 'image') return 'photo'
  if (a.kind === 'video') return 'play'
  if (a.kind === 'audio') return 'speaker-wave'
  if (a.kind === 'text') return 'doc'
  return 'file'
}

function artifactSub(a: Asset): string {
  const bits: string[] = []
  const raw = a.purpose || ''
  const mapped = tagText(raw)
  if (raw && mapped !== raw) bits.push(mapped)
  else if (KIND_TEXT[a.kind]) bits.push(KIND_TEXT[a.kind]!)
  if (a.duration) bits.push(fmtDur(a.duration))
  else if (a.fileSize) bits.push(fmtSize(a.fileSize))
  return bits.join(' · ')
}

function artifactTip(a: Asset): string {
  const bits = [a.name]
  const sub = artifactSub(a)
  if (sub) bits.push(sub)
  return bits.join(' · ')
}

// 滚轮横向滚轨道：触摸板横向手势原生支持，这里只把纵向滚轮映射成横向滚动；
// 没有横向余量或已到边界时不拦截，让滚轮继续驱动页面纵向滚动。
function onTrackWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement | null
  if (!el) return
  const max = el.scrollWidth - el.clientWidth
  if (max <= 0) return
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
  if (!e.deltaY) return
  // Firefox 的滚轮按「行」报数，不换算成像素的话一次只挪 1px
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
  const next = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY * unit))
  if (next === el.scrollLeft) return
  e.preventDefault()
  el.scrollLeft = next
}
</script>

<template>
  <div class="stage-body">
    <div v-if="processTurn || version" class="st-head">
      <div class="mode-tabs" role="tablist" aria-label="预览来源">
        <button
          v-if="processTurn"
          type="button"
          role="tab"
          class="mt"
          :class="{ on: showLive }"
          :aria-selected="showLive"
          @click="emit('show-live')"
        >
          <span v-if="busy" class="mt-dot" aria-hidden="true" />
          本轮过程
          <em v-if="liveAssets.length" class="mono">{{ liveAssets.length }}</em>
        </button>
        <button
          v-if="version"
          type="button"
          role="tab"
          class="mt"
          :class="{ on: !showLive }"
          :aria-selected="!showLive"
          @click="emit('show-version')"
        >
          版本 v{{ version.versionNo }}
          <em v-if="version.assetIds.length" class="mono">{{
            version.assetIds.length
          }}</em>
        </button>
      </div>

      <div class="st-meta">
        <template v-if="showLive">
          <span v-if="processTurn" class="st-pill" :class="turnTone">
            <span v-if="busy" class="spin" aria-hidden="true" />
            {{ turnMeta.label }}
          </span>
          <span v-if="focusedLiveAsset" class="st-pill dim">{{
            liveKindLabel
          }}</span>
          <button
            v-if="focusedLiveAsset"
            class="st-ibtn"
            type="button"
            title="放大查看当前产物"
            aria-label="放大查看当前产物"
            @click="emit('expand-live', focusedLiveAsset.id)"
          >
            <Icon name="zoom-in" :size="14" />
          </button>
        </template>
        <template v-else-if="version">
          <span class="st-pill ok">v{{ version.versionNo }} · 已生成</span>
          <span v-if="kindLabel" class="st-pill dim">{{ kindLabel }}</span>
          <button
            v-if="primaryAsset"
            class="st-ibtn"
            type="button"
            title="放大查看当前结果"
            aria-label="放大查看当前结果"
            @click="emit('expand-version', primaryAsset.id)"
          >
            <Icon name="zoom-in" :size="14" />
          </button>
        </template>
      </div>
    </div>

    <div v-if="showLive && busy && focusedLiveAsset" class="live-bar">
      <div class="lb-track" :class="{ indet: !stepTotal }">
        <span :style="stepTotal ? { width: `${pct}%` } : undefined" />
      </div>
      <span class="lb-txt">{{ currentStep?.title || '正在思考…' }}</span>
      <span v-if="stepTotal" class="lb-count mono"
        >{{ stepDone }}/{{ stepTotal }}</span
      >
    </div>

    <!-- 过程预览：已有中间产物直接上舞台；尚无产物时展示实时进度/等待/中断态 -->
    <template v-if="showLive">
      <div v-if="focusedLiveAsset" class="viewport has">
        <InlineAssetPreview
          :key="`live-${focusedLiveAsset.id}-${focusedLiveAsset.ext}-${focusedLiveAsset.urls.file}`"
          :assets="[focusedLiveAsset]"
          readonly
        />
      </div>

      <div v-else class="live-pending" :class="turnTone">
        <div class="lp-head">
          <div v-if="showRing" class="lp-ring" :style="{ '--p': `${pct}%` }">
            <b>{{ pct }}%</b>
          </div>
          <div
            v-else
            class="lp-orb"
            :class="{ wait: waitingTurn }"
            aria-hidden="true"
          >
            <Icon v-if="waitingTurn" name="clock" :size="24" />
            <span v-else class="spin big" />
          </div>
          <div class="lp-kv">
            <div class="lp-t">
              <span class="st-pill" :class="turnTone">{{
                turnMeta.label
              }}</span>
              <span v-if="stepSummary" class="lp-count">{{ stepSummary }}</span>
            </div>
            <div class="lp-cur">{{ pendingTitle }}</div>
            <div class="lp-sub mono">{{ pendingSub }}</div>
          </div>
        </div>
        <div v-if="showRing" class="lp-bar">
          <span :style="{ width: `${pct}%` }" />
        </div>
        <div class="lp-note" :class="{ bad: turnTone === 'bad' }">
          <Icon name="sparkles" :size="13" />
          <span>{{ pendingNote }}</span>
        </div>
      </div>

      <div v-if="liveAssets.length" class="shots-strip">
        <div class="ss-head">
          <h3>
            过程产物
            <em class="mono">{{ liveAssets.length }}</em>
          </h3>
          <span class="ss-sub">
            {{ busy ? '进行中，随步骤陆续出现' : '点选在舞台查看' }}
          </span>
        </div>
        <div
          class="as-track"
          role="list"
          aria-label="本轮过程产物"
          @wheel="onTrackWheel"
        >
          <button
            v-for="a in liveAssets"
            :key="a.id"
            :ref="(el) => setCardRef(a.id, el)"
            type="button"
            role="listitem"
            class="as-card"
            :class="{ sel: focusedLiveAsset?.id === a.id }"
            :title="artifactTip(a)"
            :aria-pressed="focusedLiveAsset?.id === a.id"
            @click="emit('select-live-asset', a.id)"
          >
            <span class="as-thumb" :class="`kind-${a.kind}`">
              <img
                v-if="thumbSrc(a) && !thumbFailed[a.id]"
                :src="thumbSrc(a)"
                :alt="a.name"
                loading="lazy"
                decoding="async"
                @error="thumbFailed[a.id] = true"
              />
              <span v-else class="as-ph">
                <Icon :name="artifactIcon(a)" :size="22" />
              </span>
              <span class="as-kind">{{ KIND_TEXT[a.kind] ?? a.kind }}</span>
            </span>
            <span class="as-cap">
              <span class="as-name" :title="a.name">{{ a.name }}</span>
              <span class="as-meta">{{ artifactSub(a) }}</span>
            </span>
          </button>
        </div>
      </div>
    </template>

    <!-- 版本预览：已交付版本的成片/画面 + 分镜条 -->
    <template v-else>
      <div v-if="!version" class="stage-empty">
        <span class="se-ic"><Icon name="film" :size="22" /></span>
        <p class="se-t">结果会显示在这里</p>
        <p class="se-s">
          在下方输入框描述你想做的视频；助手制作时，文本、配音与画面会陆续显示在这里。
        </p>
      </div>

      <template v-else>
        <div class="viewport" :class="{ has: !!primaryAsset }">
          <InlineAssetPreview
            v-if="primaryAsset"
            :key="`${primaryAsset.id}-${primaryAsset.ext}-${primaryAsset.urls.file}`"
            :assets="[primaryAsset]"
            readonly
          />
          <div v-else class="media-fallback">
            <Icon name="file" :size="26" />
            <p class="muted">该版本没有可预览的产物。</p>
          </div>
        </div>

        <div v-if="shots.length" class="shots-strip">
          <div class="ss-head">
            <h3>
              分镜 <em class="mono">{{ shots.length }}</em>
            </h3>
            <span class="ss-sub">版本 v{{ version.versionNo }}</span>
          </div>
          <div class="ss-track" role="list" @wheel="onTrackWheel">
            <button
              v-for="(shot, i) in shots"
              :key="`${shotLabel(shot, i)}-${i}`"
              class="ss-card"
              :class="{ sel: focusShotId === shotLabel(shot, i) }"
              type="button"
              role="listitem"
              :title="shot.image_prompt || `镜头 ${shotLabel(shot, i)}`"
              @click="emit('focus-shot', shotLabel(shot, i))"
            >
              <span class="ss-thumb" :class="`tint-${i % 4}`">
                <span class="ss-no mono">{{ shotLabel(shot, i) }}</span>
                <span v-if="shot.duration" class="ss-dur mono"
                  >{{ shot.duration }}s</span
                >
              </span>
              <span class="ss-cap">
                <span class="ss-name">镜头 {{ shotLabel(shot, i) }}</span>
                <span v-if="shot.duration" class="ss-meta"
                  >{{ shot.duration }} 秒</span
                >
              </span>
            </button>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped src="./shot-tint.css"></style>
<style scoped src="./stage-panel.css"></style>
