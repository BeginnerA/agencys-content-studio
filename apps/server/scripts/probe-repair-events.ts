/**
 * 修复事件运行时发射探针——走真实 HTTP 端点驱动修复状态机，断言 repair.updated 的发射面：
 *   cd apps/server && npx tsx scripts/probe-repair-events.ts [--section=lifecycle|static-executor]
 *
 * lifecycle 节（运行时）：
 *   - 经 POST /runs/:id/repair 提案、POST /repairs/:id/approve 批准、取消、采纳、拒绝驱动真实跃迁；
 *   - 每个跃迁断言恰好一枚 repair.updated，payload 的 runId/repairId/episodeIdx/status 与落库值一致；
 *   - 非法跃迁（409）与无低分维度提案（400）断言零新增广播；
 *   - approve 后执行器对快照缺步骤归属的可重跑目标给出响亮拒绝，runtime 覆盖 running 与 completed 两枚。
 *   评分夹具：真实建项目/建 run 后补一条无版本指针的 exec_snapshots/exec_inputs 行，让引文维度得分 0，
 *   从而产出低分问题供修复提案使用；全程不触碰真实库与外部网络。
 *
 * static-executor 节（静态兜底，非运行时通过）：
 *   - 执行器 failed 分支需要源 run 在执行期消失才能由 scoreQuality 抛错触发，而 repair_runs.source_run_id
 *     外键在有连接上 PRAGMA foreign_keys=ON 时禁止删 run；不为制造失败去改连接级外键或伪造坏库状态，
 *     故该枚不强跑运行时，只静态钉住四处发射点齐全（running/completed/failed/cancelled）、failed 位于异常分支且四字段经单点助手固定。
 *
 * static-autoheal 节（静态兜底）：
 *   - 扫描 run-autoheal.ts 的 emitAutoHealUpdated 调用点，钉住总数恰为 4 枚且受控 reason 字面量集为
 *     {resume_rejected, dispatcher_interrupted}；新增第 5 枚发射点必须判红；
 *   - agent-loop-autoheal.ts 的自愈 reason 发射点历来不在 run-autoheal.ts 的 emitAutoHealUpdated 扫描面内：
 *     它自带 stop 留痕与 emitStudioEvent 广播，故单点扫描该文件，钉住 reason 字面量闭合为 {retry_blocked}
 *     且留痕侧与广播侧为同一字面量；新增第三种字面量或只改一侧必须判红；
 *   - 续跑拒绝记录里「非 failed 早退」在零付费真实入口下无法确定性触发（该枚仅静态），
 *     连同已重投去重、写入成功才广播的守卫一起静态钉住；可运行时到达的发射与重复 settle 去重见 autoheal-core.ts。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup } = isolatedEnv('repair-events')
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(process.env.CSTUDIO_WORKSPACE!, 'templates'), { recursive: true })

const TEMPLATE_KEY = 'probe-repair-literal'
const TEMPLATE_YAML = ['key: probe-repair-literal', 'name: 探针修复事件', 'steps:', '  - key: seed', '    action: literal', '    title: 生成占位', '    inputs: {}', '    params:', '      payload: repair-fixture'].join('\n')

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface RepairUpdatedEvent {
  runId: number
  repairId: string
  episodeIdx: number
  status: string
}

async function main(): Promise<void> {
  const { initDb } = await import('../src/db')
  await initDb()
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  bootstrapActions()
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-repair-events')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const { app } = await import('../src/app')
  const { onStudioEvent } = await import('../src/services/events')
  const { db } = await import('../src/db')
  const { execInputs, execSnapshots } = await import('../src/db/schema')

  const repairEvents: RepairUpdatedEvent[] = []
  onStudioEvent((e) => {
    if ((e as { type?: string }).type !== 'repair.updated') return
    const event = e as unknown as RepairUpdatedEvent
    repairEvents.push({
      runId: event.runId,
      repairId: event.repairId,
      episodeIdx: event.episodeIdx,
      status: event.status,
    })
  })
  const eventsFor = (repairId: string): RepairUpdatedEvent[] => repairEvents.filter((e) => e.repairId === repairId)

  const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request(path, init)
    let json: any = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    return { status: res.status, body: json }
  }

  const waitRunSettled = async (runId: number, timeoutMs = 10_000): Promise<string> => {
    const deadline = Date.now() + timeoutMs
    let status = 'unknown'
    while (Date.now() < deadline) {
      const got = await jreq('GET', `/api/v1/runs/${runId}`)
      status = String(got.body?.run?.status ?? 'unknown')
      if (['completed', 'failed', 'cancelled'].includes(status)) return status
      await sleep(25)
    }
    return status
  }

  let pid = 0
  let runId = 0
  let runWithoutIssues = 0

  const seedLowCitation = async (targetRunId: number): Promise<void> => {
    const now = Date.now()
    const rows = await db
      .insert(execSnapshots)
      .values({
        projectId: pid,
        execKind: 'pipeline_step',
        runId: targetRunId,
        templateKey: TEMPLATE_KEY,
        frozenAt: now,
        createdAt: now,
      })
      .returning()
    const snapshot = rows[0]
    if (!snapshot) throw new Error('评分夹具快照插入失败')
    await db.insert(execInputs).values({
      snapshotId: snapshot.id,
      projectId: pid,
      role: 'text',
      srcKind: 'asset',
      srcId: 1,
      versionId: null,
      used: 1,
      ordinal: 0,
      createdAt: now,
    })
  }

  const propose = async (episodeIdx: number): Promise<string> => {
    const res = await jreq('POST', `/api/v1/runs/${runId}/repair`, { episodeIdx })
    const repairId = res.body?.repairId
    if (res.status !== 202 || typeof repairId !== 'string') {
      throw new Error(`修复提案失败：HTTP ${res.status} ${JSON.stringify(res.body)}`)
    }
    return repairId
  }

  const waitCompletedWithEvent = async (repairId: string, timeoutMs = 5_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const got = await jreq('GET', `/api/v1/repairs/${repairId}`)
      if (got.body?.repair?.status === 'completed' && eventsFor(repairId).some((e) => e.status === 'completed')) return
      if (Date.now() >= deadline) return
      await sleep(25)
    }
  }

  const runners: Record<string, () => Promise<void>> = {
    lifecycle: async () => {
      const r1 = await propose(1)
      const ev1 = eventsFor(r1)
      check(ev1.length === 1 && ev1[0]!.status === 'proposed' && ev1[0]!.runId === runId && ev1[0]!.repairId === r1 && ev1[0]!.episodeIdx === 1, `提案恰好广播一枚 proposed 且 payload 与请求一致（实际 ${ev1.map((e) => e.status).join(',') || '无'}）`)
      const p1 = await jreq('GET', `/api/v1/repairs/${r1}`)
      const rec1 = p1.body?.repair
      check(rec1?.status === 'proposed' && rec1?.sourceRunId === runId && rec1?.episodeIdx === 1 && ev1[0]?.runId === rec1?.sourceRunId && ev1[0]?.episodeIdx === rec1?.episodeIdx, '提案事件字段与落库修复记录一致')

      const badAccept = await jreq('POST', `/api/v1/repairs/${r1}/accept`, {})
      check(badAccept.status === 409 && eventsFor(r1).length === 1, `非法采纳被 409 拒绝且零新增广播（HTTP ${badAccept.status} / 新增 ${eventsFor(r1).length - 1} 条）`)

      const cancelRes = await jreq('POST', `/api/v1/repairs/${r1}/cancel`, {})
      const ev1b = eventsFor(r1)
      check(cancelRes.status === 200 && ev1b.length === 2 && ev1b[1]!.status === 'cancelled' && ev1b[1]!.runId === runId && ev1b[1]!.repairId === r1 && ev1b[1]!.episodeIdx === 1, `取消跃迁恰好广播一枚 cancelled（实际 ${ev1b.map((e) => e.status).join(',')}）`)
      const p1b = await jreq('GET', `/api/v1/repairs/${r1}`)
      check(p1b.body?.repair?.status === 'cancelled' && p1b.body?.repair?.stopReason === 'user_cancelled', '取消落库终态与事件一致')
      const recancel = await jreq('POST', `/api/v1/repairs/${r1}/cancel`, {})
      check(recancel.status === 409 && eventsFor(r1).length === 2, `重复取消被 409 拒绝且零新增广播（新增 ${eventsFor(r1).length - 2} 条）`)

      const r2 = await propose(2)
      const approveRes = await jreq('POST', `/api/v1/repairs/${r2}/approve`, {})
      check(approveRes.status === 200 && eventsFor(r2).filter((e) => e.status === 'approved').length === 1, `批准跃迁恰好广播一枚 approved（实际 ${eventsFor(r2).filter((e) => e.status === 'approved').length} 枚）`)
      await waitCompletedWithEvent(r2)
      const seq2 = eventsFor(r2)
        .map((e) => e.status)
        .join(',')
      const p2 = await jreq('GET', `/api/v1/repairs/${r2}`)
      const rec2 = p2.body?.repair
      check(rec2?.status === 'completed' && seq2 === 'proposed,approved,running,completed', `批准执行链按 proposed→approved→running→completed 各广播一枚（实际 ${seq2 || '无'}）`)
      check(eventsFor(r2).length === 4 && eventsFor(r2).every((e) => e.runId === runId && e.repairId === r2 && e.episodeIdx === 2 && e.runId === rec2?.sourceRunId && e.episodeIdx === rec2?.episodeIdx), '批准执行链每个事件 payload 与落库字段一致')

      const acceptRes = await jreq('POST', `/api/v1/repairs/${r2}/accept`, {})
      const seq2b = eventsFor(r2)
        .map((e) => e.status)
        .join(',')
      const p2b = await jreq('GET', `/api/v1/repairs/${r2}`)
      check(acceptRes.status === 200 && p2b.body?.repair?.status === 'accepted' && seq2b === 'proposed,approved,running,completed,accepted', `采纳跃迁恰好追加一枚 accepted 且落库终态一致（实际 ${seq2b || '无'}）`)
      const reaccept = await jreq('POST', `/api/v1/repairs/${r2}/accept`, {})
      check(reaccept.status === 409 && eventsFor(r2).length === 5, `重复采纳被 409 拒绝且零新增广播（新增 ${eventsFor(r2).length - 5} 条）`)

      const r3 = await propose(3)
      const r3Approve = await jreq('POST', `/api/v1/repairs/${r3}/approve`, {})
      if (r3Approve.status !== 200) throw new Error(`拒绝链路批准失败：HTTP ${r3Approve.status} ${JSON.stringify(r3Approve.body)}`)
      await waitCompletedWithEvent(r3)
      const beforeReject = eventsFor(r3).length
      const rejectRes = await jreq('POST', `/api/v1/repairs/${r3}/reject`, {})
      const seq3 = eventsFor(r3)
        .map((e) => e.status)
        .join(',')
      const p3 = await jreq('GET', `/api/v1/repairs/${r3}`)
      check(beforeReject === 4 && rejectRes.status === 200 && seq3 === 'proposed,approved,running,completed,cancelled', `拒绝跃迁恰好追加一枚 cancelled（实际 ${seq3 || '无'}）`)
      check(p3.body?.repair?.status === 'cancelled' && p3.body?.repair?.stopReason === 'user_rejected' && eventsFor(r3).at(-1)?.status === 'cancelled' && eventsFor(r3).length === 5, '拒绝落库 stopReason 与末枚事件一致')

      const beforeGuards = repairEvents.length
      const badIdx = await jreq('POST', `/api/v1/runs/${runId}/repair`, { episodeIdx: -1 })
      const noIssues = await jreq('POST', `/api/v1/runs/${runWithoutIssues}/repair`, { episodeIdx: 0 })
      check(badIdx.status === 400 && repairEvents.length === beforeGuards, `非法集号提案被 400 拒绝且零广播（HTTP ${badIdx.status} / 新增 ${repairEvents.length - beforeGuards} 条）`)
      check(noIssues.status === 400 && repairEvents.length === beforeGuards, `无低分维度提案被 400 拒绝且零广播（HTTP ${noIssues.status} / 新增 ${repairEvents.length - beforeGuards} 条）`)
      check(repairEvents.length === 12 && repairEvents.every((e) => e.runId === runId && typeof e.repairId === 'string' && typeof e.episodeIdx === 'number'), `本轮修复事件总数恰为 12 枚且必带 runId（实际 ${repairEvents.length}）`)
    },
    'static-executor': async () => {
      const executorSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'repair-executor.ts'), 'utf8')
      const executorCode = lexSource(executorSrc).code
      const statuses = [...executorCode.matchAll(/emitRepairUpdated\([^)]*,\s*'([\w]+)'\s*\)/g)].map((m) => m[1]).sort()
      check(statuses.join(',') === 'cancelled,completed,failed,running', `执行器四处状态发射点齐全（实际 ${statuses.join('、') || '无'}）`)
      const states = ['running', 'completed', 'failed', 'cancelled']
      const perState = states.map((st) => `${st}=${statuses.filter((s) => s === st).length}`).join(' / ')
      check(
        states.every((st) => statuses.filter((s) => s === st).length === 1),
        `执行器四态逐枚核对各恰一枚 emit 调用（实际 ${perState}）`,
      )
      const catchAt = executorCode.indexOf('catch (error)')
      const failedUpdateAt = executorCode.indexOf("updateRepairStatus(repairRunId, 'failed'")
      const failedEmitAt = executorCode.indexOf("emitRepairUpdated(repairRun, 'failed')")
      check(catchAt >= 0 && failedUpdateAt > catchAt && failedEmitAt > failedUpdateAt, 'failed 发射位于执行异常分支且紧随状态落库（静态钉住，未运行时触发）')

      const serviceSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'repair-service.ts'), 'utf8')
      const serviceCode = lexSource(serviceSrc).code
      check(/type:\s*'repair\.updated'/.test(serviceCode) && /runId:\s*repair\.sourceRunId/.test(serviceCode) && /repairId:\s*repair\.id/.test(serviceCode) && /episodeIdx:\s*repair\.episodeIdx/.test(serviceCode) && /\bstatus,/.test(serviceCode), '单点助手固定 repair.updated 四字段形状（含未被运行时触发的 failed）')
    },
    'static-autoheal': async () => {
      const healSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'run-autoheal.ts'), 'utf8')
      // 统一换行，避免 Windows CRLF 检出下按 \n 切函数体取空。
      const healCode = lexSource(healSrc).code.replace(/\r\n/g, '\n')
      const matches = [...healCode.matchAll(/\bemitAutoHealUpdated\s*\(/g)]
      const declarations = matches.filter((m) => /\bfunction\s+$/.test(healCode.slice(Math.max(0, m.index! - 40), m.index!)))
      const calls = matches.filter((m) => !declarations.includes(m))
      check(calls.length === 4, `自愈发射调用点恰为 4 枚（声明 ${declarations.length} 枚 / 调用 ${calls.length} 枚）`)
      const literalReasons: string[] = []
      for (const call of calls) {
        const open = call.index!
        let depth = 0
        let end = open
        for (let i = open + call[0].length - 1; i < healCode.length; i += 1) {
          const ch = healCode[i]!
          if (ch === '(') depth += 1
          else if (ch === ')') {
            depth -= 1
            if (depth === 0) {
              end = i
              break
            }
          }
        }
        const args = healCode.slice(open + call[0].length, end).trim()
        const literal = /(?:^|,)\s*(['"])([^'"]+)\1\s*$/.exec(args)
        if (literal) literalReasons.push(literal[2]!)
      }
      const uniqueReasons = [...new Set(literalReasons)].sort().join(',')
      check(uniqueReasons === 'dispatcher_interrupted,resume_rejected', `emitAutoHealUpdated 受控 reason 字面量集齐全（实际 ${uniqueReasons || '无'}）`)

      // agent-loop-autoheal.ts 的 reason 发射面走 stop 留痕对象与 emitStudioEvent 广播，不在上面的扫描面内。
      const loopPinBefore = checker.passed + checker.failed
      const loopSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'creation-chat', 'agent-loop-autoheal.ts'), 'utf8')
      const loopCode = lexSource(loopSrc).code.replace(/\r\n/g, '\n')
      const loopReasons = [...loopCode.matchAll(/\breason\s*:\s*(['"])([^'"]+)\1/g)].map((m) => m[2]!)
      const loopReasonSet = [...new Set(loopReasons)].sort().join(',')
      check(loopReasons.length === 2 && loopReasonSet === 'retry_blocked', `agent-loop-autoheal 自愈 reason 字面量闭合为 retry_blocked（实际 ${loopReasonSet || '无'} × ${loopReasons.length}）`)
      const stopEntry = /decision\s*:\s*'stop'[\s\S]{0,240}?\breason\s*:\s*(['"])([^'"]+)\1/.exec(loopCode)
      const studioEmit = /emitStudioEvent\s*\(\s*\{[\s\S]*?\btype\s*:\s*'autoheal\.updated'[\s\S]*?\breason\s*:\s*(['"])([^'"]+)\1[\s\S]*?\}\s*\)/.exec(loopCode)
      check(stopEntry?.[2] !== undefined && studioEmit?.[2] !== undefined && stopEntry[2] === studioEmit[2], `agent-loop-autoheal 留痕与广播侧 reason 字面量一致（留痕 ${stopEntry?.[2] ?? '无'} / 广播 ${studioEmit?.[2] ?? '无'}）`)
      check(checker.passed + checker.failed - loopPinBefore === 2, 'agent-loop-autoheal 两条静态 reason 判定均实际执行（缺一即红）')

      const start = healCode.indexOf('async function recordResumeRejected')
      const end = start >= 0 ? healCode.indexOf('\n}\n', start) : -1
      const body = start >= 0 && end > start ? healCode.slice(start, end).replace(/\s+/g, ' ') : ''
      check(/if \(!run \|\| run\.status !== 'failed'\) return/.test(body) && /if \(last\?\.decision === 'retry' \|\| last\?\.decision === 'dispatch'\) return/.test(body), '续跑拒绝记录的 failed 门控与已重投去重字面守卫齐全（非 failed 枚仅静态钉住）')
      check(/if \(last\?\.decision === 'skip' && last\.reason === 'resume_rejected'\) return/.test(body) && /if \(written\.projectId != null\) emitAutoHealUpdated\(runId, written\.projectId, 'skip', 'resume_rejected'\)/.test(body), '续跑拒绝记录的 resume_rejected 去重与写入成功才广播守卫齐全')
      check(/await resumeClaimWrite\(\(\) => db\.transaction/.test(body) && /written\.projectId = run\.projectId/.test(body), '续跑拒绝记录在续跑写事务内落库后才广播（回滚不留虚报事件）')
    },
  }

  await runSections({
    log,
    title: 'REPAIR-EVENTS',
    checker,
    sections: ['lifecycle', 'static-executor', 'static-autoheal'],
    runners,
    cleanup,
    registry: async () => {
      const tpl = await jreq('POST', '/api/v1/templates', { key: TEMPLATE_KEY, yaml: TEMPLATE_YAML })
      if (tpl.status >= 400) throw new Error(`夹具模板注册失败：HTTP ${tpl.status} ${JSON.stringify(tpl.body)}`)
      const proj = await jreq('POST', '/api/v1/projects', { name: '探针修复事件', template_key: TEMPLATE_KEY })
      if (proj.status >= 400) throw new Error(`项目创建失败：HTTP ${proj.status} ${JSON.stringify(proj.body)}`)
      pid = proj.body?.project?.id
      const runRes = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: TEMPLATE_KEY, input: {} })
      if (runRes.status >= 400) throw new Error(`run 启动失败：HTTP ${runRes.status} ${JSON.stringify(runRes.body)}`)
      runId = runRes.body?.run?.id
      const run2Res = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: TEMPLATE_KEY, input: {} })
      if (run2Res.status >= 400) throw new Error(`无问题 run 启动失败：HTTP ${run2Res.status} ${JSON.stringify(run2Res.body)}`)
      runWithoutIssues = run2Res.body?.run?.id
      const settled = await waitRunSettled(runId)
      if (settled !== 'completed') throw new Error(`夹具 run 未完成：${settled}`)
      const settled2 = await waitRunSettled(runWithoutIssues)
      if (settled2 !== 'completed') throw new Error(`无问题夹具 run 未完成：${settled2}`)
      await seedLowCitation(runId)
    },
  })
}

void main()
