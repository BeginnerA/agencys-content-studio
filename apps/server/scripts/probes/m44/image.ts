import type { Checker } from '../../probe-lib'
import type { StepContext } from '../../../src/pipeline/context'

/** easy 链 ai_image 动作槽已随批次②退场：原「首帧角色提示/参考图/恢复/漂移」案例驱动 creationImage，随槽位一同退役。 */
export async function probeDialogueImage({ check }: Checker, ctx: StepContext): Promise<void> {
  const { bootstrapActions } = await import('../../../src/bootstrap-actions')
  bootstrapActions()
  const { getAction } = await import('../../../src/pipeline/action-registry')
  const { actionChainOf } = await import('../../../src/pipeline/chain')
  const { creationImage } = await import('../../../src/services/creation-chat/actions/creation-image')
  check(getAction('ai_image', actionChainOf(ctx.run)) !== creationImage, 'easy 链 ai_image 动作槽已退场：历史 easy run 不再分派 creationImage')
}
