<script setup lang="ts">
/**
 * 从资产库选择素材加入画布。
 * 复用画布目标态已加载的图片 / 视频 / 音频 / 实体列表；点击卡片加入节点，右上角眼睛按钮预览。
 * 列表与筛选真源仍在画布目标态，本弹窗只做选择与加入。
 */
import { computed, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import { KIND_TEXT } from '../../lib/format'
import type { Asset, EntityItem } from '../../lib/types'
import type { CanvasViewState } from './use-canvas-view'

const props = defineProps<{
  cv: Pick<
    CanvasViewState,
    | 'palKind'
    | 'palette'
    | 'palEntities'
    | 'paletteLoading'
    | 'paletteErr'
    | 'ENT_KIND_TEXT'
    | 'onDropAsset'
    | 'onDropEntity'
    | 'boardRef'
    | 'openAssetPreview'
    | 'openEntityPreview'
    | 'loadPalette'
    | 'pickFiles'
  >
}>()
const emit = defineEmits<{ close: [] }>()
const cv = props.cv

type TabKey = 'image' | 'video' | 'audio' | 'entity'
const TABS: Array<{ key: TabKey; label: string; icon: string }> = [
  { key: 'image', label: '图片', icon: 'photo' },
  { key: 'video', label: '视频', icon: 'video' },
  { key: 'audio', label: '音频', icon: 'speaker-wave' },
  { key: 'entity', label: '主体', icon: 'users' },
]

const q = ref('')
const busyKey = ref<string | null>(null)
const added = ref(0)

const filteredAssets = computed(() => {
  const s = q.value.trim().toLowerCase()
  return s
    ? cv.palette.filter((a) => a.name.toLowerCase().includes(s))
    : cv.palette
})
const filteredEntities = computed(() => {
  const s = q.value.trim().toLowerCase()
  return s
    ? cv.palEntities.filter((e) => e.name.toLowerCase().includes(s))
    : cv.palEntities
})

function setTab(key: TabKey): void {
  if (cv.palKind === key) return
  q.value = ''
  cv.palKind = key
}

function dropPoint(): { x: number; y: number } {
  const base = cv.boardRef?.centerWorld() ?? { x: 200, y: 160 }
  const stagger = (added.value % 5) * 28
  return { x: base.x + stagger, y: base.y + stagger }
}

async function addAsset(a: Asset): Promise<void> {
  const key = `a:${a.id}`
  if (busyKey.value) return
  busyKey.value = key
  try {
    await cv.onDropAsset({ assetId: a.id, ...dropPoint() })
    added.value += 1
  } finally {
    busyKey.value = null
  }
}

async function addEntity(e: EntityItem): Promise<void> {
  const key = `e:${e.id}`
  if (busyKey.value) return
  busyKey.value = key
  try {
    await cv.onDropEntity({ entityId: e.id, ...dropPoint() })
    added.value += 1
  } finally {
    busyKey.value = null
  }
}

function retry(): void {
  void cv.loadPalette()
}

watch(
  () => cv.palKind,
  () => {
    q.value = ''
  },
)
</script>

<template>
  <Modal title="从资产库选择" :width="860" @close="emit('close')">
    <div class="cp-shell">
      <div class="cp-bar">
        <div class="cp-tabs" role="group" aria-label="素材类型">
          <button
            v-for="t in TABS"
            :key="t.key"
            type="button"
            class="cp-tab"
            :class="{ on: cv.palKind === t.key }"
            :aria-pressed="cv.palKind === t.key"
            @click="setTab(t.key)"
          >
            <Icon :name="t.icon" :size="14" />
            <span>{{ t.label }}</span>
          </button>
        </div>
        <label class="cp-search">
          <Icon name="search" :size="14" />
          <input
            v-model="q"
            type="search"
            placeholder="搜索名称"
            aria-label="搜索素材名称"
          />
        </label>
        <button
          type="button"
          class="btn sm cp-upload"
          title="从本机选择图片、视频或音频上传"
          @click="cv.pickFiles"
        >
          <Icon name="upload" :size="14" /> 本地上传
        </button>
      </div>

      <div class="cp-body">
        <div v-if="cv.paletteLoading" class="cp-state">
          <Icon name="clock" :size="15" /> 正在加载素材…
        </div>
        <div v-else-if="cv.paletteErr" class="cp-state bad" role="alert">
          <span class="cp-err">{{ cv.paletteErr }}</span>
          <button type="button" class="btn sm quiet" @click="retry">
            重试
          </button>
        </div>

        <template v-else-if="cv.palKind === 'entity'">
          <div v-if="!filteredEntities.length" class="cp-state">
            <Icon name="users" :size="22" />
            <span>{{
              q
                ? '没有匹配的主体'
                : '该项目暂无主体素材，可在「实体馆」页创建。'
            }}</span>
          </div>
          <div v-else class="cp-grid">
            <div v-for="e in filteredEntities" :key="e.id" class="cp-item">
              <button
                type="button"
                class="cp-card cp-entity"
                :disabled="busyKey != null"
                :class="{ busy: busyKey === `e:${e.id}` }"
                :title="`点击加入画布：${e.name}`"
                @click="addEntity(e)"
              >
                <span class="cp-media">
                  <img
                    v-if="e.refAssets[0]"
                    :src="e.refAssets[0].urls.thumb ?? e.refAssets[0].urls.file"
                    loading="lazy"
                    alt=""
                  />
                  <Icon v-else name="users" :size="24" />
                </span>
                <span class="cp-meta">
                  <span class="cp-name">{{ e.name }}</span>
                  <span class="cp-sub">
                    {{ cv.ENT_KIND_TEXT[e.kind] }} · {{ e.refAssetIds.length }}
                    张参考图
                  </span>
                </span>
                <span class="cp-add">
                  <Icon
                    :name="busyKey === `e:${e.id}` ? 'clock' : 'plus'"
                    :size="13"
                  />
                  {{
                    busyKey === `e:${e.id}`
                      ? '加入中'
                      : added
                        ? '继续加入'
                        : '加入画布'
                  }}
                </span>
              </button>
              <button
                type="button"
                class="cp-eye"
                title="预览主体参考图"
                aria-label="预览主体参考图"
                @click="cv.openEntityPreview(e)"
              >
                <Icon name="eye" :size="14" />
              </button>
            </div>
          </div>
        </template>

        <template v-else>
          <div v-if="!filteredAssets.length" class="cp-state">
            <Icon
              :name="cv.palKind === 'audio' ? 'speaker-wave' : 'photo'"
              :size="22"
            />
            <span>{{
              q
                ? '没有匹配的素材'
                : '该项目暂无此类素材，可本地上传，或从流水线抽屉送入画布。'
            }}</span>
          </div>
          <div v-else class="cp-grid">
            <div v-for="a in filteredAssets" :key="a.id" class="cp-item">
              <button
                type="button"
                class="cp-card"
                :disabled="busyKey != null"
                :class="{ busy: busyKey === `a:${a.id}` }"
                :title="`点击加入画布：${a.name}`"
                @click="addAsset(a)"
              >
                <span class="cp-media">
                  <img
                    v-if="a.urls.thumb || a.kind === 'image'"
                    :src="a.urls.thumb ?? a.urls.file"
                    loading="lazy"
                    alt=""
                  />
                  <Icon
                    v-else
                    :name="
                      a.kind === 'video'
                        ? 'video'
                        : a.kind === 'audio'
                          ? 'speaker-wave'
                          : 'file'
                    "
                    :size="24"
                  />
                </span>
                <span class="cp-meta">
                  <span class="cp-name">{{ a.name }}</span>
                  <span class="cp-sub">{{ KIND_TEXT[a.kind] ?? a.kind }}</span>
                </span>
                <span class="cp-add">
                  <Icon
                    :name="busyKey === `a:${a.id}` ? 'clock' : 'plus'"
                    :size="13"
                  />
                  {{
                    busyKey === `a:${a.id}`
                      ? '加入中'
                      : added
                        ? '继续加入'
                        : '加入画布'
                  }}
                </span>
              </button>
              <button
                type="button"
                class="cp-eye"
                title="预览素材"
                aria-label="预览素材"
                @click="cv.openAssetPreview(a)"
              >
                <Icon name="eye" :size="14" />
              </button>
            </div>
          </div>
        </template>
      </div>

      <div class="cp-foot">
        <span class="cp-foot-note" role="status">
          {{
            added > 0
              ? `已加入 ${added} 个节点，可继续选择或点完成返回画布`
              : '点击卡片加入画布，右上角眼睛按钮可预览素材'
          }}
        </span>
        <button type="button" class="btn" @click="emit('close')">完成</button>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
.cp-shell {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cp-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cp-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--code-bg);
}

.cp-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cp-tab:hover {
  background: var(--hover);
  color: var(--text);
}

.cp-tab.on {
  background: var(--accent-weak);
  color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent);
}

.cp-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 180px;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--text-3);
}

.cp-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent);
}

.cp-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
}

.cp-search input::placeholder {
  color: var(--text-3);
}

.cp-upload {
  flex: none;
  min-height: 36px;
  font-family: inherit;
  white-space: nowrap;
}

.cp-body {
  min-height: 240px;
  max-height: 52vh;
  overflow-y: auto;
  padding: 2px;
}

.cp-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 220px;
  padding: 20px;
  color: var(--text-3);
  font-size: 12.5px;
  text-align: center;
  line-height: 1.6;
}

.cp-state.bad {
  color: var(--bad);
}

.cp-err {
  word-break: break-word;
}

.cp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(152px, 1fr));
  gap: 10px;
}

.cp-item {
  position: relative;
  min-width: 0;
}

.cp-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 100%;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--panel-2);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.cp-card:hover:not(:disabled),
.cp-card:focus-visible {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--raised);
}

.cp-card:disabled {
  cursor: wait;
  opacity: 0.7;
}

.cp-card.busy {
  cursor: progress;
}

.cp-media {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 104px;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-3);
}

.cp-media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cp-entity .cp-media img {
  object-fit: contain;
}

.cp-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 0 2px;
}

.cp-name {
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.cp-sub {
  overflow: hidden;
  color: var(--text-3);
  font-size: 10.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.cp-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  margin: 0 2px 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--text-2);
  font-size: 11px;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.cp-card:hover:not(:disabled) .cp-add,
.cp-card:focus-visible .cp-add,
.cp-card.busy .cp-add {
  opacity: 1;
}

.cp-eye {
  position: absolute;
  top: 10px;
  right: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--panel) 88%, transparent);
  color: var(--text-2);
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cp-eye:hover {
  background: var(--raised);
  color: var(--text);
}

.cp-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.cp-foot-note {
  margin-right: auto;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.5;
}

@media (hover: none) {
  .cp-add {
    opacity: 1;
  }
}

@media (pointer: coarse) {
  .cp-tab,
  .cp-upload {
    min-height: 44px;
  }

  .cp-card {
    min-height: 44px;
  }

  .cp-eye {
    width: 44px;
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cp-tab,
  .cp-card,
  .cp-add,
  .cp-eye {
    transition: none;
  }
}
</style>
