/**
 * 自愈环探针的短分节：开关门控、一次重投、重投耗尽、受理不明、预算硬闸、
 * 发布记录输入面、人工闸、无拒绝码超时。基建与共享状态见 autoheal-harness.ts。
 *
 * 注：续跑拒绝记录里「非 failed 早退」与「已重投去重 / 事务未写成」的字面守卫在零付费真实入口下无法确定性触发，
 * 该枚仅静态钉住，见 probe-repair-events.ts 的 static-autoheal 分节；可在运行时到达的 resume_rejected 发射与重复 settle 去重在本文件实跑。
 */
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, getJson, imp, mkProject, patchJson, postForm, postJson, putJson, registerVideoAdapter, sleep, startRun, state, terminal, waitAutohealEvent, waitRun } from './autoheal-harness'

// 「终身至多一次付费再入」问的就是额度侧那道闸，判定直接取键真源导出的谓词：
// 探针自己复刻一份同形比较，产品语义收窄时探针会跟着静默失真。
const keyTruth = await imp('services/internal-run-keys.ts')

/** 默认关闭：失败 run 零重投、零新调用、零审计、界面无额外状态 */
export async function probeDisabled(): Promise<void> {
  state.mode = 'fail-always'
  const pid = await mkProject('探针自愈-关闭')
  const before = state.execCalls
  const run = await startRun(pid, 'probe-autoheal-text')
  const fin = await waitRun(run.id, terminal)
  await sleep(800)
  const calls = state.execCalls - before
  const entries = await autoHealLog(run.id)
  check(fin?.run?.status === 'failed', `开关关闭时 run 失败（实际 ${fin?.run?.status}）`)
  check(calls === 1, `开关关闭时仅原调用一次，无自动重投（实际 ${calls} 次）`)
  check(entries.length === 0, `开关关闭时无自愈审计留痕（实际 ${entries.length} 条）`)
  const events = autohealEventsFor(run.id)
  check(events.length === 0, `开关关闭时零 autoheal.updated 广播（实际 ${events.length} 条）`)
}

/** 开启 + 供应商明确未受理（先 500 后 200）：恰好一次原地重投，完成后留痕可回读 */
export async function probeRetryOnce(): Promise<void> {
  state.mode = 'fail-once'
  state.execCalls = 0
  const pid = await mkProject('探针自愈-一次重投')
  // 与前端开关同一写入口：读-合并-写项目 settings 的 PATCH 端点
  const toggled = await patchJson(`/api/v1/projects/${pid}`, {
    settings: { _auto_heal: true },
  })
  if (toggled.status >= 400) throw new Error(`开关保存失败：HTTP ${toggled.status} ${JSON.stringify(toggled.json)}`)
  const before = state.execCalls
  const run = await startRun(pid, 'probe-autoheal-text')
  const fin = await waitRun(run.id, (r) => r?.status === 'completed')
  await sleep(500)
  const calls = state.execCalls - before
  const entries = await autoHealLog(run.id)
  const retry = entries.find((e) => e.decision === 'retry')
  const result = entries.find((e) => e.decision === 'result')
  check(fin?.run?.status === 'completed', `一次重投后 run 继续到完成（实际 ${fin?.run?.status}${fin?.run?.error ? `，${fin.run.error}` : ''}）`)
  check(calls === 2, `恰好重投一次（执行期调用 ${calls} 次）`)
  check(!!retry && retry.actor === 'auto_heal' && retry.attempt === 1, '审计记录重投者、次数与判定')
  check(!!result && result.reason === 'retry_succeeded', '审计记录重投成功结果')
  check(typeof retry?.at === 'number' && !!retry?.detail, '审计条目含时间与原因说明')
  const events = await waitAutohealEvent(run.id, (e) => e.decision === 'result')
  check(autohealSignatures(events) === 'dispatch/provider_rejected,retry/provider_rejected,result/retry_succeeded', `一次重投链路按 dispatch→retry→result 各广播一枚（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.runId === run.id && e.projectId === pid),
    '一次重投事件均带 runId 与项目 projectId',
  )
  check(!!retry && events.some((e) => e.decision === 'retry' && e.reason === retry.reason) && !!result && events.some((e) => e.decision === 'result' && e.reason === result.reason), '事件 decision/reason 与落库审计痕一致')
}

/** 开启 + 持续未受理：一次重投后停止，不投第三次，原因可读 */
export async function probeRetryExhausted(): Promise<void> {
  state.mode = 'fail-always'
  const pid = await mkProject('探针自愈-重投耗尽', { _auto_heal: true })
  const before = state.execCalls
  const run = await startRun(pid, 'probe-autoheal-text')
  const fin = await waitRun(run.id, (r) => r?.status === 'failed' && Array.isArray(r?.input?._autoHeal) && r.input._autoHeal.some((e: any) => e?.decision === 'stop'))
  await sleep(300)
  const calls = state.execCalls - before
  const entries = await autoHealLog(run.id)
  const stop = entries.find((e) => e.decision === 'stop')
  check(fin?.run?.status === 'failed', `重投后仍失败时 run 停住（实际 ${fin?.run?.status}）`)
  check(calls === 2, `同一失败面至多一次重投，不投第三次（执行期调用 ${calls} 次）`)
  check(!!stop && stop.reason === 'retry_exhausted', '审计记录停止原因')
  check(typeof stop?.detail === 'string' && stop.detail.includes('HTTP 500'), `停止原因带可读供应商错误（${String(stop?.detail).slice(0, 60)}）`)
  const events = await waitAutohealEvent(run.id, (e) => e.decision === 'stop')
  check(autohealSignatures(events) === 'dispatch/provider_rejected,retry/provider_rejected,stop/retry_exhausted', `重投耗尽链路按 dispatch→retry→stop 各广播一枚（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.runId === run.id && e.projectId === pid),
    '重投耗尽事件均带 runId 与项目 projectId',
  )
  check(!!stop && events.some((e) => e.decision === 'stop' && e.reason === stop.reason), '停止事件 reason 与落库审计痕一致')

  // 人工续跑不重置终身重投账本：续跑后再次失败仍不得自动再投一次（资金安全默认）。
  const entriesBeforeResume = entries
  const callsBeforeResume = state.execCalls
  const resume = await postJson(`/api/v1/runs/${run.id}/resume`, {})
  check(resume.status === 202, `重投耗尽后人工续跑被受理（HTTP ${resume.status}）`)
  const afterResume = await waitRun(run.id, (r) => r?.status === 'failed' && Array.isArray(r?.input?._resumeLog) && r.input._resumeLog.length > 0)
  await sleep(800)
  const callsAfterResume = state.execCalls - callsBeforeResume
  const entriesAfterResume = await autoHealLog(run.id)
  check(afterResume?.run?.status === 'failed', `人工续跑后再次失败并停住（实际 ${afterResume?.run?.status}）`)
  check(callsAfterResume === 1, `人工续跑只执行一次，不再自动重投（本次增量调用 ${callsAfterResume} 次）`)
  check(entriesAfterResume.length === entriesBeforeResume.length && entriesAfterResume.filter(keyTruth.usesAutoHealReentryQuota).length === 1 && entriesAfterResume[entriesAfterResume.length - 1]?.decision === 'stop', `人工续跑不清空自愈账本，终身仍至多自动重投一次（留痕 ${entriesAfterResume.length} 条，额度类留痕 ${entriesAfterResume.filter(keyTruth.usesAutoHealReentryQuota).length} 条）`)
  check(autohealEventsFor(run.id).length === events.length, `人工续跑再失败不重复广播（新增 ${autohealEventsFor(run.id).length - events.length} 条）`)

  // 就地续跑被领取层拒绝：真实失败 run 开启自愈后，事务认领被派生后继断言拦住，recordResumeRejected 写入并广播 skip/resume_rejected；
  // 再次 settle 命中同因去重，不再新增留痕与广播。
  const { db } = await imp('db/index.ts')
  const { pipelineRuns } = await imp('db/schema.ts')
  const rejPid = await mkProject('探针自愈-续跑拒绝')
  const rejRun = await startRun(rejPid, 'probe-autoheal-text')
  const rejFin = await waitRun(rejRun.id, terminal)
  await sleep(300)
  check(rejFin?.run?.status === 'failed', `续跑拒绝夹具 run 失败（实际 ${rejFin?.run?.status}）`)
  const toggledRej = await patchJson(`/api/v1/projects/${rejPid}`, { settings: { _auto_heal: true } })
  if (toggledRej.status >= 400) throw new Error(`续跑拒绝开关保存失败：HTTP ${toggledRej.status} ${JSON.stringify(toggledRej.json)}`)
  const succAt = Date.now()
  const [successor] = await db
    .insert(pipelineRuns)
    .values({
      chainKind: 'route',
      projectId: rejPid,
      templateKey: 'probe-autoheal-text',
      status: 'completed',
      input: '{}',
      resumedFromRunId: rejRun.id,
      createdAt: succAt,
      updatedAt: succAt,
    })
    .returning()
  check(!!successor?.id, `派生后继夹具落库（run #${rejRun.id} → #${successor?.id ?? '无'}）`)
  await autoheal?.handleAutoHealSettled?.(rejRun.id)
  const rejEntries = await autoHealLog(rejRun.id)
  const rejLast = rejEntries[rejEntries.length - 1]
  const rejEvents = autohealEventsFor(rejRun.id)
  check(rejLast?.decision === 'skip' && rejLast?.reason === 'resume_rejected' && String(rejLast?.detail ?? '').includes('派生后继'), `续跑被拒留 skip/resume_rejected 痕（${rejLast?.decision ?? '无'}/${rejLast?.reason ?? '无'}）`)
  const rejView = await getJson(`/api/v1/runs/${rejRun.id}`)
  check(rejView.json?.run?.status === 'failed', `续跑被拒后 run 保持失败态（实际 ${rejView.json?.run?.status}）`)
  check(rejEvents.length === 1 && rejEvents[0]!.decision === 'skip' && rejEvents[0]!.reason === 'resume_rejected' && rejEvents[0]!.runId === rejRun.id && rejEvents[0]!.projectId === rejPid, `续跑被拒恰好广播一枚 skip/resume_rejected 且带 runId/projectId（实际 ${autohealSignatures(rejEvents)}）`)
  await autoheal?.handleAutoHealSettled?.(rejRun.id)
  const rejEntriesAgain = await autoHealLog(rejRun.id)
  check(rejEntriesAgain.length === rejEntries.length, `重复 settle 命中 resume_rejected 去重不追加留痕（${rejEntries.length} → ${rejEntriesAgain.length} 条）`)
  check(autohealEventsFor(rejRun.id).length === 1, `重复 settle 命中 resume_rejected 去重零新增广播（新增 ${autohealEventsFor(rejRun.id).length - 1} 条）`)
}

/** 开启 + 受理不明（已取得外部 task_id）：零重投，只留跳过判定 */
export async function probeSubmissionAmbiguous(): Promise<void> {
  state.mode = 'ok'
  const cfg = await postJson('/api/v1/api-configs', {
    provider_key: 'localai_video',
    service_type: 'video',
    name: '探针离线视频',
    base_url: 'http://localhost:0/offline',
    model: 'fake-video',
    is_default: true,
  })
  if (cfg.status >= 400) throw new Error(`视频实例注册失败：HTTP ${cfg.status} ${JSON.stringify(cfg.json)}`)

  let generateCalls = 0
  let queryCalls = 0
  registerVideoAdapter('localai_video', {
    provider: 'localai_video',
    firstFrame: 'none',
    referenceImages: 'none',
    async generate() {
      generateCalls += 1
      return { kind: 'poll', taskId: 'PROBE-AUTOHEAL-EXT-1' }
    },
    async query() {
      queryCalls += 1
      return {
        status: 'failed' as const,
        error: 'probe 轮询失败（受理状态不明）',
      }
    },
  })

  const pid = await mkProject('探针自愈-受理不明', { _auto_heal: true })
  const form = new FormData()
  form.set('purpose', 'shots')
  form.set('file', new File([JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 5 }])], 'shots.json', { type: 'application/json' }))
  const imported = await postForm(`/api/v1/projects/${pid}/imports`, form)
  if (imported.status >= 400) throw new Error(`分镜导入失败：HTTP ${imported.status} ${JSON.stringify(imported.json)}`)
  const shotsId = imported.json.items[0].id

  const before = state.execCalls
  const run = await startRun(pid, 'probe-autoheal-video', { shots: [shotsId] })
  const fin = await waitRun(run.id, terminal)
  await sleep(800)
  const llmCalls = state.execCalls - before
  const entries = await autoHealLog(run.id)
  const skip = entries.find((e) => e.decision === 'skip')
  check(fin?.run?.status === 'failed', `受理不明时 run 保持失败（实际 ${fin?.run?.status}）`)
  check(generateCalls === 1, `受理不明时不重新提交供应商（提交 ${generateCalls} 次）`)
  check(skip?.reason === 'submission_ambiguous', `审计记录受理不明跳过（实际 ${skip?.reason ?? '无条目'}）`)
  check(
    entries.every((e) => e.decision !== 'retry'),
    '受理不明时零重投',
  )
  check(llmCalls === 0, '受理不明时未触发任何额外 LLM 调用')
  check(queryCalls >= 1, '既有轮询语义保留（查询发生过）')
  const events = autohealEventsFor(run.id)
  check(events.length === 1 && events[0]!.decision === 'skip' && events[0]!.reason === 'submission_ambiguous' && events[0]!.runId === run.id && events[0]!.projectId === pid, `受理不明仅广播一枚 skip/submission_ambiguous（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
    '受理不明零重投相关广播',
  )

  // 文案诚实性：全为明确 4xx 的提交记录 ≠ 可能在途；混合/未知形态才提示可能已受理。
  const mod = await imp('services/run-autoheal.ts')
  const fakeRun = {
    workflowId: null,
    batchId: null,
    error: '步骤 say 失败: LLM 调用失败 HTTP 500',
    status: 'failed',
  }
  const classified = (errorMsg: string) =>
    mod.classifyAutoHeal({
      run: fakeRun,
      input: {},
      tasks: [
        {
          status: 'failed',
          attempts: 1,
          taskId: null,
          resultAssetId: null,
          errorMsg,
        },
      ],
    })
  const explicit = classified('提交失败 HTTP 400 invalid request')
  const uncertain = classified('connection reset by peer')
  check(explicit.reason === 'submission_ambiguous' && explicit.detail.includes('明确拒绝') && !explicit.detail.includes('可能已受理'), `明确 4xx 拒绝不谎称可能已受理（${explicit.detail.slice(0, 50)}）`)
  check(uncertain.reason === 'submission_ambiguous' && uncertain.detail.includes('可能已受理'), `无拒绝码的提交仍提示可能已受理（${uncertain.detail.slice(0, 50)}）`)
}

/** 预算硬闸：创建入口的预算检查已通过后，执行期把项目预算改到已超限；
 *  失败结算必须零重投并留预算原因，而不是绕过闸门再花一次钱。 */
export async function probeBudgetGate(): Promise<void> {
  state.mode = 'fail-once'
  state.execCalls = 0
  const pid = await mkProject('探针自愈-预算熔断', { _auto_heal: true })
  // 首调用前改预算：run 已过创建闸，确保命中结算期的独立预算检查。
  state.onFirstExec = async () => {
    const res = await putJson('/api/v1/settings/budgets', {
      projects: { [String(pid)]: { total: -1 } },
    })
    if (res.status >= 400) throw new Error(`预算写入失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  }
  try {
    const before = state.execCalls
    const run = await startRun(pid, 'probe-autoheal-text')
    const fin = await waitRun(run.id, terminal)
    await sleep(800)
    const calls = state.execCalls - before
    const entries = await autoHealLog(run.id)
    const skip = entries.find((e) => e.decision === 'skip' && String(e.reason).startsWith('budget_'))
    check(fin?.run?.status === 'failed', `预算熔断时 run 保持失败（实际 ${fin?.run?.status}）`)
    check(calls === 1, `预算熔断时零重投（执行期调用 ${calls} 次）`)
    check(!!skip && String(skip.detail).includes('预算'), `留痕记录预算原因（${skip?.reason ?? '无条目'}：${String(skip?.detail ?? '').slice(0, 50)}）`)
    check(
      entries.every((e) => e.decision !== 'retry'),
      '预算熔断不留重投痕',
    )
    const events = autohealEventsFor(run.id)
    check(events.length === 1 && events[0]!.decision === 'skip' && String(events[0]!.reason).startsWith('budget_') && !!skip && events[0]!.reason === skip.reason && events[0]!.projectId === pid, `预算熔断仅广播一枚 skip 且 reason 与留痕一致（实际 ${autohealSignatures(events)}）`)
    check(
      events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
      '预算熔断零重投广播',
    )
  } finally {
    state.onFirstExec = null
    await putJson('/api/v1/settings/budgets', {})
  }
}

/** 发布记录输入面：与文件选择器同口径接收 JSON 串 id 列表，非法项仍按 400 拒绝。 */
export async function probePublicationsSurface(): Promise<void> {
  state.mode = 'ok'
  const pid = await mkProject('探针发布记录输入')
  const accepted = await postJson(`/api/v1/projects/${pid}/runs`, {
    template_key: 'review-restock',
    input: { data: '[3]' },
  })
  check(accepted.status < 400, `JSON 串发布记录 id 通过建 run（HTTP ${accepted.status} ${JSON.stringify(accepted.json).slice(0, 120)}）`)
  if (accepted.status < 400) {
    const runId = accepted.json?.run?.id
    const view = await getJson(`/api/v1/runs/${runId}`)
    check(JSON.stringify(view.json?.run?.input?.data) === '[3]', `发布记录 id 归一为数组落到 run.input（实际 ${JSON.stringify(view.json?.run?.input?.data)}）`)
    await postJson(`/api/v1/runs/${runId}/cancel`, {})
  }
  for (const junk of ['[a]', 'abc']) {
    const res = await postJson(`/api/v1/projects/${pid}/runs`, {
      template_key: 'review-restock',
      input: { data: junk },
    })
    check(res.status === 400, `非法发布记录 ${junk} 仍被拒（HTTP ${res.status}）`)
  }
}

/** 人工闸：开关开启也不得自动批准 */
export async function probeHumanGate(): Promise<void> {
  state.mode = 'ok'
  const pid = await mkProject('探针自愈-人工闸', { _auto_heal: true })
  const run = await startRun(pid, 'probe-autoheal-gate')
  const fin = await waitRun(run.id, (r) => r?.status === 'waiting_input' || terminal(r))
  await sleep(800)
  const after = await waitRun(run.id, () => false, 600)
  const reviewStep = after?.steps?.find((s: any) => s.stepKey === 'review')
  const entries = await autoHealLog(run.id)
  check(fin?.run?.status === 'waiting_input', `闸门 run 挂起等待人工（实际 ${fin?.run?.status}）`)
  check(after?.run?.status === 'waiting_input', '等待期间闸门保持挂起，未被自愈环推进')
  check(reviewStep?.status === 'waiting_input', `闸门步骤仍等待审阅（实际 ${reviewStep?.status}）`)
  check(entries.length === 0, '人工闸不产生自愈动作')
  const events = autohealEventsFor(run.id)
  check(events.length === 0, `人工闸零 autoheal.updated 广播（实际 ${events.length} 条）`)
}

/** 变异自证（网络侧失败）：错误文本无供应商拒绝码 → 受理不可确认 → 跳过而非重投。
 *  与 retry-once/exhausted（HTTP 拒绝文本）构成判据指纹的判别力对照：把桩换成无码失败，重投针必须失效。 */
export async function probeTimeoutNoRetry(): Promise<void> {
  state.mode = 'fail-timeout'
  const pid = await mkProject('探针自愈-超时不明', { _auto_heal: true })
  const before = state.execCalls
  const run = await startRun(pid, 'probe-autoheal-text')
  const fin = await waitRun(run.id, terminal)
  await sleep(800)
  const calls = state.execCalls - before
  const entries = await autoHealLog(run.id)
  check(fin?.run?.status === 'failed', `超时失败 run 停住（实际 ${fin?.run?.status}）`)
  check(calls === 1, `无拒绝码时不重投（执行期调用 ${calls} 次）`)
  check(
    entries.some((e) => e.decision === 'skip' && e.reason === 'not_provider_rejection'),
    '审计记录失败原因非供应商拒绝（区别于已取得任务的 ambiguity）',
  )
  check(
    entries.every((e) => e.decision !== 'retry'),
    '无拒绝码时零重投',
  )
  const events = autohealEventsFor(run.id)
  check(events.length === 1 && events[0]!.decision === 'skip' && events[0]!.reason === 'not_provider_rejection' && events[0]!.runId === run.id && events[0]!.projectId === pid, `无拒绝码仅广播一枚 skip/not_provider_rejection（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
    '无拒绝码零重投广播',
  )
}
