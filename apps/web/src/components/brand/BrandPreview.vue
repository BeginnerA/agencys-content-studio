<script setup lang="ts">
/**
 * 品牌效果预览
 * 在模拟视频帧上实时呈现字幕样式 + 水印 + 合规角标 + 片头片尾状态，
 * 帮助用户在配置时直观看到合成后的真实效果。
 *
 * 帧内几何一律用 `cqh`（1cqh = 帧高 1%，`.bp-frame` 声明 container-type: size），
 * 因此换算与预览框实际渲染尺寸无关：配置里的 `*_pct` 是 0–1 小数（与服务端 clamp 同单位），
 * 直接 ×100 即帧高百分比；`margin_px` / `shadow` 这类绝对像素按合成基线 1080p 高等比折算。
 * 字幕字号在服务端按**成片短边**取百分比，这里仍写 cqh 而非 cqw/cqh 取小：模拟帧被 `aspect-ratio: 16 / 9`
 * 锁死为横幅，短边恒等于高度，两种口径在本帧上数值相同。若将来预览支持竖幅框，字号那条要改成
 * `min(cqw, cqh)`，否则竖帧里预览会比真实烧录大近一倍。
 */
import { computed } from 'vue'
import { brandAssetApi } from '../../lib/api'
import type {
  BrandConfig,
  BrandMaterialSlot,
  WatermarkPosition,
} from '../../lib/types'
import Icon from '../common/Icon.vue'
import { SUB_DEFAULTS, posOf } from './brand-form-helpers'

const props = defineProps<{
  brand: BrandConfig
  /** 水印文件路径（platform scope 上传后的文件名） */
  wmFile?: string
  /** 预览时间戳（用于刷新缓存） */
  wmPreviewTs?: number
  /** 片头/片尾文件路径（实时预览用，因 brand.intro.file 可能未随表单变化同步） */
  introFile?: string
  outroFile?: string
}>()

/** 合成基线高度：绝对像素项（margin_px / shadow / 各类下限）按它折算为帧高百分比 */
const BASELINE_H = 1080
/** 与 buildSubtitleStyle 同款下限：FontSize ≥ 16px、Outline ≥ 1px（1080p 基线） */
const SUB_MIN_PX = 16
const OUTLINE_MIN_PX = 1
/** 合规角标缺省（镜像服务端 sanitizeCompliance + complianceDrawtextFilter：3% 高、字号下限 18px、黑底 35%） */
const BADGE_DEFAULTS = {
  text: 'AI生成',
  position: 'br' as WatermarkPosition,
  size_pct: 3,
  min_px: 18,
}
/** 水印与角标共用的边距缺省（sanitizeWatermark / sanitizeCompliance 同为 24px） */
const DEFAULT_MARGIN_PX = 24

const px2cqh = (px: number) => (px / BASELINE_H) * 100
/** 0–1 小数的 `*_pct` → 帧高百分比；缺省项本就是显示百分比，直接用作帧高百分比 */
const pct2cqh = (v: unknown, defaultShowPct: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v * 100 : defaultShowPct

/** 九宫格 → 帧内定位（水印与合规角标共用同一套映射） */
function gridPosStyle(
  pos: WatermarkPosition,
  marginCqh: number,
): Record<string, string> {
  const m = `${marginCqh.toFixed(2)}cqh`
  const style: Record<string, string> = {}
  if (pos.endsWith('l')) style.left = m
  else if (pos.endsWith('r')) style.right = m
  else {
    style.left = '50%'
    style.transform = 'translateX(-50%)'
  }
  if (pos.startsWith('t')) style.top = m
  else if (pos.startsWith('b')) style.bottom = m
  else {
    style.top = '50%'
    style.transform =
      (style.transform ? style.transform + ' ' : '') + 'translateY(-50%)'
  }
  return style
}

// ---------- 字幕样式计算 ----------

const subCfg = computed(() => props.brand.subtitle ?? null)

const subStyle = computed(() => {
  const s = subCfg.value
  // 服务端字号 = 成片短边 × size_pct；模拟帧锁 16:9，短边即高度，故此处 cqh 与短边口径同值
  const sizeCqh = Math.max(
    px2cqh(SUB_MIN_PX),
    pct2cqh(s?.size_pct, SUB_DEFAULTS.size),
  )
  const marginCqh = Math.max(0, pct2cqh(s?.margin_v_pct, SUB_DEFAULTS.marginV))
  const outlineCqh = Math.max(
    px2cqh(OUTLINE_MIN_PX),
    pct2cqh(s?.outline_pct, SUB_DEFAULTS.outline),
  )
  // shadow 存的是 ASS Shadow 原值（合成基线下即 1080p 像素）
  const shadowCqh = Math.max(0, px2cqh(s?.shadow ?? SUB_DEFAULTS.shadow))
  const color = s?.color ?? SUB_DEFAULTS.color
  const outlineColor = s?.outline_color ?? SUB_DEFAULTS.outlineColor
  const align = s?.alignment ?? SUB_DEFAULTS.alignment
  const bold = s?.bold ?? SUB_DEFAULTS.bold
  const font = s?.font || SUB_DEFAULTS.font

  const stroke = outlineCqh.toFixed(2)
  const style: Record<string, string> = {
    fontSize: `${sizeCqh.toFixed(2)}cqh`,
    color,
    fontFamily: `${font}, sans-serif`,
    fontWeight: bold ? '700' : '400',
    textShadow:
      `-${stroke}cqh 0 ${outlineColor}, ${stroke}cqh 0 ${outlineColor}, ` +
      `0 -${stroke}cqh ${outlineColor}, 0 ${stroke}cqh ${outlineColor}` +
      (shadowCqh > 0
        ? `, 0 ${shadowCqh.toFixed(2)}cqh ${(shadowCqh * 2).toFixed(2)}cqh rgba(0,0,0,0.7)`
        : ''),
    lineHeight: '1.3',
    letterSpacing: '0.02em',
  }
  // 垂直位置：2=底部、5=中部、8=顶部（水平居中由 .bp-sub 的 translateX 提供）
  if (align === 8) {
    style.top = `${marginCqh.toFixed(2)}cqh`
  } else if (align === 5) {
    style.top = '50%'
    style.transform = 'translateX(-50%) translateY(-50%)'
  } else {
    style.bottom = `${marginCqh.toFixed(2)}cqh`
  }
  return style
})

// ---------- 水印位置计算 ----------

const wmCfg = computed(() => props.brand.watermark ?? null)
// 水印来源两态：项目资产 asset_id（优先）或平台品牌文件 file
const wmAssetIdResolved = computed(() => {
  const v = wmCfg.value?.asset_id
  return typeof v === 'number' && v > 0 ? v : 0
})
// wmEnabled 优先用 wmFile prop（实时表单联动），回退到 brand 内的已保存来源
const wmEnabled = computed(
  () =>
    wmCfg.value?.enabled !== false &&
    !!(wmAssetIdResolved.value > 0 || props.wmFile || wmCfg.value?.file),
)
const wmOpacity = computed(() => {
  const v = wmCfg.value?.opacity
  return typeof v === 'number' ? Math.round(v * 100) : 90
})
const wmWidthPct = computed(() => {
  const v = wmCfg.value?.width_pct
  return typeof v === 'number' ? Math.round(v * 100) : 15
})
const wmMarginPx = computed(() => {
  const v = wmCfg.value?.margin_px
  return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_MARGIN_PX
})

/** 九宫格 → CSS 定位（边距按 1080p 基线折算成帧高百分比，否则小帧上 24px 边距会被放大成十几分之一屏） */
const wmPosStyle = computed(() =>
  gridPosStyle(posOf(wmCfg.value?.position), px2cqh(wmMarginPx.value)),
)

const wmFileResolved = computed(() => props.wmFile || wmCfg.value?.file || '')
const wmUrl = computed(() => {
  // 资产来源走资产文件端点（asset_id 优先，与合成端 resolveMaterialPath 语义一致）
  if (wmAssetIdResolved.value > 0)
    return `/api/v1/assets/${wmAssetIdResolved.value}/file`
  return wmFileResolved.value
    ? brandAssetApi.fileUrl('watermark', props.wmPreviewTs ?? 0)
    : ''
})

// ---------- 合规角标（AI生成） ----------

const complianceCfg = computed(() => props.brand.compliance ?? null)
// 缺省即开：仅显式 enabled:false 关闭（与合成端 resolveComplianceArg 同判据）。
// 文案/位置/边距当前没有配置入口，按 complianceDrawtextFilter 的固定观感呈现：右下角、3% 帧高、黑底 35%。
const badgeOn = computed(() => complianceCfg.value?.enabled !== false)
const badgeStyle = computed(() => {
  const sizeCqh = Math.max(
    px2cqh(BADGE_DEFAULTS.min_px),
    BADGE_DEFAULTS.size_pct,
  )
  return {
    ...gridPosStyle(BADGE_DEFAULTS.position, px2cqh(DEFAULT_MARGIN_PX)),
    fontSize: `${sizeCqh.toFixed(2)}cqh`,
    // drawtext 的 boxborderw = round(fontsize / 4)，与内边距同源
    padding: `${(sizeCqh / 4).toFixed(2)}cqh`,
  }
})

// ---------- 片头片尾状态 ----------

/** 片段槽是否生效（来源两态：asset_id 优先 → file；enabled=false 强制禁用） */
function slotOn(
  cfg: BrandMaterialSlot | null | undefined,
  fileProp: string | undefined,
): boolean {
  if (cfg?.enabled === false) return false
  return !!(
    fileProp ||
    cfg?.file ||
    (typeof cfg?.asset_id === 'number' && cfg.asset_id > 0)
  )
}
const introOn = computed(() => slotOn(props.brand.intro, props.introFile))
const outroOn = computed(() => slotOn(props.brand.outro, props.outroFile))
</script>

<template>
  <div class="bp-wrap">
    <div class="bp-head">
      <Icon name="eye" :size="13" />
      <span>效果预览</span>
      <span class="muted bp-tip">模拟视频帧（16:9）上的实际呈现</span>
    </div>

    <!-- 模拟视频帧 -->
    <div class="bp-frame">
      <!-- 背景：模拟视频内容 -->
      <div class="bp-bg">
        <div class="bp-scene">
          <div class="bp-mountain" />
          <div class="bp-mountain bp-m2" />
          <div class="bp-sun" />
        </div>
      </div>

      <!-- 片头标记 -->
      <div v-if="introOn" class="bp-badge bp-intro">
        <Icon name="play" :size="9" /> 片头
      </div>

      <!-- 片尾标记 -->
      <div v-if="outroOn" class="bp-badge bp-outro">
        片尾 <Icon name="stop" :size="9" />
      </div>

      <!-- 字幕（未配置时按默认基线呈现，与已配置态同尺度可直接对比） -->
      <div class="bp-sub" :style="subStyle">
        {{ subCfg ? '这是一段示例字幕文字' : '未配置字幕样式（用默认基线）' }}
      </div>

      <!-- 水印（合成端叠于字幕之上） -->
      <img
        v-if="wmEnabled && wmUrl"
        class="bp-wm"
        :src="wmUrl"
        alt="水印预览"
        :style="{
          ...wmPosStyle,
          opacity: wmOpacity / 100,
          width: `${wmWidthPct}%`,
        }"
      />

      <!-- 合规角标（AI生成）：合成端最后叠于水印之上，此处同序 -->
      <div v-if="badgeOn" class="bp-aigc" :style="badgeStyle">
        {{ BADGE_DEFAULTS.text }}
      </div>
    </div>

    <!-- 状态摘要 -->
    <div class="bp-summary">
      <span class="bp-chip" :class="{ on: !!subCfg }"
        >字幕 {{ subCfg ? '已配置' : '默认' }}</span
      >
      <span class="bp-chip" :class="{ on: wmEnabled }"
        >水印 {{ wmEnabled ? '已启用' : '未启用' }}</span
      >
      <span class="bp-chip" :class="{ on: badgeOn }"
        >角标 {{ badgeOn ? '已启用' : '未启用' }}</span
      >
      <span class="bp-chip" :class="{ on: introOn }"
        >片头 {{ introOn ? '已配置' : '未配置' }}</span
      >
      <span class="bp-chip" :class="{ on: outroOn }"
        >片尾 {{ outroOn ? '已配置' : '未配置' }}</span
      >
    </div>
    <p class="bp-note">
      帧内字幕 / 水印 /
      角标按合成同尺度绘制；片头片尾角标仅示意该槽有无素材，实际为整段视频拼接。
    </p>
  </div>
</template>

<style scoped>
.bp-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bp-head {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
}

.bp-tip {
  font-weight: 400;
  font-size: 11.5px;
}

.bp-frame {
  position: relative;
  /* 帧即尺寸容器：帧内几何用 cqh（1cqh = 帧高 1%），换算与预览框实际渲染宽度无关 */
  container-type: size;
  aspect-ratio: 16 / 9;
  width: 100%;
  max-width: 420px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: #0a0e1a;
}

/* 模拟场景：山 + 太阳 */
.bp-bg {
  position: absolute;
  inset: 0;
}

.bp-scene {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    170deg,
    #1a1a3e 0%,
    #2d1b4e 35%,
    #4a2c6e 55%,
    #1e3a5f 80%,
    #0d1b2a 100%
  );
}

.bp-mountain {
  position: absolute;
  bottom: 0;
  left: -10%;
  width: 60%;
  height: 55%;
  background: linear-gradient(160deg, #2a3d5c, #1a2740);
  clip-path: polygon(0% 100%, 50% 15%, 100% 100%);
}

.bp-mountain.bp-m2 {
  left: 35%;
  width: 75%;
  height: 65%;
  background: linear-gradient(200deg, #1e3050, #0f1f35);
  clip-path: polygon(0% 100%, 45% 10%, 100% 100%);
}

.bp-sun {
  position: absolute;
  top: 18%;
  right: 22%;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    #ffd280 30%,
    #ff9e40 70%,
    transparent 100%
  );
  box-shadow: 0 0 20px 8px rgba(255, 180, 80, 0.25);
}

/* 水印：宽度即真源（合成端 scale=w×width_pct:-1 等比缩放），不限高以保持一致 */
.bp-wm {
  position: absolute;
  object-fit: contain;
  pointer-events: none;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4));
}

/* 字幕 */
.bp-sub {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  text-align: center;
  white-space: nowrap;
  pointer-events: none;
  padding: 0 8px;
  /* 帧内不支持容器查询单位时的兜底（约 270px 高帧上的基线观感） */
  bottom: 5px;
  font-size: 11px;
  text-shadow:
    -1px 0 #000,
    1px 0 #000,
    0 -1px #000,
    0 1px #000;
}

/* 合规角标（AI生成）：白字 + 35% 黑底直角条，与 drawtext box 同观感 */
.bp-aigc {
  position: absolute;
  color: #fff;
  background: rgba(0, 0, 0, 0.35);
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
}

/* 片头片尾标记 */
.bp-badge {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 4px;
  pointer-events: none;
}

.bp-intro {
  top: 6px;
  left: 6px;
  background: rgba(34, 197, 94, 0.85);
  color: #fff;
}

.bp-outro {
  top: 6px;
  right: 6px;
  background: rgba(239, 68, 68, 0.85);
  color: #fff;
}

/* 状态摘要 */
.bp-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bp-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--chip-bg);
  color: var(--text-2);
  border: 1px solid var(--border);
}

.bp-chip.on {
  background: var(--ok-weak);
  color: var(--ok);
  border-color: var(--ok);
}

.bp-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}
</style>
