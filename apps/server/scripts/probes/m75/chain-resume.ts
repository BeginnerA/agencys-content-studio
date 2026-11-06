/**
 * 创作链重跑节：项目页「重跑」后链归属与会话关联不得丢失。
 *
 * 真实缺陷现场：轻松创作确认后建了 route 链（首段 run 带 workflow_id/workflow_seq/chain_kind），
 * 段执行失败后用户点重跑 → 旧版 generic resume 建出的派生 run 三个归属字段全空，会话 run_id 仍指旧 run
 * → advanceWorkflow 因 workflow_id 为空直接返回，链永不推进、轻松创作无法再关联。本节锁三件事：
 *   ① 派生 run 继承链归属，会话/链同事务跟随，GET 两个方向都能解析到会话；
 *   ② 旧版已产生的孤儿派生 run 在重跑时被认领而不是再建一条（不二次计费）；
 *   ③ 链 run 的「受理状态不明」任务必须先核验（否则重发可能重复计费）。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase, resetStartCalls, startCalls } from './bootstrap'
import { failRunAndPauseWorkflow, insertAmbiguousTask, insertOrphanDerivedRun, insertStep, seedConfirmedChain } from './chain-fixture'
import { call, count, rowsOf, test } from './helpers'

interface RunRow {
  id: number
  status: string
  workflow_id: number | null
  workflow_seq: number | null
  chain_kind: string | null
  resumed_from_run_id: number | null
}

interface SessionRow {
  id: number
  status: string
  run_id: number | null
  workflow_id: number | null
  run_history: string | null
}

const runOf = async (id: number): Promise<RunRow> => (await rowsOf<RunRow>('SELECT id, status, workflow_id, workflow_seq, chain_kind, resumed_from_run_id FROM pipeline_runs WHERE id = ?', [id]))[0]!
const sessionOf = async (id: number): Promise<SessionRow> => (await rowsOf<SessionRow>('SELECT id, status, run_id, workflow_id, run_history FROM creation_sessions WHERE id = ?', [id]))[0]!
const workflowStatus = async (id: number): Promise<string | null> => (await rowsOf<{ status: string }>('SELECT status FROM workflows WHERE id = ?', [id]))[0]?.status ?? null
const messageKinds = async (sessionId: number): Promise<Array<Record<string, unknown>>> =>
  (await rowsOf<{ payload: string | null }>('SELECT payload FROM creation_messages WHERE session_id = ?', [sessionId])).map((row) => {
    try {
      return JSON.parse(row.payload ?? '{}') as Record<string, unknown>
    } catch {
      return {}
    }
  })

export async function runChainResume(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  await t('链 run 重跑：派生 run 继承链归属，会话与链同步跟随，两端都能解析到会话', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑关联')
    assert.ok(startCalls.includes(fx.firstRunId), '确认后首段 run 应被拉起（打桩记录）')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    assert.equal(await workflowStatus(fx.workflowId), 'paused', '失败后链应暂停（复刻真实落定）')

    const resumed = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(resumed.status, 202, `链 run 重跑应 202，实得 ${resumed.status}：${resumed.body}`)
    const newRunId = Number(resumed.data.run.id)
    assert.notEqual(newRunId, fx.firstRunId, '重跑应产生新的派生 run')

    const derived = await runOf(newRunId)
    assert.equal(derived.workflow_id, fx.workflowId, `派生 run 必须继承 workflow_id（实得 ${derived.workflow_id}）`)
    assert.equal(derived.workflow_seq, 0, `派生 run 必须继承段序（实得 ${derived.workflow_seq}）`)
    assert.equal(derived.chain_kind, 'route', `派生 run 必须继承链种（实得 ${derived.chain_kind}）`)
    assert.equal(derived.resumed_from_run_id, fx.firstRunId, '派生关系仍指向源 run')

    const session = await sessionOf(fx.sessionId)
    assert.equal(session.run_id, newRunId, `会话 runId 必须跟随派生 run（实得 ${session.run_id}）`)
    assert.equal(session.workflow_id, fx.workflowId, '会话仍属同一编排链')
    assert.equal(session.status, 'started', `会话应保持制作中（实得 ${session.status}）`)
    const history = JSON.parse(session.run_history ?? '[]') as Array<{ from?: number; to?: number }>
    assert.ok(history.some((h) => h.from === fx.firstRunId && h.to === newRunId), `runHistory 应记录 ${fx.firstRunId}→${newRunId}，实得 ${JSON.stringify(history)}`)
    const kinds = await messageKinds(fx.sessionId)
    assert.ok(kinds.some((p) => p['kind'] === 'resume-link' && p['from'] === fx.firstRunId && p['to'] === newRunId), '会话应落一条重跑关联留痕')
    assert.equal(await workflowStatus(fx.workflowId), 'active', '重跑后链应恢复 active 以便继续推进')
    assert.ok(startCalls.includes(newRunId), '派生 run 应被拉起（打桩记录）')

    const detail = await call('GET', `/runs/${newRunId}`)
    assert.equal(detail.status, 200, `运行详情应 200，实得 ${detail.status}：${detail.body}`)
    assert.equal(detail.data.creationSessionId, fx.sessionId, `派生 run 详情应能解析到会话（实得 ${detail.data.creationSessionId}）`)
    assert.equal(detail.data.run.workflowId, fx.workflowId, '详情应暴露链归属（workflowId）')
    assert.equal(detail.data.run.workflowSeq, 0, '详情应暴露段序（workflowSeq）')
    assert.equal(detail.data.run.chainKind, 'route', '详情应暴露链种（chainKind）')

    const source = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(source.status, 200, `源 run 详情应 200，实得 ${source.status}：${source.body}`)
    assert.equal(source.data.creationSessionId, fx.sessionId, '源 run 详情应按链归属兜底解析到同一会话')
  })

  await t('旧版孤儿派生 run：重跑认领既有 run，不再新建、不重复拉起', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑认领孤儿')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    const orphanId = await insertOrphanDerivedRun({ id: fx.firstRunId, projectId: fx.projectId, templateKey: 'series-setup' })
    const beforeRuns = await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [fx.projectId])
    resetStartCalls()

    const resumed = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(resumed.status, 202, `孤儿派生 run 应被认领并 202，实得 ${resumed.status}：${resumed.body}`)
    assert.equal(Number(resumed.data.run.id), orphanId, '响应应返回被认领的既有派生 run，而不是新建')

    const adopted = await runOf(orphanId)
    assert.equal(adopted.workflow_id, fx.workflowId, `孤儿 run 应补齐 workflow_id（实得 ${adopted.workflow_id}）`)
    assert.equal(adopted.workflow_seq, 0, `孤儿 run 应补齐段序（实得 ${adopted.workflow_seq}）`)
    assert.equal(adopted.chain_kind, 'route', `孤儿 run 应补齐链种（实得 ${adopted.chain_kind}）`)
    assert.equal(await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [fx.projectId]), beforeRuns, '认领不得再建第二条派生 run')
    assert.equal(startCalls.length, 0, `认领不得再次拉起执行（实得 ${startCalls.length} 次）`)
    assert.equal((await sessionOf(fx.sessionId)).run_id, orphanId, '会话 runId 应改指被认领的派生 run')
    assert.equal(await workflowStatus(fx.workflowId), 'active', '认领后链应恢复 active')

    const again = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(again.status, 409, `重复重跑应 409，实得 ${again.status}：${again.body}`)
    assert.equal(again.code, 'already_resumed', `重复重跑应报 already_resumed，实得 ${again.code}`)
  })

  await t('链 run 受理状态不明任务：详情提示核验，未确认拒绝重跑，确认后放行并继承链归属', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑核验')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    const stepId = await insertStep(fx.firstRunId)
    await insertAmbiguousTask(fx.projectId, fx.firstRunId, stepId)

    const detail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(detail.status, 200, `运行详情应 200，实得 ${detail.status}：${detail.body}`)
    assert.equal(detail.data.resumeNeedsVerification, true, '链 run 的受理状态不明任务应要求先核验')

    const blind = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(blind.status, 409, `未确认核验应 409，实得 ${blind.status}：${blind.body}`)
    assert.equal(blind.code, 'needs_verification', `未确认核验应报 needs_verification，实得 ${blind.code}`)

    const confirmed = await call('POST', `/runs/${fx.firstRunId}/resume`, { confirm_ambiguous: true })
    assert.equal(confirmed.status, 202, `确认核验后应 202，实得 ${confirmed.status}：${confirmed.body}`)
    const derived = await runOf(Number(confirmed.data.run.id))
    assert.equal(derived.workflow_id, fx.workflowId, '确认核验后的派生 run 仍须继承链归属')
    assert.equal(derived.chain_kind, 'route', '确认核验后的派生 run 仍须继承链种')
  })
}
