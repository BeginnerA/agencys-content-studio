import type { PipelineRun } from '../db/schema'
import { DEFAULTS_REF_FIELDS, DEFAULTS_REF_HINT } from '../services/project-settings'
import type { RunParams } from '../services/run-params'
import type { ActionChain } from './chain'
import { inputRefKey, isRefShape } from './types'

export interface RunSettings {
  /** 模板 defaults 与 project.settings 合并后的参数（action 参数解析用） */
  llm?: Record<string, unknown>
  image?: Record<string, unknown>
  video?: Record<string, unknown>
  audio?: Record<string, unknown>
}

/** 叠加层只消费这四组键（defaults 里的其它键如 continuity 由各读取面自取原始值） */
const SETTINGS_GROUPS = ['llm', 'image', 'video', 'audio'] as const
type SettingsGroup = (typeof SETTINGS_GROUPS)[number]

/**
 * 模板 defaults 的引用叶子 → 运行输入取值（叠加之前完成，之后才与项目设置/集级参数逐层覆盖）。
 * 引用位与字段登记表面向同一批模板写作者，名单见 project-settings 的 DEFAULTS_REF_FIELDS。
 * 语义与步骤 params 的引用解析一致：输入未填（键不存在）→ 该默认位整叶剔除，等同模板没写这条默认值，
 * 回落到项目设置；取到非有限数字 → 抛错响亮拒绝（数字位拿到文本，下游只判 typeof === 'number'，
 * 静默丢弃等于把模板笔误推给适配器去炸）。
 */
function resolveDefaultsRefs(src: RunSettings | undefined, runInput: Record<string, unknown>): RunSettings {
  const out: RunSettings = {}
  for (const group of SETTINGS_GROUPS) {
    const block = src?.[group]
    if (!block) continue
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(block)) {
      if (!isRefShape(value)) {
        next[key] = value
        continue
      }
      const eligible = DEFAULTS_REF_FIELDS[group]
      const inputKey = inputRefKey(value)
      if (!eligible.includes(key) || inputKey === null) {
        throw new Error(
          `defaults.${group}.${key} 引用了「${value}」，但该位不支持随运行输入推导：` +
            `仅整串 input.<key> 引用且字段在名单内可写（${DEFAULTS_REF_HINT}）`,
        )
      }
      if (!(inputKey in runInput)) continue
      const n = Number(runInput[inputKey])
      if (!Number.isFinite(n)) {
        throw new Error(`defaults.${group}.${key} 引用输入「${inputKey}」的取值需为数字（实得 ${String(runInput[inputKey])}）`)
      }
      next[key] = n
    }
    out[group] = next
  }
  return out
}

/**
 * 设置轴的三层（自低到高）：模板 defaults（引用位已解算）< 项目 settings < run 级 `_params`。
 * 层序只有这一份：叠加读法（`mergeRunSettings`）与逐值读法（`pickSettingsValue`，声线/档位择优走它）
 * 共用同一条回退方向，两处各写一份顺序正是下一次分叉的来源。
 */
export type SettingsLayer = 'defaults' | 'settings' | 'run'
const LAYERS_LOW_TO_HIGH: readonly SettingsLayer[] = ['defaults', 'settings', 'run']
const LAYERS_HIGH_TO_LOW: readonly SettingsLayer[] = [...LAYERS_LOW_TO_HIGH].reverse()

export interface SettingsLayers {
  defaults: RunSettings
  settings: RunSettings
  run: RunParams
}

/**
 * 设置轴上「这个键算不算填了值」，三层同一条判据：
 * - `undefined` / `null` 都不算——run 级 `_params` 的 null 是热调「清除覆盖」的信号，项目设置与
 *   模板 defaults 里的 null 同样是没填（写入侧一直按未设置放行）。叠加若把 null 当实值，
 *   就会出现「启动闸按上层生效、执行链落到实例」的同键两读法分叉；
 * - 空白字符串不算——run 级白名单剔除空串、声线链 `voiceHit` 穿透空白的口径与此一致；
 * - `false` 与 `0` 是实值，照旧遮蔽下层。
 */
const isFilled = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim())

function layerBlock(layers: SettingsLayers, layer: SettingsLayer, group: SettingsGroup): Record<string, unknown> | undefined {
  const source = layers[layer] as Record<string, unknown> | undefined
  const block = source?.[group]
  return block && typeof block === 'object' && !Array.isArray(block) ? (block as Record<string, unknown>) : undefined
}

/** 三层在某组上出现过的键，按「defaults 先、settings 补、run 补」的插入序（叠加产物的键序与此同源） */
function groupKeys(layers: SettingsLayers, group: SettingsGroup): string[] {
  const seen = new Set<string>()
  for (const layer of LAYERS_LOW_TO_HIGH) {
    for (const key of Object.keys(layerBlock(layers, layer, group) ?? {})) seen.add(key)
  }
  return [...seen]
}

/**
 * 一个键在设置轴上的生效层：自高到低第一个「填了值」的取值，三层都没填则 null。
 * `accepts` 让调用方带上自己的合法值判据（如声线的「非 ASCII 令牌不算」），层序本身不由调用方重写。
 */
export function pickSettingsValue(
  layers: SettingsLayers,
  group: SettingsGroup,
  key: string,
  accepts: (v: unknown) => boolean = () => true,
): { value: unknown; layer: SettingsLayer } | null {
  for (const layer of LAYERS_HIGH_TO_LOW) {
    const block = layerBlock(layers, layer, group)
    if (!block || !(key in block) || !isFilled(block[key]) || !accepts(block[key])) continue
    return { value: block[key], layer }
  }
  return null
}

/** 引用解算 + 三层收拢，得到设置轴的唯一读取面（叠加与逐值读法都从这里出发） */
export function resolveSettingsLayers(
  templateDefaults: RunSettings | undefined,
  projectSettings: RunSettings | undefined,
  runParams: RunParams | undefined,
  runInput: Record<string, unknown>,
): SettingsLayers {
  return {
    defaults: resolveDefaultsRefs(templateDefaults, runInput),
    settings: projectSettings ?? {},
    run: runParams ?? {},
  }
}

/**
 * 已收拢的三层 → 合并块：与 `mergeRunSettings` 同一实现，供手上已有 `SettingsLayers` 的读侧复用
 * （逐值读法 `pickSettingsValue` 与整块读法必须来自同一份叠加，否则两处会各自合并出一套层序）。
 */
export function mergeSettingsLayers(layers: SettingsLayers): RunSettings {
  const out: RunSettings = {}
  for (const group of SETTINGS_GROUPS) {
    const merged: Record<string, unknown> = {}
    for (const key of groupKeys(layers, group)) {
      const hit = pickSettingsValue(layers, group, key)
      if (hit) merged[key] = hit.value
    }
    out[group] = merged
  }
  return out
}

/**
 * 三层设置叠加的唯一实现：模板 defaults < 项目 settings < run 级 _params。
 * 执行上下文（context.ts）与链路预检必须共用本函数，否则「预检通过/执行拒绝」会各用一套合并口径。
 * `runInput` 是 run 的输入快照（含模板 default 回填值）：defaults 轴的数字位可写 `input.<key>`
 * 跟随它，所以本函数必须拿到输入表才能解析——参数设成必填，漏传的调用点直接编译不过。
 */
export function mergeRunSettings(
  templateDefaults: RunSettings | undefined,
  projectSettings: RunSettings | undefined,
  runParams: RunParams | undefined,
  runInput: Record<string, unknown>,
): RunSettings {
  return mergeSettingsLayers(resolveSettingsLayers(templateDefaults, projectSettings, runParams, runInput))
}

/**
 * run.input 快照 → 引用解析用的输入表。
 * 空串 / 坏 JSON / 非对象一律当空表（与 readRunParams 同宽容口径）：读不到输入时引用位按「未填」处理，
 * 即剔除该默认值回落上层，而不是让一次设置读取失败变成整条链的异常。
 */
export function readRunInput(inputJson: PipelineRun['input'] | null | undefined): Record<string, unknown> {
  if (!inputJson) return {}
  try {
    const parsed = JSON.parse(inputJson) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export type RunSettingsResolver = (
  run: PipelineRun,
  action: string,
  defaults: RunSettings,
) => Promise<RunSettings | null>

const resolvers = new Map<ActionChain, RunSettingsResolver>()

export function registerRunSettingsResolver(chain: ActionChain, resolver: RunSettingsResolver): void {
  if (resolvers.has(chain)) {
    throw new Error(`链「${chain}」重复注册设置解析器：同一条链只允许一个解析器，请检查注册点`)
  }
  resolvers.set(chain, resolver)
}

export async function resolveRunSettings(
  chain: ActionChain,
  run: PipelineRun,
  action: string,
  defaults: RunSettings,
): Promise<RunSettings | null> {
  const resolver = resolvers.get(chain)
  if (!resolver) return null
  return resolver(run, action, defaults)
}
