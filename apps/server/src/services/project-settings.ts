/**
 * 项目 settings 写时闸门。
 *
 * 背景：`POST/PATCH /projects` 将 `settings` 任意 JSON 直存（routes/projects.ts:176），
 * 运行时 `ai-video.ts` / `ffmpeg-merge/index.ts` 读 `ctx.settings.video.{provider,model,resolution,duration}`
 * 才炸——「填错」成本由用户 + 适配器共同承担。此后把「核实」主体从用户转移到**服务端闸门**
 * （Tier A 纪律：不取消校验，只在写入前挡），并**保持既有 run-params RULES 白名单同源**。
 *
 * 边界（保守治理，遵「不猜测」）：
 * - 仅治理 **明确会引发运行时错** 的字段（对齐 run-params 已登记的 4 组白名单，另含 settings 顶层内部开关：失败自愈、规划记忆注入）。
 * - 项目钉住字段纳入闸门：`video.aspect_ratio` 按单一画幅真源枚举校验，`style_preset_ids` / 旧单值 `style_preset_id` 须为正整数。
 * - **未登记字段一律放行**（如 `video.fps` / `video.duration_per_shot` / `video.subtitle_style`，
 *   `image.size` 走适配器兜底）——避免破坏既有项目。
 * - 一套键只放一个值域：`video.resolution` 是发给供应商的画质档位（`480p`/`720p`/…），
 *   合成落盘尺寸另写 `video.output_size`（`1080x1920` 这类 WxH）。两键同名时代码曾把档位
 *   当尺寸、把尺寸当档位各用一次，写侧按形态互相指路，让填错的人在写入处就看到另一键的名字。
 * - clamp 而非拒绝（duration / max_tokens）：与 run-params 语义一致（越界钳到区间），避免用户被硬错。
 * - 模板 `defaults` 另有一层引用规则：登记过的数字默认位可写 `input.<key>` 跟随运行输入（见 validateTemplateDefaults），
 *   项目 `settings` 无输入轴，同形态串按字面量校验即拒。
 * - 值语义与原 `JSON.stringify(settings)` 完全一致：本服务不改写、只校验，errors 非空即 400。
 */

import { and, eq, isNull } from 'drizzle-orm'
import { parseComposePixelSize, parsePixelSize, parseTierSpelling, RESOLUTION_DOMAIN_HINT } from '../adapters/video-capabilities'
import { db } from '../db'
import { projects } from '../db/schema'
import { inputRefKey, isRefShape } from '../pipeline/types'
import { PLAN_SHOT_DURATION_MAX } from './creation-chat/contract'
import { parseJsonObjectColumn } from './json-column'
import { ASPECT_RATIOS, isAspectRatio } from './aspect-ratios'

/** 校验失败：路由层转 400 bad_settings（services 不依赖路由层） */
export class ProjectSettingsError extends Error {
  code = 'bad_settings'
  constructor(message: string) {
    super(message)
    this.name = 'ProjectSettingsError'
  }
}

const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

type FieldValidator = (v: unknown) => string | null

/** 非空字符串（trim 后）；空串视为未设置放行（向后兼容既有 settings 空字段） */
const strField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return `${label} 需为字符串`
  return null
}

/** 数字字段（可选 clamp 到区间；int=true 时提示需为整数但不强制） */
const numField = (label: string, lo: number, hi: number, opts: { int?: boolean } = {}): FieldValidator => (v) => {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return `${label} 需为数字`
  if (opts.int && !Number.isInteger(n)) return `${label} 需为整数`
  // 越界不视为错误：与 run-params 语义一致（clamp 到区间），只在明显非数字时报
  void clampNum(n, lo, hi)
  return null
}

/**
 * 画质档位键（发给供应商的画质档）：档名不手抄，等价写法由档位真源解析（大小写 / 裸高度 / `2K` 都能认），
 * 提示文案与值域同源。像素串在这里就拒掉并指路同块的合成键——把 `1080x1920` 当档位收下，
 * 它会原样出现在只认档位的通道的请求体里，而合成侧再也拿不到这个尺寸。
 */
const tierField = (label: string, crossLabel: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return `${label} 需为字符串`
  const s = v.trim()
  if (!s) return null
  if (parsePixelSize(s)) return `${label} 只收画质档位（${RESOLUTION_DOMAIN_HINT}）；合成落盘尺寸请写 ${crossLabel}（收到 ${JSON.stringify(v)}）`
  if (parseTierSpelling(s)) return null
  return `${label} 需为 ${RESOLUTION_DOMAIN_HINT}（收到 ${JSON.stringify(v)}）`
}

/**
 * 合成落盘尺寸（ffmpeg 输出的像素宽高）：WxH 且宽高为正偶数——libx264 `yuv420p` 吃不下奇数，
 * 过去让奇数一路带到编码阶段才报错。档位写在这里同样拒掉并指路同块的画质档位键。
 */
const outputSizeField = (label: string, crossLabel: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return `${label} 需为字符串`
  const s = v.trim()
  if (!s) return null
  if (parseComposePixelSize(s)) return null
  if (parsePixelSize(s)) return `${label} 的 WxH 宽高需为偶数（收到 ${JSON.stringify(v)}）`
  return `${label} 需为 宽x高（如 1080x1920）；画质档位请写 ${crossLabel}（收到 ${JSON.stringify(v)}）`
}

/** 字符串值映射（基调词 → 网关枚举值）：未设置放行，其余须为纯对象且值全为字符串 */
const stringMapField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'object' || Array.isArray(v)) return `${label} 需为 { 基调词: 值 } 对象`
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val !== 'string') return `${label}.${k} 需为字符串`
  }
  return null
}

/** 布尔开关字段：未设置（undefined/null）放行，其余必须是严格布尔值 */
const boolField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  return typeof v === 'boolean' ? null : `${label} 需为布尔值（true/false）`
}

/** 图片尺寸：WxH（与 run-params.image.size 同规则） */
const imageSizeField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return `${label} 需为字符串`
  const s = v.trim()
  if (!s) return null
  return parsePixelSize(s) ? null : `${label} 需为 宽x高（如 832x1248，收到 ${JSON.stringify(v)}）`
}

/** 画幅比例：空白视为未设置；其余须命中单一画幅真源枚举 */
const aspectRatioField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return `${label} 需为字符串`
  const s = v.trim()
  if (!s) return null
  if (isAspectRatio(s)) return null
  return `${label} 需为 ${ASPECT_RATIOS.join('|')}（收到 ${JSON.stringify(v)}）`
}

/** 风格预设多选 id 数组：未设置放行；其余须为数组且每项为正整数 */
const positiveIntListField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (!Array.isArray(v)) return `${label} 需为正整数数组`
  for (const item of v) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      return `${label} 需为正整数数组（收到 ${JSON.stringify(item)}）`
    }
  }
  return null
}

/** 正向整数 id 单值（旧单值键兼容）：未设置或 null 放行 */
const positiveIntField = (label: string): FieldValidator => (v) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
    return `${label} 需为正整数（收到 ${JSON.stringify(v)}）`
  }
  return null
}

/**
 * 已登记字段白名单（与 run-params.ts RULES 对齐 + 兼容现网 settings 消费点）。
 * 未知字段一律放行；不做「设置 schema 收紧」。
 * 按「块名」生成：项目 `settings` 与模板 `defaults` 是同一批字段、同一批判定，只有报错前缀不同
 * ——抄第二份规则必然出现「一处改了另一处没改」，模板里的档位/尺寸错位就是这么活下来的。
 */
type SettingGroups = 'video' | 'image' | 'audio' | 'llm'
const GROUPS: SettingGroups[] = ['video', 'image', 'audio', 'llm']

const buildValidators = (root: string): Record<SettingGroups, Record<string, FieldValidator>> => ({
  video: {
    provider: strField(`${root}.video.provider`),
    model: strField(`${root}.video.model`),
    resolution: tierField(`${root}.video.resolution`, `${root}.video.output_size`),
    output_size: outputSizeField(`${root}.video.output_size`, `${root}.video.resolution`),
    // 上界与 run-params 的集级时长取同一枚平台常量；模板 defaults 里该位还可写 `input.<key>`
    // 跟随运行输入，越界由输入自身值域挡（见下方引用闸门），此处不再手抄数字。
    duration: numField(`${root}.video.duration`, 1, PLAN_SHOT_DURATION_MAX),
    aspect_ratio: aspectRatioField(`${root}.video.aspect_ratio`),
  },
  image: {
    provider: strField(`${root}.image.provider`),
    model: strField(`${root}.image.model`),
    size: imageSizeField(`${root}.image.size`),
  },
  audio: {
    provider: strField(`${root}.audio.provider`),
    voice: strField(`${root}.audio.voice`),
    speed: numField(`${root}.audio.speed`, 0.1, 4),
    emotion_map: stringMapField(`${root}.audio.emotion_map`),
  },
  llm: {
    temperature: numField(`${root}.llm.temperature`, 0, 2),
    max_tokens: numField(`${root}.llm.max_tokens`, 256, 65536, { int: true }),
  },
})

/**
 * 模板 defaults 里允许写「整串引用运行输入」的字段登记表（组名 → 字段名）。
 * 入选两条判据：取值是数字，且运行时只从三层叠加之后的 `ctx.settings` 读它——引用叶子是在
 * `mergeRunSettings` 里替换的，绕开叠加的读取面拿不到解析结果。
 * 曾按「读取面绕开叠加」被排除、现已接回叠加的位：`llm.temperature` / `llm.max_tokens`（连续性目标推导）、
 * `audio.voice` / `audio.provider`（配音生效链）。它们仍不在名单里，理由已换成「没有模板需要让这两位跟随运行输入」——
 * 要开放引用只需把字段名登记进来，读取侧不必再改。
 */
export const DEFAULTS_REF_FIELDS: Record<SettingGroups, readonly string[]> = {
  video: ['duration', 'duration_per_shot', 'fps'],
  audio: ['speed'],
  image: [],
  llm: [],
}

/** 可引用位的短文案（闸门报错与运行时抛错共用，名单改动不必两处同步） */
export const DEFAULTS_REF_HINT: string = Object.entries(DEFAULTS_REF_FIELDS)
  .filter(([, keys]) => keys.length > 0)
  .map(([group, keys]) => `${group}.${keys.join(' / ')}`)
  .join('、')

/** 项目级失败自愈开关键；与 run-autoheal.ts / web auto-heal.ts 的 AUTO_HEAL_SETTING_KEY 同值（探针跨包对账） */
export const AUTO_HEAL_SETTING_KEY = '_auto_heal'

/**
 * 规划期项目记忆注入开关；缺省（未出现 / null）即开启，显式 false 关闭。
 * 与 AUTO_HEAL_SETTING_KEY 一样属于 settings 顶层内部键，键名只在本文件声明。
 */
export const MEMORY_CONTEXT_SETTING_KEY = '_memory_context'

/**
 * 界面拥有写权的 settings 内部键登记表。
 * `PATCH /projects/:id` 是整段替换语义：调用方带着**过期缓存**回写时，自己没读过的内部键会被静默冲掉
 * （自愈开关被列表行缓存抹掉就是这一形）。登记表把这些键的合并口径收在一个函数里，
 * 新增内部键只加一行，不再各写入口自行读-合并-写。
 */
export const SETTINGS_UI_KEYS: readonly string[] = [AUTO_HEAL_SETTING_KEY, MEMORY_CONTEXT_SETTING_KEY]

/** 顶层内部开关白名单：与分组字段共用 validateProjectSettings 闸门，不再有「未登记键放行」的缝隙 */
const TOP_LEVEL_VALIDATORS: Record<string, FieldValidator> = {
  [AUTO_HEAL_SETTING_KEY]: boolField('settings._auto_heal'),
  [MEMORY_CONTEXT_SETTING_KEY]: boolField('settings._memory_context'),
  style_preset_ids: positiveIntListField('settings.style_preset_ids'),
  style_preset_id: positiveIntField('settings.style_preset_id'),
}

/**
 * 内部键合并（POST/PATCH 共用）：
 * - 登记表内的键在新值里**未出现** → 保留旧值（陈旧缓存回写不再冲掉开关）
 * - 显式传 `null` → 清除该键（「关掉开关」是显式动作，不靠漏传来表达）
 * - 其余取值 → 以新值为准
 * - 非内部键完全按新值走（局部更新语义不变）；归属戳 `_caller` 由路由层单独处理：服务端盖章键，客户端漏传=保留旧戳、改写或清除均无效
 */
export function mergeUiOwnedSettings(oldRaw: unknown, incoming: Record<string, unknown>): Record<string, unknown> {
  const next = { ...incoming }
  const oldObj = oldRaw && typeof oldRaw === 'object' && !Array.isArray(oldRaw) ? (oldRaw as Record<string, unknown>) : {}
  for (const key of SETTINGS_UI_KEYS) {
    if (!(key in next)) {
      if (key in oldObj) next[key] = oldObj[key]
      continue
    }
    if (next[key] === null) delete next[key]
  }
  return next
}

/**
 * 校验一块「分组 → 字段」设置（`root` 是它在报错里的路径前缀：项目传 `settings`，模板传 `defaults`）。
 * - 非对象 / 数组 / null → 报错
 * - 分组非对象 → 报错
 * - 已登记字段违规 → 收集错误
 * - 未登记字段（如 video.fps、video.subtitle_style、continuity）→ 放行
 * - `skipRefLeaves`：模板 defaults 侧引用叶子（`input.<key>`）跳过类型判定——值要到运行期才取得到，
 *   引用合法性改由 validateTemplateDefaults 判（项目 settings 没有输入轴，不传该旗标即按字面量校验）。
 */
export function validateSettingsBlock(raw: unknown, root: string, opts: { skipRefLeaves?: boolean } = {}): string[] {
  if (raw === undefined || raw === null) return []
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return [`${root} 需为对象（{ video|image|audio|llm: {...} }）`]
  }
  const obj = raw as Record<string, unknown>
  const validators = buildValidators(root)
  const errors: string[] = []
  for (const group of GROUPS) {
    const value = obj[group]
    if (value === undefined || value === null) continue
    if (typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${root}.${group} 需为对象`)
      continue
    }
    const rules = validators[group]
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const rule = rules[key]
      if (!rule) continue // 未登记字段放行（保守治理）
      if (opts.skipRefLeaves && isRefShape(v)) continue // 引用位交给引用规则
      const err = rule(v)
      if (err) errors.push(err)
    }
  }
  return errors
}

/**
 * 模板 defaults 写侧闸门：字段白名单与项目 settings 同源，另加引用规则——
 * 登记过的数字默认位可写 `input.<key>` 让默认值跟随运行输入（改一次输入即改两处，不必再手抄同一个数）。
 * 拒绝面：未登记的位写引用、引用非 `input.` 形态（步骤产物/项目资产在执行期才取得到）、
 * 引用的输入未声明或不是数字位（int/float）；另加一条——defaults 顶层的旧键也拒引用串，
 * 那里没有解析器，写下去的串会被当成字面量默认值。落在文本校验层而不是加载层，与同块字段校验同一取舍。
 */
export function validateTemplateDefaults(
  raw: unknown,
  inputs: readonly { key: string; kind: string }[],
): string[] {
  const errors = validateSettingsBlock(raw, 'defaults', { skipRefLeaves: true })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return errors
  const obj = raw as Record<string, unknown>
  const kinds = new Map(inputs.map((i) => [i.key, i.kind]))
  for (const group of GROUPS) {
    const block = obj[group]
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue
    const eligible = DEFAULTS_REF_FIELDS[group]
    for (const [key, value] of Object.entries(block as Record<string, unknown>)) {
      if (!isRefShape(value)) continue
      const at = `defaults.${group}.${key}`
      if (!eligible.includes(key)) {
        errors.push(`${at} 不支持跟随运行输入（收到 ${JSON.stringify(value)}）：可写引用的默认位仅 ${DEFAULTS_REF_HINT}`)
        continue
      }
      const inputKey = inputRefKey(value)
      if (inputKey === null) {
        errors.push(`${at} 只支持引用运行输入（形如 input.<key>，收到 ${JSON.stringify(value)}）：步骤产物与项目资产要执行期才取得到，设置叠加在那之前`)
        continue
      }
      const kind = kinds.get(inputKey)
      if (kind === undefined) {
        errors.push(`${at} 引用了未声明的输入「${inputKey}」（模板输入：${[...kinds.keys()].join(', ')}）`)
      } else if (kind !== 'int' && kind !== 'float') {
        errors.push(`${at} 需引用数字输入，但「${inputKey}」是 ${kind} 位`)
      }
    }
  }
  // 顶层旧键（按输入名直接取默认值的那条读侧）不参与四组叠加，也没有引用解析器：
  // 写在这里的引用串会被原样当字面量填进表单，所以在写入处就拒掉。
  for (const [key, value] of Object.entries(obj)) {
    if ((GROUPS as string[]).includes(key)) continue
    if (isRefShape(value)) {
      errors.push(`defaults.${key} 写了引用（${JSON.stringify(value)}）：引用只在 ${DEFAULTS_REF_HINT} 这些位生效，defaults 顶层的键按字面量取用`)
    }
  }
  return errors
}

/**
 * 校验项目 settings 对象（含 settings 顶层内部开关）。返回 errors 列表（空 = 合法）。
 * 顶层开关只属于项目设置：模板 defaults 里它们不参与四组叠加，故不在块校验里判。
 */
export function validateProjectSettings(raw: unknown): string[] {
  const errors = validateSettingsBlock(raw, 'settings')
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return errors
  const obj = raw as Record<string, unknown>
  for (const [key, rule] of Object.entries(TOP_LEVEL_VALIDATORS)) {
    const err = rule(obj[key])
    if (err) errors.push(err)
  }
  return errors
}

/** 严格模式：非法即抛（路由层用） */
export function assertProjectSettingsOrThrow(raw: unknown): void {
  const errors = validateProjectSettings(raw)
  if (errors.length > 0) throw new ProjectSettingsError(errors.join('；'))
}

// ---------- 读侧：设置轴的「项目档」唯一入口 ----------

/** 读侧最小执行器：事务里的读取必须沿用调用方那枚执行器，另开连接会读到未提交前的旧值 */
type SettingsReader = Pick<typeof db, 'select'>

export interface ProjectSettingsReadOptions {
  ex?: SettingsReader
  /**
   * true = 只认未软删的项目（已删除 → 读成空设置）。
   * 配音生效链用它：删除护栏之后不得再把已删项目里的声线算成生效值。其余读侧按 id 直读
   * （回收站里的项目仍要显示它原有配置），这一差异是既有语义——本入口只统一「怎么读这一列」，
   * 不改「读哪一行」，所以必须显式传，不能靠默认值替两边做决定。
   */
  excludeDeleted?: boolean
}

/**
 * `projects.settings` 整表解析后的对象（缺行 / 空列 / 坏 JSON / 非对象 → `{}`）。
 *
 * 为什么收成一处：同一句「select settings from projects where id=?」加一遍 `JSON.parse` 兜底，
 * 原先散在执行链上下文、链路预检、连续性目标推导、配音生效链、实体反推、画布钉住、画布配音等
 * 多处，而宽容口径各不相同（坏值有的落 `{}`、有的落 `null`、有的整行重选），于是「改了项目设置
 * 之后哪条链看得见」取决于先命中哪一份副本。形态收窄只留这一份：坏 JSON 交给读侧当未配置，
 * 各组内部形状由写入侧闸门（`validateProjectSettings`）负责，读侧不再逐组重抄判断。
 */
export async function readProjectSettings(projectId: number, opts: ProjectSettingsReadOptions = {}): Promise<Record<string, unknown>> {
  const where = opts.excludeDeleted ? and(eq(projects.id, projectId), isNull(projects.deletedAt)) : eq(projects.id, projectId)
  const rows = await (opts.ex ?? db).select({ settings: projects.settings }).from(projects).where(where).limit(1)
  return parseJsonObjectColumn<Record<string, unknown>>(rows[0]?.settings, {})
}

/**
 * 设置表里某一组的对象块（缺组 / 非对象 / 数组 → `{}`）。
 * 只消费某一个块（如 `image` 的 provider/model/size）的读侧用它；走三层叠加的读侧不必用它——
 * 层序实现自己会跳过坏形态的组。
 */
export function projectSettingsBlock(settings: Record<string, unknown> | undefined, group: string): Record<string, unknown> {
  const block = settings?.[group]
  return block && typeof block === 'object' && !Array.isArray(block) ? (block as Record<string, unknown>) : {}
}
