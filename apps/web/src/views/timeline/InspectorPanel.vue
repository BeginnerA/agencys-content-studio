<script setup lang="ts">
/**
 * 片段属性面板：按轨类型展示可编辑字段（音频音量/淡入淡出、文字文本与样式、
 * 叠加变换、视频转场）以及起点/时长的时间约束输入。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type {
  Asset,
  EditClip,
  EditTextStyle,
  EditTrack,
  EditTransform,
} from '../../lib/types'
import { clipDur, clampMoveStart, snapSec, trimEndTarget } from './timeline-ops'

const props = defineProps<{
  track: EditTrack | null
  clip: EditClip | null
  asset: Asset | null
  fps: number
  canvasWidth: number
  canvasHeight: number
}>()

const emit = defineEmits<{
  updateProps: [patch: Partial<EditClip>]
  split: []
  deleteClip: []
  copy: []
}>()

const locked = computed(() => !!props.track?.locked)
const transitionTypes = [
  'fade',
  'fadeblack',
  'slideleft',
  'slideright',
  'dissolve',
]

function readNum(ev: Event): number | null {
  const raw = (ev.target as HTMLInputElement).value
  if (raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

function setStart(ev: Event): void {
  const n = readNum(ev)
  const track = props.track
  const clip = props.clip
  if (n === null || !track || !clip || locked.value) return
  const startSec = clampMoveStart(
    track,
    clip.id,
    snapSec(n, props.fps),
    props.fps,
  )
  emit('updateProps', { startSec })
}

function setDuration(ev: Event): void {
  const n = readNum(ev)
  const track = props.track
  const clip = props.clip
  if (n === null || !track || !clip || locked.value || n <= 0) return
  const target = trimEndTarget(track, clip.id, clip.startSec + n, props.fps)
  if (target)
    emit('updateProps', {
      startSec: target.startSec,
      inSec: target.inSec,
      outSec: target.outSec,
    })
}

function setVolume(ev: Event): void {
  const n = readNum(ev)
  if (n === null || locked.value) return
  emit('updateProps', {
    volume: Math.max(0, Math.min(2, Math.round(n * 100) / 100)),
  })
}

function setFade(field: 'fadeInSec' | 'fadeOutSec', ev: Event): void {
  const n = readNum(ev)
  if (locked.value) return
  emit('updateProps', {
    [field]: n === null ? undefined : Math.max(0, Math.min(600, n)),
  })
}

function setText(ev: Event): void {
  if (locked.value) return
  emit('updateProps', { text: (ev.target as HTMLTextAreaElement).value })
}

function patchStyle(patch: Partial<EditTextStyle>): void {
  if (locked.value || !props.clip) return
  emit('updateProps', { style: { ...(props.clip.style ?? {}), ...patch } })
}

function onFontSize(ev: Event): void {
  const n = readNum(ev)
  patchStyle({
    fontSize:
      n === null ? undefined : Math.max(8, Math.min(500, Math.round(n))),
  })
}

function onOutlineWidth(ev: Event): void {
  const n = readNum(ev)
  patchStyle({
    outlineWidth: n === null ? undefined : Math.max(0, Math.min(20, n)),
  })
}

function setTransitionType(ev: Event): void {
  if (locked.value || !props.clip) return
  const type = (ev.target as HTMLSelectElement).value
  if (!type) {
    emit('updateProps', { transition: undefined })
    return
  }
  const durSec = props.clip.transition?.durSec ?? 0.5
  emit('updateProps', { transition: { type, durSec } })
}

function setTransitionDur(ev: Event): void {
  const n = readNum(ev)
  if (n === null || locked.value || !props.clip?.transition) return
  emit('updateProps', {
    transition: {
      ...props.clip.transition,
      durSec: Math.max(0.04, Math.min(10, Math.round(n * 100) / 100)),
    },
  })
}

function enableTransform(): void {
  if (locked.value) return
  const transform: EditTransform = {
    x: Math.round(props.canvasWidth * 0.6),
    y: Math.round(props.canvasHeight * 0.6),
    w: Math.max(16, Math.round(props.canvasWidth * 0.35)),
    h: Math.max(16, Math.round(props.canvasHeight * 0.35)),
    opacity: 1,
  }
  emit('updateProps', { transform })
}

function patchTransform(patch: Partial<EditTransform>): void {
  if (locked.value || !props.clip?.transform) return
  emit('updateProps', { transform: { ...props.clip.transform, ...patch } })
}

function onTransformNum(
  field: keyof EditTransform,
  ev: Event,
  min?: number,
  max?: number,
): void {
  const n = readNum(ev)
  if (n === null) return
  let v = n
  if (min !== undefined) v = Math.max(min, v)
  if (max !== undefined) v = Math.min(max, v)
  patchTransform({ [field]: v })
}
</script>

<template>
  <aside class="inspector panel">
    <template v-if="clip && track">
      <div class="insp-head">
        <Icon
          :name="
            track.kind === 'audio'
              ? 'music'
              : track.kind === 'text'
                ? 'doc'
                : track.kind === 'overlay'
                  ? 'layers'
                  : 'video'
          "
          :size="14"
        />
        <span class="insp-title">{{ track.name }}</span>
        <span class="muted insp-id">{{ clip.id }}</span>
      </div>
      <div v-if="locked" class="insp-locked">该轨道已锁定，解锁后可编辑</div>

      <div class="insp-section">
        <div class="insp-label">时间</div>
        <label class="insp-field">
          <span>起点（秒）</span>
          <input
            type="number"
            step="0.04"
            min="0"
            :disabled="locked"
            :value="clip.startSec"
            @change="setStart"
          />
        </label>
        <label class="insp-field">
          <span>时长（秒）</span>
          <input
            type="number"
            step="0.04"
            min="0.04"
            :disabled="locked"
            :value="Number(clipDur(clip).toFixed(3))"
            @change="setDuration"
          />
        </label>
        <div class="muted insp-hint">
          素材入点 {{ clip.inSec.toFixed(2) }}s → 出点
          {{ clip.outSec.toFixed(2) }}s（帧率 {{ fps }}，时间会自动对齐到帧）
        </div>
        <div v-if="asset" class="muted insp-hint">
          素材：{{ asset.name }}（{{ asset.kind }}）
        </div>
      </div>

      <div class="insp-section">
        <div class="insp-label">操作</div>
        <div class="insp-actions">
          <button
            type="button"
            class="btn sm"
            :disabled="locked"
            title="在播放头处拆分所选片段"
            @click="emit('split')"
          >
            <Icon name="crop" :size="12" /> 拆分
          </button>
          <button type="button" class="btn sm" @click="emit('copy')">
            <Icon name="copy" :size="12" /> 复制
          </button>
          <button
            type="button"
            class="btn sm danger"
            :disabled="locked"
            @click="emit('deleteClip')"
          >
            <Icon name="trash" :size="12" /> 删除
          </button>
        </div>
      </div>

      <template v-if="track.kind === 'audio'">
        <div class="insp-section">
          <div class="insp-label">音频</div>
          <label class="insp-field">
            <span>音量（0–2）</span>
            <input
              type="number"
              step="0.05"
              min="0"
              max="2"
              :disabled="locked"
              :value="clip.volume ?? 1"
              @change="setVolume"
            />
          </label>
          <label class="insp-field">
            <span>淡入（秒）</span>
            <input
              type="number"
              step="0.1"
              min="0"
              :disabled="locked"
              :value="clip.fadeInSec ?? ''"
              placeholder="0"
              @change="setFade('fadeInSec', $event)"
            />
          </label>
          <label class="insp-field">
            <span>淡出（秒）</span>
            <input
              type="number"
              step="0.1"
              min="0"
              :disabled="locked"
              :value="clip.fadeOutSec ?? ''"
              placeholder="0"
              @change="setFade('fadeOutSec', $event)"
            />
          </label>
        </div>
      </template>

      <template v-if="track.kind === 'text'">
        <div class="insp-section">
          <div class="insp-label">文字</div>
          <textarea
            class="insp-textarea"
            rows="3"
            maxlength="2000"
            :disabled="locked"
            :value="clip.text ?? ''"
            placeholder="字幕文字"
            @change="setText"
          />
          <label class="insp-field">
            <span>字号（px，空=自动）</span>
            <input
              type="number"
              min="8"
              max="500"
              :disabled="locked"
              :value="clip.style?.fontSize ?? ''"
              placeholder="自动"
              @change="onFontSize"
            />
          </label>
          <div class="insp-two">
            <label class="insp-field">
              <span>文字颜色</span>
              <input
                type="color"
                :disabled="locked"
                :value="clip.style?.color ?? '#ffffff'"
                @change="
                  patchStyle({
                    color: ($event.target as HTMLInputElement).value,
                  })
                "
              />
            </label>
            <label class="insp-field">
              <span>描边颜色</span>
              <input
                type="color"
                :disabled="locked"
                :value="clip.style?.outlineColor ?? '#000000'"
                @change="
                  patchStyle({
                    outlineColor: ($event.target as HTMLInputElement).value,
                  })
                "
              />
            </label>
          </div>
          <div class="insp-two">
            <label class="insp-field">
              <span>描边宽度</span>
              <input
                type="number"
                min="0"
                max="20"
                step="0.5"
                :disabled="locked"
                :value="clip.style?.outlineWidth ?? ''"
                placeholder="自动"
                @change="onOutlineWidth"
              />
            </label>
            <label class="insp-field">
              <span>位置</span>
              <select
                :disabled="locked"
                :value="clip.style?.align ?? 'bottom'"
                @change="
                  patchStyle({
                    align: ($event.target as HTMLSelectElement)
                      .value as EditTextStyle['align'],
                  })
                "
              >
                <option value="bottom">底部</option>
                <option value="center">居中</option>
                <option value="top">顶部</option>
              </select>
            </label>
          </div>
        </div>
      </template>

      <template v-if="track.kind === 'overlay'">
        <div class="insp-section">
          <div class="insp-label">画中画变换</div>
          <template v-if="clip.transform">
            <div class="insp-two">
              <label class="insp-field">
                <span>X（px）</span>
                <input
                  type="number"
                  :disabled="locked"
                  :value="clip.transform.x"
                  @change="onTransformNum('x', $event)"
                />
              </label>
              <label class="insp-field">
                <span>Y（px）</span>
                <input
                  type="number"
                  :disabled="locked"
                  :value="clip.transform.y"
                  @change="onTransformNum('y', $event)"
                />
              </label>
            </div>
            <div class="insp-two">
              <label class="insp-field">
                <span>宽（px）</span>
                <input
                  type="number"
                  min="1"
                  :disabled="locked"
                  :value="clip.transform.w"
                  @change="onTransformNum('w', $event, 1)"
                />
              </label>
              <label class="insp-field">
                <span>高（px）</span>
                <input
                  type="number"
                  min="1"
                  :disabled="locked"
                  :value="clip.transform.h"
                  @change="onTransformNum('h', $event, 1)"
                />
              </label>
            </div>
            <label class="insp-field">
              <span>不透明度</span>
              <input
                type="number"
                min="0"
                max="1"
                step="0.05"
                :disabled="locked"
                :value="clip.transform.opacity"
                @change="onTransformNum('opacity', $event, 0, 1)"
              />
            </label>
            <button
              type="button"
              class="btn sm"
              :disabled="locked"
              @click="emit('updateProps', { transform: undefined })"
            >
              取消变换（铺满画幅）
            </button>
          </template>
          <template v-else>
            <div class="muted insp-hint">
              当前铺满画幅；启用变换后可设置位置与大小叠加。
            </div>
            <button
              type="button"
              class="btn sm"
              :disabled="locked"
              @click="enableTransform"
            >
              <Icon name="crop" :size="12" /> 启用画中画变换
            </button>
          </template>
        </div>
      </template>

      <template v-if="track.kind === 'video'">
        <div class="insp-section">
          <div class="insp-label">转场（片段起点边界）</div>
          <div class="insp-two">
            <label class="insp-field">
              <span>类型</span>
              <select
                :disabled="locked"
                :value="clip.transition?.type ?? ''"
                @change="setTransitionType"
              >
                <option value="">无</option>
                <option v-for="tt in transitionTypes" :key="tt" :value="tt">
                  {{ tt }}
                </option>
              </select>
            </label>
            <label class="insp-field">
              <span>时长（秒）</span>
              <input
                type="number"
                min="0.04"
                max="10"
                step="0.1"
                :disabled="locked || !clip.transition"
                :value="clip.transition?.durSec ?? 0.5"
                @change="setTransitionDur"
              />
            </label>
          </div>
          <div class="muted insp-hint">
            基础转场：前段末尾淡出、本段开头淡入（黑场过渡）。
          </div>
        </div>
      </template>
    </template>

    <template v-else>
      <div class="insp-head">
        <Icon name="info" :size="14" />
        <span class="insp-title">未选中片段</span>
      </div>
      <div class="muted insp-help">
        <p>点击时间轴片段可编辑属性；拖动片段移动，拉左右边缘裁剪。</p>
        <p>
          播放头位置可设置起点：空格播放/暂停，<kbd>Ctrl</kbd>+<kbd>Z</kbd>
          撤销，<kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd> 复制粘贴，<kbd
            >Delete</kbd
          >
          删除。
        </p>
        <p>
          轨道头可改名、静音、锁定；「素材」把项目资产加入该轨，「文字」新建字幕片段。
        </p>
      </div>
    </template>
  </aside>
</template>
