<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { confirmDialog } from '../../lib/confirm'
import Icon from '../../components/common/Icon.vue'
import AssetPreviewer from '../../components/asset/previewer/index.vue'
import { assetApi, shotApi } from '../../lib/api'
import type { Asset, CreationArtifact } from '../../lib/types'
import type { useEasyCreate } from './use-creation-chat'

/**
 * 中途审阅面板：run 挂在闸门上时（progress.review）置顶展示待审产物与两个决策出口。
 * 只读投影 + 一次决策请求：不预测费用数字（单价随供应商配置变化），改由文案明示「会继续调用生成、可能计费」。
 * 驳回语义按引擎既有行为如实说明：出图步可选只重跑被勾选镜头（未勾选保留产物）；无镜头清单时整阶段重做。
 */
const props = defineProps<{ s: ReturnType<typeof useEasyCreate> }>()

const review = computed(() => props.s.state.detail?.progress?.review ?? null)
const busy = computed(() => props.s.state.busyAction)
const note = ref('')
const rejecting = ref(false)
const MAX_NOTE = 500

// 对白最终审阅：待审对象是带原声的成片视频与字幕，而非逐镜首帧；驳回为停机不自动重做
const dialogue = computed(() => review.value?.kind === 'dialogue')
// 驳回即暂停（成果保留、不自动重做）：对白最终审阅，或模板 gate 声明 reject:stop（如 photo-montage 合成成片闸）。
// route/专业模板的 stop 闸门不能沿用“驳回=整阶段重做计费”的旁白文案，否则误导用户以为会重复扣费。
const stopsOnReject = computed(
  () => dialogue.value || review.value?.rejectStops === true,
)
// 免核验路线：字幕按批准台词估算（非实测），发声只能靠人工收听比对，文案必须如实区分
const subtitlesEstimated = computed(
  () => review.value?.subtitlesEstimated === true,
)
const dialogueVideoUrl = computed(() =>
  review.value?.videoId ? `/api/v1/assets/${review.value.videoId}/file` : '',
)
const subtitleUrl = computed(() =>
  review.value?.subtitleId
    ? `/api/v1/assets/${review.value.subtitleId}/file`
    : '',
)
// 逐镜原声核验未通过的镜头（无原声 / 转写失败）：审阅卡必须点名，不能笼统放行
const verificationIssues = computed(() =>
  (props.s.state.detail?.artifacts.shots ?? []).flatMap((shot) =>
    (shot.verification ?? [])
      .filter((v) => v.status !== 'succeeded')
      .map((v) => ({
        index: shot.index,
        speaker: shot.speaker?.name ?? null,
        status: v.status,
        error: v.error,
      })),
  ),
)

/** 可驳回镜头（有成功/失败任务），勾选范围即实际重跑范围；对白终审与 stop 闸不重做，不给选择器 */
const gateShots = ref<{ id: string; thumb: string | null }[]>([])
const selectedShots = ref<string[]>([])
const hasShotPicker = computed(
  () => gateShots.value.length > 0 && !dialogue.value && !stopsOnReject.value,
)
const allShotsSelected = computed(
  () =>
    gateShots.value.length > 0 &&
    selectedShots.value.length === gateShots.value.length,
)

function toggleShot(id: string): void {
  selectedShots.value = selectedShots.value.includes(id)
    ? selectedShots.value.filter((x) => x !== id)
    : [...selectedShots.value, id]
}

function toggleAllShots(): void {
  selectedShots.value = allShotsSelected.value
    ? []
    : gateShots.value.map((s) => s.id)
}

let shotRequest = 0
async function loadGateShots(
  stepKey: string,
  runId: number | undefined,
): Promise<void> {
  const token = ++shotRequest
  gateShots.value = []
  selectedShots.value = []
  if (!stepKey || !runId || dialogue.value || stopsOnReject.value) return
  try {
    const board = await shotApi.board(runId, stepKey)
    if (token !== shotRequest) return
    gateShots.value = board.shots
      .filter(
        (s) => s.task?.status === 'succeeded' || s.task?.status === 'failed',
      )
      .map((s) => ({
        id: s.shotId,
        thumb:
          (s.versions.find((v) => v.id === s.selectedAssetId) ?? s.versions[0])
            ?.urls.thumb ?? null,
      }))
  } catch {
    // 清单加载失败退回整阶段驳回（既有语义），不阻断审阅
    if (token === shotRequest) gateShots.value = []
  }
}

// 切会话/换闸门步即收起驳回态并重拉镜头清单，避免把上一阶段的意见/范围误提交到新的等待步
watch(
  () => `${props.s.state.currentId}:${review.value?.stepKey ?? ''}`,
  () => {
    note.value = ''
    rejecting.value = false
    void loadGateShots(
      review.value?.stepKey ?? '',
      props.s.state.detail?.progress?.runId,
    )
  },
  { immediate: true },
)

// 待审产物：图文画面（slideshow）与动态首帧（i2v）都是逐镜 image，复用成果投影的在用版本
// 投影已候选化（{selected, candidates}）：审阅只看正在用的那一版，逐镜换版走成果面板的候选选择
const frames = computed<Array<{ index: number; artifact: CreationArtifact }>>(
  () =>
    (props.s.state.detail?.artifacts.shots ?? [])
      .map((shot) => ({ index: shot.index, artifact: shot.image.selected }))
      .filter(
        (row): row is { index: number; artifact: CreationArtifact } =>
          !!row.artifact,
      ),
)
const usableCount = computed(
  () => frames.value.filter((f) => f.artifact.available).length,
)

// 通用（route/专业模板）闸门：本步骤产出就地盘点——图片/视频出缩略图，文本/音频出预览按钮，审完即批免往返运行详情
const gateArts = computed(() => review.value?.artifacts ?? [])
const gateMedia = computed(() =>
  gateArts.value.filter((a) => a.kind === 'image' || a.kind === 'video'),
)
const gateDocs = computed(() =>
  gateArts.value.filter((a) => a.kind !== 'image' && a.kind !== 'video'),
)
const gateAvailableCount = computed(
  () => gateArts.value.filter((a) => a.available).length,
)

// 缩略图角标：优先服务端友好标签（定妆照=角色名），否则回退到「第 N 张图/段视频」；不展示原始文件名
const mediaLabel = (a: CreationArtifact, mi: number): string =>
  a.label?.trim() ||
  (a.kind === 'video' ? `第 ${mi + 1} 段视频` : `第 ${mi + 1} 张图`)

const preview = ref<Asset | null>(null)
const loading = ref<number | null>(null)
let request = 0
async function open(a: CreationArtifact): Promise<void> {
  if (!a.available || loading.value !== null) return
  const token = ++request
  loading.value = a.assetId
  try {
    const { asset } = await assetApi.detail(a.assetId)
    if (token === request) preview.value = asset
  } catch {
    if (token === request)
      props.s.state.error = '素材当前不可用，请更新状态后再审阅。'
  } finally {
    if (token === request) loading.value = null
  }
}

async function onApprove(): Promise<void> {
  if (!review.value) return
  await props.s.decideGate(review.value.stepKey, 'approve', note.value)
}

/** 驳回后果按闸门语义如实说明：stop 型闸（对白最终审阅 / 模板 reject:stop）= 保留成果暂停交付不重做；重做闸按是否勾选镜头区分范围（可能再次计费） */
async function onReject(): Promise<void> {
  const r = review.value
  if (!r) return
  if (hasShotPicker.value && selectedShots.value.length === 0) {
    props.s.state.error =
      '请先勾选要重跑的镜头；未勾选的镜头会保留现有产物，不重复生成。'
    return
  }
  const scope = hasShotPicker.value ? [...selectedShots.value] : undefined
  const ok = await confirmDialog({
    title: dialogue.value
      ? '驳回人物对白成片'
      : stopsOnReject.value
        ? '驳回并暂停交付'
        : scope
          ? '驳回并重做指定镜头'
          : '驳回并重做该阶段',
    message: dialogue.value
      ? '驳回后成片将保持待修状态并停止交付，不会自动重新生成。请用「局部返修」逐镜修正问题镜头、重新合成后再来审阅。'
      : stopsOnReject.value
        ? `「${r.title}」的当前产物会保留、交付暂停，不会自动重新生成或计费。可调整输入后重新制作，或用「局部返修 / 本地重合成」修正后再来审阅。`
        : scope
          ? `只会重新生成勾选的 ${scope.length} 个镜头（${scope.join('、')}），未勾选镜头保留现有产物、不会重复生成；会再次调用图片生成，可能产生费用。重做完成后制作会自动继续。确认驳回？`
          : `「${r.title}」的全部产物都会重新生成，会再次调用图片生成，可能产生费用。重做完成后制作会自动继续，不会再暂停等你确认。确认驳回？`,
    confirmText: dialogue.value
      ? '确认驳回（停机待修）'
      : stopsOnReject.value
        ? '确认驳回（暂停交付）'
        : scope
          ? '确认驳回并重做指定镜头'
          : '确认驳回并重做',
  })
  if (!ok) return
  await props.s.decideGate(r.stepKey, 'reject', note.value, scope)
  rejecting.value = false
}
</script>

<template>
  <section v-if="review" class="panel ec-review" aria-label="等待审阅">
    <header class="rh">
      <h2><Icon name="eye" :size="16" /> 等待审阅</h2>
      <span class="badge waiting_input">{{ review.title }} · 待确认</span>
    </header>
    <p class="rm" role="status">{{ review.message }}</p>

    <!-- 对白最终审阅：播放带原声的待审成片 + 字幕入口（实测/估算如实标注）+ 逐镜原声核验问题 -->
    <div v-if="dialogue" class="ec-dlg">
      <p v-if="subtitlesEstimated" class="warnline">
        <Icon name="alert" :size="13" />
        免核验路线：字幕按批准台词估算（非实测），模型实际发声未经逐字核验，请务必收听原声比对台词、说话人与口型后再交付。
      </p>
      <video
        v-if="dialogueVideoUrl"
        class="ec-dlg-video"
        :src="dialogueVideoUrl"
        controls
        preload="metadata"
        playsinline
      />
      <p v-else class="warnline">
        <Icon name="alert" :size="13" />
        尚无带原声且可读取的待审成片，不能通过交付。
      </p>
      <p class="ec-dlg-tools">
        <a
          v-if="subtitleUrl"
          class="btn sm"
          :href="subtitleUrl"
          target="_blank"
          rel="noopener"
          ><Icon name="doc" :size="13" />
          {{
            subtitlesEstimated
              ? '查看估算字幕（按批准台词，非实测）'
              : '查看实测字幕（来自真实音轨）'
          }}</a
        >
        <span v-if="verificationIssues.length" class="warnline">
          <Icon name="alert" :size="13" />
          {{ verificationIssues.length }} 个镜头原声未通过核验（{{
            verificationIssues
              .map((v) => `第 ${v.index} 镜${v.speaker ? '·' + v.speaker : ''}`)
              .join('、')
          }}），请核对台词与时间戳。
        </span>
        <span v-else-if="subtitlesEstimated" class="muted"
          >免核验路线不产生逐字核验记录，发声一致性以本轮人工审阅为准。</span
        >
        <span v-else class="muted">逐镜原声均已通过核验。</span>
      </p>
    </div>

    <p v-if="!dialogue && frames.length" class="muted">
      本阶段已生成 {{ usableCount }}/{{ frames.length }}
      镜画面，点开可放大查看。
    </p>
    <ul v-if="!dialogue && frames.length" class="thumbs">
      <li v-for="f in frames" :key="f.artifact.assetId">
        <button
          class="thumb"
          type="button"
          :disabled="!f.artifact.available || loading !== null"
          :aria-label="`放大查看第 ${f.index} 镜画面`"
          @click="open(f.artifact)"
        >
          <img
            v-if="f.artifact.available"
            :src="`/api/v1/assets/${f.artifact.assetId}/thumb?v=2`"
            :alt="`第 ${f.index} 镜画面`"
            loading="lazy"
          />
          <span v-else class="off">素材不可用</span>
          <span class="idx">第 {{ f.index }} 镜</span>
        </button>
      </li>
    </ul>

    <!-- 通用（route/专业模板）闸门：就地展示本步骤产出，看着结果直接决定，免去往返运行详情 -->
    <div
      v-if="!dialogue && !frames.length && gateArts.length"
      class="ec-gate-arts"
    >
      <p class="muted">
        本步骤「{{ review.title }}」已产出 {{ gateAvailableCount }}/{{
          gateArts.length
        }}
        项，点开可放大查看，确认后再决定继续或驳回。
      </p>
      <ul v-if="gateMedia.length" class="thumbs">
        <li v-for="(a, mi) in gateMedia" :key="a.assetId">
          <button
            class="thumb"
            type="button"
            :disabled="!a.available || loading !== null"
            :aria-label="`放大查看 ${mediaLabel(a, mi)}`"
            @click="open(a)"
          >
            <img
              v-if="a.available && a.kind === 'image'"
              :src="`/api/v1/assets/${a.assetId}/thumb?v=2`"
              :alt="mediaLabel(a, mi)"
              loading="lazy"
            />
            <video
              v-else-if="a.available && a.kind === 'video'"
              class="ec-gate-video"
              :src="`/api/v1/assets/${a.assetId}/file`"
              muted
              preload="metadata"
              playsinline
            />
            <span v-else class="off">素材不可用</span>
            <span class="idx">{{ mediaLabel(a, mi) }}</span>
          </button>
        </li>
      </ul>
      <div v-if="gateDocs.length" class="ec-gate-docs">
        <button
          v-for="a in gateDocs"
          :key="a.assetId"
          class="ec-gate-doc"
          type="button"
          :disabled="!a.available || loading !== null"
          @click="open(a)"
        >
          <Icon name="doc" :size="14" />
          <span>{{ a.name }}</span>
          <span v-if="a.reused" class="ec-gate-reuse">复用</span>
          <span v-if="!a.available" class="off">不可用</span>
        </button>
      </div>
    </div>

    <div class="ec-review-note">
      <label class="nl" for="ec-review-note-input"
        >审阅意见（可选，随驳回一并提交）</label
      >
      <textarea
        id="ec-review-note-input"
        v-model="note"
        rows="2"
        :maxlength="MAX_NOTE"
        :disabled="busy"
        placeholder="例如：第 2 镜光线太暗，希望整体更明亮"
      />
      <small class="muted">{{ note.length }}/{{ MAX_NOTE }}</small>
    </div>

    <div class="rf">
      <button
        class="btn ok big"
        type="button"
        :disabled="busy"
        @click="onApprove"
      >
        <Icon name="bolt" :size="15" />
        {{ busy ? '处理中…' : dialogue ? '通过并交付成片' : '继续制作' }}
      </button>
      <button
        v-if="!rejecting"
        class="btn danger sm"
        type="button"
        :disabled="busy"
        @click="rejecting = true"
      >
        <Icon name="refresh" :size="13" />
        {{
          dialogue
            ? '驳回（停机待修）'
            : stopsOnReject
              ? '驳回（暂停交付）'
              : hasShotPicker
                ? '驳回重做指定镜头'
                : '驳回重做该阶段'
        }}
      </button>
      <template v-else>
        <div v-if="hasShotPicker" class="ec-shot-picker">
          <div class="sp-head">
            <span class="sp-title">驳回范围（只重跑勾选的镜头）</span>
            <button
              class="btn sm"
              type="button"
              :disabled="busy"
              @click="toggleAllShots"
            >
              {{ allShotsSelected ? '全不选' : '全选' }}
            </button>
          </div>
          <p class="sp-hint">
            未勾选的镜头保留现有产物，不重复生成、不重复计费。
          </p>
          <div class="sp-list">
            <label
              v-for="s in gateShots"
              :key="s.id"
              class="sp-item"
              :class="{ on: selectedShots.includes(s.id) }"
            >
              <input
                type="checkbox"
                :checked="selectedShots.includes(s.id)"
                :disabled="busy"
                @change="toggleShot(s.id)"
              />
              <img
                v-if="s.thumb"
                :src="s.thumb"
                alt=""
                class="sp-thumb"
                loading="lazy"
              />
              <span class="sp-id">{{ s.id }}</span>
            </label>
          </div>
        </div>
        <span class="warnline">
          <Icon name="alert" :size="13" />
          {{
            dialogue
              ? '驳回将停止交付并保持成片待修，不会自动重做；请逐镜返修后重新合成。'
              : stopsOnReject
                ? '驳回将暂停交付并保留当前成果，不会自动重新生成或计费；调整后可重新制作或局部返修。'
                : hasShotPicker
                  ? '只会重新生成勾选的镜头并自动继续制作，未勾选镜头保留现有产物；可能再次计费。'
                  : '将重新生成该阶段全部画面并自动继续制作，可能再次计费。'
          }}
        </span>
        <div class="rrow">
          <button
            class="btn danger sm"
            type="button"
            :disabled="busy"
            @click="onReject"
          >
            {{
              dialogue
                ? '确认驳回（停机待修）'
                : stopsOnReject
                  ? '确认驳回（暂停交付）'
                  : hasShotPicker
                    ? '确认驳回并重做指定镜头'
                    : '确认驳回并重做'
            }}
          </button>
          <button
            class="btn sm"
            type="button"
            :disabled="busy"
            @click="rejecting = false"
          >
            取消
          </button>
        </div>
      </template>
      <button
        class="btn sm"
        type="button"
        :disabled="busy"
        @click="s.refreshStatus()"
      >
        <Icon name="refresh" :size="13" /> 更新状态
      </button>
    </div>
    <p v-if="rejecting" class="muted">
      {{
        hasShotPicker
          ? '驳回只重跑勾选的镜头，未勾选镜头保留现有产物；成片完成后仍可用「局部返修」逐镜微调。'
          : '只想改个别镜头？驳回会整阶段重做。逐镜调整可在成片完成后用「局部返修」。'
      }}
    </p>

    <p v-if="loading !== null" role="status">正在加载预览…</p>
    <AssetPreviewer
      v-if="preview"
      :assets="[preview]"
      :index="0"
      @close="preview = null"
    />
  </section>
</template>

<style scoped>
.ec-review {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  border-color: rgb(245 158 11 / 34%);
  background:
    linear-gradient(180deg, rgb(245 158 11 / 7%), transparent 55%), var(--panel);
}

.rh {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.rh h2 {
  font-size: 15px;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
}

.rh h2 .ic {
  color: var(--warn);
}

.rm {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
  font-weight: 600;
}

.ec-review p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}

.thumbs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
}

.thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--panel-2);
  color: var(--text-2);
  cursor: pointer;
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thumb:disabled {
  cursor: default;
  opacity: 0.55;
}

.thumb .idx {
  position: absolute;
  left: 5px;
  bottom: 5px;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgb(9 9 11 / 72%);
  color: #fff;
}

.thumb .off {
  font-size: 12px;
}

/* 通用闸门本步产出就地展示：复用上方 .thumbs/.thumb 缩略图样式，文本/音频走 .ec-gate-doc 预览按钮 */
.ec-gate-arts {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.ec-gate-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #000;
}
.ec-gate-docs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ec-gate-doc {
  display: flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12.5px;
  color: var(--text);
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 7px 10px;
  cursor: pointer;
}
.ec-gate-doc:disabled {
  cursor: default;
  opacity: 0.55;
}
.ec-gate-doc .off {
  color: var(--bad);
}
.ec-gate-reuse {
  font-size: 11px;
  color: var(--text-2);
}

.ec-review-note {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.nl {
  font-size: 12px;
  color: var(--text-2);
}

.ec-review-note textarea {
  font: inherit;
  font-size: 13px;
  color: var(--text);
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  resize: vertical;
  min-height: 44px;
}

.ec-review-note small {
  font-size: 11px;
  align-self: flex-end;
}

/* 驳回镜头多选：缩略图 + 名字，勾选即实际重跑范围（与运行详情闸门同款） */
.ec-shot-picker {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--code-bg);
}

.sp-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}

.sp-title {
  font-weight: 600;
  color: var(--text);
}

.sp-head .btn {
  margin-left: auto;
}

.ec-shot-picker .sp-hint {
  margin: 6px 0 8px;
  font-size: 11.5px;
  color: var(--text-3);
}

.sp-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sp-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.15s;
}

.sp-item:hover {
  border-color: rgb(165 180 252 / 45%);
  color: var(--text);
}

.sp-item.on {
  border-color: rgb(99 102 241 / 55%);
  background: var(--accent-weak);
  color: #a5b4fc;
}

.sp-item input {
  accent-color: var(--accent);
  cursor: pointer;
}

.sp-thumb {
  width: 30px;
  height: 30px;
  object-fit: cover;
  border-radius: 4px;
  background: var(--img-ph);
}

.sp-id {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rf {
  display: flex;
  flex-direction: column;
  gap: 9px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}

.rf .big {
  align-self: stretch;
  justify-content: center;
}

.rrow {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* 驳回/取消按钮尺寸由全局 .btn 管（桌面紧凑 / 触屏兜底） */

.warnline {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  font-size: 12.5px;
  color: var(--warn);
  line-height: 1.55;
}

.warnline .ic {
  flex: none;
  margin-top: 2px;
}

.ec-review :is(button, textarea, input, a):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* 对白最终审阅：待审成片与字幕入口 */
.ec-dlg {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.ec-dlg-video {
  width: 100%;
  max-height: 60vh;
  border-radius: 12px;
  background: #000;
  border: 1px solid var(--border-strong);
  object-fit: contain;
}

.ec-dlg-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

@media (max-width: 600px) {
  .thumbs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
