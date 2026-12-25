/**
 * 自愈环探针的长分节：历史 easy 会话链只读退场、资产 token 文法、链分段、批次成员、连续性闸。
 * 基建与共享状态见 autoheal-harness.ts。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, quotedSource } from './probe-lib'
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, getJson, imp, makeEasyPlan, mkProject, patchJson, postForm, postJson, sleep, SRC, startRun, state, terminal, waitRun } from './autoheal-harness'

/** 历史 easy 会话链失败：链路正在退场，自愈只落 skip/easy_retired 留痕，
 *  不自动重投、不转接会话、不抛错；重复结算与旧重投留痕均不触发续跑。 */
export async function probeEasyBranch(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, 'easy 分支：services/run-autoheal 未实现')
    return
  }
  state.mode = 'ok'
  const { db } = await imp('db/index.ts')
  const { pipelineRuns, creationSessions, projects } = await imp('db/schema.ts')
  const { eq } = await import('drizzle-orm')
  const engineMod = await imp('pipeline/engine.ts')
  const origStart = engineMod.engine.startRun.bind(engineMod.engine)
  let started = 0
  // 只截断媒体执行，不截断确认与自愈入口本身。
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
  /** 终态夹具直插历史 easy 会话/run（写侧已切断），被测自愈动作仍走 services/run-autoheal 真实入口。 */
  const openRealRun = async (
    label: string,
  ): Promise<{
    sessionId: number
    projectId: number
    runId: number
  } | null> => {
    const now = Date.now()
    const [project] = await db
      .insert(projects)
      .values({ name: `历史 easy 夹具-${label}`, brief: '历史 easy 会话链只读夹具', genre: 'other', templateKey: 'easy-video', status: 'active', settings: '{}', tags: '[]', createdAt: now, updatedAt: now })
      .returning()
    const plan = makeEasyPlan()
    const [session] = await db
      .insert(creationSessions)
      .values({
        projectId: project!.id,
        requestKey: `autoheal-easy-${label}-${now}-${Math.random().toString(36).slice(2, 7)}`,
        status: 'started',
        plan: JSON.stringify(plan),
        approvedPlan: JSON.stringify(plan),
        planRevision: 1,
        planHash: 'a'.repeat(64),
        runHistory: '[]',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    const [run] = await db
      .insert(pipelineRuns)
      .values({
        projectId: project!.id,
        templateKey: 'easy-video',
        status: 'failed',
        currentStepKey: 'say',
        input: JSON.stringify({ recipe: '{}' }),
        error: '步骤 say 失败: 执行异常: LLM 调用失败 HTTP 500: {"error":"probe"}',
        completedAt: now,
        createdAt: now,
        updatedAt: now,
        chainKind: 'easy',
      })
      .returning()
    await db.update(creationSessions).set({ runId: run!.id, updatedAt: Date.now() }).where(eq(creationSessions.id, session!.id))
    return { sessionId: session!.id, projectId: project!.id, runId: run!.id }
  }

  try {
    const a = await openRealRun('retired')
    if (!a) return
    await enableHeal(a.projectId)
    await markRunFailed(a.runId)
    const startedBefore = started
    const callsBefore = state.execCalls
    await autoheal.handleAutoHealSettled(a.runId)
    await sleep(150)
    const sessionA = await getJson(`/api/v1/creation-sessions/${a.sessionId}`)
    const runA = await getJson(`/api/v1/runs/${a.runId}`)
    const entriesA = await autoHealLog(a.runId)
    const lastA = entriesA[entriesA.length - 1]
    const historyRaw = sessionA.json?.session?.runHistory
    const historyA = Array.isArray(historyRaw) ? historyRaw : typeof historyRaw === 'string' ? (JSON.parse(historyRaw) as unknown[]) : []
    const detailA = String(lastA?.detail ?? '')
    check(lastA?.decision === 'skip' && lastA?.reason === 'easy_retired', `历史 easy 运行命中自愈只留 skip/easy_retired（实际 ${lastA?.decision ?? '无'}/${lastA?.reason ?? '无'}）`)
    check(/退场/.test(detailA) && /历史产物/.test(detailA) && /自主循环/.test(detailA), `easy_retired 留痕说清链路退场与只读出路（${detailA.slice(0, 80)}）`)
    check(runA.json?.run?.status === 'failed', `历史 easy 运行保持失败态，不原地续跑（实际 ${runA.json?.run?.status}）`)
    check(started === startedBefore && state.execCalls === callsBefore, `历史 easy 运行零引擎启动与零额外执行（启动 ${started - startedBefore} 次，执行 ${state.execCalls - callsBefore} 次）`)
    check(
      entriesA.every((e) => e.decision !== 'retry' && e.decision !== 'dispatch'),
      '历史 easy 运行零重投留痕',
    )
    check(historyA.length === 0, `历史 easy 运行不写会话恢复台账（实际 ${historyA.length} 条）`)
    check(!(sessionA.json?.messages ?? []).some((m: any) => m?.payload?.kind === 'retry'), '会话对话流不新增恢复消息')
    const eventsA = autohealEventsFor(a.runId)
    check(autohealSignatures(eventsA) === 'skip/easy_retired', `历史 easy 运行只广播一枚 skip/easy_retired（实际 ${autohealSignatures(eventsA)}）`)
    check(
      eventsA.every((e) => e.runId === a.runId && e.projectId === a.projectId),
      '历史 easy 运行事件带 runId 与项目 projectId',
    )
    await autoheal.handleAutoHealSettled(a.runId)
    await sleep(100)
    const entriesAgain = await autoHealLog(a.runId)
    const eventsAgain = autohealEventsFor(a.runId)
    check(entriesAgain.length === entriesA.length && eventsAgain.length === eventsA.length, `重复结算历史 easy 运行不追加留痕或广播（${entriesA.length} → ${entriesAgain.length} 条）`)

    // 旧账本里带历史 retry 留痕的 easy run：同样只补 easy_retired 跳过痕，不再按耗尽或重投处理。
    const b = await openRealRun('legacy')
    if (!b) return
    await enableHeal(b.projectId)
    await markRunFailed(b.runId)
    const runBeforeLegacy = await getJson(`/api/v1/runs/${b.runId}`)
    const legacyInput = { ...(runBeforeLegacy.json?.run?.input ?? {}) } as Record<string, unknown>
    const legacyEntries = Array.isArray(legacyInput['_autoHeal']) ? [...(legacyInput['_autoHeal'] as unknown[])] : []
    legacyEntries.push({
      at: Date.now(),
      actor: 'auto_heal',
      decision: 'retry',
      reason: 'provider_rejected',
      detail: '历史自动重投',
      attempt: 1,
      failedAt: Date.now(),
      previousError: 'HTTP 500',
    })
    await db
      .update(pipelineRuns)
      .set({ input: JSON.stringify({ ...legacyInput, _autoHeal: legacyEntries }) })
      .where(eq(pipelineRuns.id, b.runId))
    const startedLegacy = started
    const entriesBeforeLegacy = await autoHealLog(b.runId)
    await autoheal.handleAutoHealSettled(b.runId)
    await sleep(100)
    const entriesAfterLegacy = await autoHealLog(b.runId)
    const addedLegacy = entriesAfterLegacy.slice(entriesBeforeLegacy.length)
    check(addedLegacy.length === 1 && addedLegacy[0]?.decision === 'skip' && addedLegacy[0]?.reason === 'easy_retired', `带旧重投痕的 easy run 仍只补 skip/easy_retired（新增 ${addedLegacy.map((e) => `${e.decision}/${e.reason}`).join(',') || '无'}）`)
    check(started === startedLegacy, `带旧重投痕的 easy run 仍零引擎启动（启动 ${started - startedLegacy} 次）`)

    // 已完成态契约：退场拦截只作用于失败态；带历史 retry/dispatch 痕的 completed easy run 仍收口在飞痕，其余不写新痕。
    const markCompleted = async (runId: number, extraEntries: Record<string, unknown>[]): Promise<void> => {
      const current = await getJson(`/api/v1/runs/${runId}`)
      const input = { ...(current.json?.run?.input ?? {}) } as Record<string, unknown>
      const entries = Array.isArray(input['_autoHeal']) ? [...(input['_autoHeal'] as unknown[])] : []
      const now = Date.now()
      await db
        .update(pipelineRuns)
        .set({
          status: 'completed',
          error: null,
          completedAt: now,
          updatedAt: now,
          input: JSON.stringify({ ...input, _autoHeal: [...entries, ...extraEntries] }),
        })
        .where(eq(pipelineRuns.id, runId))
    }

    const c = await openRealRun('completed-retry')
    if (!c) return
    await enableHeal(c.projectId)
    await markCompleted(c.runId, [
      {
        at: Date.now(),
        actor: 'auto_heal',
        decision: 'retry',
        reason: 'provider_rejected',
        detail: '历史自动重投',
        attempt: 1,
        failedAt: Date.now(),
        previousError: 'HTTP 500',
      },
    ])
    const entriesBeforeC = await autoHealLog(c.runId)
    const startedC = started
    const callsC = state.execCalls
    await autoheal.handleAutoHealSettled(c.runId)
    await sleep(150)
    const entriesAfterC = await autoHealLog(c.runId)
    const addedC = entriesAfterC.slice(entriesBeforeC.length)
    check(addedC.length === 1 && addedC[0]?.decision === 'result' && addedC[0]?.reason === 'retry_succeeded', `带旧重投痕的已完成 easy run 收口为 result/retry_succeeded（新增 ${addedC.map((e) => `${e.decision}/${e.reason}`).join(',') || '无'}）`)
    check(started === startedC && state.execCalls === callsC, `带旧重投痕的已完成 easy run 零引擎启动与零额外执行（启动 ${started - startedC} 次，执行 ${state.execCalls - callsC} 次）`)
    const eventsC = autohealEventsFor(c.runId)
    check(entriesAfterC.every((e) => !(e.decision === 'skip' && e.reason === 'easy_retired')) && eventsC.every((e) => !(e.decision === 'skip' && e.reason === 'easy_retired')), `带旧重投痕的已完成 easy run 不出现 skip/easy_retired（留痕与广播均无）`)

    const d = await openRealRun('completed-stop')
    if (!d) return
    await enableHeal(d.projectId)
    await markCompleted(d.runId, [
      {
        at: Date.now(),
        actor: 'auto_heal',
        decision: 'stop',
        reason: 'retry_exhausted',
        detail: '历史已停止',
        attempt: 1,
        failedAt: Date.now(),
        previousError: 'HTTP 500',
      },
    ])
    const entriesBeforeD = await autoHealLog(d.runId)
    await autoheal.handleAutoHealSettled(d.runId)
    await sleep(150)
    const entriesAfterD = await autoHealLog(d.runId)
    const eventsD = autohealEventsFor(d.runId)
    check(entriesAfterD.length === entriesBeforeD.length && eventsD.length === 0, `末条为 stop 的已完成 easy run 不新增留痕或广播（${entriesBeforeD.length} → ${entriesAfterD.length} 条，广播 ${eventsD.length} 枚）`)

    const e = await openRealRun('completed-empty')
    if (!e) return
    await enableHeal(e.projectId)
    await markCompleted(e.runId, [])
    const entriesBeforeE = await autoHealLog(e.runId)
    await autoheal.handleAutoHealSettled(e.runId)
    await sleep(150)
    const entriesAfterE = await autoHealLog(e.runId)
    const eventsE = autohealEventsFor(e.runId)
    check(entriesAfterE.length === entriesBeforeE.length && eventsE.length === 0, `无留痕的已完成 easy run 不新增留痕或广播（${entriesBeforeE.length} → ${entriesAfterE.length} 条，广播 ${eventsE.length} 枚）`)
  } finally {
    engineMod.engine.startRun = origStart as typeof engineMod.engine.startRun
  }
}

/** 资产 token 文法对齐：资产 token 物化成 id 数组后经在线启动入口原样落到 run.input，不被 files 归一化拒掉 */
export async function probeAssetToken(): Promise<void> {
  state.mode = 'ok'
  // 旧版批准链的会话/消息/确认写入口已整模块退场，链方案也不再有人生产；
  // 这里只看守仍然活着的两段真链路：token 物化（services/creation-chat/route-inputs，连续性目标定位侧在用）
  // 与运行启动入口的 files 输入归一化（POST /projects/:id/runs → services/run-create）。
  const { materializeRouteInputs } = await imp('services/creation-chat/route-inputs.ts')
  const engineMod = await imp('pipeline/engine.ts')
  const origStart = engineMod.engine.startRun.bind(engineMod.engine)
  let started = 0
  // 只截断引擎派发：本分节断的是输入归一化与落库，不让翻译链真的跑起来。
  engineMod.engine.startRun = ((runId: number): 'started' => {
    started += 1
    void runId
    return 'started'
  }) as typeof engineMod.engine.startRun
  try {
    const pid = await mkProject('探针自愈-资产token', {})
    const form = new FormData()
    form.set('purpose', 'source')
    form.set('file', new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'probe-ref.mp3', { type: 'audio/mpeg' }))
    const imported = await postForm(`/api/v1/projects/${pid}/imports`, form)
    if (imported.status >= 400) throw new Error(`素材导入失败：HTTP ${imported.status} ${JSON.stringify(imported.json)}`)
    const assetId: number = imported.json.items[0].id

    const compiled = materializeRouteInputs({
      source: { kind: 'assets', assetIds: [assetId], source: '本轮附件' },
      target_lang: { kind: 'text', value: 'en' },
    })
    check(JSON.stringify(compiled) === JSON.stringify({ source: [assetId], target_lang: 'en' }), `资产 token 物化为 id 数组（实际 ${JSON.stringify(compiled)}）`)
    const created = await postJson(`/api/v1/projects/${pid}/runs`, { template_key: 'translate-export', input: compiled })
    check(created.status === 202, `含资产输入的启动入口不再被归一化拒绝（HTTP ${created.status} ${JSON.stringify(created.json).slice(0, 160)}）`)
    const runId: number | undefined = created.json?.run?.id
    if (typeof runId === 'number') {
      const runView = await getJson(`/api/v1/runs/${runId}`)
      const source = runView.json?.run?.input?.source
      check(Array.isArray(source) && source.length === 1 && Number(source[0]) === assetId, `资产 id 原样落到 run.input（实际 ${JSON.stringify(source)}）`)
      check(started === 1, `新入队的 run 按既有语义派发引擎一次（实际 ${started} 次）`)
      const cancelled = await postJson(`/api/v1/runs/${runId}/cancel`, {})
      check(cancelled.status === 200 && cancelled.json?.run?.status === 'cancelled', `收尾取消该夹具运行（HTTP ${cancelled.status}，实际 ${cancelled.json?.run?.status}）`)
    }
    // 反例：files 字段拿到非 id 形态仍按契约拒成 400，证明上一针是归一化放行而非闸门失效
    const rejected = await postJson(`/api/v1/projects/${pid}/runs`, {
      template_key: 'translate-export',
      input: { source: '一段不是资产 id 的文字描述', target_lang: 'en' },
    })
    check(rejected.status === 400 && rejected.json?.error?.code === 'bad_input', `非法资产形态仍被拒成 400 bad_input（HTTP ${rejected.status} ${JSON.stringify(rejected.json).slice(0, 120)}）`)
  } finally {
    engineMod.engine.startRun = origStart as typeof engineMod.engine.startRun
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
