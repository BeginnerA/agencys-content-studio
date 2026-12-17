import type { Checker } from '../../probe-lib'
import type { StepContext } from '../../../src/pipeline/context'

/** easy 链 ffmpeg_merge 动作槽已随批次②退场：原「本地合成保留原声 / 篡改字幕拒绝」案例驱动 creationMerge，随槽位一同退役。 */
export async function probeDialogueCompose({ check }: Checker, ctx: StepContext, _subtitleId: number): Promise<void> {
  const { bootstrapActions } = await import('../../../src/bootstrap-actions')
  bootstrapActions()
  const { getAction } = await import('../../../src/pipeline/action-registry')
  const { actionChainOf } = await import('../../../src/pipeline/chain')
  const { creationMerge } = await import('../../../src/services/creation-chat/actions/creation-merge')
  check(getAction('ffmpeg_merge', actionChainOf(ctx.run)) !== creationMerge, 'easy 链 ffmpeg_merge 动作槽已退场：历史 easy run 不再分派 creationMerge 合成')
}
