/**
 * 集级参数覆盖服务（run 级生成参数）。
 * - 载体：run.input._params（下划线内部键，对齐 run.input._compose 先例）——
 *   { image: {...}, video: {...}, audio: {...}, llm: {...} }，启动时快照、随 run 固化。
 * - 校验：键白名单 + 类型 + clamp（非法 → 抛 RunParamsError，路由层转 400）。
 * - 退场准入：型号键（image.model / video.model）另按型号退场真源判定，已下线型号同样计入
 *   写侧错误（转 400），但值保留不丢——丢键会把「已停服」伪装成「没配置」，三层叠加就静默
 *   换成另一个型号，而静默替换正是退场真源明令禁止的行为。
 * - 生效：context.createStepContext 在 settings 合并链顶层叠加
 *   （run 覆盖 > 项目 settings > 模板 defaults）；action 零改动。
 * - 清除覆盖：nullable 字段传 null（路由层删键留痕），三层叠加只认非 null 值，
 *   清掉的键回落到项目设置 / AI 配置里的默认实例，而不是被 null 遮蔽成空。
 * - 无 _params 的 run：readRunParams 返回 {}，三层叠加逐字等价现行为。
 */

import { parseComposePixelSize, parsePixelSize, parseTierSpelling, RESOLUTION_DOMAIN_HINT } from '../adapters/video-capabilities'
import { modelRetirementRejection } from '../adapters/model-retirement'
import { PLAN_SHOT_DURATION_MAX } from './creation-chat/contract'

/** 校验失败（路由层转 400 bad_params；services 不依赖路由层） */
export class RunParamsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RunParamsError'
  }
}

/** 可覆盖的参数分组（与 settings 四组对齐；compliance 为动作开关，不进 settings） */
export const PARAM_GROUPS = ['image', 'video', 'audio', 'llm', 'compliance'] as const
export type ParamGroup = (typeof PARAM_GROUPS)[number]

export interface RunParams {
  image?: Record<string, unknown>
  video?: Record<string, unknown>
  audio?: Record<string, unknown>
  llm?: Record<string, unknown>
  /** 合规检查开关覆盖：{ enabled: boolean | null }（null = 清除覆盖，回落品牌设置） */
  compliance?: Record<string, unknown>
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * 校验模式（写侧准入与读侧形态分档，闸只在写侧落一次）：
 * - `'write'`（默认）：形态 + 退场准入都计入 errors，所以建 run 与热调 PATCH 走同一道判定。
 * - `'shape'`：只判形态。读侧消费者（如配音注入闸的让位判定）要按历史固化的值继续推理，
 *   一条早已写进去的已下线型号不该把无关分组的判定一起带停。
 */
export type RunParamsCheckMode = 'write' | 'shape'

type FieldRule =
  /**
   * nullable：null 表示「清除本 run 覆盖，回落到项目设置 / AI 配置默认实例」（热调消费）。
   * 路由层据此删键，叠加合并时也剥除 null，绝不以 null 遮蔽上层取值。
   * guardRetired：本键的值是供应商型号名，写侧按退场真源判定（计划下线与未证实变体都不拒）。
   */
  | { kind: 'string'; nullable?: boolean; transform?: (s: string) => string; test?: (s: string) => boolean; hint?: string; noCoerce?: boolean; guardRetired?: boolean }
  | { kind: 'number'; lo: number; hi: number; int?: boolean; nullable?: boolean }
  | { kind: 'boolean'; nullable?: boolean }

/** 键白名单（组 → 字段 → 规则）；未知键/非法值一律 400 */
const RULES: Record<ParamGroup, Record<string, FieldRule>> = {
  image: {
    provider: { kind: 'string', nullable: true, transform: (s) => s.trim() },
    model: { kind: 'string', nullable: true, transform: (s) => s.trim(), guardRetired: true },
    size: {
      kind: 'string',
      nullable: true,
      transform: (s) => s.trim(),
      test: (s) => parsePixelSize(s) !== null,
      hint: '需为 宽x高（如 832x1248）',
    },
  },
  video: {
    provider: { kind: 'string', nullable: true, transform: (s) => s.trim() },
    model: { kind: 'string', nullable: true, transform: (s) => s.trim(), guardRetired: true },
    // 档名按真源解析并就地归形（`720P` / `720` 存成 `720p`），值域提示与档位同源；
    // 像素串（WxH）在此拒掉并指路另一键：本键只发供应商，合成落盘尺寸是另一件事。
    resolution: {
      kind: 'string',
      nullable: true,
      transform: (s) => parseTierSpelling(s) ?? s.trim(),
      test: (s) => parseTierSpelling(s) !== null,
      hint: `需为 ${RESOLUTION_DOMAIN_HINT}（WxH 是合成落盘尺寸，请写 video.output_size）`,
    },
    // 合成落盘尺寸：ffmpeg-merge 读序里排在项目设置同键之上，热调改这一键才改得到成片分辨率。
    // 偶数边长是 libx264/yuv420p 的编码域要求，不是审美偏好。
    output_size: {
      kind: 'string',
      nullable: true,
      transform: (s) => s.trim(),
      test: (s) => parseComposePixelSize(s) !== null,
      hint: '需为 宽x高 且边长为正偶数（如 1080x1920）；画质档位请写 video.resolution',
    },
    // 上界与轻松创作契约的单镜平台上界同源：数值键是静默 clamp 而非拒绝，这里另抄一档
    // 会把实例已背书的长镜夹回短档，用户填的秒数与账上计费秒数就各说各话。
    duration: { kind: 'number', lo: 1, hi: PLAN_SHOT_DURATION_MAX, nullable: true },
  },
  audio: {
    provider: { kind: 'string', nullable: true, transform: (s) => s.trim() },
    // voice 可空：热调传 null = 清除集级覆盖回落项目设置/模板默认（创建表单只会传非空串）。
    // noCoerce：声线令牌不做数字→字符串强转（数字 123 视同笔误拒绝，而非静默变成 '123' 下发供应商）；
    // test：执行链按 ASCII 判定令牌有效性，非 ASCII 会被静默丢弃回落实例声线——在写入侧就拒掉
    voice: {
      kind: 'string',
      nullable: true,
      noCoerce: true,
      transform: (s) => s.trim(),
      test: (s) => /^[\x20-\x7e]+$/.test(s),
      hint: '需为供应商可接受的 ASCII 声线令牌（如 Cherry 或 模型:音色；含中文/全角字符会被执行链视同无效并回落默认声线）',
    },
    // 用户确认「使用平台默认声线」的凭证（配音启动闸放行依据；不参与声线解析本身）
    ack_default: { kind: 'boolean' },
  },
  llm: {
    temperature: { kind: 'number', lo: 0, hi: 2, nullable: true },
    max_tokens: { kind: 'number', lo: 256, hi: 65536, int: true, nullable: true },
  },
  compliance: {
    // nullable：null 表示清除 run 覆盖（回落品牌设置），由路由层删除该键
    enabled: { kind: 'boolean', nullable: true },
  },
}

/** 某组白名单键（界面契约与探针按它对账：前端多给会被 400 的字段、或少给的字段都判红） */
export function runParamFields(group: ParamGroup): string[] {
  return Object.keys(RULES[group])
}

/**
 * 校验结果（route 转 400 用）：错误列表（空 = 合法）。
 * `mode` 缺省为写侧准入：调用方是「要不要让这次写入成立」的判定者时不必传参，
 * 只有拿已存盘的历史值做读侧推理时才显式传 `'shape'`（见 RunParamsCheckMode）。
 */
export function validateRunParams(
  raw: unknown,
  mode: RunParamsCheckMode = 'write',
): { params: RunParams; errors: string[] } {
  const errors: string[] = []
  if (raw === undefined || raw === null) return { params: {}, errors }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { params: {}, errors: ['_params 需为对象（{ image|video|audio|llm|compliance: {...} }）'] }
  }
  const params: RunParams = {}
  const obj = raw as Record<string, unknown>
  for (const [group, value] of Object.entries(obj)) {
    if (!(PARAM_GROUPS as readonly string[]).includes(group)) {
      errors.push(`_params.${group} 不是可覆盖分组（允许：${PARAM_GROUPS.join('/')}）`)
      continue
    }
    if (value === undefined || value === null) continue
    if (typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`_params.${group} 需为对象`)
      continue
    }
    const rules = RULES[group as ParamGroup]
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const rule = rules[key]
      if (!rule) {
        errors.push(`_params.${group}.${key} 不是可覆盖参数（允许：${Object.keys(rules).join('/')}）`)
        continue
      }
      if (v === undefined || v === '') continue
      if (v === null) {
        // nullable 的字段保留 null（路由层据此删键实现「清除覆盖」）；其余视同未设
        if (rule.nullable) out[key] = null
        continue
      }
      if (rule.kind === 'boolean') {
        if (typeof v !== 'boolean') {
          errors.push(`_params.${group}.${key} 需为布尔值`)
          continue
        }
        out[key] = v
      } else if (rule.kind === 'string') {
        if (typeof v !== 'string' && !(typeof v === 'number' && !rule.noCoerce)) {
          errors.push(`_params.${group}.${key} 需为字符串`)
          continue
        }
        const s = rule.transform ? rule.transform(String(v)) : String(v)
        if (!s) continue
        if (rule.test && !rule.test(s)) {
          errors.push(`_params.${group}.${key} 非法（${rule.hint ?? '格式不符'}）`)
          continue
        }
        out[key] = s
        // 退场命中不丢键，只另报一条准入错误：丢键会让三层叠加静默换成另一个型号，
        // 而「不可用」与「没配置」是两件事，界面与读侧都必须指认得出是哪一枚。
        // 计划下线（停止新购）与命名空间未证实变体都不算命中，由退场真源单点判定。
        if (rule.guardRetired && mode === 'write') {
          const rejected = modelRetirementRejection(s)
          if (rejected) errors.push(`_params.${group}.${key} 不可用（${rejected}）`)
        }
      } else {
        const n = Number(v)
        if (!Number.isFinite(n)) {
          errors.push(`_params.${group}.${key} 需为数字`)
          continue
        }
        out[key] = rule.int ? Math.round(clamp(n, rule.lo, rule.hi)) : clamp(n, rule.lo, rule.hi)
      }
    }
    if (Object.keys(out).length > 0) params[group as ParamGroup] = out
  }
  return { params, errors }
}

/**
 * 「null = 清除覆盖」的剔除口径唯一落点：任何把 `_params` 交给设置轴的读取面都必须先过它。
 * 剥空的一组也一并丢掉：留着 `{ llm: {} }` 这种空壳，下一次校验就判成「这组没填」而把整键抹掉——
 * 同一份 `_params` 两次归一得出不同形状，固化进 run 快照后连续性承接包会把自己的历史误判成来源漂移（409）。
 */
function stripClearSignals(params: RunParams): RunParams {
  for (const group of Object.keys(params) as ParamGroup[]) {
    const block = params[group]
    if (!block) continue
    for (const [key, v] of Object.entries(block)) {
      if (v === null) delete block[key]
    }
    if (Object.keys(block).length === 0) delete params[group]
  }
  return params
}

/**
 * 严格模式：非法即抛（run 创建链路用）。
 * 创建期没有既有覆盖可清，null 一律视同未设，不把惰性空值固化进 run 快照。
 * 退场准入按默认模式计入，所以已下线型号在建 run 期就被拒，不会固化进快照。
 */
export function normalizeRunParamsOrThrow(raw: unknown): RunParams {
  const { params, errors } = validateRunParams(raw)
  if (errors.length > 0) throw new RunParamsError(errors.join('；'))
  return stripClearSignals(params)
}

/**
 * run.input 解析后的对象 → 集级覆盖（与 `readRunParams` 同一判据，供已持有解析结果的读取面复用，
 * 免得为拿参数再 stringify 回 JSON 走一遍解析）。
 */
export function runParamsFromInput(input: Record<string, unknown> | undefined): RunParams {
  return stripClearSignals(validateRunParams(input?.['_params'], 'shape').params)
}

/**
 * run.input JSON → 集级覆盖（损坏/缺省 → {}；context 每步解析用）。
 * 剥除 null 值：null 仅是热调的「清除覆盖」信号，不得参与三层合并
 * （否则会把项目设置的值遮蔽成空，而不是回落到项目设置）。
 * 只判形态：读的是存盘值，退场准入属写入侧的判定；这里既不计退场错误也不丢键——
 * 丢键等于替使用者改写成另一个型号，执行链必须照常看见它并据此失败。
 */
export function readRunParams(inputJson: string | null): RunParams {
  if (!inputJson) return {}
  try {
    return runParamsFromInput(JSON.parse(inputJson) as Record<string, unknown>)
  } catch {
    return {}
  }
}
