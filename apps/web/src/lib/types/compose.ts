import type { Asset } from './base'

// ===== 品牌配置（三层：平台 / 项目 / run；字段级浅合并） =====

/** 素材槽（水印/片头/片尾）：enabled=false 强制禁用；file=平台 BRAND_DIR 文件名；asset_id=项目资产 */
export interface BrandMaterialSlot {
  enabled?: boolean
  file?: string
  asset_id?: number
}

/** 品牌素材槽键（平台资产上传/预览/清除端点路径参数） */
export type BrandSlotKey = 'watermark' | 'intro' | 'outro'

/** 水印位置（九宫格：上/中/下 × 左/中/右） */
export type WatermarkPosition =
  'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br'

/** 水印配置（服务端 clamp：opacity 0.05–1、width_pct 0.03–0.5、margin_px 0–200） */
export interface WatermarkConfig extends BrandMaterialSlot {
  position?: WatermarkPosition
  opacity?: number
  width_pct?: number
  margin_px?: number
}

/** 字幕样式结构化配置（字段缺省 = 公式基线：字号 4% 短边 / 底边距 2%） */
export interface SubtitleStyleConfig {
  font?: string
  /** FontSize = max(16, round(min(W,H) × size_pct))——竖屏取窄边，服务端 clamp 0.008–0.06 */
  size_pct?: number
  color?: string
  outline_color?: string
  /** Outline = max(1, round(H × pct))（服务端 clamp 0–0.005） */
  outline_pct?: number
  shadow?: number
  /** MarginV = round(H × pct)（服务端 clamp 0–0.1） */
  margin_v_pct?: number
  /** ASS 对齐（2 底部 / 5 中间 / 8 顶部） */
  alignment?: 2 | 5 | 8
  bold?: boolean
}

/** 合规配置（角标 + 内容合规检查；两项均缺省 true，仅显式 false 关闭） */
export interface ComplianceConfig {
  enabled?: boolean // 角标开关：缺省 true
  check_enabled?: boolean // 内容合规检查（词库扫描与拦截）开关：缺省 true
}

/** 品牌配置（run 级 _compose.brand 同构；PUT 槽位传 null = 清除该槽覆盖回落继承） */
export interface BrandConfig {
  subtitle?: SubtitleStyleConfig | null
  watermark?: WatermarkConfig | null
  intro?: BrandMaterialSlot | null
  outro?: BrandMaterialSlot | null
  compliance?: ComplianceConfig | null
}

// ===== 单步重跑 / 合成设置（BGM·转场） =====

/** 转场枚举（对齐 ffmpeg xfade 子集；与服务端 TRANSITIONS 同值） */
export type ComposeTransition =
  'none' | 'fade' | 'fadeblack' | 'slideleft' | 'slideright' | 'dissolve'

/** 镜头原声档位（与服务端 compose-config.ts 导出的 LIVE_AUDIO_MODES 同值）：off 成片不含镜头原声 | mix 逐镜原声压低后并入配音轨 */
export type LiveAudioMode = 'off' | 'mix'

/**
 * 镜头原声档位枚举：按服务端 compose-config.ts 导出的 LIVE_AUDIO_MODES 镜像。
 * 两侧档位集合、默认档与下方文案表由合成音频策略探针的界面声明分节逐字段双向对账，任一侧漂移即判红。
 */
export const LIVE_AUDIO_MODES = ['off', 'mix'] as const

/**
 * 未显式声明时的档位：与服务端「未设置」的出货命令逐字节同形（探针按值对账，不抄字面量）。
 * 默认档同时是界面上的一个可选档位，不写成看不见的隐式值。
 */
export const LIVE_AUDIO_DEFAULT_MODE: LiveAudioMode = 'off'

/**
 * 镜头原声档位的界面文案（中文档位名与后果说明在全仓只此一处，弹窗与新探针都 import 这里）。
 * label 用使用者语言而非 off/mix；hint 说明这一档对成片音频做了什么。
 */
export const LIVE_AUDIO_OPTIONS: Array<{
  value: LiveAudioMode
  label: string
  hint: string
}> = [
  {
    value: 'off',
    label: '只用配音',
    hint: '成片音轨只有配音与背景音乐，镜头录到的环境声丢弃（默认，与不设置时一致）',
  },
  {
    value: 'mix',
    label: '混入镜头原声',
    hint: '逐镜原声压低到配音之下并入音轨：说话时被压低，停顿处原声抬起（人声更实、保留现场氛围）',
  },
]

/** run 级合成配置（run.input._compose；空对象 = 未设置，走模板 params / 代码默认） */
export interface ComposeConfig {
  /** 回显宽松（服务端枚举校验；UI 对未知值降级 none） */
  transition?: string
  /** 0.1–2 秒（服务端 clamp） */
  transition_duration?: number
  /** 0–1（服务端 clamp） */
  bgm_volume?: number
  /** 0–2 秒（服务端 clamp） */
  bgm_fade?: number
  /** 品牌配置（run 级覆盖；PUT 槽位传 null = 清除该槽覆盖；整键 null = 清空） */
  brand?: BrandConfig | null
  /** per-shot 音效全局音量（默认 1；服务端 clamp 0–2） */
  sfx_volume?: number
  /** 多画幅原生渲染（B 路径：合成内多路；PUT null = 清除 = 不启用） */
  multi_aspect?: MultiAspectConfig | null
  /** 镜头原声档位（缺省/off = 成片不含原声；mix = 逐镜原声压低并入配音轨）；PUT null = 清除回落缺省，需重新合成后生效 */
  live_audio?: LiveAudioMode | null
  /** 成片是否烧录硬字幕（缺省/true = 烧录；false = 画面不含字幕，字幕文件仍生成可下载）；
   *  与轻松创作确认卡同一 _compose 键、同一 ffmpeg-merge 烧录门；PUT null = 清除回落缺省（烧录） */
  subtitleBurn?: boolean
}

/** 镜头音效绑定项（GET /runs/:id/compose/sfx；每镜 ≤1 条有效） */
export interface ComposeSfxItem {
  shotId: string
  asset: Asset
}

/** 常用发布画幅（与服务端 ASPECTS 同值） */
export type AspectValue = '9:16' | '1:1' | '4:5' | '16:9'

/** 画幅适配策略（与服务端 ASPECT_STRATEGIES 同值）：crop 居中裁切 | pad 等比补黑边 */
export type AspectStrategy = 'crop' | 'pad'

/** 多画幅原生渲染配置（_compose.multi_aspect；aspects 去重后 1–3 项） */
export interface MultiAspectConfig {
  enabled: boolean
  aspects: AspectValue[]
  strategy: AspectStrategy
}

/** 派生画幅结果（POST /runs/:id/derive-aspect；reused = 同画幅+同策略+同源成片命中幂等） */
export interface DeriveAspectResult {
  ok: boolean
  asset: Asset
  reused: boolean
  note: string
}

/** 单步重跑结果（POST /runs/:id/steps/:stepKey/rerun；无 tasks_reset 字段，预计执行数在 note 文案） */
export interface RerunResult {
  ok: boolean
  run_id: number
  step_key: string
  has_tasks: boolean
  tasks_total: number
  tasks_succeeded: number
  note: string
}

/** 级联重跑：单步信息（GET/POST rerun-cascade chain 元素；后端 snake 保持 camel 原样） */
export interface ChainStepInfo {
  stepKey: string
  title: string
  actionKey: string
  isTarget: boolean
  tasksTotal: number
  tasksToRun: number
  charged: boolean
}

/** 级联重跑预览（GET /runs/:id/steps/:stepKey/rerun-cascade） */
export interface ChainRerunPreview {
  runId: number
  stepKey: string
  run_id: number
  step_key: string
  chain: ChainStepInfo[]
  totalTasksToRun: number
  chargedSteps: number
}

/** 级联重跑执行结果（POST /runs/:id/steps/:stepKey/rerun-cascade） */
export interface ChainRerunResult {
  ok: boolean
  run_id: number
  step_key: string
  chain: ChainStepInfo[]
  total_tasks_to_run: number
  charged_steps: number
  note: string
}
