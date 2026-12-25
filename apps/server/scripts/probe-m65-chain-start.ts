/**
 * 附加探针（启动对账的恢复边界）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m65-chain-start.ts [--section=reconcile-adopt|reconcile-release|reconcile-planning]
 *
 * 背景：会话可能停在控制态 planning / starting 时被进程打断，留下「链与 run 已在库、会话仍未绑定」
 * 这类半截现场。reconcileCreationSessions 在进程引导处每次启动都跑一遍，且只核对持久关联、绝不重跑
 * 立项，所以存量库里残留的控制态行仍要靠它解锁（starting 的写侧生产者已随旧批准链退场，读侧兜底仍在）。
 *
 * 本探针用 isolatedEnv('m65-chain') 起独立临时库（桥接只读模板/提示词目录），直插崩溃残留现场，
 * 断言三条恢复性质：
 *   ① 有 run 可认领 → started + 绑既有 runId + 对话留痕，不新建链、不新建 run、不拉起执行；
 *   ② 关联链仍是未起段的 draft → 作废它（免得留下谁也不推进的孤儿链）、会话回 ready 保留原决策；
 *      无任何可核关联的 starting
 *      也须解锁（否则永久拒删除/拒改素材），并在 error 里明示「可能已计费，请核验」；
 *   ③ planning → draft 的既有语义逐字不变。全程零计费零网络零启动。
 *
 * 已随旧批准链退场、不再看守的内容（整节删除，不留恒真断言冒充覆盖）：确认闸失败后的事务原子回滚、
 * 提交后启动崩溃的幂等再确认——两节的主题都是 route 确认分派本身，该写入口现在一律 410，运行时已无触发点。
 * engine.startRun 的打桩保留：「对账零启动」这条性质只能靠它观测。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('m65-chain', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['reconcile-adopt', 'reconcile-release', 'reconcile-planning'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m65-chain')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { creationMessages, creationSessions, pipelineRuns, projects, workflows } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { engine } = await import('../src/pipeline/engine')
  const { buildTemplateCatalog } = await import('../src/services/creation-chat/agent/template-catalog')
  const { normalizeAgentReply } = await import('../src/services/creation-chat/agent/normalize')
  const { reconcileCreationSessions } = await import('../src/services/creation-chat/store')

  await initDb()
  const catalog = buildTemplateCatalog()
  const MONTAGE = 'photo-montage'
  const NOTE = 'note-clip'
  const QUICK = 'quick-video' // 影子项目的模板键（seedProject 落库字段）
  // 归一决策时按目录校验链段键，桥接缺件会让夹具的 chain 决策被抹成空段
  check([MONTAGE, NOTE].every((k) => catalog.some((t) => t.key === k)), `模板目录桥接到位（${catalog.length} 项，含 ${MONTAGE}/${NOTE}）`)

  // 打桩 engine.startRun：只记录不执行（零网络/零计费），供各节断言「对账从未拉起执行」
  const startedIds: number[] = []
  engine.startRun = ((runId: number): 'started' => {
    startedIds.push(runId)
    return 'started'
  }) as typeof engine.startRun

  const seedProject = async (name: string): Promise<number> => {
    const t = Date.now()
    const [p] = await db.insert(projects).values({ name, genre: 'other', templateKey: QUICK, status: 'draft', brief: name, tags: JSON.stringify(['智能创作']), createdAt: t, updatedAt: t }).returning()
    return p!.id
  }
  /** 直插带 route/chain 决策的会话（decision = normalizeAgentReply 权威归一产物）：释放路径按它决定回 ready 还是 draft */
  const seedRouteSession = async (projectId: number, reply: Record<string, unknown>): Promise<number> => {
    const t = Date.now()
    const key = `m65cs${t}${Math.random().toString(36).slice(2, 7)}`
    await db.insert(creationSessions).values({ projectId, requestKey: key, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t })
    const [s] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
    const sid = s!.id
    const decision = normalizeAgentReply(reply as never, catalog, { sessionId: sid, allowedAssetIds: new Set<number>() })!
    await db.update(creationSessions).set({ status: 'ready', agentMode: 1, decision: JSON.stringify(decision), planRevision: 1, updatedAt: Date.now() }).where(eq(creationSessions.id, sid))
    return sid
  }
  /** 直插任意控制态会话（对账分节复刻崩溃残留，不走确认链） */
  const seedRawSession = async (projectId: number, status: string, over: Record<string, unknown> = {}): Promise<number> => {
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({ projectId, requestKey: `m65raw${t}${Math.random().toString(36).slice(2, 7)}`, status, planRevision: 1, runHistory: '[]', agentMode: 1, decision: null, createdAt: t, updatedAt: t, ...over }).returning()
    return s!.id
  }
  const sessionOf = async (id: number) => (await db.select().from(creationSessions).where(eq(creationSessions.id, id)))[0]!
  const rowCount = async (pid: number) => (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))).length
  const wfCount = async (pid: number) => (await db.select({ id: workflows.id }).from(workflows).where(eq(workflows.projectId, pid))).length

  const runners: Record<string, () => Promise<void>> = {
    // ================= reconcile-adopt：starting + 关联已有 run → 认领，绝不新建/起跑 =================
    'reconcile-adopt': async () => {
      const proj = await seedProject('崩溃残留·链已起段')
      const t = Date.now()
      const sid = await seedRouteSession(proj, {
        kind: 'route', mode: 'chain', message: 'm', rationale: 'r', roleKey: 'planner',
        chain: [{ templateKey: MONTAGE }, { templateKey: NOTE, inputSpec: { topic: { kind: 'text', value: '认领复核' } } }],
      })
      const [wf] = await db.insert(workflows).values({ projectId: proj, name: '崩溃残留链', status: 'active', autoAdvance: 0, segments: JSON.stringify([{ templateKey: MONTAGE }, { templateKey: NOTE }]), createdAt: t, updatedAt: t }).returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: proj, templateKey: MONTAGE, chainKind: 'route', status: 'queued', input: '{}', workflowId: wf!.id, workflowSeq: 0, createdAt: t, updatedAt: t }).returning()
      await db.update(creationSessions).set({ status: 'starting', workflowId: wf!.id, startKey: 'm65reconcileadopt' }).where(eq(creationSessions.id, sid))
      const before = startedIds.length
      await reconcileCreationSessions()
      const s = await sessionOf(sid)
      check(s.status === 'started' && s.runId === run!.id && s.workflowId === wf!.id, `starting 按持久关联认领既有首段 run（status=${s.status} runId=${s.runId}）`)
      check((await rowCount(proj)) === 1 && (await wfCount(proj)) === 1 && startedIds.length === before, '对账不建 run、不建链、不拉起执行（零计费零网络）')
      const [wf2] = await db.select().from(workflows).where(eq(workflows.id, wf!.id))
      check(wf2!.status === 'active', '认领不改链状态（后续段推进仍由既有 orchestrator 负责）')
      const msgs = await db.select({ content: creationMessages.content }).from(creationMessages).where(eq(creationMessages.sessionId, sid))
      check(msgs.some((m) => /重启|恢复|认领/.test(m.content)), '对账结果向对话写回可见留痕（不静默改态）')
      // 原「认领后再确认命中既有 run」腿随确认分派退场删除；幂等改由仍会重复执行的启动对账本身钉：
      // 认领落定后再跑一遍不得改态、再留痕，更不得第二条链/第二个 run（进程反复重启是真实场景）
      await reconcileCreationSessions()
      const s2 = await sessionOf(sid)
      check(s2.status === 'started' && s2.runId === run!.id && s2.workflowId === wf!.id, '二次对账不再改态（认领结果幂等，startKey/runId 关联不被抹掉）')
      const msgs2 = await db.select({ id: creationMessages.id }).from(creationMessages).where(eq(creationMessages.sessionId, sid))
      check(msgs2.length === msgs.length, '二次对账不重复留痕（同一条崩溃不会刷屏成两条）')
      check((await wfCount(proj)) === 1 && (await rowCount(proj)) === 1 && startedIds.length === before, '二次对账仍是单链单 run、零启动（不二次建链二次计费）')
    },

    // ================= reconcile-release：starting + 关联无 run → 解锁会话，作废未起段草稿链 =================
    'reconcile-release': async () => {
      const proj = await seedProject('崩溃残留·链未起段')
      const t = Date.now()
      const sid = await seedRouteSession(proj, {
        kind: 'route', mode: 'chain', message: 'm', rationale: 'r', roleKey: 'planner',
        chain: [{ templateKey: MONTAGE }, { templateKey: NOTE, inputSpec: { topic: { kind: 'text', value: '释放复核' } } }],
      })
      const [wf] = await db.insert(workflows).values({ projectId: proj, name: '未启动草稿链', status: 'draft', autoAdvance: 0, segments: JSON.stringify([{ templateKey: MONTAGE }, { templateKey: NOTE }]), createdAt: t, updatedAt: t }).returning()
      await db.update(creationSessions).set({ status: 'starting', workflowId: wf!.id, startKey: 'm65reconcilerelease' }).where(eq(creationSessions.id, sid))
      const before = startedIds.length
      await reconcileCreationSessions()
      const s = await sessionOf(sid)
      check(s.status !== 'starting', `无 run 可认领的 starting 必须释放（实得：${s.status}）`)
      check(s.status === 'ready', '释回 ready：原决策在库里读得通，对账不把它降级成 draft、也不替会话留死锁态')
      const [wf2] = await db.select().from(workflows).where(eq(workflows.id, wf!.id))
      check(wf2!.status === 'cancelled', '未起段的草稿链作废，库里不留一条谁也不推进的孤儿链')
      check((await rowCount(proj)) === 0 && startedIds.length === before, '释放路径零建 run、零启动')
      const msgs = await db.select({ content: creationMessages.content }).from(creationMessages).where(eq(creationMessages.sessionId, sid))
      check(msgs.some((m) => /重启|恢复|确认/.test(m.content)), '释放同样留痕（用户能看到为什么）')
      // 无关联可核的 starting（旧版崩溃残留）：不得永久锁死会话
      const proj2 = await seedProject('崩溃残留·无关联')
      const sid2 = await seedRawSession(proj2, 'starting', { decision: JSON.stringify({ mode: 'chain' }), startKey: 'm65reconcilenull' })
      await reconcileCreationSessions()
      const s3 = await sessionOf(sid2)
      check(s3.status !== 'starting', `无任何持久关联的 starting 也须解锁（实得：${s3.status}）`)
      check(/核验|核对/.test(s3.error ?? ''), '无关联时在 error 里明示「可能已计费，请核验」，不静默放行')
    },

    // ================= reconcile-planning：既有 planning→draft 语义零回归 =================
    'reconcile-planning': async () => {
      const proj = await seedProject('规划中被重启打断')
      const sid = await seedRawSession(proj, 'planning', { planRevision: 3 })
      const before = startedIds.length
      await reconcileCreationSessions()
      const s = await sessionOf(sid)
      check(s.status === 'draft' && /重启中断/.test(s.error ?? '') && s.preflight == null, 'planning → draft + 中断留痕（原语义逐字不变）')
      check(startedIds.length === before, '规划对账同样零启动')
    },
  }

  await runSections({ log, title: 'M65 启动对账', checker, sections: SECTIONS, runners, cleanup })
}

void main()
