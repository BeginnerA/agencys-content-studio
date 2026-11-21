import type { StepContext } from './context'
import type { StepResult } from './types'

export type ActionFn = (ctx: StepContext) => Promise<StepResult>

/** action 实现注册表。基座只持有注册机制与通用实现；产品专属实现由组合根注册，
 *  基座因此不 import 任何产品目录。key 是模板契约的一部分（run 创建时随 template_snapshot 冻结），注册后不得改名。
 *  一个 key 只允许一个实现：注册分散在基座与产品两处，静默覆盖会让「后注册者赢」悄悄改变执行语义，故重复注册直接抛错。 */
const registry = new Map<string, ActionFn>()

export function registerAction(key: string, fn: ActionFn): void {
  if (registry.has(key)) {
    throw new Error(`action「${key}」重复注册：一个 key 只允许一个实现，请检查是否有两处注册点声明了同一 key`)
  }
  registry.set(key, fn)
}

export function getAction(key: string): ActionFn {
  const fn = registry.get(key)
  if (!fn) throw new Error(`action「${key}」未注册`)
  return fn
}

export function listActionKeys(): string[] {
  return [...registry.keys()]
}
