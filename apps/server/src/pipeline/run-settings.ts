import type { PipelineRun } from '../db/schema'
import type { RunParams } from '../services/run-params'
import type { ActionChain } from './chain'

export interface RunSettings {
  /** 模板 defaults 与 project.settings 合并后的参数（action 参数解析用） */
  llm?: Record<string, unknown>
  image?: Record<string, unknown>
  video?: Record<string, unknown>
  audio?: Record<string, unknown>
}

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
 * 三层设置叠加的唯一实现：模板 defaults < 项目 settings < run 级 _params。
 * 执行上下文（context.ts）与链路预检必须共用本函数，否则「预检通过/执行拒绝」会各用一套合并口径。
 */
export function mergeRunSettings(
  templateDefaults: RunSettings | undefined,
  projectSettings: RunSettings | undefined,
  runParams: RunParams | undefined,
): RunSettings {
  return {
    llm: { ...(templateDefaults?.llm ?? {}), ...(projectSettings?.llm ?? {}), ...effectiveOverrides(runParams?.llm) },
    image: { ...(templateDefaults?.image ?? {}), ...(projectSettings?.image ?? {}), ...effectiveOverrides(runParams?.image) },
    video: { ...(templateDefaults?.video ?? {}), ...(projectSettings?.video ?? {}), ...effectiveOverrides(runParams?.video) },
    audio: { ...(templateDefaults?.audio ?? {}), ...(projectSettings?.audio ?? {}), ...effectiveOverrides(runParams?.audio) },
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
