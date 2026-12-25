<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { pickSelectedVersion } from './selected-version'
import { shotLabel } from './shot-utils'
import type { WorkspaceDetail } from '../../lib/types'

const props = defineProps<{
  detail: WorkspaceDetail | null
  selectedVersionId: number | null
  focusShotId?: string | null
}>()

const emit = defineEmits<{
  (e: 'focus-shot', shotId: string): void
}>()

const version = computed(() =>
  pickSelectedVersion(props.detail, props.selectedVersionId),
)
const manifest = computed(() => version.value?.manifest ?? {})
const assets = computed(() => manifest.value.assets ?? [])
const shots = computed(() => manifest.value.shots ?? [])
const primaryId = computed(
  () =>
    manifest.value.primary_asset_id ??
    version.value?.assetIds[0] ??
    assets.value[0]?.id ??
    null,
)
const primaryAsset = computed(
  () => assets.value.find((a) => a.id === primaryId.value) ?? null,
)
const primaryKind = computed(() => {
  if (primaryAsset.value) return primaryAsset.value.kind
  if (shots.value.length > 0) return 'image'
  return ''
})
const fileUrl = computed(() =>
  primaryId.value ? `/api/v1/assets/${primaryId.value}/file` : '',
)

const KIND_LABELS: Record<string, string> = {
  video: '视频',
  image: '图片',
  audio: '音频',
}
const kindLabel = computed(
  () => KIND_LABELS[primaryKind.value] ?? primaryKind.value,
)
</script>

<template>
  <div class="stage-body">
    <div v-if="!version" class="stage-empty">
      <span class="se-ic"><Icon name="film" :size="22" /></span>
      <p class="se-t">成片会显示在这里</p>
      <p class="se-s">
        在下方的输入框描述你想做的视频；助手生成后会实时更新预览、分镜与版本。
      </p>
    </div>

    <template v-else>
      <div class="viewport" :class="{ has: !!primaryId }">
        <video
          v-if="primaryId && primaryKind === 'video'"
          :key="primaryId"
          class="media"
          :src="fileUrl"
          controls
          playsinline
          preload="metadata"
        />
        <img
          v-else-if="primaryId && primaryKind === 'image'"
          :key="primaryId"
          class="media"
          :src="fileUrl"
          alt="成片预览"
        />
        <div v-else class="media-fallback">
          <Icon name="file" :size="26" />
          <p class="muted">
            该版本没有可播放的画面，可在右侧资产列表查看文本产物。
          </p>
        </div>

        <div v-if="primaryId" class="vp-badges">
          <span class="vp-pill mono">v{{ version.versionNo }} · 已生成</span>
          <span v-if="kindLabel" class="vp-pill">{{ kindLabel }}</span>
        </div>
      </div>

      <div v-if="shots.length" class="shots-strip">
        <div class="ss-head">
          <h3>分镜（{{ shots.length }}）</h3>
          <span class="ss-sub">版本 v{{ version.versionNo }}</span>
        </div>
        <div class="ss-track" role="list">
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
  </div>
</template>

<style scoped src="./shot-tint.css"></style>

<style scoped>
.stage-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 12px 8px;
  overflow: hidden;
}

.stage-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 24px 26px;
  border-radius: 12px;
  border: 1px dashed var(--border-strong);
  background:
    radial-gradient(
      80% 80% at 50% 0%,
      color-mix(in srgb, var(--accent) 12%, transparent),
      transparent 70%
    ),
    color-mix(in srgb, var(--code-bg) 55%, transparent);
}

.se-ic {
  width: 46px;
  height: 46px;
  border-radius: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-weak);
  color: var(--accent-h);
  margin-bottom: 4px;
}

.se-t {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text);
}

.se-s {
  margin: 0;
  max-width: 330px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-3);
}

.viewport {
  position: relative;
  flex: 1;
  min-height: 150px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background:
    radial-gradient(
      90% 70% at 50% 0%,
      color-mix(in srgb, var(--accent) 10%, transparent),
      transparent 65%
    ),
    var(--code-bg);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.media {
  display: block;
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: contain;
  background: var(--bg);
}

.media-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 30px 24px;
  color: var(--text-3);
}

.media-fallback p {
  margin: 0;
  text-align: center;
  font-size: 12.5px;
  line-height: 1.65;
  max-width: 280px;
}

.vp-badges {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
}

.vp-pill {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--code-bg) 76%, transparent);
  border: 1px solid var(--border-strong);
  color: var(--text);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  backdrop-filter: blur(6px);
}

.vp-pill.mono {
  letter-spacing: 0.02em;
}

/* ---------- 分镜条 ---------- */
.shots-strip {
  flex: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ss-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 0 2px;
}

.ss-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.ss-sub {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3);
}

.ss-track {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 2px 2px 8px;
  scrollbar-width: thin;
}

.ss-card {
  flex: none;
  width: 112px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease-out,
    background 0.16s ease-out;
}

.ss-card:hover {
  border-color: var(--border-strong);
  background: var(--hover);
}

.ss-card.sel {
  border-color: color-mix(in srgb, var(--warn) 65%, transparent);
  background: color-mix(in srgb, var(--warn) 8%, transparent);
}

.ss-thumb {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  width: 100%;
  aspect-ratio: 16 / 10;
  padding: 6px;
  border-radius: 8px;
  border: 1px solid var(--border);
  overflow: hidden;
}

.ss-no {
  padding: 1px 5px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--code-bg) 70%, transparent);
  color: var(--text);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.5;
}

.ss-dur {
  padding: 1px 5px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--code-bg) 70%, transparent);
  color: var(--text-2);
  font-size: 10px;
  line-height: 1.5;
}

.ss-cap {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 0 2px;
  min-width: 0;
}

.ss-name {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ss-meta {
  font-size: 10.5px;
  color: var(--text-3);
}

@media (max-height: 720px) {
  .stage-body {
    gap: 8px;
    padding: 8px 10px 6px;
  }

  .viewport {
    min-height: 120px;
  }

  .ss-head {
    display: none;
  }

  .ss-card {
    width: 84px;
  }

  /* 镜号与时长已经画在缩略图上，矮屏不必再占两行文字 */
  .ss-cap {
    display: none;
  }

  .ss-track {
    padding: 2px 2px 4px;
  }
}

/* 自然文档流档（查询容器 wsw 在 detail.css 的 .ws-shell 上声明，界值与页面改单栏那条同值）：
   栏高由内容决定，画面按画幅自己站。高度上限要压在媒体上而不是容器上——压在容器上时容器高度
   是自动值，子元素的 height:100% 退化成按画幅算出的原始高，比容器高出的那截会被裁掉 */
@container wsw (max-width: 899px) {
  .viewport {
    flex: none;
    min-height: 220px;
  }

  .media {
    width: auto;
    max-width: 100%;
    height: auto;
    max-height: 62vh;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ss-card {
    transition: none;
  }
}
</style>
