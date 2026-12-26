<script setup lang="ts">
/**
 * 剪辑阶段镜头序列轨：按分镜顺序横向排列镜头卡（缩略图 / 时长 / 画面提示词 / 台词），
 * 镜头之间标注当前转场（硬切或效果 + 时长），每镜提供音效绑定入口。
 * 只读分镜序列，不做拖拽重排与多轨自由编辑（重排在分镜阶段）。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { TRANSITIONS } from '../../components/shot/board/internals'
import type {
  Asset,
  ComposeTransition,
  ShotBoardShot,
  ShotVersion,
} from '../../lib/types'

const props = defineProps<{
  shots: ShotBoardShot[]
  transition: ComposeTransition
  transitionDuration: number
  sfxMap: Record<string, Asset>
  active: boolean
  easyChain: boolean
  canOperate: boolean
}>()

const emit = defineEmits<{ 'open-sfx': [shotId: string] }>()

const transitionLabel = computed(() => {
  if (props.transition === 'none') return '硬切'
  return TRANSITIONS.find((t) => t.value === props.transition)?.label ?? '转场'
})

const sfxTitle = computed(() => {
  if (!props.canOperate) return '当前运行状态不可编辑镜头音效'
  if (props.easyChain)
    return '轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作'
  if (props.active) return 'run 执行中，完成后再设置镜头音效'
  return '为该镜绑定 / 更换 / 移除音效（重新合成后生效）'
})

function selectedVersion(s: ShotBoardShot): ShotVersion | null {
  const vs = s.versions
  if (!vs.length) return null
  return vs.find((v) => v.id === s.selectedAssetId) ?? vs[vs.length - 1]!
}

function thumbUrl(s: ShotBoardShot): string {
  const v = selectedVersion(s)
  return v?.urls.thumb || v?.urls.file || ''
}

function shotDuration(s: ShotBoardShot): number | null {
  if (typeof s.duration === 'number' && s.duration > 0) return s.duration
  for (const k of ['duration_sec', 'duration']) {
    const v = s.raw[k]
    if (typeof v === 'number' && v > 0) return v
  }
  return null
}

function fmtDur(sec: number): string {
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1)
}

function shotDurLabel(s: ShotBoardShot): string {
  const d = shotDuration(s)
  return d == null ? '' : `${fmtDur(d)}s`
}

function lineText(s: ShotBoardShot): string {
  const l = s.raw['lines']
  if (typeof l === 'string') return l
  if (!Array.isArray(l)) return ''
  const parts: string[] = []
  for (const it of l) {
    if (typeof it === 'string') parts.push(it)
    else if (it && typeof it === 'object') {
      const t = (it as Record<string, unknown>)['text']
      if (typeof t === 'string') parts.push(t)
    }
  }
  return parts.join(' / ')
}
</script>

<template>
  <section class="panel tr-card">
    <div class="tr-head">
      <div class="tr-title">
        <h2><Icon name="film" :size="15" /> 镜头序列轨</h2>
        <span class="badge">{{ shots.length }} 镜</span>
        <span class="muted tr-sub">转场：{{ transitionLabel }}</span>
      </div>
      <span class="muted tr-sub"
        >按分镜顺序合成；重排 / 增删镜头请去分镜阶段</span
      >
    </div>

    <div v-if="!shots.length" class="tr-empty">
      <Icon name="film" :size="18" />
      <div>
        <strong>未读取到镜头序列</strong>
        <p class="muted">
          该运行没有带镜头输入的工作台步骤，或分镜尚未生成；镜头序列来自分镜阶段的产出。
        </p>
      </div>
    </div>

    <div v-else class="tr-scroll">
      <div class="tr-row">
        <template v-for="(sh, i) in shots" :key="sh.shotId">
          <div
            v-if="i > 0"
            class="tr-mark"
            :class="{ hard: transition === 'none' }"
            :title="
              transition === 'none'
                ? '硬切：无转场效果'
                : `${transitionLabel}（${transitionDuration}s）`
            "
          >
            <Icon name="flow" :size="12" />
            <span>{{ transitionLabel }}</span>
            <span v-if="transition !== 'none'" class="mono">
              {{ transitionDuration }}s
            </span>
          </div>

          <article class="tr-shot">
            <div class="tr-thumb">
              <img
                v-if="thumbUrl(sh)"
                :src="thumbUrl(sh)"
                :alt="`第 ${i + 1} 镜`"
                loading="lazy"
              />
              <span v-else class="tr-noimg">
                <Icon name="photo" :size="16" /> 无画面
              </span>
              <span class="tr-no">{{ i + 1 }}</span>
              <span v-if="shotDurLabel(sh)" class="tr-dur mono">
                {{ shotDurLabel(sh) }}
              </span>
            </div>

            <p
              class="tr-prompt"
              :title="sh.motionPrompt || sh.imagePrompt || ''"
            >
              {{
                sh.motionPrompt || sh.imagePrompt || '未填写画面 / 运动提示词'
              }}
            </p>
            <p v-if="lineText(sh)" class="tr-line" :title="lineText(sh)">
              「{{ lineText(sh) }}」
            </p>

            <button
              type="button"
              class="tr-sfx"
              :class="{ bound: !!sfxMap[sh.shotId] }"
              :disabled="!canOperate"
              :title="sfxTitle"
              @click="emit('open-sfx', sh.shotId)"
            >
              <Icon name="music" :size="12" />
              <span class="tr-sfx-t">
                {{
                  sfxMap[sh.shotId]
                    ? `音效：${sfxMap[sh.shotId]!.name}`
                    : '绑定音效'
                }}
              </span>
            </button>
          </article>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tr-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
}

.tr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  flex-wrap: wrap;
}

.tr-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.tr-title h2 {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 15px;
}

.tr-sub {
  font-size: 11.5px;
}

.tr-empty {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  color: var(--text-2);
}

.tr-empty strong {
  display: block;
  margin-bottom: 3px;
  color: var(--text);
  font-size: 13px;
}

.tr-empty p {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
}

.tr-scroll {
  overflow-x: auto;
  padding-bottom: 4px;
}

.tr-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  width: max-content;
  min-width: 100%;
}

.tr-mark {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  flex: none;
  width: 56px;
  padding: 6px 2px;
  color: var(--accent);
  font-size: 10.5px;
  text-align: center;
  line-height: 1.2;
}

.tr-mark.hard {
  color: var(--text-3);
}

.tr-mark .mono {
  font-size: 10px;
  color: var(--text-3);
}

.tr-shot {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
  width: 168px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.tr-thumb {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 9 / 16;
  max-height: 210px;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
}

.tr-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tr-noimg {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  color: var(--text-3);
  font-size: 11px;
}

.tr-no {
  position: absolute;
  top: 5px;
  left: 5px;
  display: grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgb(8 12 22 / 78%);
  border: 1px solid rgb(148 163 184 / 30%);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}

.tr-dur {
  position: absolute;
  right: 5px;
  bottom: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgb(8 12 22 / 78%);
  border: 1px solid rgb(148 163 184 / 30%);
  color: #fff;
  font-size: 10.5px;
}

.tr-prompt {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-2);
  font-size: 11.5px;
  line-height: 1.5;
  min-height: 52px;
}

.tr-line {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
  font-size: 11.5px;
}

.tr-sfx {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  color: var(--text-2);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.tr-sfx:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--border-strong);
  color: var(--text);
}

.tr-sfx.bound {
  border-color: rgb(99 102 241 / 50%);
  background: var(--accent-weak);
  color: var(--text);
}

.tr-sfx:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tr-sfx:focus-visible {
  outline: 2px solid var(--accent-h);
  outline-offset: 1px;
}

.tr-sfx-t {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (pointer: coarse), (max-width: 600px) {
  .tr-sfx {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tr-sfx {
    transition: none;
  }
}
</style>
