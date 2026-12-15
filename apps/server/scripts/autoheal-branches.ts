/**
 * 自愈环探针的长分节：easy 会话链端到端、资产 token 文法、链分段、批次成员、连续性闸。
 * 基建与共享状态见 autoheal-harness.ts。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, quotedSource } from './probe-lib'
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, del, getJson, imp, makeEasyPlan, mkProject, patchJson, postForm, postJson, putJson, sleep, SRC, startRun, state, terminal, waitRun } from './autoheal-harness'

/** easy 会话链端到端（真实会话/批准方案/恢复入口）：
 *  失败 run 由真实确认链产出，自愈缺省走 retryCreation 的全守卫，成功后才留重投痕并原地续跑；
 *  已批准实例被删、执行快照缺失等真实拒绝面都必须落成停止痕，而不能被夹具记账掩盖；
 *  预标投递后进程中断的 run 由启动对账收敛为停止痕，不留「谎称已重投」也不永久静默。 */
export async function probeEasyBranch(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, 'easy 分支：services/run-autoheal 未实现')
    return
  }
  state.mode = 'ok'
  const { db } = await imp('db/index.ts')
  const { pipelineRuns } = await imp('db/schema.ts')
  const { eq } = await import('drizzle-orm')
  const engineMod = await imp('pipeline/engine.ts')
  const origStart = engineMod.engine.startRun.bind(engineMod.engine)
  let started = 0
  // 只截断媒体执行，不截断确认与恢复两条业务链本身。
  engineMod.engine.startRun = ((runId: number): 'started' => {
    started += 1
    void runId
    return 'started'
  }) as typeof engineMod.engine.startRun

  const markRunFailed = async (runId: number): Promise<void> => {
    const t = Date.now()
    await db
      .update(pipelineRuns)
      .set({
        status: 'failed',
        error: '步骤 say 失败: 执行异常: LLM 调用失败 HTTP 500: {"error":"probe"}',
        completedAt: t,
        updatedAt: t,
      })
      .where(eq(pipelineRuns.id, runId))
  }
  const enableHeal = async (projectId: number): Promise<void> => {
    const res = await patchJson(`/api/v1/projects/${projectId}`, {
      settings: { _auto_heal: true },
    })
    if (res.status >= 400) throw new Error(`开关保存失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  }
  /** 真实入口：规划 → 预检就绪 → 确认（202）产出 easy run；返回会话锚点与项目。 */
  const openRealRun = async (
    label: string,
  ): Promise<{
    sessionId: number
    projectId: number
    runId: number
  } | null> => {
    state.planningReply = {
      kind: 'plan',
      message: '方案已生成，确认后开始制作',
      plan: makeEasyPlan(),
    }
    const created = await postJson('/api/v1/creation-sessions', {
      content: '做一个 30 秒咖啡科普短片。',
      requestKey: `autoheal-easy-${label}-${Date.now()}`.replace(/\W+/g, '').slice(0, 120),
    })
    const s = created.json?.session
    if (created.status >= 400 || !s) {
      check(false, `会话 ${label} 创建失败（HTTP ${created.status} ${JSON.stringify(created.json).slice(0, 160)}）`)
      return null
    }
    if (s.status !== 'ready' || !s.planHash) {
      check(false, `会话 ${label} 预检就绪（实际 ${s.status}${s.error ? `，${s.error}` : ''}）`)
      return null
    }
    const confirmed = await postJson(`/api/v1/creation-sessions/${s.id}/confirm`, {
      planRevision: s.planRevision,
      planHash: s.planHash,
      idempotencyKey: `autoheal-confirm-${label}-${Date.now()}`.replace(/\W+/g, '').slice(0, 120),
      acceptUnpriced: true,
    })
    if (confirmed.status !== 202 || !confirmed.json?.runId) {
      check(false, `会话 ${label} 确认启动（HTTP ${confirmed.status} ${JSON.stringify(confirmed.json).slice(0, 160)}）`)
      return null
    }
    return {
      sessionId: s.id,
      projectId: s.projectId,
      runId: confirmed.json.runId,
    }
  }

  try {
    // 正例：供应商明确未受理 → 真实 retryCreation 通过全守卫 → 预标 dispatch 改写为 retry → 原地续跑。
    const a = await openRealRun('ok')
    if (!a) return
    await enableHeal(a.projectId)
    await markRunFailed(a.runId)
    await autoheal.handleAutoHealSettled(a.runId)
    const sessionA = await getJson(`/api/v1/creation-sessions/${a.sessionId}`)
    const runA = await getJson(`/api/v1/runs/${a.runId}`)
    const entriesA = await autoHealLog(a.runId)
    const lastA = entriesA[entriesA.length - 1]
    const historyRaw = sessionA.json?.session?.runHistory
    const historyA = Array.isArray(historyRaw) ? historyRaw : typeof historyRaw === 'string' ? (JSON.parse(historyRaw) as unknown[]) : []
    check(lastA?.decision === 'retry' && lastA?.attempt === 1, `真实会话链转接成功后留重投痕（决策 ${lastA?.decision ?? '无'}）`)
    check(runA.json?.run?.status === 'queued' || runA.json?.run?.status === 'running', `转接后 run 原地续跑（实际 ${runA.json?.run?.status}）`)
    check(started === 2, `确认启动与自愈续跑各调用一次引擎（实际 ${started} 次）`)
    check(historyA.length === 1, `会话恢复台账登记一次（实际 ${historyA.length} 条）`)
    check(
      (sessionA.json?.messages ?? []).some((m: any) => m?.payload?.kind === 'retry'),
      '会话对话流留下可见的恢复消息',
    )
    const eventsA = autohealEventsFor(a.runId)
    check(autohealSignatures(eventsA) === 'dispatch/provider_rejected,retry/provider_rejected', `真实会话链转接按 dispatch→retry 各广播一枚（实际 ${autohealSignatures(eventsA)}）`)
    check(
      eventsA.every((e) => e.runId === a.runId && e.projectId === a.projectId),
      '真实会话链事件均带 runId 与项目 projectId',
    )

    // 反例：真实批准后删除语音实例 → retryCreation 的 configuration_changed 护栏必须拦住续跑。
    const b = await openRealRun('drift')
    if (!b) return
    await enableHeal(b.projectId)
    const runBefore = await getJson(`/api/v1/runs/${b.runId}`)
    const recipeText = runBefore.json?.run?.input?.recipe
    const recipe = typeof recipeText === 'string' ? JSON.parse(recipeText) : null
    const audioId = recipe?.endpoints?.audio?.configId
    check(typeof audioId === 'number', `已批准方案含语音端点快照（实际 ${JSON.stringify(recipe?.endpoints ?? null).slice(0, 120)}）`)
    if (typeof audioId !== 'number') return
    await markRunFailed(b.runId)
    const removed = await del(`/api/v1/api-configs/${audioId}`)
    check(removed.status < 400, `已批准语音实例可删除（HTTP ${removed.status}）`)
    const startedBefore = started
    await autoheal.handleAutoHealSettled(b.runId)
    const entriesB = await autoHealLog(b.runId)
    const lastB = entriesB[entriesB.length - 1]
    check(started === startedBefore, `配置漂移时零续跑（引擎新增启动 ${started - startedBefore} 次）`)
    check(lastB?.decision === 'stop' && lastB?.reason === 'retry_blocked' && /配置|实例|不可用/.test(String(lastB?.detail ?? '')), `真实护栏拒绝落成停止痕（${lastB?.decision ?? '无'}/${lastB?.reason ?? '无'}：${String(lastB?.detail ?? '').slice(0, 60)}）`)
    check(
      entriesB.every((e) => e.decision !== 'retry'),
      '护栏拒绝不记重投成功痕',
    )
    const eventsB = autohealEventsFor(b.runId)
    check(autohealSignatures(eventsB) === 'dispatch/provider_rejected,stop/retry_blocked' && eventsB.every((e) => e.runId === b.runId && e.projectId === b.projectId), `护栏拒绝按 dispatch→stop/retry_blocked 各广播一枚（实际 ${autohealSignatures(eventsB)}）`)
    check(eventsB.filter((e) => e.decision === 'stop' && e.reason === 'retry_blocked').length === 1, `护栏拒绝的 stop/retry_blocked 只广播一次（实际 ${eventsB.filter((e) => e.decision === 'stop' && e.reason === 'retry_blocked').length} 枚）`)
    // 复原语音实例（后续分节与本次正例同源依赖）。
    const audioBack = await postJson('/api/v1/api-configs', {
      provider_key: 'openai_audio',
      service_type: 'audio',
      name: '探针离线语音',
      base_url: 'http://localhost:0/offline',
      api_key: 'probe-key',
      model: 'probe-tts',
      extra: { voice: 'probe-voice' },
      pricing: { char: 0.1 },
      is_default: true,
    })
    if (audioBack.status >= 400) throw new Error(`语音实例复原失败：HTTP ${audioBack.status} ${JSON.stringify(audioBack.json)}`)

    // 反例：真实会话链失败后把项目预算压到不可行 → 自愈在真正转接前被预算硬闸拦下，零新增启动。
    const c = await openRealRun('budget')
    if (!c) return
    await enableHeal(c.projectId)
    const budgetSet = await putJson('/api/v1/settings/budgets', {
      projects: { [String(c.projectId)]: { total: -1 } },
    })
    if (budgetSet.status >= 400) throw new Error(`预算设置失败：HTTP ${budgetSet.status} ${JSON.stringify(budgetSet.json)}`)
    await markRunFailed(c.runId)
    const startedC = started
    await autoheal.handleAutoHealSettled(c.runId)
    const entriesC = await autoHealLog(c.runId)
    const lastC = entriesC[entriesC.length - 1]
    check(started === startedC, '预算超限的失败 run 不被自动续跑')
    check(lastC?.decision === 'skip' && String(lastC?.reason ?? '').startsWith('budget_') && String(lastC?.detail ?? '').includes('预算'), `会话链重投同样受预算硬闸（${lastC?.decision ?? '无'}/${lastC?.reason ?? '无'}：${String(lastC?.detail ?? '').slice(0, 60)}）`)
    const eventsC = autohealEventsFor(c.runId)
    check(eventsC.length === 1 && eventsC[0]!.decision === 'skip' && String(eventsC[0]!.reason).startsWith('budget_') && eventsC[0]!.reason === lastC?.reason && eventsC[0]!.projectId === c.projectId, `会话链预算熔断仅广播一枚 skip 与留痕一致（实际 ${autohealSignatures(eventsC)}）`)
    check(
      eventsC.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
      '会话链预算熔断零重投广播',
    )
    await putJson('/api/v1/settings/budgets', {})

    // 跨事务中断：预标 dispatch 后进程停止 → 启动对账收敛为停止痕，之后的 settle 不再重投。
    const crashAt = Date.now()
    const runCrash = await getJson(`/api/v1/runs/${a.runId}`)
    const inputCrash = { ...(runCrash.json?.run?.input ?? {}) } as Record<string, unknown>
    const entriesCrash = Array.isArray(inputCrash['_autoHeal']) ? [...(inputCrash['_autoHeal'] as unknown[])] : []
    entriesCrash.push({
      at: crashAt,
      actor: 'auto_heal',
      decision: 'dispatch',
      reason: 'provider_rejected',
      detail: '崩溃前已登记投递',
      attempt: 1,
      failedAt: crashAt,
      previousError: 'HTTP 500',
    })
    await db
      .update(pipelineRuns)
      .set({
        status: 'failed',
        input: JSON.stringify({ ...inputCrash, _autoHeal: entriesCrash }),
        completedAt: crashAt,
        updatedAt: crashAt,
      })
      .where(eq(pipelineRuns.id, a.runId))
    const eventsBeforeReconcile = autohealEventsFor(a.runId)
    const { reconcileAutoHealDispatches } = await imp('services/run-autoheal.ts')
    const fixed = await reconcileAutoHealDispatches()
    const entriesAfterReconcile = await autoHealLog(a.runId)
    const lastCrash = entriesAfterReconcile[entriesAfterReconcile.length - 1]
    check(fixed >= 1 && lastCrash?.decision === 'stop' && lastCrash?.reason === 'dispatcher_interrupted', `中断的投递登记被对账为停止痕（fixed=${fixed}，末条 ${lastCrash?.decision}/${lastCrash?.reason}）`)
    const eventsAfterReconcile = autohealEventsFor(a.runId)
    const addedByReconcile = eventsAfterReconcile.slice(eventsBeforeReconcile.length)
    check(addedByReconcile.length === 1 && addedByReconcile[0]!.decision === 'stop' && addedByReconcile[0]!.reason === 'dispatcher_interrupted' && addedByReconcile[0]!.runId === a.runId && addedByReconcile[0]!.projectId === a.projectId, `启动对账对中断投递广播恰好一枚 stop/dispatcher_interrupted（新增 ${autohealSignatures(addedByReconcile)}）`)
    const callsBefore = state.execCalls
    const startedCrash = started
    await autoheal.handleAutoHealSettled(a.runId)
    await sleep(300)
    check(state.execCalls === callsBefore && started === startedCrash, '对账后的失败 run 既不重投也不静默')
    check(autohealEventsFor(a.runId).length === eventsAfterReconcile.length, `对账后再次 settle 不重复广播（新增 ${autohealEventsFor(a.runId).length - eventsAfterReconcile.length} 条）`)
  } finally {
    engineMod.engine.startRun = origStart as typeof engineMod.engine.startRun
  }
}

/** 资产 token 文法对齐：含资产输入的链确认不再 409，资产 id 原样落到 run.input */
export async function probeAssetToken(): Promise<void> {
  state.mode = 'ok'
  const created = await postJson('/api/v1/creation-sessions', {
    content: '把这段素材翻译成英文并做多平台适配。',
    requestKey: `autoheal-asset-${Date.now()}`,
    deferPlanning: true,
  })
  if (created.status >= 400) throw new Error(`会话创建失败：HTTP ${created.status} ${JSON.stringify(created.json)}`)
  const sid = created.json.session.id

  const att = new FormData()
  att.set('role', 'bgm')
  att.set(
    'file',
    new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'probe-ref.mp3', {
      type: 'audio/mpeg',
    }),
  )
  const attached = await postForm(`/api/v1/creation-sessions/${sid}/attachments`, att)
  if (attached.status >= 400) throw new Error(`附件登记失败：HTTP ${attached.status} ${JSON.stringify(attached.json)}`)
  const assetId = attached.json.assetId

  state.planningReply = {
    kind: 'route',
    mode: 'chain',
    roleKey: 'operator',
    message: '先出海翻译，再多平台适配。',
    rationale: '素材已登记为参考，按发布后链路处理。',
    confidence: 0.8,
    chain: [
      {
        templateKey: 'translate-export',
        title: '出海翻译',
        inputSpec: {
          source: { kind: 'assets', assetIds: [assetId], source: '本轮附件' },
          target_lang: { kind: 'text', value: 'en' },
        },
      },
      {
        templateKey: 'platform-adapt',
        title: '多平台适配',
        inputSpec: {
          source: { kind: 'assets', assetIds: [assetId], source: '上游译文' },
          with_compliance: { kind: 'boolean', value: false },
        },
      },
    ],
  }
  const msg = await postJson(`/api/v1/creation-sessions/${sid}/messages`, {
    content: '按出海翻译链和多平台适配链处理。',
    requestKey: `autoheal-msg-${Date.now()}`,
    attachments: [assetId],
  })
  if (msg.status >= 400) throw new Error(`规划失败：HTTP ${msg.status} ${JSON.stringify(msg.json)}`)

  const detail = await getJson(`/api/v1/creation-sessions/${sid}`)
  const s = detail.json?.session
  check(s?.status === 'ready', `链式决策通过预检（实际 ${s?.status}${s?.error ? `，${s.error}` : ''}）`)
  if (s?.status === 'ready') {
    const confirmed = await postJson(`/api/v1/creation-sessions/${sid}/confirm`, {
      decisionRevision: s.planRevision,
      decisionHash: s.decisionHash,
      idempotencyKey: `autoheal-confirm-${Date.now()}`.replace(/\W+/g, '').slice(0, 120),
      acceptUnpriced: true,
    })
    check(confirmed.status === 202, `含资产输入的链确认通过（HTTP ${confirmed.status} ${JSON.stringify(confirmed.json).slice(0, 160)}）`)
    const runId = confirmed.json?.runId
    if (runId) {
      const runView = await getJson(`/api/v1/runs/${runId}`)
      const source = runView.json?.run?.input?.source
      check(Array.isArray(source) && source[0] === assetId, `资产 id 原样落到 run.input（实际 ${JSON.stringify(source)}）`)
      await postJson(`/api/v1/runs/${runId}/cancel`, {})
    }
  }
}

/** 链分段失败：自愈按 chain_segment 拦截，重投交回编排链推进（失败即暂停）。 */
export async function probeChainSegment(): Promise<void> {
  state.mode = 'fail-always'
  const pid = await mkProject('探针自愈-链分段', { _auto_heal: true })
  const created = await postJson(`/api/v1/projects/${pid}/workflows`, {
    name: '探针单段链',
    segments: [{ templateKey: 'probe-autoheal-text' }],
  })
  if (created.status >= 400) throw new Error(`建链失败：HTTP ${created.status} ${JSON.stringify(created.json)}`)
  const workflowId = created.json.workflow.id
  const before = state.execCalls
  const started = await postJson(`/api/v1/workflows/${workflowId}/start`, {})
  if (started.status >= 400) throw new Error(`启动链失败：HTTP ${started.status} ${JSON.stringify(started.json)}`)
  const runId: number = started.json.runId
  const fin = await waitRun(runId, terminal)
  await sleep(1200)
  const calls = state.execCalls - before
  const entries = await autoHealLog(runId)
  const skip = entries.find((e) => e.decision === 'skip')
  check(fin?.run?.status === 'failed', `链分段 run 失败（实际 ${fin?.run?.status}${fin?.run?.error ? `，${fin.run.error}` : ''}）`)
  check(calls === 1, `链分段失败不重新执行（执行期调用 ${calls} 次）`)
  check(skip?.reason === 'chain_segment', `留痕记录链分段跳过（实际 ${skip?.reason ?? '无条目'}）`)
  check(
    entries.every((e) => e.decision !== 'retry'),
    '链分段失败零重投',
  )
  const events = autohealEventsFor(runId)
  check(events.length === 1 && events[0]!.decision === 'skip' && events[0]!.reason === 'chain_segment' && events[0]!.runId === runId && events[0]!.projectId === pid, `链分段仅广播一枚 skip/chain_segment（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
    '链分段零重投广播',
  )

  // 原推进逻辑仍接管：产品组合根把链推进注册为终态监听，本探针只注册自愈监听，
  // 故显式调用同一推进函数，验证失败段由编排服务暂停而不是被自愈改写。
  const { advanceWorkflow } = await imp('services/workflow.ts')
  await advanceWorkflow(runId)
  const wf = await getJson(`/api/v1/workflows/${workflowId}`)
  check(wf.json?.workflow?.status === 'paused', `链推进仍由编排服务接管（实际 ${wf.json?.workflow?.status}）`)
}

/** 批次成员失败：自愈按 batch_member 拦截，收尾仍走批次 pump。 */
export async function probeBatchMember(): Promise<void> {
  state.mode = 'fail-always'
  const pid = await mkProject('探针自愈-批次成员', { _auto_heal: true })
  const before = state.execCalls
  const created = await postJson(`/api/v1/projects/${pid}/batches`, {
    template_key: 'probe-autoheal-text',
    inputs: [{}],
  })
  if (created.status >= 400) throw new Error(`建批失败：HTTP ${created.status} ${JSON.stringify(created.json)}`)
  const batchId: number = created.json.batch.id
  const runId: number = created.json.runIds[0]
  const fin = await waitRun(runId, terminal)
  await sleep(1200)
  const calls = state.execCalls - before
  const entries = await autoHealLog(runId)
  const skip = entries.find((e) => e.decision === 'skip')
  check(fin?.run?.status === 'failed', `批次成员 run 失败（实际 ${fin?.run?.status}${fin?.run?.error ? `，${fin.run.error}` : ''}）`)
  check(calls === 1, `批次成员失败不重新执行（执行期调用 ${calls} 次）`)
  check(skip?.reason === 'batch_member', `留痕记录批次成员跳过（实际 ${skip?.reason ?? '无条目'}）`)
  check(
    entries.every((e) => e.decision !== 'retry'),
    '批次成员失败零重投',
  )
  const events = autohealEventsFor(runId)
  check(events.length === 1 && events[0]!.decision === 'skip' && events[0]!.reason === 'batch_member' && events[0]!.runId === runId && events[0]!.projectId === pid, `批次成员仅广播一枚 skip/batch_member（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
    '批次成员零重投广播',
  )

  // 收尾仍由批次服务推进：产品组合根把批次推进注册为终态监听，本探针只注册自愈监听，
  // 故显式调用同一入口，验证失败成员使批收敛为 failed，而非被自愈改写。
  const { notifyRunSettled } = await imp('services/batch.ts')
  await notifyRunSettled(runId)
  const detail = await getJson(`/api/v1/batches/${batchId}`)
  check(detail.json?.batch?.status === 'failed', `批次按既有 pump 收敛（实际 ${detail.json?.batch?.status}）`)
}

/** 连续性启用：走真实批准链冻结承接包后启动，判定按 continuity_requires_approval 拦截。
 *  剧本首步失败后若连续性闸缺失，留痕会退化为其它跳过原因，本节的精确原因断言即失效。 */
export async function probeContinuity(): Promise<void> {
  // 键名对账：模板声明键与归一化/判定/执行三侧实际读取的键必须字面一致，防单侧改名造成静默失配。
  const tplText = readFileSync(join(REPO_ROOT, 'workspace', 'templates', 'mengbao-episode.yaml'), 'utf8')
  const inputBlock = tplText.split(/^inputs:\s*$/m)[1]?.split(/^steps:\s*$/m)[0] ?? ''
  const declaredKeys = [...inputBlock.matchAll(/^\s*-\s*key:\s*([A-Za-z0-9_]+)/gm)].map((m) => m[1]!)
  const continuityKeys = declaredKeys.filter((k) => k === 'with_continuity' || k.includes('continuity')).sort()
  const bracketReads = (relFile: string, holder: string): Set<string> => new Set([...readFileSync(join(SRC, relFile), 'utf8').matchAll(new RegExp(String.raw`\b${holder}\s*\[\s*${quotedSource('[a-z_]+')}\s*\]`, 'g'))].map((m) => m[1]!))
  const judgedKeys = bracketReads('services/run-autoheal.ts', 'input')
  const normalizedKeys = bracketReads('services/run-create.ts', 'norm')
  const switchKey = continuityKeys.find((k) => k.startsWith('with_'))
  check(continuityKeys.length === 2, `模板声明两个连续性键（实际 ${JSON.stringify(continuityKeys)}）`)
  check(
    continuityKeys.every((k) => judgedKeys.has(k)),
    `自愈判定侧读取同一键名（读取 ${JSON.stringify([...judgedKeys])}）`,
  )
  check(
    continuityKeys.every((k) => normalizedKeys.has(k)),
    `归一化侧读取同一键名（读取 ${JSON.stringify([...normalizedKeys])}）`,
  )
  check(!!switchKey && bracketReads('pipeline/actions/ai-text.ts', 'runInput').has(switchKey), `执行侧读取同一开关键（键 ${switchKey ?? '未声明'}）`)

  // 自愈/续跑留痕属内部键：同一承接包带戳与不带戳的连续性输入哈希必须一致，
  // 否则开关一次改留痕就会把承接链打成来源漂移（continuity_context_changed）。
  const { effectiveInput } = await imp('services/continuity/targets.ts')
  const { canonicalHash } = await imp('services/continuity/fold.ts')
  const { loadTemplate: loadMengbao } = await imp('pipeline/loader.ts')
  const unit = { unitOrdinal: 1 } as any
  const baseInput = {
    brief: '探针承接包',
    episode_number: 1,
    with_continuity: true,
    continuity_context: [1],
  }
  const clean = effectiveInput(loadMengbao('mengbao-episode'), unit, {
    ...baseInput,
  })
  const polluted = effectiveInput(loadMengbao('mengbao-episode'), unit, {
    ...baseInput,
    _autoHeal: [{ decision: 'retry', attempt: 1 }],
    _resumeLog: [{ at: 1 }],
    _caller: 'probe',
  })
  check(canonicalHash(clean) === canonicalHash(polluted), '内部审计键不改变连续性输入哈希（带戳与不带戳同值）')
  check(!('_autoHeal' in polluted) && !('_resumeLog' in polluted) && !('_caller' in polluted), '连续性有效输入已剔除全部内部审计键')

  state.mode = 'ok'
  const pid = await mkProject('探针自愈-连续性', { _auto_heal: true })
  const series = await postJson(`/api/v1/projects/${pid}/series`, {
    name: '探针连续性剧',
    total_episodes: 2,
  })
  if (series.status >= 400) throw new Error(`建剧失败：HTTP ${series.status} ${JSON.stringify(series.json)}`)
  const episodes: Array<{ id: number; number: number }> = series.json.episodes
  const ep1 = episodes.find((e) => e.number === 1)
  const ep2 = episodes.find((e) => e.number === 2)
  if (!ep1 || !ep2) {
    check(false, `剧集夹具生成两集（实际 ${JSON.stringify(episodes)}）`)
    return
  }

  // 源集：真实启动入口产出可登记剧本
  const src = await startRun(pid, 'probe-autoheal-continuity', {
    brief: '第一集：红信封',
    episode_number: 1,
  })
  const srcFin = await waitRun(src.id, terminal)
  check(srcFin?.run?.status === 'completed', `连续性源集 run 完成（实际 ${srcFin?.run?.status}${srcFin?.run?.error ? `，${srcFin.run.error}` : ''}）`)
  if (srcFin?.run?.status !== 'completed') return

  const sources = await getJson(`/api/v1/projects/${pid}/episodes/${ep1.id}/continuity/sources`)
  const pick = (sources.json?.items ?? []).find((it: any) => it.declaredRole === true)
  if (!pick) {
    check(false, `源集产出剧本角色候选（候选 ${JSON.stringify(sources.json?.items ?? []).slice(0, 200)}）`)
    return
  }
  const snapshot = await postJson(`/api/v1/projects/${pid}/episodes/${ep1.id}/continuity/sources/snapshot`, {
    runId: pick.runId,
    stepId: pick.stepId,
    assetId: pick.assetId,
    seenHash: pick.currentHash,
  })
  if (snapshot.status >= 400) {
    check(false, `源集快照捕获（HTTP ${snapshot.status} ${JSON.stringify(snapshot.json)}）`)
    return
  }
  const versionId: number = snapshot.json.source.versionId
  const previewExtract = await getJson(`/api/v1/projects/${pid}/episodes/${ep1.id}/continuity?sourceRunId=${pick.runId}&sourceStepId=${pick.stepId}&sourceAssetId=${pick.assetId}&sourceVersionId=${versionId}`)
  if (previewExtract.status >= 400) {
    check(false, `提取预检（HTTP ${previewExtract.status} ${JSON.stringify(previewExtract.json)}）`)
    return
  }
  const extracted = await postJson(`/api/v1/projects/${pid}/episodes/${ep1.id}/continuity/extract`, {
    source: {
      runId: pick.runId,
      stepId: pick.stepId,
      assetId: pick.assetId,
      versionId,
    },
    previewHash: previewExtract.json.extractionPreview.previewHash,
    operationKey: `probe-autoheal-extract-${pid}`,
    allowModelCall: true,
    acceptUnpriced: true,
  })
  if (extracted.status >= 400) {
    check(false, `提取草稿（HTTP ${extracted.status} ${JSON.stringify(extracted.json)}）`)
    return
  }
  const draft = extracted.json.entry
  const acceptedWarnings = [...new Set([...(draft.doc?.warnings ?? []), ...(draft.history === 'history_unavailable' ? ['history_unavailable'] : [])])].sort()
  const confirmed = await postJson(`/api/v1/projects/${pid}/continuity/${draft.id}/confirm`, {
    expectedRevision: draft.revision,
    document: draft.document,
    sourceFingerprint: draft.doc.source.fingerprint,
    warningsHash: draft.warningsHash,
    expectedCurrentConfirmedId: draft.currentConfirmedId,
    acceptedWarnings,
    approvalKey: `probe-autoheal-confirm-${pid}`,
  })
  check(confirmed.status < 400 && confirmed.json?.entry?.status === 'confirmed', `源集条目人工确认（HTTP ${confirmed.status} ${JSON.stringify(confirmed.json).slice(0, 160)}）`)
  if (!(confirmed.status < 400 && confirmed.json?.entry?.status === 'confirmed')) return

  // 目标集承接包：真实预览 + 冻结端点（输入用归一化产物，保证与建 run 时的目标散列一致）
  const { loadTemplate } = await imp('pipeline/loader.ts')
  const { prepareRunInput } = await imp('services/run-create.ts')
  const targetInput = prepareRunInput(loadTemplate('mengbao-episode'), {
    brief: '第二集：回扣',
    episode_number: 2,
  })
  const target = {
    kind: 'manual',
    episodeId: ep2.id,
    templateKey: 'mengbao-episode',
    input: targetInput,
  }
  const previewCtx = await postJson(`/api/v1/projects/${pid}/continuity/preview`, { target, includePlans: false })
  if (previewCtx.status >= 400) {
    check(false, `承接包预览（HTTP ${previewCtx.status} ${JSON.stringify(previewCtx.json)}）`)
    return
  }
  const previewDoc = previewCtx.json.preview
  check(previewDoc?.canFreeze === true, `承接包可冻结（blockers ${JSON.stringify(previewDoc?.blockers ?? [])}）`)
  if (previewDoc?.canFreeze !== true) return
  const frozen = await postJson(`/api/v1/projects/${pid}/continuity/contexts`, {
    ...target,
    includePlans: false,
    previewHash: previewDoc.doc.previewHash,
    acceptedGaps: (previewDoc.doc.gaps ?? []).map((g: any) => ({
      key: g.key,
      fingerprint: g.fingerprint,
    })),
    operationKey: `probe-autoheal-freeze-${pid}`,
  })
  if (frozen.status >= 400) {
    check(false, `承接包冻结（HTTP ${frozen.status} ${JSON.stringify(frozen.json)}）`)
    return
  }
  const approval = frozen.json.approval

  // 首步即失败：错误文本是供应商拒绝码，若连续性闸失效就会落入普通重投。
  state.mode = 'fail-always'
  const before = state.execCalls
  const run = await startRun(
    pid,
    'mengbao-episode',
    {
      ...targetInput,
      with_continuity: true,
      continuity_context: [approval.document.assetId],
    },
    { continuity_approval: approval },
  )
  const started = await getJson(`/api/v1/runs/${run.id}`)
  const persisted = started.json?.run?.input ?? {}
  check(persisted.with_continuity === true, `启用连续性的 run 已落库（with_continuity=${String(persisted.with_continuity)}）`)
  check(JSON.stringify(persisted.continuity_context) === JSON.stringify([approval.document.assetId]), `承接包槽位保留批准资产 id（实际 ${JSON.stringify(persisted.continuity_context)}）`)

  const fin = await waitRun(run.id, terminal, 60_000)
  const callsAtTerminal = state.execCalls
  await sleep(1200)
  const entries = await autoHealLog(run.id)
  const skip = entries.find((e) => e.decision === 'skip')
  check(fin?.run?.status === 'failed', `连续性 run 失败（实际 ${fin?.run?.status}${fin?.run?.error ? `，${fin.run.error}` : ''}）`)
  check(skip?.reason === 'continuity_requires_approval', `留痕记录连续性待批准跳过（实际 ${skip?.reason ?? '无条目'}）`)
  check(
    entries.every((e) => e.decision !== 'retry'),
    '连续性失败零重投',
  )
  const events = autohealEventsFor(run.id)
  check(events.length === 1 && events[0]!.decision === 'skip' && events[0]!.reason === 'continuity_requires_approval' && events[0]!.runId === run.id && events[0]!.projectId === pid, `连续性失败仅广播一枚 skip/continuity_requires_approval（实际 ${autohealSignatures(events)}）`)
  check(
    events.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
    '连续性失败零重投广播',
  )
  check(state.execCalls === callsAtTerminal, `终态后未再发起模型调用（新增 ${state.execCalls - callsAtTerminal} 次，本次执行期共 ${state.execCalls - before} 次）`)
}
