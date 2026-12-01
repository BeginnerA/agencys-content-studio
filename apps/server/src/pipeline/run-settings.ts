import type { PipelineRun } from '../db/schema'
import type { ActionChain } from './chain'

export interface RunSettings {
  /** 模板 defaults 与 project.settings 合并后的参数（action 参数解析用） */
  llm?: Record<string, unknown>
  image?: Record<string, unknown>
  video?: Record<string, unknown>
  audio?: Record<string, unknown>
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
