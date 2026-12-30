<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import { KIND_TEXT, fmtTime, tagText } from '../../lib/format'
import {
  fmtDuration,
  fmtTurnElapsed,
  stepDurationMs,
  turnStatusMeta,
} from './live-turn'
import { pickSelectedVersion } from './selected-version'
import { shotLabel } from './shot-utils'
import type { Asset, WorkspaceDetail, WorkspaceTurn } from '../../lib/types'
import type { ProcessStep, ProcessStepState } from './live-turn'

const props = defineProps<{
  detail: WorkspaceDetail
  versionAssets: Asset[]
  selectedVersionId: number | null
  focusShotId?: string | null
  processTurn: WorkspaceTurn | null
  processSteps: ProcessStep[]
  activeTurn: WorkspaceTurn | null
  liveAssets: Asset[]
  liveAssetId: number | null
  now: number
  templateRunId: number | null
}>()

const emit = defineEmits<{
  (e: 'select-version', versionId: number): void
  (e: 'open-asset', assetId: number): void
  (e: 'select-live-asset', assetId: number): void
}>()

type TabKey = 'process' | 'versions' | 'shots' | 'assets'

const versions = computed(() => props.detail.versions)
const selected = computed(() =>
  pickSelectedVersion(props.detail, props.selectedVersionId),
)
const manifest = computed(() => selected.value?.manifest ?? {})
const shots = computed(() => manifest.value.shots ?? [])
const hasShots = computed(() => shots.value.length > 0)
const hasAssets = computed(() => props.versionAssets.length > 0)

const failedCount = computed(
  () => props.processSteps.filter((s) => s.state === 'fail').length,
)
const stepDone = computed(
  () => props.processSteps.filter((s) => s.state === 'ok').length,
)
const stepLabel = computed(() =>
  props.processSteps.length
    ? `${stepDone.value}/${props.processSteps.length}`
    : '—',
)
const elapsedLabel = computed(() =>
  fmtTurnElapsed(props.processTurn, props.now),
)

const turnMeta = computed(() => turnStatusMeta(props.processTurn?.status))
const turnLabel = computed(() => (props.activeTurn ? '本轮过程' : '最近一轮'))
const isBusy = computed(() => {
  const status = props.activeTurn?.status
  return status === 'queued' || status === 'running'
})

interface TabDef {
  key: TabKey
  label: string
  n?: number
  alert?: boolean
}

const tabs = computed<TabDef[]>(() => {
  const list: TabDef[] = [
    {
      key: 'process',
      label: '过程',
      ...(props.processSteps.length
        ? { n: props.processSteps.length, alert: failedCount.value > 0 }
        : {}),
    },
    {
      key: 'versions',
      label: '版本',
      ...(versions.value.length ? { n: versions.value.length } : {}),
    },
  ]
  if (hasShots.value)
    list.push({ key: 'shots', label: '分镜', n: shots.value.length })
  if (hasAssets.value)
    list.push({ key: 'assets', label: '资产', n: props.versionAssets.length })
  return list
})

const tab = ref<TabKey>(
  props.activeTurn ? 'process' : versions.value.length ? 'versions' : 'process',
)

// 执行中步骤状态变化时把过程面板跟到当前步骤，避免长步骤链里新步骤落在视野外
const paneEl = ref<HTMLElement | null>(null)
const stepSig = computed(() =>
  props.processSteps.map((s) => `${s.key}:${s.state}`).join('|'),
)
watch(
  stepSig,
  () => {
    if (tab.value !== 'process' || !props.activeTurn) return
    void nextTick(() => {
      const el = paneEl.value
      if (el) el.scrollTop = el.scrollHeight
    })
  },
  { immediate: true },
)

watch(
  () => props.activeTurn?.id ?? null,
  (id) => {
    if (id !== null) tab.value = 'process'
  },
)
watch(
  () => versions.value.length,
  (n, prev) => {
    if (n > (prev ?? 0)) tab.value = 'versions'
  },
)
watch(
  tabs,
  (list) => {
    if (!list.some((t) => t.key === tab.value)) {
      tab.value = list[0]?.key ?? 'process'
    }
  },
  { immediate: true },
)

// 镜头清单默认缩略：只留瓦片与镜号，展开才显示提示词/动态/台词；展开态切版本即清空
const expandedShots = ref<Record<string, boolean>>({})
watch(
  () => selected.value?.id,
  () => {
    expandedShots.value = {}
  },
)

const shotEls = new Map<string, HTMLElement>()
function setShotRef(label: string, el: unknown): void {
  if (el instanceof HTMLElement) shotEls.set(label, el)
  else shotEls.delete(label)
}

// 从舞台分镜条点镜头过来 = 要看这一镜：切到分镜页并自动展开该镜
watch(
  () => props.focusShotId,
  (id) => {
    if (!id || !hasShots.value) return
    tab.value = 'shots'
    expandedShots.value[id] = true
    void nextTick(() => {
      shotEls.get(id)?.scrollIntoView({ block: 'nearest' })
    })
  },
)

// ===== 过程步骤展示 =====
const ASSET_CHIP_CAP = 12
const assetMap = computed(() => new Map(props.liveAssets.map((a) => [a.id, a])))

function chipIds(step: ProcessStep): number[] {
  return step.assetIds.slice(0, ASSET_CHIP_CAP)
}
function chipRest(step: ProcessStep): number {
  return Math.max(0, step.assetIds.length - ASSET_CHIP_CAP)
}
function chipAsset(id: number): Asset | null {
  return assetMap.value.get(id) ?? null
}
function chipName(id: number): string {
  return chipAsset(id)?.name ?? `资产 #${id}`
}
function chipTip(id: number): string {
  const a = chipAsset(id)
  if (!a) return `资产 #${id}`
  const raw = a.purpose || ''
  const mapped = tagText(raw)
  const label =
    (raw && mapped !== raw ? mapped : '') || KIND_TEXT[a.kind] || a.kind
  return `${a.name} · ${label}`
}
const chipImgErr = ref<Record<number, boolean>>({})
function chipThumb(id: number): string {
  const a = chipAsset(id)
  if (!a) return ''
  if (a.kind === 'image') return a.urls.thumb || a.urls.file || ''
  if (a.kind === 'video') return a.urls.thumb || ''
  return ''
}
function chipIcon(id: number): string {
  const kind = chipAsset(id)?.kind
  if (kind === 'image') return 'photo'
  if (kind === 'video') return 'play'
  if (kind === 'audio') return 'speaker-wave'
  if (kind === 'text') return 'doc'
  return 'file'
}
function stepDur(step: ProcessStep): string {
  const ms = stepDurationMs(step, props.now)
  return ms === null ? '' : fmtDuration(ms)
}
function stateTail(state: ProcessStepState): string {
  if (state === 'waiting') return '待确认'
  if (state === 'fail') return '失败'
  if (state === 'cancelled') return '已取消'
  return ''
}
const THINK_TEXT: Record<string, string> = {
  queued: '已排队，马上开始…',
  running: '助手正在思考…',
  waiting_user: '等待你的确认，请在左侧对话中处理',
  completed_awaiting_delivery: '成片已产出，等待交付',
  failed: '本轮未产出结果',
  cancelled: '本轮已取消',
  completed: '本轮没有执行步骤',
}
</script>

<template>
  <aside class="wb panel" aria-label="过程与版本">
    <div class="kpis">
      <div class="kpi">
        <b :class="{ bad: failedCount > 0 }">{{ stepLabel }}</b
        ><span>步骤</span>
      </div>
      <div class="kpi">
        <b>{{ elapsedLabel }}</b
        ><span>耗时</span>
      </div>
      <div class="kpi">
        <b>{{ versions.length }}</b
        ><span>版本</span>
      </div>
      <div class="kpi">
        <b>{{ liveAssets.length }}</b
        ><span>本轮产物</span>
      </div>
    </div>

    <div class="itabs" role="tablist" aria-label="创作工作台分区">
      <button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        role="tab"
        class="it"
        :class="{ on: tab === t.key }"
        :aria-selected="tab === t.key"
        @click="tab = t.key"
      >
        {{ t.label }}
        <em v-if="t.n" class="mono" :class="{ alert: t.alert }">{{ t.n }}</em>
      </button>
    </div>

    <div ref="paneEl" class="pane">
      <!-- 过程：当前/最近一轮的步骤、状态、失败原因与产物入口 -->
      <section
        v-show="tab === 'process'"
        class="pane-sec"
        aria-label="执行过程"
      >
        <div v-if="processTurn" class="proc-head">
          <div class="proc-line">
            <span class="proc-label">{{ turnLabel }}</span>
            <span class="proc-status" :class="turnMeta.tone">
              <span v-if="isBusy" class="proc-dot" aria-hidden="true" />
              {{ turnMeta.label }}
            </span>
            <RouterLink
              v-if="templateRunId"
              class="run-link"
              :to="`/runs/${templateRunId}`"
              title="在运行详情中查看模板运行"
            >
              运行 #{{ templateRunId }}
              <Icon name="chevron-right" :size="11" />
            </RouterLink>
          </div>
          <p class="proc-ask" :title="processTurn.userContent">
            「{{ processTurn.userContent }}」
          </p>
        </div>

        <div v-if="processSteps.length" class="steps" role="list">
          <div
            v-for="s in processSteps"
            :key="s.key"
            class="step"
            :class="[s.state, { clickable: s.assetIds.length > 0 }]"
            role="listitem"
          >
            <span class="step-rail" aria-hidden="true" />
            <span class="step-node" :class="s.state" aria-hidden="true">
              <span v-if="s.state === 'running'" class="spin" />
              <Icon
                v-else-if="s.state === 'ok'"
                name="check"
                :size="12"
                :stroke-width="2.4"
              />
              <Icon v-else-if="s.state === 'fail'" name="alert" :size="12" />
              <Icon
                v-else-if="s.state === 'cancelled'"
                name="stop"
                :size="10"
              />
              <span v-else-if="s.state === 'waiting'" class="qmark">?</span>
              <span v-else class="pdot" />
            </span>
            <div class="step-main">
              <div class="step-top">
                <span class="step-title">{{ s.title }}</span>
                <span
                  v-if="stateTail(s.state)"
                  class="step-tail"
                  :class="s.state"
                  >{{ stateTail(s.state) }}</span
                >
                <span v-if="stepDur(s)" class="step-dur mono">{{
                  stepDur(s)
                }}</span>
              </div>
              <p v-if="s.brief" class="step-brief" :title="s.brief">
                {{ s.brief }}
              </p>
              <p v-if="s.error" class="step-err" :title="s.error">
                {{ s.error }}
              </p>
              <div v-if="s.assetIds.length" class="step-arts">
                <button
                  v-for="id in chipIds(s)"
                  :key="id"
                  type="button"
                  class="art-chip"
                  :class="{ on: liveAssetId === id }"
                  :title="chipTip(id)"
                  @click="emit('select-live-asset', id)"
                >
                  <span class="ac-thumb">
                    <img
                      v-if="chipThumb(id) && !chipImgErr[id]"
                      :src="chipThumb(id)"
                      alt=""
                      loading="lazy"
                      decoding="async"
                      @error="chipImgErr[id] = true"
                    />
                    <Icon v-else :name="chipIcon(id)" :size="13" />
                  </span>
                  <span class="ac-name">{{ chipName(id) }}</span>
                </button>
                <span v-if="chipRest(s)" class="art-more mono"
                  >+{{ chipRest(s) }}</span
                >
              </div>
            </div>
          </div>
        </div>

        <div v-else-if="activeTurn" class="step thinking" role="status">
          <span class="step-rail" aria-hidden="true" />
          <span class="step-node running" aria-hidden="true">
            <span class="spin" />
          </span>
          <div class="step-main">
            <span class="step-title">{{
              THINK_TEXT[activeTurn.status] || '助手正在思考…'
            }}</span>
          </div>
        </div>

        <div v-else class="wb-empty">
          <Icon name="sparkles" :size="20" />
          <p>还没有执行过程</p>
          <p class="wb-empty-s">
            发送需求后，这里会按步骤列出进度、失败原因与每一步产出的结果。
          </p>
        </div>
      </section>

      <!-- 版本：每次交付的快照与变更说明 -->
      <section
        v-show="tab === 'versions'"
        class="pane-sec"
        aria-label="版本时间线"
      >
        <div v-if="!versions.length" class="wb-empty">
          <Icon name="layers" :size="20" />
          <p>还没有已交付的版本</p>
          <p class="wb-empty-s">
            助手把结果交付后会在这里列出每个版本；制作过程中的中间产物会先出现在「过程」与舞台。
          </p>
        </div>
        <div v-else class="vlist">
          <button
            v-for="v in [...versions].reverse()"
            :key="v.id"
            class="vitem"
            :class="{
              active: v.id === selected?.id,
              current: v.id === detail.currentVersionId,
            }"
            type="button"
            @click="emit('select-version', v.id)"
          >
            <span class="vdot" aria-hidden="true" />
            <span class="vmain">
              <span class="vtop">
                <span class="vno mono">v{{ v.versionNo }}</span>
                <span v-if="v.id === detail.currentVersionId" class="vbadge"
                  >当前版本</span
                >
                <span class="vtime mono">{{ fmtTime(v.createdAt) }}</span>
              </span>
              <span v-if="v.summary || v.changeNote" class="vsum">{{
                v.summary || v.changeNote
              }}</span>
              <span
                v-if="v.id === selected?.id && v.summary && v.changeNote"
                class="vchange"
                >变更：{{ v.changeNote }}</span
              >
            </span>
          </button>
        </div>
      </section>

      <!-- 分镜：选中版本的镜头清单，可展开看提示词/动态/台词 -->
      <section
        v-if="hasShots"
        v-show="tab === 'shots'"
        class="pane-sec"
        aria-label="镜头清单"
      >
        <div class="sec-meta">
          <span>镜头清单（{{ shots.length }}）</span>
          <span class="mono">版本 v{{ selected?.versionNo }}</span>
        </div>
        <ul class="shot-list">
          <li
            v-for="(shot, i) in shots"
            :key="`${shotLabel(shot, i)}-${i}`"
            :ref="(el) => setShotRef(shotLabel(shot, i), el)"
            class="shot-card"
            :class="{ focus: focusShotId === shotLabel(shot, i) }"
          >
            <span class="shot-thumb" :class="`tint-${i % 4}`">
              <Icon name="video" :size="15" />
            </span>
            <div class="shot-body">
              <div class="shot-head">
                <span class="shot-id">镜头 {{ shotLabel(shot, i) }}</span>
                <span v-if="shot.duration" class="shot-dur mono"
                  >{{ shot.duration }}s</span
                >
                <button
                  class="shot-toggle"
                  type="button"
                  :aria-expanded="
                    expandedShots[shotLabel(shot, i)] ? 'true' : 'false'
                  "
                  :aria-label="`${
                    expandedShots[shotLabel(shot, i)] ? '收起' : '展开'
                  }镜头 ${shotLabel(shot, i)}`"
                  @click="
                    expandedShots[shotLabel(shot, i)] =
                      !expandedShots[shotLabel(shot, i)]
                  "
                >
                  <Icon
                    class="st-chev"
                    :class="{ open: expandedShots[shotLabel(shot, i)] }"
                    name="chevron-down"
                    :size="13"
                  />
                </button>
              </div>
              <template v-if="expandedShots[shotLabel(shot, i)]">
                <p v-if="shot.image_prompt" class="shot-prompt">
                  {{ shot.image_prompt }}
                </p>
                <p v-if="shot.motion_prompt" class="shot-motion">
                  <span class="shot-k">动态</span>{{ shot.motion_prompt }}
                </p>
                <p v-if="shot.lines?.length" class="shot-lines">
                  <span class="shot-k">台词</span>{{ shot.lines.join(' / ') }}
                </p>
              </template>
            </div>
          </li>
        </ul>
      </section>

      <!-- 资产：选中版本的完整产物列表，点开内置查看器 -->
      <section
        v-if="hasAssets"
        v-show="tab === 'assets'"
        class="pane-sec"
        aria-label="版本资产"
      >
        <div class="sec-meta">
          <span>版本资产（{{ versionAssets.length }}）</span>
          <span class="mono">版本 v{{ selected?.versionNo }}</span>
        </div>
        <div class="alist">
          <button
            v-for="a in versionAssets"
            :key="a.id"
            class="asset-row"
            type="button"
            title="在内置查看器中打开"
            @click="emit('open-asset', a.id)"
          >
            <span class="asset-kind">{{ KIND_TEXT[a.kind] ?? a.kind }}</span>
            <span class="asset-name" :title="a.name">{{ a.name }}</span>
            <span class="asset-id mono">#{{ a.id }}</span>
          </button>
        </div>
        <p class="pane-hint">
          点选资产在内置查看器中打开；分镜图片可在「分镜」页查看提示词。
        </p>
      </section>
    </div>
  </aside>
</template>

<style scoped src="./shot-tint.css"></style>
<style scoped src="./workbench.css"></style>
