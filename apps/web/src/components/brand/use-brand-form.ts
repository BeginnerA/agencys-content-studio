/**
 * 品牌公共表单状态（BrandSettings 拆分：纯重构，函数体逐字搬移）
 * 水印参数 + 片头尾开关 + 字幕样式的响应式表单；fill/collect 逻辑供三 scope 复用。
 */
import { computed, ref } from 'vue'
import type {
  BrandConfig,
  SubtitleStyleConfig,
  WatermarkPosition,
} from '../../lib/types'
import {
  SUB_DEFAULTS,
  complianceEffective,
  fontOptionsWith,
  pctStore,
  subEffective,
  wmEffective,
} from './brand-form-helpers'

export function useBrandForm() {
  const wmEnabled = ref(true)
  const wmPosition = ref<WatermarkPosition>('br')
  const wmOpacity = ref(90) // 显示 %（存储 0.05–1）
  const wmWidth = ref(15) // 显示 %（存储 0.03–0.5）
  const wmMargin = ref(24)

  const introEnabled = ref(true)
  const outroEnabled = ref(true)
  const complianceEnabled = ref(true) // 合规角标（AI生成）；缺省开
  const complianceCheckEnabled = ref(true) // 内容合规检查（词库扫描与拦截）；缺省开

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
  const subPersisted = ref(false)
  /** 字体下拉的可选面：内置常用表 + 当前值不在表内时的原样保留项 */
  const fontOpts = computed(() => fontOptionsWith(subFont.value))

  /**
   * 字幕表单回填。缺省链取 `subEffective`（与服务端 buildSubtitleStyle 同形）。
   * `ownLayer`：本层是否自带 subtitle 覆盖。project scope 传「项目层有没有」——
   * 数值仍按继承来的生效值填，勾选只表达本层覆盖，免得把继承显示成自己的自定义。
   */
  function fillSubForm(
    s: SubtitleStyleConfig | null | undefined,
    ownLayer?: boolean,
  ) {
    const e = subEffective(s ?? undefined)
    const persisted =
      ownLayer ?? (s !== null && s !== undefined && typeof s === 'object')
    subPersisted.value = persisted
    subOn.value = persisted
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

  function collectSub(): SubtitleStyleConfig {
    return {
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
  }

  /**
   * 从品牌配置回填公共表单（platform/project）。
   * `ownSubtitleLayer` 见 `fillSubForm`：project scope 传项目层是否自带 subtitle。
   */
  function fillCommon(b: BrandConfig, ownSubtitleLayer?: boolean) {
    const wm = wmEffective(b.watermark)
    wmEnabled.value = wm.enabled
    wmPosition.value = wm.position
    wmOpacity.value = wm.opacity
    wmWidth.value = wm.width
    wmMargin.value = wm.margin
    introEnabled.value = b.intro ? b.intro.enabled !== false : true
    outroEnabled.value = b.outro ? b.outro.enabled !== false : true
    // 合规角标 / 内容合规检查：缺省 true（仅显式 false 关闭）
    const cmp = complianceEffective(b.compliance)
    complianceEnabled.value = cmp.enabled
    complianceCheckEnabled.value = cmp.checkEnabled
    fillSubForm(b.subtitle, ownSubtitleLayer)
  }

  return {
    wmEnabled,
    wmPosition,
    wmOpacity,
    wmWidth,
    wmMargin,
    introEnabled,
    outroEnabled,
    complianceEnabled,
    complianceCheckEnabled,
    subOn,
    subFont,
    subSize,
    subColor,
    subOutlineColor,
    subOutline,
    subShadow,
    subMarginV,
    subAlign,
    subBold,
    subPersisted,
    fontOpts,
    fillSubForm,
    collectSub,
    fillCommon,
  }
}
