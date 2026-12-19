/**
 * 画布 gen 节点规格契约：枚举、类型与解析纯函数。
 *
 * 自 services/creation/spec.ts 拆出，拆出的判据是「谁需要它」：services/provenance.ts 是内容指纹与溯源
 * 登记的基座服务，它要在登记时读同一份 gen spec（锁版 pin 字段与生成参数），与创作画布产品无关。
 * 契约住在产品目录里，基座就得反向 import 产品目录——创作侧改解析规则会连带改变基座行为，
 * 基座也无法被画布之外的体裁复用。因此这里只放「节点写了什么」的契约与结构校验；
 * 画布文档、节点视图、输入计划这些读取模型仍归 services/creation/spec.ts。
 *
 * 迁移只搬位置、不改行为：services/creation/spec.ts 再导出同一实现，创作画布目录内部大量 './spec'
 * 入口的消费方无需改动；探针里直连产品目录取这三个符号的路径改指本模块（定义点真源）。
 * 转场枚举 TRANSITIONS 仍取 services/compose-config 的真源，不在这里复制一份合法值清单。
 */
import { TRANSITIONS } from './compose-config'

/** gen 节点生成类型（audio=配音；compose=视频合成；llm=文本处理/图生文） */
export const GEN_KINDS = ['image', 'video', 'audio', 'compose', 'llm'] as const
export type GenKind = (typeof GEN_KINDS)[number]

export const EDIT_MODES = ['inpaint', 'erase', 'outpaint'] as const
export type EditMode = (typeof EDIT_MODES)[number]
/** 字幕模式（compose：none=不出字幕 / auto=音轨文本自动生成 / asset=已有 SRT 资产重钉） */
export const SUBTITLE_MODES = ['none', 'auto', 'asset'] as const
export type SubtitleMode = (typeof SUBTITLE_MODES)[number]

/** 对齐时画面适配（compose：pad=信箱补边（现状零漂移）/ crop=裁切满幅） */
export const COMPOSE_FITS = ['pad', 'crop'] as const
export type ComposeFit = (typeof COMPOSE_FITS)[number]

export interface NodeSpecEdit {
  mode: EditMode
  maskAssetId?: number
  expand?: { angle?: number; xScale?: number; yScale?: number }
}

export interface NodeSpec {
  genKind: GenKind
  prompt: string
  size?: string
  duration?: number
  resolution?: string
  aspectRatio?: string
  /** 输出帧率（仅 compose 有意义） */
  fps?: number
  /** 转场 token（仅 compose；TRANSITIONS 枚举） */
  transition?: string
  /** 转场时长秒（仅 compose，0.1-2，默认 0.5） */
  transitionDuration?: number
  /** BGM 资产 id（仅 compose；须属本项目 audio 资产） */
  bgmAssetId?: number
  /** BGM 音量（仅 compose，0-1，默认 0.5） */
  bgmVolume?: number
  /** BGM 首尾淡入淡出（仅 compose，默认 true） */
  bgmFade?: boolean
  /** 音字对齐（仅 compose，默认 false；video[i]↔audio[i] 边序配对，段时长=max，短段冻帧/静音补齐） */
  align?: boolean
  /** 字幕模式（仅 compose，默认 'none'） */
  subtitle?: SubtitleMode
  /** 字幕资产 id（subtitle='asset'：已有 SRT 资产，存在性校验在服务层——bgmAssetId 先例） */
  subtitleAssetId?: number
  /** 烧录字幕（仅 compose，默认 false——缺省仅生成 SRT 资产） */
  burnSubtitles?: boolean
  /** 对齐画面适配（仅 compose，默认 'pad'） */
  fit?: ComposeFit
  /** 声线令牌（仅 audio；全 ASCII 供应商枚举，语义短语经 resolveVoiceChain 降级） */
  voice?: string
  /** 语速（仅 audio，0.25-4） */
  speed?: number
  /** 情绪透传（仅 audio）：完整 emotion hint（`基调词——六维细节`）；按端点的情绪声明下发（实例 extra 显式声明优先，未声明按该型号协议固定字段兜底） */
  emotion?: string
  provider?: string
  model?: string
  /** LLM 温度（仅 llm，0-2，默认 0.8） */
  temperature?: number
  /** LLM 输出预算 tokens（仅 llm，1-128000，未配时取 LLM 出口兜底档 24000） */
  maxTokens?: number
  useStylePreset?: boolean
  edit?: NodeSpecEdit
  /**
   * 锁版：上游节点 id（字符串键）→ 锁定的输入资产 id（下次执行强制用该资产，无视采纳/最新切换）。
   * 语义独立于 adoptedTaskId（选片）；缺省（无键）走最新/采纳。加法字段，旧 spec 无此键行为不变。
   */
  pin?: Record<string, number>
}
// ---------- 解析与校验（纯函数，供探针直接断言） ----------
/** spec 结构校验（建/改节点时调用；必填项缺失属 readiness 语义，不在此拦截） */
export function parseNodeSpec(raw: unknown): NodeSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('spec 需为对象')
  const o = raw as Record<string, unknown>
  const genKind = o['genKind']
  if (!(GEN_KINDS as readonly unknown[]).includes(genKind)) throw new Error(`spec.genKind 非法（${GEN_KINDS.join('|')}）`)
  const prompt = o['prompt'] === undefined ? '' : o['prompt']
  if (typeof prompt !== 'string') throw new Error('spec.prompt 需为字符串')
  const spec: NodeSpec = { genKind: genKind as GenKind, prompt }
  for (const key of ['size', 'resolution', 'aspectRatio', 'provider', 'model', 'voice'] as const) {
    const v = o[key]
    if (v === undefined || v === null) continue
    if (typeof v !== 'string') throw new Error(`spec.${key} 需为字符串`)
    spec[key] = v
  }
  if (o['duration'] !== undefined && o['duration'] !== null) {
    const d = o['duration']
    if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0) throw new Error('spec.duration 需为正数（秒）')
    spec.duration = d
  }
  if (o['fps'] !== undefined && o['fps'] !== null) {
    const f = o['fps']
    if (typeof f !== 'number' || !Number.isFinite(f) || f <= 0 || f > 120) throw new Error('spec.fps 需为 0-120 间的数字')
    spec.fps = f
  }
  if (o['transition'] !== undefined && o['transition'] !== null) {
    const tr = o['transition']
    if (typeof tr !== 'string' || !(TRANSITIONS as readonly string[]).includes(tr)) {
      throw new Error(`spec.transition 非法（${TRANSITIONS.join('|')}）`)
    }
    spec.transition = tr
  }
  if (o['transitionDuration'] !== undefined && o['transitionDuration'] !== null) {
    const td = o['transitionDuration']
    if (typeof td !== 'number' || !Number.isFinite(td) || td < 0.1 || td > 2) throw new Error('spec.transitionDuration 需为 0.1-2 间的数字')
    spec.transitionDuration = td
  }
  if (o['bgmAssetId'] !== undefined && o['bgmAssetId'] !== null) {
    const b = o['bgmAssetId']
    if (typeof b !== 'number' || !Number.isInteger(b) || b <= 0) throw new Error('spec.bgmAssetId 需为正整数')
    spec.bgmAssetId = b
  }
  if (o['bgmVolume'] !== undefined && o['bgmVolume'] !== null) {
    const bv = o['bgmVolume']
    if (typeof bv !== 'number' || !Number.isFinite(bv) || bv < 0 || bv > 1) throw new Error('spec.bgmVolume 需为 0-1 间的数字')
    spec.bgmVolume = bv
  }
  if (o['bgmFade'] !== undefined) {
    if (typeof o['bgmFade'] !== 'boolean') throw new Error('spec.bgmFade 需为布尔')
    spec.bgmFade = o['bgmFade']
  }
  if (o['align'] !== undefined) {
    if (typeof o['align'] !== 'boolean') throw new Error('spec.align 需为布尔')
    spec.align = o['align']
  }
  if (o['subtitle'] !== undefined && o['subtitle'] !== null) {
    const st = o['subtitle']
    if (typeof st !== 'string' || !(SUBTITLE_MODES as readonly string[]).includes(st)) {
      throw new Error(`spec.subtitle 非法（${SUBTITLE_MODES.join('|')}）`)
    }
    spec.subtitle = st as SubtitleMode
  }
  if (o['subtitleAssetId'] !== undefined && o['subtitleAssetId'] !== null) {
    const sa = o['subtitleAssetId']
    if (typeof sa !== 'number' || !Number.isInteger(sa) || sa <= 0) throw new Error('spec.subtitleAssetId 需为正整数')
    spec.subtitleAssetId = sa
  }
  if (o['burnSubtitles'] !== undefined) {
    if (typeof o['burnSubtitles'] !== 'boolean') throw new Error('spec.burnSubtitles 需为布尔')
    spec.burnSubtitles = o['burnSubtitles']
  }
  if (o['fit'] !== undefined && o['fit'] !== null) {
    const ft = o['fit']
    if (typeof ft !== 'string' || !(COMPOSE_FITS as readonly string[]).includes(ft)) {
      throw new Error(`spec.fit 非法（${COMPOSE_FITS.join('|')}）`)
    }
    spec.fit = ft as ComposeFit
  }
  if (o['temperature'] !== undefined && o['temperature'] !== null) {
    const t = o['temperature']
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 2) throw new Error('spec.temperature 需为 0-2 间的数字')
    spec.temperature = t
  }
  if (o['maxTokens'] !== undefined && o['maxTokens'] !== null) {
    const mt = o['maxTokens']
    if (typeof mt !== 'number' || !Number.isInteger(mt) || mt < 1 || mt > 128000) throw new Error('spec.maxTokens 需为 1-128000 的整数')
    spec.maxTokens = mt
  }
  if (o['speed'] !== undefined && o['speed'] !== null) {
    const sp = o['speed']
    if (typeof sp !== 'number' || !Number.isFinite(sp) || sp < 0.25 || sp > 4) throw new Error('spec.speed 需为 0.25-4 间的数字')
    spec.speed = sp
  }
  if (o['emotion'] !== undefined && o['emotion'] !== null) {
    const em = o['emotion']
    if (typeof em !== 'string') throw new Error('spec.emotion 需为字符串')
    const emTrim = em.trim()
    if (emTrim) {
      if (emTrim.length > 200) throw new Error('spec.emotion 需为 1-200 字')
      spec.emotion = emTrim
    }
  }
  if (o['useStylePreset'] !== undefined) {
    if (typeof o['useStylePreset'] !== 'boolean') throw new Error('spec.useStylePreset 需为布尔')
    spec.useStylePreset = o['useStylePreset']
  }
  if (o['edit'] !== undefined && o['edit'] !== null) {
    const e = o['edit']
    if (typeof e !== 'object' || Array.isArray(e)) throw new Error('spec.edit 需为对象')
    const eo = e as Record<string, unknown>
    if (!(EDIT_MODES as readonly string[]).includes(eo['mode'] as string)) {
      throw new Error(`spec.edit.mode 非法（${EDIT_MODES.join('|')}）`)
    }
    if (genKind !== 'image') throw new Error('编辑节点仅支持图像（genKind 需为 image）')
    const edit: NodeSpecEdit = { mode: eo['mode'] as EditMode }
    if (eo['maskAssetId'] !== undefined && eo['maskAssetId'] !== null) {
      const m = eo['maskAssetId']
      if (typeof m !== 'number' || !Number.isInteger(m) || m <= 0) throw new Error('spec.edit.maskAssetId 需为正整数')
      edit.maskAssetId = m
    }
    if (eo['expand'] !== undefined && eo['expand'] !== null) {
      const x = eo['expand']
      if (typeof x !== 'object' || Array.isArray(x)) throw new Error('spec.edit.expand 需为对象')
      const xo = x as Record<string, unknown>
      const expand: { angle?: number; xScale?: number; yScale?: number } = {}
      for (const key of ['angle', 'xScale', 'yScale'] as const) {
        const v = xo[key]
        if (v === undefined || v === null) continue
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 4) {
          throw new Error(`spec.edit.expand.${key} 需为 0-4 间的数字`)
        }
        expand[key] = v
      }
      edit.expand = expand
    }
    spec.edit = edit
  }
  // pin（锁版）：{ [上游节点id字符串]: 资产id 正整数 }；空对象/缺省 → 不设置
  if (o['pin'] !== undefined && o['pin'] !== null) {
    const pn = o['pin']
    if (typeof pn !== 'object' || Array.isArray(pn)) throw new Error('spec.pin 需为对象（节点id→资产id）')
    const pin: Record<string, number> = {}
    for (const [k, v] of Object.entries(pn as Record<string, unknown>)) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error(`spec.pin[${k}] 需为正整数资产 id`)
      pin[k] = v
    }
    if (Object.keys(pin).length > 0) spec.pin = pin
  }
  return spec
}
/** 通用 spec 宽容解析：坏 JSON → { spec: null, error }（读模型防炸） */
export function safeParseRaw<T>(raw: string | null, parse: (obj: unknown) => T): { spec: T | null; error: string | null } {
  if (!raw) return { spec: null, error: 'spec 缺失' }
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch (err) {
    return { spec: null, error: `spec JSON 损坏: ${(err as Error).message}` }
  }
  try {
    return { spec: parse(obj), error: null }
  } catch (err) {
    return { spec: null, error: (err as Error).message }
  }
}

/** spec 宽容解析（gen）：坏 JSON → { spec: null, error }（读模型防炸） */

export function safeParseSpec(raw: string | null): { spec: NodeSpec | null; error: string | null } {
  return safeParseRaw(raw, parseNodeSpec)
}
