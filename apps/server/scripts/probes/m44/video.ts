import type { Checker } from '../../probe-lib'
import type { StepContext } from '../../../src/pipeline/context'
import type { Asset } from '../../../src/db/schema'

/** easy 链 ai_video 动作槽已随批次②退场：原「原生对白请求/恢复/漂移/无声拒绝」案例驱动 creationVideo，随槽位一同退役。 */
export async function probeDialogueVideo({ check }: Checker, ctx: StepContext, _sample: Asset): Promise<void> {
  const { bootstrapActions } = await import('../../../src/bootstrap-actions')
  bootstrapActions()
  const { getAction } = await import('../../../src/pipeline/action-registry')
  const { actionChainOf } = await import('../../../src/pipeline/chain')
  const { creationVideo } = await import('../../../src/services/creation-chat/actions/creation-video')
  check(getAction('ai_video', actionChainOf(ctx.run)) !== creationVideo, 'easy 链 ai_video 动作槽已退场：历史 easy run 不再分派 creationVideo')
}
