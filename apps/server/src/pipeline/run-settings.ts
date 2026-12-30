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

/**
 * run 级覆盖里的 null 只是「清除覆盖」的信号（热调写入侧用它表示回落上层），
 * 叠加前必须剥掉：否则 `{ provider: null }` 会把项目设置/默认实例的值遮蔽成空。
 */
function effectiveOverrides(src: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!src) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(src)) {
    if (value !== null) out[key] = value
  }
  return out
}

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
  const base = resolveDefaultsRefs(templateDefaults, runInput)
  return {
    llm: { ...(base.llm ?? {}), ...(projectSettings?.llm ?? {}), ...effectiveOverrides(runParams?.llm) },
    image: { ...(base.image ?? {}), ...(projectSettings?.image ?? {}), ...effectiveOverrides(runParams?.image) },
    video: { ...(base.video ?? {}), ...(projectSettings?.video ?? {}), ...effectiveOverrides(runParams?.video) },
    audio: { ...(base.audio ?? {}), ...(projectSettings?.audio ?? {}), ...effectiveOverrides(runParams?.audio) },
  }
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
