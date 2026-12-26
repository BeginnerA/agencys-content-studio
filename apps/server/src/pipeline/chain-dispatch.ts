import type { PipelineRun } from '../db/schema'
import { getAction, type ActionFn } from './action-registry'
import { actionChainOf, EASY_CHAIN_EXECUTE_DENIED_MESSAGE, isEasyChainRun } from './chain'

/**
 * 运行链步骤动作的唯一派发入口。
 *
 * 先按链身份把已退场的轻松创作链拒掉，再按链取槽位实现。拒绝必须落在这一个点：
 * 历史 easy run 仍能从多条通道进入执行（全局轮询取 queued 行、重启中断恢复、运行级闸门批准），
 * 逐张贴补丁必然漏；而注册表按链回落 default 槽，单删 easy 变体也止不住血。
 * 派发即意味着付费外呼（图像 / 视频 / 配音 / 合成都在动作体内建任务），所以宁可让步骤直接失败并留痕。
 *
 * 本模块只依赖注册机制（action-registry），不 import 动作实现清单：装载通用实现并注册是引擎侧的既有副作用，
 * 这里多接一条实现清单的边会把本模块卷进 actions ↔ engine 的既有循环。
 */
type RunActionResolver = (key: string, run: Pick<PipelineRun, 'templateKey' | 'chainKind'>) => ActionFn | null

const runActionResolvers: RunActionResolver[] = []

/**
 * 注册运行链级动作解析器：仅对模板 key 匹配的动态模板返回步骤实现，不注册 action key，
 * 因此不改变 action 注册表的可见键集。多个解析器按注册序首个非空结果生效。
 */
export function registerRunActionResolver(resolver: RunActionResolver): void {
  if (!runActionResolvers.includes(resolver)) runActionResolvers.push(resolver)
}

export function resolveStepAction(key: string, run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): ActionFn {
  if (isEasyChainRun(run)) throw new Error(EASY_CHAIN_EXECUTE_DENIED_MESSAGE)
  for (const resolver of runActionResolvers) {
    const action = resolver(key, run)
    if (action) return action
  }
  return getAction(key, actionChainOf(run))
}
