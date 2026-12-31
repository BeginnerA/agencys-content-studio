<script setup lang="ts">
/**
 * 合成设置 · 字幕样式节（自 ComposeSettingsModal.vue 原样搬出）：
 * run 级 brand.subtitle 覆盖（开关 + 9 字段表单）；状态真源在本组件，
 * 初值经 subtitle prop 回填（immediate watch = 原 onMounted fillSubForm 时序），
 * 提交经父级共享 wrap（busy 互斥 / notice / emit changed 全部同源）。
 * 字段缺省与百分比换算取自 ../brand/brand-form-helpers（服务端 buildSubtitleStyle 的镜像），
 * 本组件不再自带一份基线——自带的那份已经和真实基线漂移过。
 * 字体改为内置常用字族下拉（与品牌设置同一张 SUB_FONT_OPTIONS 表）；存量手填过的
 * 族名不在表内时原样保留为首个选项，避免换成下拉框就偷偷改掉成片字形。
 */
import { computed, ref, watch } from 'vue'
import { composeApi } from '../../lib/api'
import type { SubtitleStyleConfig } from '../../lib/types'
import ColorField from '../common/ColorField.vue'
import Icon from '../common/Icon.vue'
import Select from '../common/Select.vue'
import {
  SUB_DEFAULTS,
  fontOptionsWith,
  pctStore,
  subEffective,
} from '../brand/brand-form-helpers'

const props = defineProps<{
  runId: number
  busy: boolean
  wrap: (fn: () => Promise<void>, okMsg: string) => Promise<void>
  /** 父级拉取 config 后下发（undefined=未加载/失败不回填；null=清除态回填关） */
  subtitle: SubtitleStyleConfig | null | undefined
}>()

const subOn = ref(false)
const subFont = ref(SUB_DEFAULTS.font)
const subSize = ref(SUB_DEFAULTS.size)
const subColor = ref(SUB_DEFAULTS.color)
const subOutlineColor = ref(SUB_DEFAULTS.outlineColor)
const subOutline = ref(SUB_DEFAULTS.outline)
const subShadow = ref(SUB_DEFAULTS.shadow)
const subMarginV = ref(SUB_DEFAULTS.marginV)
const subAlign = ref<2 | 5 | 8>(SUB_DEFAULTS.alignment)
const subBold = ref(SUB_DEFAULTS.bold)
/** run 级是否已持久化字幕配置（决定「清除」按钮可用态） */
const subPersisted = ref(false)
/** 字体下拉的可选面：内置常用表 + 当前值不在表内时的原样保留项 */
const fontOpts = computed(() => fontOptionsWith(subFont.value))
const fontSelectOptions = computed(() =>
  fontOpts.value.map((o) => ({ value: o.v, label: o.t })),
)
const SUB_ALIGN_OPTIONS: Array<{ value: 2 | 5 | 8; label: string }> = [
  { value: 2, label: '底部居中' },
  { value: 5, label: '中部居中' },
  { value: 8, label: '顶部居中' },
]

/** run 级配置回填（缺省字段走 subEffective；null/undefined → 开关关） */
function fillSubForm(s: SubtitleStyleConfig | null | undefined) {
  const cfg = s && typeof s === 'object' ? s : undefined
  subPersisted.value = !!cfg
  subOn.value = !!cfg
  const e = subEffective(cfg)
  subFont.value = e.font
  subSize.value = e.size
  subColor.value = e.color
  subOutlineColor.value = e.outlineColor
  subOutline.value = e.outline
  subShadow.value = e.shadow
  subMarginV.value = e.marginV
  subAlign.value = e.align
  subBold.value = e.bold
}

watch(
  () => props.subtitle,
  (s) => {
    if (s !== undefined) fillSubForm(s)
  },
  { immediate: true },
)

/** 保存字幕样式：开关开 → 提交 patch；开关关 → 清除 run 级覆盖（null 回落继承） */
function saveSubtitle() {
  void props.wrap(
    async () => {
      if (!subOn.value) {
        await composeApi.updateConfig(props.runId, {
          brand: { subtitle: null },
        })
        fillSubForm(undefined)
        return
      }
      const patch: SubtitleStyleConfig = {
        font: subFont.value.trim() || undefined,
        size_pct: pctStore(subSize.value, 0.8, 6),
        color: subColor.value,
        outline_color: subOutlineColor.value,
        outline_pct: pctStore(subOutline.value, 0, 0.5),
        shadow: Math.round(
          Math.min(8, Math.max(0, Number(subShadow.value) || 0)),
        ),
        margin_v_pct: pctStore(subMarginV.value, 0, 10),
        alignment: subAlign.value,
        bold: subBold.value,
      }
      await composeApi.updateConfig(props.runId, { brand: { subtitle: patch } })
      fillSubForm(patch)
    },
    subOn.value
      ? '字幕样式已保存（重新合成后生效）'
      : '字幕样式覆盖已清除（回落项目/平台配置）',
  )
}

/** 恢复表单为默认基线（不提交；保存后生效） */
function resetSubForm() {
  fillSubForm(undefined)
  subOn.value = true
}
</script>

<template>
  <div class="bg-sec">
    <label class="bg-ck">
      <input v-model="subOn" type="checkbox" :disabled="busy" />
      <span class="bg-lb"
        >自定义字幕样式<span class="muted bg-lb-tip"
          >run 级覆盖；未启用时跟随项目/平台配置，两者都未配置才用默认基线（字号
          {{ SUB_DEFAULTS.size }}% 短边 / 底边距
          {{ SUB_DEFAULTS.marginV }}%）</span
        ></span
      >
    </label>

    <div class="st-grid" :class="{ off: !subOn }">
      <div class="st-row">
        <span class="st-lb">字体</span>
        <Select
          v-model="subFont"
          class="st-sel st-sel-font"
          :options="fontSelectOptions"
          :disabled="busy || !subOn"
        />
      </div>
      <div class="st-row">
        <span class="st-lb">字号</span>
        <input
          v-model.number="subSize"
          type="number"
          class="st-num"
          min="0.8"
          max="6"
          step="0.1"
          :disabled="busy || !subOn"
        />
        <span class="muted">%</span>
        <span class="st-lb st-lb-2">描边</span>
        <input
          v-model.number="subOutline"
          type="number"
          class="st-num"
          min="0"
          max="0.5"
          step="0.01"
          :disabled="busy || !subOn"
        />
        <span class="muted">%</span>
        <span class="st-lb st-lb-2">阴影</span>
        <input
          v-model.number="subShadow"
          type="number"
          class="st-num"
          min="0"
          max="8"
          step="1"
          :disabled="busy || !subOn"
        />
      </div>
      <div class="st-row">
        <span class="st-lb">字色</span>
        <ColorField
          v-model="subColor"
          swatch
          class="st-color"
          aria-label="字色"
          :disabled="busy || !subOn"
        />
        <span class="muted mono">{{ subColor.toUpperCase() }}</span>
        <span class="st-lb st-lb-2">描边色</span>
        <ColorField
          v-model="subOutlineColor"
          swatch
          class="st-color"
          aria-label="描边色"
          :disabled="busy || !subOn"
        />
        <span class="muted mono">{{ subOutlineColor.toUpperCase() }}</span>
      </div>
      <div class="st-row">
        <span class="st-lb">底边距</span>
        <input
          v-model.number="subMarginV"
          type="number"
          class="st-num"
          min="0"
          max="10"
          step="0.5"
          :disabled="busy || !subOn"
        />
        <span class="muted">%</span>
        <span class="st-lb st-lb-2">对齐</span>
        <Select
          v-model="subAlign"
          class="st-sel"
          :options="SUB_ALIGN_OPTIONS"
          :disabled="busy || !subOn"
        />
      </div>
      <div class="st-row">
        <label class="bg-ck">
          <input v-model="subBold" type="checkbox" :disabled="busy || !subOn" />
          <span class="muted">加粗</span>
        </label>
      </div>
    </div>

    <div class="bg-row">
      <button
        class="btn sm"
        :class="{ primary: subOn }"
        :disabled="busy || (!subOn && !subPersisted)"
        @click="saveSubtitle"
      >
        <Icon name="check" :size="12" />
        {{ subOn ? '保存样式' : '清除覆盖（用继承）' }}
      </button>
      <button class="btn sm" :disabled="busy || !subOn" @click="resetSubForm">
        恢复默认
      </button>
      <span class="muted bg-lb-tip"
        >保存后重新合成生效；字号占成片短边百分比（竖屏按窄边）</span
      >
    </div>
  </div>
</template>

<style scoped>
/* 共享布局类自带一份（父级同名规则仅命中子组件根元素，内部元素需子级作用域） */
.bg-sec {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bg-lb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 12.5px;
}

.bg-lb-tip {
  margin-left: 8px;
  font-weight: 400;
  font-size: 11.5px;
}

.bg-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.grow {
  flex: 1;
}

.bg-ck {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

/* ===== 字幕样式表单 ===== */

.st-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  transition: opacity 0.15s;
}

.st-grid.off {
  opacity: 0.55;
}

.st-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.st-lb {
  min-width: 44px;
  font-size: 12px;
  color: var(--text-2);
}

.st-lb-2 {
  margin-left: 10px;
}

.st-num {
  /* 覆盖全局 input width:100% */
  width: 68px;
  padding: 3px 7px;
  font-size: 12.5px;
}

.st-sel {
  /* 覆盖全局下拉 width:100%：按内容宽收缩 */
  width: auto;
  max-width: 140px;
  font-size: 12.5px;
}

.st-sel :deep(.u-select-trigger) {
  padding: 3px 8px;
}

.st-sel-font {
  /* 字体族名比档位名长，单独放宽（值为 ASS FontName，需完整可读） */
  min-width: 180px;
  max-width: 260px;
}

/* 取色挂 ColorField 的色块档：宿主只管外框宽度与描边色，色块尺寸由组件的色块档给（与品牌设置同形） */
.st-color {
  width: 34px;
  flex: none;
}

.st-color :deep(.u-color-trigger) {
  padding: 2px;
  border-color: var(--border);
  border-radius: 6px;
}
</style>
