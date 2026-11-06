/**
 * 启动对账节：旧版遗留的孤儿派生 run 在服务重启对账时被补齐链归属，制作中会话认领它。
 *
 * 与 chain-resume 的「用户主动重跑」互补：用户没点重跑、进程重启后，孤儿 run 仍须能挂回链与会话，
 * 否则轻松创作一侧永远看不到这段执行，链也无法继续。对账只认领与补齐，绝不新建、绝不拉起（零计费）。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase } from './bootstrap'
import { failRunAndPauseWorkflow, insertOrphanDerivedRun, seedConfirmedChain } from './chain-fixture'
import { count, rowsOf, test } from './helpers'

export async function runReconcile(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  await t('对账补齐孤儿派生 run 的链归属，制作中会话认领它并只留一条留痕', async () => {
    const fx = await seedConfirmedChain('重启对账认领')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    const orphanId = await insertOrphanDerivedRun({ id: fx.firstRunId, projectId: fx.projectId, templateKey: 'series-setup' })
    const beforeRuns = await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [fx.projectId])

    const { reconcileCreationSessions } = await import('../../../src/services/creation-chat/store')
    await reconcileCreationSessions()
    await reconcileCreationSessions()

    const orphan = (await rowsOf<{ workflow_id: number | null; workflow_seq: number | null; chain_kind: string | null }>(
      'SELECT workflow_id, workflow_seq, chain_kind FROM pipeline_runs WHERE id = ?',
      [orphanId],
    ))[0]!
    assert.equal(orphan.workflow_id, fx.workflowId, `对账应补齐 workflow_id（实得 ${orphan.workflow_id}）`)
    assert.equal(orphan.workflow_seq, 0, `对账应补齐段序（实得 ${orphan.workflow_seq}）`)
    assert.equal(orphan.chain_kind, 'route', `对账应补齐链种（实得 ${orphan.chain_kind}）`)

    const session = (await rowsOf<{ status: string; run_id: number | null }>('SELECT status, run_id FROM creation_sessions WHERE id = ?', [fx.sessionId]))[0]!
    assert.equal(session.status, 'started', `会话应保持制作中（实得 ${session.status}）`)
    assert.equal(session.run_id, orphanId, `会话应认领孤儿派生 run（实得 ${session.run_id}）`)
    assert.equal((await rowsOf<{ status: string }>('SELECT status FROM workflows WHERE id = ?', [fx.workflowId]))[0]?.status, 'active', '认领后链应恢复 active')
    assert.equal(await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [fx.projectId]), beforeRuns, '对账不得新建 run')

    const adoptMessages = (await rowsOf<{ payload: string | null }>('SELECT payload FROM creation_messages WHERE session_id = ?', [fx.sessionId])).filter((row) => {
      try {
        return (JSON.parse(row.payload ?? '{}') as { kind?: string }).kind === 'resume-adopt'
      } catch {
        return false
      }
    })
    assert.equal(adoptMessages.length, 1, `认领留痕应幂等只落一条（实得 ${adoptMessages.length}）`)
  })
}
