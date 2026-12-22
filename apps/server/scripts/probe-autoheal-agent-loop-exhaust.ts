/**
 * 自主循环自愈「再入后仍被供应商拒绝」支路探针（零付费、离线 fetch 桩、真实 HTTP 入口与终态监听链路）。
 *
 * 覆盖行为：
 *   - 首轮模型请求被供应商 5xx 拒绝时，run 以 model_error 收口，错误原文带出状态码；自愈开关未生效的项目零介入、零留痕、零广播；
 *   - 开关生效时由终态监听自动进环：同一失败面登记派发并复用同一 runId 就地再入，不新建 run 行；
 *   - 再入轮仍被供应商 5xx 拒绝时按次数封顶收口：留痕停在 stop/retry_exhausted，中文可读且带出错误原文；
 *   - 收口链路广播恰为 dispatch→retry→stop，无第二次派发、无重复停止痕、无误写 result/retry_succeeded；
 *   - 外层模型调用总数封顶在「首轮一次 + 再入实际一次」；重复触发终态监听不追加留痕、不追加广播、不放大调用、不产生计费行；
 *   - 终态行保持 failed 且 completedAt 非空，summary.termination 不被改写为 delivered。
 *
 * 隔离环境、离线 fetch 桩、终态监听注册与 HTTP helper 一律只读复用 autoheal-harness.ts，本文件不重复初始化。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSections } from './probe-lib'
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, checker, cleanup, ensureFixtureTemplates, ensureLlmConfig, ensureMediaConfigs, imp, log, mkProject, postJson, sleep, SRC, state, waitAutohealEvent, waitRun } from './autoheal-harness'
import type { AgentLoopStubCall } from './autoheal-harness'

const { db } = await imp('db/index.ts')
const schema = await imp('db/schema.ts')
const { eq } = await import('drizzle-orm')
// 「至多一次付费再入」问的是额度侧那道闸，判定直接取键真源导出的谓词：
// 探针复刻一份同形比较，产品语义收窄时探针会跟着静默失真，判红也点不出是哪个语义变了。
const keyTruth = await imp('services/internal-run-keys.ts')

/** 把桩的可变状态清零：本文件各分节各自计数，不依赖前一分节的残留 */
function resetStub(): void {
  state.agentLoopCalls = 0
  state.agentLoopRequests = []
  state.agentLoopHandler = null
}

async function readRunRow(runId: number): Promise<any> {
  const rows = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runId))
  return rows[0] ?? null
}

async function readProjectRuns(pid: number): Promise<any[]> {
  return await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.projectId, pid))
}

async function waitLog(runId: number, pred: (entries: any[]) => boolean, timeoutMs = 8_000): Promise<any[]> {
  const t0 = Date.now()
  let entries = await autoHealLog(runId)
  while (Date.now() - t0 < timeoutMs) {
    if (pred(entries)) return entries
    await sleep(30)
    entries = await autoHealLog(runId)
  }
  return entries
}

function parseSummary(row: any): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(String(row?.summary ?? '{}'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function hasChinese(text: unknown): boolean {
  return typeof text === 'string' && /[\u4e00-\u9fff]/.test(text)
}

/** 断言文案里带的原文压成单行短串，避免日志换行割裂逐条判定 */
function brief(text: unknown, limit = 70): string {
  return (
    String(text ?? '')
      .replace(/\s+/g, ' ')
      .slice(0, limit) || '空'
  )
}

function messageText(call: AgentLoopStubCall | undefined): string {
  return (call?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
}

/** 断言文案只带判定对象那一段：整串消息首块是系统提示，贴出来会误导读日志的人 */
function excerpt(text: string, marker: string, limit = 90): string {
  const at = text.indexOf(marker)
  return at < 0 ? `未出现「${marker}」` : brief(text.slice(at), limit)
}

/** 两轮都被供应商 5xx 拒绝的桩：首轮与再入轮都拿不到成功响应 */
function rejectBothRounds(message: string): void {
  state.agentLoopHandler = () => ({ status: 500, errorMessage: message })
}

/** 首轮被供应商拒绝的失败事实本身：开关未生效时自愈必须完全不动手 */
async function probeFirstRoundShape(): Promise<void> {
  state.externalFetchAttempts = 0
  resetStub()
  const pid = await mkProject('探针自愈-自主循环首轮被拒事实')
  const goal = '首轮被供应商拒绝时失败事实要能被后续判定读回'
  rejectBothRounds('probe injected provider rejection on first round')
  const created = await postJson('/api/v1/agent-loops', { projectId: pid, goal, maxSteps: 5 })
  check(created.status === 201 && Number.isInteger(created.json?.run?.id), `自主循环建 run 成功（HTTP ${created.status}）`)
  const runId = Number(created.json?.run?.id)
  const row = await readRunRow(runId)
  const summary = parseSummary(row)
  check(row?.status === 'failed', `首轮收尾为 failed（实际 ${String(row?.status)}）`)
  check(summary.termination === 'model_error', `首轮终态为模型错误（实际 ${String(summary.termination)}）`)
  check(/HTTP\s*500/.test(String(row?.error ?? '')), `首轮错误原文带出供应商状态码（${brief(row?.error)}）`)
  check(Number.isInteger(row?.completedAt) && Number(row?.completedAt) > 0, `首轮 completedAt 已落（${String(row?.completedAt)}）`)
  check(summary.model_calls === 0 && summary.steps === 0 && summary.rounds === 0, `首轮被拒于模型请求处、零步零回合（模型回合 ${String(summary.model_calls)}／步 ${String(summary.steps)}／轮 ${String(summary.rounds)}）`)
  check(state.agentLoopRequests.length === 1 && (state.agentLoopRequests[0]?.messages ?? []).some((m) => m.role === 'user' && String(m.content).includes(goal)), `首轮目标描述进入模型消息（桩收到 ${state.agentLoopRequests.length} 次）`)
  await sleep(150)
  const entries = await autoHealLog(runId)
  const events = autohealEventsFor(runId)
  check(entries.length === 0, `开关未生效时零自愈留痕（${entries.length} 条）`)
  check(events.length === 0, `开关未生效时零自愈广播（${events.length} 枚）`)
  check((await readProjectRuns(pid)).length === 1, '开关未生效时不派生新 run')
  check(state.externalFetchAttempts === 0, '首轮失败事实支路零外部网络请求')
}

/** 主证：真实入口建 run + 终态监听进环，再入轮仍被拒 → 一次派发后收口 */
async function probeReentryStillRejected(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证再入仍被拒支路')
    return
  }
  state.externalFetchAttempts = 0
  resetStub()
  const pid = await mkProject('探针自愈-自主循环再入仍被拒', { _auto_heal: true })
  const goal = '两轮都被供应商拒绝时必须在一次再入后收口'
  rejectBothRounds('probe injected provider rejection on both rounds')
  const created = await postJson('/api/v1/agent-loops', { projectId: pid, goal, maxSteps: 5 })
  check(created.status === 201 && Number.isInteger(created.json?.run?.id), `自主循环建 run 成功（HTTP ${created.status}）`)
  const runId = Number(created.json?.run?.id)
  const entries = await waitLog(runId, (es) => es.some((e) => e.decision === 'stop'))
  check(entries.length > 0, `终态监听链路产出自愈留痕（${entries.length} 条）`)

  const dispatch = entries.find((e) => e.decision === 'dispatch')
  const retry = entries.find((e) => e.decision === 'retry')
  check(!!retry && retry.reason === 'provider_rejected' && retry.actor === 'auto_heal' && /HTTP\s*500/.test(String(retry.previousError ?? '')), `首轮被供应商 5xx 拒绝后进环（派发痕实际 ${String(retry?.decision)}/${String(retry?.reason)}）`)
  check(dispatch === undefined, `派发痕已改写为重投痕、不同名残留（dispatch ${entries.filter((e) => e.decision === 'dispatch').length} 条）`)
  check(!!retry && hasChinese(retry.detail) && retry.detail.includes('HTTP 500'), `重投留痕中文可读并带出状态码（${brief(retry?.detail)}）`)
  check(entries.filter(keyTruth.usesAutoHealReentryQuota).length === 1, `同一 run 至多一次自愈派发（额度类留痕合计 ${entries.filter(keyTruth.usesAutoHealReentryQuota).length} 条）`)

  check(state.agentLoopRequests.length === 2, `桩共收到首轮与再入轮两次外层模型请求（${state.agentLoopRequests.length} 次）`)
  const reentryText = messageText(state.agentLoopRequests[1])
  check(reentryText.includes('上一轮自主循环未完成') && reentryText.includes('终态：model_error') && reentryText.includes('错误原文：模型请求失败（HTTP 500）：') && !reentryText.includes('模型请求失败：模型请求失败') && reentryText.includes('已执行步数：0/5 步'), `再入上下文携带首轮终态、单层前缀错误原文与已跑步数（${excerpt(reentryText, '上一轮自主循环未完成')}）`)
  check(reentryText.includes(goal), '再入消息保留原始目标描述')

  const stop = entries[entries.length - 1]
  check(stop?.decision === 'stop' && stop?.reason === 'retry_exhausted', `再入仍被拒后收口为 stop/retry_exhausted（实际 ${String(stop?.decision)}/${String(stop?.reason)}）`)
  check(hasChinese(stop?.detail) && String(stop?.detail).includes('HTTP 500'), `停止留痕中文可读并带出再入轮的拒绝原文（${brief(stop?.detail)}）`)
  check(stop?.actor === 'auto_heal' && stop?.attempt === 1, `停止留痕按已用掉一次计数（actor ${String(stop?.actor)}／attempt ${String(stop?.attempt)}）`)
  check(entries.filter((e) => e.decision === 'stop').length === 1, `同一失败面停止留痕仅一枚（${entries.filter((e) => e.decision === 'stop').length} 枚）`)
  check(entries.map((e) => e.decision).join(',') === 'retry,stop', `留痕序列为重投后紧接停止（实际 ${entries.map((e) => e.decision).join(',') || '无'}）`)
  check(
    entries.every((e) => e.decision !== 'result' && e.reason !== 'retry_succeeded'),
    '再入未成功时不得出现 result/retry_succeeded 痕',
  )

  const fin = await waitRun(runId, (r) => Array.isArray(r?.input?._autoHeal) && r.input._autoHeal.some((e: any) => e?.decision === 'stop'), 8_000)
  check(fin?.run?.id === runId, `详情端点可读回收口后的同一 run（${String(fin?.run?.id)}）`)
  const row = await readRunRow(runId)
  const summary = parseSummary(row)
  check(row?.status === 'failed' && row?.id === runId, `收口后同一 run 仍为 failed（实际 ${String(row?.status)}）`)
  check(Number.isInteger(row?.completedAt) && Number(row?.completedAt) > 0, `收口后 completedAt 非空（${String(row?.completedAt)}）`)
  check(summary.termination === 'model_error' && !summary.delivery, `summary.termination 未被改写为 delivered（实际 ${String(summary.termination)}）`)
  check(/HTTP\s*500/.test(String(row?.error ?? '')), `收口错误原文仍是再入轮的供应商拒绝（${brief(row?.error)}）`)
  const runs = await readProjectRuns(pid)
  check(runs.length === 1 && runs[0]?.id === runId, `再入复用同一 runId，不新建第二条 run 行（${runs.length} 行）`)

  const eventsNow = await waitAutohealEvent(runId, (e) => e.decision === 'stop')
  await sleep(80)
  const allEvents = eventsNow.length === autohealEventsFor(runId).length ? eventsNow : autohealEventsFor(runId)
  const sig = autohealSignatures(allEvents)
  check(sig === 'dispatch/provider_rejected,retry/provider_rejected,stop/retry_exhausted', `广播序列恰为 dispatch→retry→stop（实际 ${sig}）`)
  check(allEvents.filter((e) => e.decision === 'stop').length === 1, `停止广播仅一枚（${allEvents.filter((e) => e.decision === 'stop').length} 枚）`)
  check(!allEvents.some((e) => e.decision === 'result'), '收口链路不出现 result 广播')
  check(state.externalFetchAttempts === 0, '再入仍被拒支路零外部网络请求')
}

/** 封顶与幂等：模型调用总数封顶在一次再入，重复终态广播不放大任何副作用 */
async function probeCallCeiling(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证调用封顶')
    return
  }
  state.externalFetchAttempts = 0
  resetStub()
  const pid = await mkProject('探针自愈-自主循环调用封顶', { _auto_heal: true })
  rejectBothRounds('probe injected provider rejection on ceiling case')
  const created = await postJson('/api/v1/agent-loops', { projectId: pid, goal: '重复终态广播不得放大模型调用', maxSteps: 4 })
  const runId = Number(created.json?.run?.id)
  check(created.status === 201 && Number.isInteger(runId), `封顶用例建 run 成功（HTTP ${created.status}）`)
  const entries = await waitLog(runId, (es) => es.some((e) => e.decision === 'stop'))
  const callsAtStop = state.agentLoopCalls
  check(callsAtStop === 2, `外层模型调用封顶在首轮一次加再入一次（${callsAtStop} 次）`)
  check(entries.length === 2 && entries[1]?.decision === 'stop', `封顶用例留痕为重投加停止（${entries.map((e) => e.decision).join(',') || '无'}）`)

  const usage = await db.select().from(schema.usageRecords).where(eq(schema.usageRecords.projectId, pid))
  const cost = usage.reduce((sum: number, row: any) => sum + Number(row.cost ?? 0), 0)
  check(usage.length === 0, `两轮均无成功响应故零用量行（${usage.length} 条）`)
  check(cost === 0, `零用量行对应零花费（${cost}）`)

  const eventsBefore = autohealEventsFor(runId).length
  const settled = autoheal.handleAutoHealSettled
  await settled(runId)
  await settled(runId)
  await sleep(150)
  const entriesAfter = await autoHealLog(runId)
  const eventsAfter = autohealEventsFor(runId)
  check(entriesAfter.length === entries.length, `重复终态监听不追加留痕（${entries.length} → ${entriesAfter.length}）`)
  check(entriesAfter.filter((e) => e.decision === 'stop').length === 1, `重复终态监听后停止留痕仍仅一枚（${entriesAfter.filter((e) => e.decision === 'stop').length} 枚）`)
  check(eventsAfter.length === eventsBefore, `重复终态监听不追加自愈广播（${eventsBefore} → ${eventsAfter.length}）`)
  check(state.agentLoopCalls === callsAtStop, `重复终态监听零新增模型调用（${callsAtStop} → ${state.agentLoopCalls}）`)
  const rowAfter = await readRunRow(runId)
  check(rowAfter?.status === 'failed' && (await readProjectRuns(pid)).length === 1, `重复终态监听后终态与 run 行数不变（状态 ${String(rowAfter?.status)}）`)
  check(state.externalFetchAttempts === 0, '调用封顶支路零外部网络请求')
}

/** 结构不变量：封顶计数与收口词形留在自愈服务里，且自主循环不再有绕过自愈的分支 */
async function probeStaticCeilingGuards(): Promise<void> {
  const source = readFileSync(join(SRC, 'services', 'run-autoheal.ts'), 'utf8')
  check(/if\s*\(\s*retries\s*>=\s*1\s*\)/.test(source), '存在按已用次数封顶的分支')
  const quotaCall = /entries\.filter\(usesAutoHealReentryQuota\)\.length/
  check(quotaCall.test(source), '封顶计数读键真源的额度谓词（派发、重投与回滚停止痕同计为一次）')
  // 方向自证：把源码串里的同源调用换回内联复刻写法，这条正则必须不再命中，否则它只是恒真。
  const inlinedBack = source.replace('entries.filter(usesAutoHealReentryQuota)', "entries.filter((entry) => entry.decision === 'retry' || entry.decision === 'dispatch')")
  check(inlinedBack !== source && !quotaCall.test(inlinedBack), `负例：钉的是同源调用而非同形字面量（改写回内联复刻后命中＝${String(quotaCall.test(inlinedBack))}，锚点替换生效＝${String(inlinedBack !== source)}）`)
  check(/reason:\s*'retry_exhausted'/.test(source), '次数用尽时写 retry_exhausted 收口痕')
  check(!/if\s*\(\s*run\.templateKey\s*===\s*AGENT_LOOP_KIND\s*\)\s*return\s+null/.test(source), '自主循环不再有绕过自愈的无条件早退')
  check(/if\s*\(isAgentLoop\)\s*notifyRunSettled\(claimed\.id\)/.test(source), '再入收尾后显式回灌终态监听（重复广播风险的来源）')
}

await runSections({
  log,
  title: 'AUTOHEAL-AGENT-LOOP-EXHAUST',
  checker,
  cleanup,
  sections: ['static-ceilings', 'first-round-shape', 'reentry-still-rejected', 'call-ceiling'],
  registry: async () => {
    await ensureFixtureTemplates()
    await ensureLlmConfig()
    await ensureMediaConfigs()
  },
  runners: {
    'static-ceilings': probeStaticCeilingGuards,
    'first-round-shape': probeFirstRoundShape,
    'reentry-still-rejected': probeReentryStillRejected,
    'call-ceiling': probeCallCeiling,
  },
})
