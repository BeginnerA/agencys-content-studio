/**
 * 自愈环探针的短分节：开关门控、一次重投、重投耗尽、受理不明、预算硬闸、
 * 发布记录输入面、人工闸、无拒绝码超时。基建与共享状态见 autoheal-harness.ts。
 */
import { autoHealLog, check, getJson, imp, mkProject, patchJson, postForm, postJson, putJson, registerVideoAdapter, sleep, startRun, state, terminal, waitRun } from './autoheal-harness'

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
  check(entriesAfterResume.length === entriesBeforeResume.length && entriesAfterResume.filter((e) => e.decision === 'retry' || e.decision === 'dispatch').length === 1 && entriesAfterResume[entriesAfterResume.length - 1]?.decision === 'stop', `人工续跑不清空自愈账本，终身仍至多自动重投一次（留痕 ${entriesAfterResume.length} 条）`)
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
}
