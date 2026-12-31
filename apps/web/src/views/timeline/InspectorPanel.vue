<script setup lang="ts">
/**
 * 片段属性面板：按轨类型展示可编辑字段（音频音量/淡入淡出、文字文本与样式、
 * 叠加变换、视频转场）以及起点/时长的时间约束输入。
 */
import { computed } from 'vue'
import ColorField from '../../components/common/ColorField.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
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
type TextAlign = NonNullable<EditTextStyle['align']>
const ALIGN_OPTIONS: Array<{ value: TextAlign; label: string }> = [
  { value: 'bottom', label: '底部' },
  { value: 'center', label: '居中' },
  { value: 'top', label: '顶部' },
]
const TRANSITION_TYPE_OPTIONS = [
  { value: '', label: '无' },
  ...transitionTypes.map((tt) => ({ value: tt, label: tt })),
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

function setTransitionType(value: string): void {
  if (locked.value || !props.clip) return
  if (!value) {
    emit('updateProps', { transition: undefined })
    return
  }
  const durSec = props.clip.transition?.durSec ?? 0.5
  emit('updateProps', { transition: { type: value, durSec } })
}

function setAlign(value: TextAlign): void {
  if (locked.value || !props.clip) return
  const style = { ...(props.clip.style ?? {}) }
  delete style.x
  delete style.y
  style.align = value
  emit('updateProps', { style })
}

const textHasFreePos = computed(() => {
  const st = props.clip?.style
  return st?.x !== undefined || st?.y !== undefined
})

function alignRatio(align?: EditTextStyle['align']): number {
  if (align === 'top') return 0.06
  if (align === 'center') return 0.5
  return 0.94
}

const textPosX = computed(() => Math.round((props.clip?.style?.x ?? 0.5) * 100))
const textPosY = computed(() =>
  Math.round(
    (props.clip?.style?.y ?? alignRatio(props.clip?.style?.align)) * 100,
  ),
)

function onPosNum(axis: 'x' | 'y', ev: Event): void {
  const n = readNum(ev)
  if (n === null || locked.value || !props.clip) return
  const v = Math.max(0, Math.min(1, Math.round(n) / 100))
  const st = props.clip.style ?? {}
  const x = axis === 'x' ? v : (st.x ?? 0.5)
  const y = axis === 'y' ? v : (st.y ?? alignRatio(st.align))
  patchStyle({ x, y })
}

function clearPos(): void {
  if (locked.value || !props.clip) return
  const style = { ...(props.clip.style ?? {}) }
  delete style.x
  delete style.y
  emit('updateProps', { style })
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

      <template v-if="track.kind === 'text'">
        <div class="insp-section">
          <div class="insp-label">内容</div>
          <textarea
            class="insp-textarea"
            rows="3"
            maxlength="2000"
            :disabled="locked"
            :value="clip.text ?? ''"
            placeholder="字幕文字"
            @change="setText"
          />
          <div class="muted insp-hint">
            在预览画面里直接拖动文字可自由摆位，拖四角圆柄可缩放字号。
          </div>
        </div>
        <div class="insp-section">
          <div class="insp-label">排版</div>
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
            <!-- 取色只认收尾那一枚 change：这里的每次写入都要存一份整篇文档快照进撤销栈，
                 拖拽过程实时上抛会把 100 格历史灌满 -->
            <label class="insp-field">
              <span>文字颜色</span>
              <ColorField
                :model-value="clip.style?.color ?? '#ffffff'"
                :disabled="locked"
                aria-label="文字颜色"
                @change="patchStyle({ color: $event })"
              />
            </label>
            <label class="insp-field">
              <span>描边颜色</span>
              <ColorField
                :model-value="clip.style?.outlineColor ?? '#000000'"
                :disabled="locked"
                aria-label="描边颜色"
                @change="patchStyle({ outlineColor: $event })"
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
              <span>默认对齐</span>
              <Select
                :model-value="clip.style?.align ?? 'bottom'"
                :options="ALIGN_OPTIONS"
                :disabled="locked"
                @change="setAlign"
              />
            </label>
          </div>
          <div class="insp-two">
            <label class="insp-field">
              <span>位置 X（%）</span>
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                :disabled="locked"
                :value="textPosX"
                @change="onPosNum('x', $event)"
              />
            </label>
            <label class="insp-field">
              <span>位置 Y（%）</span>
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                :disabled="locked"
                :value="textPosY"
                @change="onPosNum('y', $event)"
              />
            </label>
          </div>
          <div class="insp-actions">
            <button
              type="button"
              class="btn sm"
              :disabled="locked || !textHasFreePos"
              title="回到按对齐方式摆放的位置"
              @click="clearPos"
            >
              <Icon name="refresh" :size="12" /> 重置为对齐位置
            </button>
          </div>
        </div>
      </template>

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
              <Select
                :model-value="clip.transition?.type ?? ''"
                :options="TRANSITION_TYPE_OPTIONS"
                :disabled="locked"
                @change="setTransitionType"
              />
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
      <div class="insp-empty">
        <span class="insp-empty-ic"><Icon name="sliders" :size="26" /></span>
        <div class="insp-empty-title">这里还是空的</div>
        <div class="insp-empty-sub">点击时间轴上的元素，编辑它的属性</div>
      </div>
    </template>
  </aside>
</template>
