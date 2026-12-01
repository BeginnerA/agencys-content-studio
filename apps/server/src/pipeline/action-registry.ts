import type { ActionChain } from './chain'
import type { StepContext } from './context'
import type { StepResult } from './types'

export type ActionFn = (ctx: StepContext) => Promise<StepResult>

type ActionSlot = 'default' | ActionChain

/** action 实现注册表。基座只持有注册机制与通用实现；产品专属实现由组合根注册，
 *  基座因此不 import 任何产品目录。key 是模板契约的一部分（run 创建时随 template_snapshot 冻结），注册后不得改名。
 *  一个 key 可有多个链实现，但一个槽只能一个实现；静默覆盖会让「后注册者赢」悄悄改变执行语义，故重复注册直接抛错。 */
const registry = new Map<string, Map<ActionSlot, ActionFn>>()

function registerSlot(key: string, slot: ActionSlot, fn: ActionFn): void {
  let slots = registry.get(key)
  if (!slots) {
    slots = new Map<ActionSlot, ActionFn>()
    registry.set(key, slots)
  }
  if (slots.has(slot)) {
    throw new Error(`action「${key}」的 ${slot} 槽重复注册：一个 key 的一个槽只允许一个实现，请检查是否有两处注册点声明了同一槽`)
  }
  slots.set(slot, fn)
}

export function registerAction(key: string, fn: ActionFn): void {
  registerSlot(key, 'default', fn)
}

export function registerChainAction(key: string, chain: ActionChain, fn: ActionFn): void {
  registerSlot(key, chain, fn)
}

export function getAction(key: string, chain?: ActionChain): ActionFn {
  const slots = registry.get(key)
  if (!slots) throw new Error(`action「${key}」未注册`)
  const fn = chain === undefined ? slots.get('default') : slots.get(chain) ?? slots.get('default')
  if (!fn) {
    throw new Error(`action「${key}」在${chain === undefined ? ' default 槽' : `链「${chain}」与 default 槽`}均无可用实现`)
  }
  return fn
}

export function listActionKeys(): string[] {
  return [...registry.keys()]
}
