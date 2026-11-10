/**
 * 创作链重跑节：项目页「重跑」后链归属与会话关联不得丢失。
 *
 * 真实缺陷现场：轻松创作确认后建了 route 链（首段 run 带 workflow_id/workflow_seq/chain_kind），
 * 段执行失败后用户点重跑 → 旧版 generic resume 建出的派生 run 三个归属字段全空，会话 run_id 仍指旧 run
 * → advanceWorkflow 因 workflow_id 为空直接返回，链永不推进、轻松创作无法再关联。本节锁三件事：
 *   ① 重跑留在原 run：链归属与段序不变、会话不换 run、不留跨 run 留痕，详情仍能解析到会话；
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

  await t('链 run 重跑：留在原 run，链归属与会话不变，链恢复推进', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑关联')
    assert.ok(startCalls.includes(fx.firstRunId), '确认后首段 run 应被拉起（打桩记录）')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    assert.equal(await workflowStatus(fx.workflowId), 'paused', '失败后链应暂停（复刻真实落定）')
    const failedDetail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(failedDetail.data.resumeMode, 'same_run', '无可认领孤儿时详情应说明续跑留在原 run')

    const resumed = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(resumed.status, 202, `链 run 重跑应 202，实得 ${resumed.status}：${resumed.body}`)
    const newRunId = Number(resumed.data.run.id)
    assert.equal(newRunId, fx.firstRunId, '重跑应留在原 run')
    assert.equal(resumed.data.mode, 'same_run')

    const same = await runOf(fx.firstRunId)
    assert.equal(same.workflow_id, fx.workflowId, '原 run 保持 workflow_id')
    assert.equal(same.workflow_seq, 0, '原 run 保持段序')
    assert.equal(same.chain_kind, 'route', '原 run 保持链种')
    assert.equal(same.resumed_from_run_id, null, '同 run 续跑不写派生关系')

    const session = await sessionOf(fx.sessionId)
    assert.equal(session.run_id, fx.firstRunId, '会话 runId 保持原 run')
    assert.equal(session.workflow_id, fx.workflowId, '会话仍属同一编排链')
    assert.equal(session.status, 'started', `会话应保持制作中（实得 ${session.status}）`)
    const history = JSON.parse(session.run_history ?? '[]') as Array<{ from?: number; to?: number }>
    assert.equal(history.some((h) => h.from === fx.firstRunId && h.to !== fx.firstRunId), false, '同 run 续跑不产生跨 run 历史')
    const kinds = await messageKinds(fx.sessionId)
    assert.equal(kinds.some((p) => p['kind'] === 'resume-link'), false, '同 run 续跑不落跨 run 关联消息')
    assert.equal(await workflowStatus(fx.workflowId), 'active', '重跑后链应恢复 active 以便继续推进')
    assert.ok(startCalls.includes(fx.firstRunId), '原 run 应被重新拉起')

    const detail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(detail.status, 200, `运行详情应 200，实得 ${detail.status}：${detail.body}`)
    assert.equal(detail.data.creationSessionId, fx.sessionId, `运行详情应能解析到会话（实得 ${detail.data.creationSessionId}）`)
    assert.equal(detail.data.run.workflowId, fx.workflowId, '详情应暴露链归属（workflowId）')
    assert.equal(detail.data.run.workflowSeq, 0, '详情应暴露段序（workflowSeq）')
    assert.equal(detail.data.run.chainKind, 'route', '详情应暴露链种（chainKind）')
    assert.equal(detail.data.resumeMode, null, '已重新受理的 run 不应再提示续跑模式')
    assert.deepEqual(detail.data.resumeTasks, [], '已重新受理的 run 不应再给出续跑任务清单')
  })

  await t('旧版孤儿派生 run：重跑认领既有 run，不再新建、不重复拉起', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑认领孤儿')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    const orphanId = await insertOrphanDerivedRun({ id: fx.firstRunId, projectId: fx.projectId, templateKey: 'series-setup' })
    const beforeRuns = await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [fx.projectId])
    resetStartCalls()

    const detail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(detail.data.resumeMode, 'derived', '存在可认领孤儿时详情应提示派生续跑（认领既有 run）')

    const resumed = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(resumed.status, 202, `孤儿派生 run 应被认领并 202，实得 ${resumed.status}：${resumed.body}`)
    assert.equal(Number(resumed.data.run.id), orphanId, '响应应返回被认领的既有派生 run，而不是新建')
    assert.equal(resumed.data.mode, 'derived', '孤儿认领应标记 derived')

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

  await t('链 run 受理状态不明任务：详情提示核验，未确认拒绝重跑，确认后放行并留在原 run', async () => {
    resetStartCalls()
    const fx = await seedConfirmedChain('链重跑核验')
    await failRunAndPauseWorkflow(fx.firstRunId, fx.workflowId)
    const stepId = await insertStep(fx.firstRunId)
    const taskId = await insertAmbiguousTask(fx.projectId, fx.firstRunId, stepId)

    const detail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(detail.status, 200, `运行详情应 200，实得 ${detail.status}：${detail.body}`)
    assert.equal(detail.data.resumeNeedsVerification, true, '链 run 的受理状态不明任务应要求先核验')
    assert.equal(detail.data.resumeMode, 'same_run', '详情应说明确认核验后仍续在原 run')
    const resumeTask = (detail.data.resumeTasks as Array<Record<string, unknown>>).find((t) => t.id === taskId)
    assert.ok(resumeTask, '详情的续跑任务清单应包含未成功的任务')
    assert.equal(resumeTask.status, 'pending', `任务状态应如实透出（实得 ${String(resumeTask.status)}）`)
    assert.equal(resumeTask.attempts, 1, '任务尝试次数应如实透出')
    assert.equal(resumeTask.has_task_id, false, '无外部任务号应为 false')
    assert.equal(resumeTask.has_result_asset, false, '无产物应为 false')
    assert.equal(resumeTask.resubmittable, false, '受理状态不明但无供应商任务号的任务不进入重投名单（由核验闸确认）')
    assert.equal(resumeTask.label, `图像任务 #${taskId}`, '任务标签应按类型 + 主键自解释')

    const blind = await call('POST', `/runs/${fx.firstRunId}/resume`)
    assert.equal(blind.status, 409, `未确认核验应 409，实得 ${blind.status}：${blind.body}`)
    assert.equal(blind.code, 'needs_verification', `未确认核验应报 needs_verification，实得 ${blind.code}`)

    const confirmed = await call('POST', `/runs/${fx.firstRunId}/resume`, { confirm_ambiguous: true })
    assert.equal(confirmed.status, 202, `确认核验后应 202，实得 ${confirmed.status}：${confirmed.body}`)
    assert.equal(Number(confirmed.data.run.id), fx.firstRunId, '确认核验后仍留在原 run')
    const same = await runOf(fx.firstRunId)
    assert.equal(same.workflow_id, fx.workflowId, '同 run 续跑仍保留链归属')
    assert.equal(same.chain_kind, 'route', '同 run 续跑仍保留链种')
  })
}
