/** review-chain 分册：引擎真跑离线闸门（挂起 / 放行续跑 / 驳回重跑） */
import { type M42Ctx , PROBE_TPL } from './lib'

export async function runReviewChain(ctx: M42Ctx): Promise<void> {
  const { check, mkProject, until } = ctx
      const { initDb, db } = await import('../../../src/db')
      const { pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { eq, and } = await import('drizzle-orm')
      const { saveTemplate } = await import('../../../src/pipeline/loader')
      const { createRunRow } = await import('../../../src/services/run-create')
      const { ensureProjectDirs } = await import('../../../src/services/storage')
      const { engine } = await import('../../../src/pipeline/engine')
      await initDb()
      saveTemplate('m42-gate-probe', PROBE_TPL)
      const runOf = async (id: number) => (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, id)))[0]!
      const stepOf = async (runId: number, key: string) => (await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, key))))[0]!

      const projectId = await mkProject('m42-chain')
      ensureProjectDirs(projectId)
      const run = await createRunRow({ projectId, templateKey: 'm42-gate-probe', input: { topic: '闸门' } })
      engine.startRun(run.id)
      check(await until(async () => (await runOf(run.id)).status === 'waiting_input'), '闸门步骤产物完成后 run 挂起为 waiting_input（引擎既有语义）')
      const hung = await runOf(run.id)
      const draft = await stepOf(run.id, 'draft')
      check(draft.status === 'waiting_input' && !!draft.output?.includes('asset_ids'), '挂起发生在产物落地之后：本步保留待审产物而非空挂')
      check((await stepOf(run.id, 'polish')).status === 'pending', '审阅未决策前下游步骤不启动（费用与产物都不继续）')
      check(hung.currentStepKey === 'draft', 'run.currentStepKey 指向待审步骤（前端定位面板）')
      const projected = JSON.stringify({ status: hung.status, current: hung.currentStepKey })
      check(projected.includes('waiting_input'), '等待态可被投影透传（不改引擎状态语义）')

      await engine.approveGate(run.id, 'draft', { note: '画面可以' })
      check(await until(async () => (await runOf(run.id)).status === 'completed'), '放行 → 自动续跑至完成')
      const approved = await stepOf(run.id, 'draft')
      check(approved.status === 'succeeded' && JSON.parse(approved.output!).gate?.decision === 'approve' && !!approved.output?.includes('画面可以'), 'approve 落本步 succeeded 并留决策与意见痕迹')
      check((await stepOf(run.id, 'polish')).status === 'succeeded', '下游步骤在放行后才执行（顺序可信）')

      const run2 = await createRunRow({ projectId, templateKey: 'm42-gate-probe', input: { topic: '闸门' } })
      engine.startRun(run2.id)
      check(await until(async () => (await runOf(run2.id)).status === 'waiting_input'), '第二次制作同样在闸前挂起（闸门不被上次决策记忆）')
      await engine.rejectGate(run2.id, 'draft', { note: '重做' })
      const rejected = await stepOf(run2.id, 'draft')
      check(rejected.status === 'pending' && !!rejected.output?.includes('reject'), '驳回 → 本步回到 pending，修改意见留在 output')
      // 驳回不是「放行旧产物」：本步必须重做并重新挂起等人确认（旧实现按 review 豁免 gate，
      // 导致被拒产物复用且复审被跳过——本步固定修正后的契约）
      const rehung = await until(async () => {
        const s = await stepOf(run2.id, 'draft')
        return s.attempts === 2 && s.status === 'waiting_input'
      })
      check(rehung, '驳回后该步整体重跑并再次挂起待复审（被拒产物不复用，复审不可跳过）')
      const rerun = await stepOf(run2.id, 'draft')
      check(
        rerun.attempts === 2 && JSON.parse(rerun.input ?? '{}')._review?.note === '重做',
        '驳回＝整步重做（attempts+1，修改意见经 _review 注入本轮输入）',
      )
      await engine.approveGate(run2.id, 'draft', { note: '复审通过' })
      check(await until(async () => (await runOf(run2.id)).status === 'completed'), '复审放行 → 续跑至完成')
      const approvedAgain = await stepOf(run2.id, 'draft')
      check(
        approvedAgain.attempts === 2 && approvedAgain.status === 'succeeded' && JSON.parse(approvedAgain.output!).gate?.decision === 'approve',
        '复审 approve 落本步 succeeded（attempts 保持 2，不重复计次）',
      )
      const sameRun = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run2.id))
      check(sameRun.length === 1, '驳回重跑在原 run 内推进，不新建 run（与会话恢复路径区分）')
}
