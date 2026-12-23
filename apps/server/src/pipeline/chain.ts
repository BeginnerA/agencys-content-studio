import type { PipelineRun } from '../db/schema'

export type ActionChain = 'easy' | 'pro'

export function actionChainOf(run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): ActionChain {
  if (run.chainKind === 'easy') return 'easy'
  if (run.chainKind === 'route') return 'pro'
  throw new Error(`run「${run.templateKey}」缺少有效运行链身份（chain_kind=${String(run.chainKind)}），请先完成存量链回填后再执行`)
}

export const isEasyChainRun = (run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): boolean =>
  actionChainOf(run) === 'easy'

// 轻松创作批准链已整块退场：历史 easy run 只剩只读查看价值，任何会真实付费的步骤执行一律拒绝。
// 这句文案由「引擎动作派发闸」与「运行级闸门路由」共用，改措辞必须两处一起改（探针同时锚这两侧）。
export const EASY_CHAIN_EXECUTE_DENIED_MESSAGE =
  '所属运行来自已下线的轻松创作批准链，不再执行任何步骤；历史产物可在运行详情与素材库查看'
