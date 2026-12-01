import type { PipelineRun } from '../db/schema'

export type ActionChain = 'easy' | 'pro'

export function actionChainOf(run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): ActionChain {
  if (run.chainKind === 'easy') return 'easy'
  if (run.chainKind === 'route') return 'pro'
  throw new Error(`run「${run.templateKey}」缺少有效运行链身份（chain_kind=${String(run.chainKind)}），请先完成存量链回填后再执行`)
}

export const isEasyChainRun = (run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): boolean =>
  actionChainOf(run) === 'easy'
