/**
 * 离线探针：删除归属护栏（run / 项目 purge / 批次）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m79.ts [--section=run|project|batch|quality|scheduling|writes]
 *
 * 隔离策略：isolatedEnv('m79') 一次性临时目录（独立 studio.db + workspace），必须在任何 src 动态 import 前调用。
 * 判定面全部走真实 HTTP 端点（app.request 完整路由栈）：创建带 X-Caller-Id 声明 → 删除方出示标识/确认参数；
 * 终态化与级联面夹具按隔离库惯例直插（护栏上线前的存量形态即无标记数据，正需夹具复现）。
 * 零网络、零付费：无任何 API 端点配置，引擎触发的步骤在解析端点处即失败，不产生真实 provider 调用。
 *
 * 断言面：
 *  - 创建打戳：POST project/runs 携带调用方标识 → settings/input 内部键 `_caller` 固化（HTTP 创建产物自证）；
 *  - 自建免确认：同标识 DELETE 终态 run → 200 级联删除；
 *  - 非自建拒绝：异标识或匿名 DELETE → 409 run_not_owned，且 steps/tasks/findings/run 行计数逐一不变（零部分级联写入）；
 *  - 逐个确认放行：无标识 DELETE + confirm_foreign=1 → 200；
 *  - purge 未确认只归档：异标识 ?purge=1 → 409 project_not_owned，项目行仍在、状态转 archived、
 *    其下 run/资产/发布记录行数不变、磁盘目录未被删除（不落物理删除）；确认后 → 200 mode=purged 全清；
 *  - 批次：批内存在归属不明 run → 409 batch_not_owned（含计数），确认后整批放行。
 *  - 质量域四表级联：带 quality_scores / quality_gates / quality_issues / repair_runs 行的终态 run
 *    经真实 DELETE 端点 → 200 且四表计数如实、删后零孤儿（修复「有质量数据的 run 物理删除一律 400」）。
 *  - 引擎-删除联动（scheduling 节）：真实在途 run（探针登记长挂起动作，零 provider 调用）→
 *    未取消 DELETE 仍 409 run_active（保护不回退）；真实 cancel 后立即 DELETE → 200（取消即终态，
 *    内存执行态同步摘除）；删后残链在动作释放后一次性收口——零步骤补写、run 不被复活、
 *    引擎输出不成循环（窗口内提及该 run 的错误行计数 ≤1）、残链动作的日志追加被静默丢弃
 *    （删除提交后 {runId}.log 不复现，不再造出无人可清的孤儿日志文件）、残链的任务登记被单点闸
 *    响亮拒绝（ctx.createTask 抛错且该 run 在 gen_tasks 零残留行；未删除 run 的登记作对照照常落位）。
 *  - 登记单点静态守卫（writes 节）：扫描 src/ 全部任务表插入点——run 作用域的写入只可能来自单一登记入口，
 *    其余允许面仅为 runId 落字面量 null 的非 run 作用域登记，且白名单每一处至今仍存在、零新增；
 *    分类器以合成样本做变异自证，证明它对越界写法真的有牙（自证不落盘，不写仓库文件）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('m79', { bridge: ['templates'] })

const SECTIONS = ['run', 'project', 'batch', 'quality', 'scheduling', 'writes'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m79')
const checker: Checker = makeChecker(log)
const check = checker.check

/**
 * 任务表插入点分类器（纯函数，喂源码文本即可跑——变异自证用合成样本，不写仓库文件）：
 * 在源文本中定位 insert(genTasks) 的 values 段并提取 runId 赋值。取值 'null' 表示非 run 作用域登记；
 * 其余写法（含 values 段内未取到 runId 的 'missing'，即 drizzle 写法漂移）一律按 run 作用域写点对待——
 * 宁可误报也不放过形态漂移。
 */
function findGenTaskInsertSites(files: Array<{ path: string; text: string }>): Array<{ path: string; runIdExpr: string }> {
  const sites: Array<{ path: string; runIdExpr: string }> = []
  for (const f of files) {
    const lines = f.text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.includes('insert(genTasks)')) continue
      let runIdExpr = 'missing'
      for (let j = i; j < Math.min(i + 12, lines.length); j++) {
        const m = lines[j]!.match(/\brunId:\s*([^,}\n]+)/)
        if (m) { runIdExpr = m[1]!.trim(); break }
      }
      sites.push({ path: f.path, runIdExpr })
    }
  }
  return sites
}

await runSections({ log, title: 'M79', checker, cleanup, sections: SECTIONS, registry: async () => {
  const { initDb } = await import('../src/db')
  await initDb()
  await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true })
  check(true, '初始化隔离库完成（零真实执行）')
}, runners: {
  // ============ run 删除护栏：打戳 / 自建免确认 / 非自建拒绝零级联 / 确认后放行 ============
  run: async () => {
    const { db } = await import('../src/db')
    const { assets, genTasks, pipelineRuns, pipelineSteps, projects, reviewFindings } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { app } = await import('../src/app')
    const C1 = 'probe-m79-owner-A'
    const C2 = 'probe-m79-owner-B'
    const hdr = (cid: string) => ({ 'Content-Type': 'application/json', 'X-Caller-Id': cid })
    const jsonHdr = { 'Content-Type': 'application/json' }

    // ① 创建打戳（真实 HTTP 创建路径产出归属戳）
    const projRes = await app.request('/api/v1/projects', { method: 'POST', headers: hdr(C1), body: JSON.stringify({ name: 'm79-run', template_key: 'quick-video' }) })
    const pid = ((await projRes.json()) as { project: { id: number } }).project.id
    const [projRow] = await db.select().from(projects).where(eq(projects.id, pid))
    check(JSON.parse(projRow!.settings || '{}')._caller === C1, `创建打戳：POST /projects 的 settings 内部键固化调用方标识（实际 ${JSON.parse(projRow!.settings || '{}')._caller}）`)

    const mkRun = async (cid?: string): Promise<number> => {
      const res = await app.request(`/api/v1/projects/${pid}/runs`, {
        method: 'POST',
        headers: cid ? hdr(cid) : jsonHdr,
        body: JSON.stringify({ template_key: 'quick-video', input: { idea: '归属护栏探针', _params: { audio: { ack_default: true } } } }),
      })
      const body = (await res.json()) as { run?: { id: number }; error?: { code: string; message: string } }
      if (!body.run) throw new Error(`创建 run 失败：${res.status} ${JSON.stringify(body.error)}`)
      // 真实取消入口转终态（cancelled 即可删形态），不等引擎空跑：零网络、零付费
      const cancel = await app.request(`/api/v1/runs/${body.run.id}/cancel`, { method: 'POST' })
      if (cancel.status !== 200) throw new Error(`取消 run 失败：${cancel.status}`)
      return body.run.id
    }
    const runOwn = await mkRun(C1)
    const [ownRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runOwn))
    check(JSON.parse(ownRun!.input)._caller === C1, `创建打戳：POST runs 的 input 内部键固化调用方标识（normalizeInput 与 _params 同保留语义）`)
    const runForeign = await mkRun(C2) // 他人自建（异标识）
    const runAnon = await mkRun() // 匿名创建（存量/扫描器形态，归属不明）
    // 给非自建 run 挂满级联面，用于拒绝后的零写入取证
    const now = Date.now()
    const [step] = await db.insert(pipelineSteps).values({ runId: runForeign, seq: 1, stepKey: 'draft', actionKey: 'ai_text', status: 'failed', createdAt: now, updatedAt: now } as never).returning()
    await db.insert(genTasks).values({ projectId: pid, runId: runForeign, stepId: step!.id, kind: 'text', status: 'pending', params: '{}', attempts: 1, createdAt: now, updatedAt: now } as never)
    const [asset] = await db.insert(assets).values({ projectId: pid, runId: runForeign, kind: 'text', purpose: 'script', name: '产物.md', createdAt: now, updatedAt: now } as never).returning()
    await db.insert(reviewFindings).values({ projectId: pid, runId: runForeign, scopeKind: 'global', category: 'other', severity: 'minor', note: '探针问题单', baseFinalAssetId: asset!.id, status: 'open', createdAt: now, updatedAt: now } as never)

    // ② 自建免确认：C1 删自己创建的 run → 200
    const okRes = await app.request(`/api/v1/runs/${runOwn}`, { method: 'DELETE', headers: hdr(C1) })
    check(okRes.status === 200, `自建免确认：同标识 DELETE 终态 run → 200（实际 ${okRes.status}）`)
    check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runOwn))).length === 0, '自建删除后 run 行已清')

    // 拒绝前后逐表快照对账（引擎异步补写的步骤计入基数，比对的是删除动作本身零写入）
    const snap = async () => ({
      run: (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runForeign))).length,
      steps: (await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runForeign))).length,
      tasks: (await db.select().from(genTasks).where(eq(genTasks.runId, runForeign))).length,
      findings: (await db.select().from(reviewFindings).where(eq(reviewFindings.runId, runForeign))).length,
      assets: (await db.select().from(assets).where(eq(assets.id, asset!.id))).length,
    })
    const before = await snap()
    const denied = await app.request(`/api/v1/runs/${runForeign}`, { method: 'DELETE', headers: hdr(C1) })
    const deniedBody = (await denied.json()) as { error?: { code?: string; message?: string } }
    check(denied.status === 409 && deniedBody.error?.code === 'run_not_owned', `异标识 DELETE 非自建 run → 409 run_not_owned（实际 ${denied.status}/${deniedBody.error?.code}）`)
    check(typeof deniedBody.error?.message === 'string' && deniedBody.error.message.includes('confirm_foreign'), '拒绝文案自解释：给出逐个确认参数名供诊断')
    const after = await snap()
    check(
      before.run === 1 && after.run === 1
        && before.steps === after.steps && before.tasks === after.tasks
        && before.findings === after.findings && before.assets === after.assets,
      `拒绝零级联：run/steps/tasks/findings/assets 前后计数一致（${JSON.stringify(before)}→${JSON.stringify(after)}，护栏先于一切写入）`)

    // ④ 匿名 DELETE 匿名存量（扫描器全量清除形态）同样被拒
    const swept = await app.request(`/api/v1/runs/${runAnon}`, { method: 'DELETE' })
    check(swept.status === 409, `匿名删归属不明 run → 409（护栏上线前存量数据受保护，实际 ${swept.status}）`)

    // ⑤ 逐个确认放行：无标识 + confirm_foreign=1 → 200
    const forced = await app.request(`/api/v1/runs/${runAnon}?confirm_foreign=1`, { method: 'DELETE' })
    check(forced.status === 200, `无标识但携带逐个确认参数 DELETE → 200 放行（实际 ${forced.status}）`)
    check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runAnon))).length === 0, '确认后 run 行已清')

    // ⑥ 终态判据未回退：非终态（重开一个 queued 夹具）仍先按 run_active 拒绝
    const [q] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: pid, templateKey: 'quick-video', status: 'queued', input: JSON.stringify({ _caller: C1 }), createdAt: now, updatedAt: now } as never).returning()
    const act = await app.request(`/api/v1/runs/${q!.id}`, { method: 'DELETE', headers: hdr(C1) })
    const actBody = (await act.json()) as { error?: { code?: string } }
    check(act.status === 409 && actBody.error?.code === 'run_active', `既有终态判据不回退：queued run 先撞 run_active（实际 ${act.status}/${actBody.error?.code}）`)
  },

  // ============ 项目 purge 护栏：未确认只归档零物理删 / 确认后全清 ============
  project: async () => {
    const { db } = await import('../src/db')
    const { assets, pipelineRuns, projects, publications } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { app } = await import('../src/app')
    const { projectAbsDir } = await import('../src/services/storage')
    const { existsSync, mkdirSync, writeFileSync } = await import('node:fs')
    const now = Date.now()
    const hdr = (cid: string) => ({ 'Content-Type': 'application/json', 'X-Caller-Id': cid })

    const projRes = await app.request('/api/v1/projects', { method: 'POST', headers: hdr('probe-m79-purge-owner'), body: JSON.stringify({ name: 'm79-purge', template_key: 'quick-video' }) })
    const pid = ((await projRes.json()) as { project: { id: number } }).project.id
    const [r1] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: pid, templateKey: 'quick-video', status: 'completed', input: '{}', createdAt: now, updatedAt: now } as never).returning()
    const [a1] = await db.insert(assets).values({ projectId: pid, runId: r1!.id, kind: 'text', purpose: 'script', name: 'a.md', createdAt: now, updatedAt: now } as never).returning()
    await db.insert(publications).values({ projectId: pid, runId: r1!.id, platform: 'douyin', title: '探针发布', createdAt: now, updatedAt: now } as never)
    // 磁盘目录夹具：未确认 purge 必须不删
    const dir = projectAbsDir(pid)
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${dir}/keep.txt`, 'x')

    // ① 异标识 purge 未确认 → 409，仅归档、零物理删除
    const denied = await app.request(`/api/v1/projects/${pid}?purge=1`, { method: 'DELETE', headers: hdr('probe-m79-other') })
    const body = (await denied.json()) as { error?: { code?: string; message?: string } }
    check(denied.status === 409 && body.error?.code === 'project_not_owned', `非自建 purge 未确认 → 409 project_not_owned（实际 ${denied.status}/${body.error?.code}）`)
    check((body.error?.message ?? '').includes('确认'), '拒绝文案给出影响面与放行方式')
    const [proj] = await db.select().from(projects).where(eq(projects.id, pid))
    check(!!proj && proj.status === 'archived', `未确认 purge 只归档可恢复：项目行在且 status=archived（实际 ${proj?.status}）`)
    check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, r1!.id))).length === 1
      && (await db.select().from(assets).where(eq(assets.id, a1!.id))).length === 1
      && existsSync(`${dir}/keep.txt`),
      '零物理删除：run/资产/磁盘文件全部原样保留（未确认路径不触及 17 表事务与文件清理）')

    // ② 确认后 → 200 彻底删除（该项目的创建方可免确认，异方逐个确认后同样放行）
    const purged = await app.request(`/api/v1/projects/${pid}?purge=1&confirm_foreign=1`, { method: 'DELETE', headers: hdr('probe-m79-other') })
    const pb = (await purged.json()) as { ok?: boolean; mode?: string }
    check(purged.status === 200 && pb.mode === 'purged', `携带逐个确认参数 purge → 200 mode=purged（实际 ${purged.status}/${pb.mode}）`)
    check((await db.select().from(projects).where(eq(projects.id, pid))).length === 0, '确认后项目及其数据已全清')

    // ③ 默认归档路径不受护栏影响（无 purge 语义 = 可恢复操作，本就不需确认）
    const p2res = await app.request('/api/v1/projects', { method: 'POST', headers: hdr('probe-m79-purge-owner'), body: JSON.stringify({ name: 'm79-arch', template_key: 'quick-video' }) })
    const pid2 = ((await p2res.json()) as { project: { id: number } }).project.id
    const arch = await app.request(`/api/v1/projects/${pid2}`, { method: 'DELETE', headers: hdr('probe-m79-anon-no-header-check') })
    const ab = (await arch.json()) as { ok?: boolean; mode?: string }
    check(arch.status === 200 && ab.mode === 'archived', `默认归档入口不回归：异标识无 purge 仍 200 archived（实际 ${arch.status}/${ab.mode}）`)
  },

  // ============ 批次删除护栏：批内归属不明未确认拒绝 / 确认后整批放行 ============
  batch: async () => {
    const { db } = await import('../src/db')
    const { batches, pipelineRuns, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { app } = await import('../src/app')
    const now = Date.now()
    const hdr = (cid: string) => ({ 'X-Caller-Id': cid })
    const [proj] = await db.insert(projects).values({ name: 'm79-batch', genre: 'other', templateKey: 'quick-video', status: 'active', settings: '{}', tags: '[]', createdAt: now, updatedAt: now } as never).returning()
    const [batch] = await db.insert(batches).values({ projectId: proj!.id, templateKey: 'quick-video', name: '归属批', status: 'partial_failed', schedule: '{"max_concurrent":1}', total: 2, finished: 2, succeeded: 1, failed: 1, createdAt: now, updatedAt: now } as never).returning()
    // 一条归属当前调用方、一条归属不明（存量/扫描器形态）——任一不明即整批默认拒绝
    await db.insert(pipelineRuns).values([
      { chainKind: 'route', projectId: proj!.id, templateKey: 'quick-video', status: 'completed', input: JSON.stringify({ _caller: 'probe-m79-b-owner' }), batchId: batch!.id, batchSeq: 1, createdAt: now, updatedAt: now },
      { chainKind: 'route', projectId: proj!.id, templateKey: 'quick-video', status: 'failed', input: '{}', batchId: batch!.id, batchSeq: 2, createdAt: now, updatedAt: now },
    ] as never)
    const denied = await app.request(`/api/v1/batches/${batch!.id}`, { method: 'DELETE', headers: hdr('probe-m79-b-owner') })
    const body = (await denied.json()) as { error?: { code?: string; message?: string } }
    check(denied.status === 409 && body.error?.code === 'batch_not_owned', `批内存在归属不明 run → 409 batch_not_owned（实际 ${denied.status}/${body.error?.code}）`)
    check((body.error?.message ?? '').includes('1 条'), '拒绝文案报出批内归属不明条数供诊断')
    check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.batchId, batch!.id))).length === 2
      && (await db.select().from(batches).where(eq(batches.id, batch!.id))).length === 1,
      '拒绝零级联：批行与批内 run 全部保留')
    const ok = await app.request(`/api/v1/batches/${batch!.id}?confirm_foreign=1`, { method: 'DELETE' })
    check(ok.status === 200
      && (await db.select().from(pipelineRuns).where(eq(pipelineRuns.batchId, batch!.id))).length === 0
      && (await db.select().from(batches).where(eq(batches.id, batch!.id))).length === 0,
      `逐个确认后整批放行 → 200 全清（实际 ${ok.status}）`)
  },

  // ============ 质量域四表级联：带质量数据的 run 物理删除不再 400，计数如实且零孤儿 ============
  quality: async () => {
    const { db } = await import('../src/db')
    const { pipelineRuns, projects, qualityGates, qualityIssues, qualityScores, repairRuns } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { app } = await import('../src/app')
    const now = Date.now()
    const hdr = (cid: string) => ({ 'Content-Type': 'application/json', 'X-Caller-Id': cid })
    const OWNER = 'probe-m79-q-owner'
    // run 夹具直插终态行（与 project 节同惯例）：夹具创建不经引擎，本节点断言面限定在删除级联；
    // 取消与执行链内存态的联动由 scheduling 节用真实在途 run 单独钉。
    const [proj] = await db.insert(projects).values({ name: 'm79-quality', genre: 'other', templateKey: 'quick-video', status: 'active', settings: JSON.stringify({ _caller: OWNER }), tags: '[]', createdAt: now, updatedAt: now } as never).returning()
    const [runRow] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: proj!.id, templateKey: 'quick-video', status: 'completed', input: JSON.stringify({ _caller: OWNER }), createdAt: now, updatedAt: now } as never).returning()
    const runId = runRow!.id
    await db.insert(qualityScores).values({ runId, episodeIdx: 1, citationScore: 1, consistencyScore: 1, coherenceScore: 1, costScore: 1, overallScore: 1, weights: '{}', metadata: '{}', createdAt: now, updatedAt: now } as never)
    await db.insert(qualityGates).values({ runId, episodeIdx: 1, stage: 'script', status: 'pass' } as never)
    await db.insert(qualityIssues).values({ runId, episodeIdx: 1, stage: 'script', checker: 'probe', dimension: 'd', severity: 'minor', checkType: 't', evidence: '{}', lifecycle: 'measurement', createdAt: now } as never)
    await db.insert(repairRuns).values({ id: 'probe-m79-repair-1', sourceRunId: runId, episodeIdx: 1, status: 'proposed', issues: '[]', impactScope: '{}', createdAt: now, updatedAt: now } as never)

    const del = await app.request(`/api/v1/runs/${runId}?confirm_foreign=1`, { method: 'DELETE', headers: hdr('probe-m79-q-owner') })
    const body = (await del.json()) as Record<string, unknown> & { error?: { code?: string; message?: string } }
    check(del.status === 200 && body.error === undefined, `带质量四表行的终态 run 经真实 DELETE 端点 → 200（修复前为外键约束 400；实际 ${del.status}/${body.error?.code ?? ''}）`)
    check(body.qualityScores === 1 && body.qualityGates === 1 && body.qualityIssues === 1 && body.repairRuns === 1,
      `删除返回面四表计数如实（实际 scores=${body.qualityScores} gates=${body.qualityGates} issues=${body.qualityIssues} repairs=${body.repairRuns}）`)
    const [qScores, qGates, qIssues, qRepairs] = await Promise.all([
      db.select().from(qualityScores).where(eq(qualityScores.runId, runId)),
      db.select().from(qualityGates).where(eq(qualityGates.runId, runId)),
      db.select().from(qualityIssues).where(eq(qualityIssues.runId, runId)),
      db.select().from(repairRuns).where(eq(repairRuns.sourceRunId, runId)),
    ])
    check(qScores.length === 0 && qGates.length === 0 && qIssues.length === 0 && qRepairs.length === 0,
      '删后零孤儿：质量四表按 run 的行全部随删，无残留引用')

    // 第 4 枚：删除失败/异常路径不回显原始 SQL/参数。非级联四表现已清进事务，正常删除走 200 成功路径，
    // 不再命中 purgeRunRecords 的约束失败 catch；红线禁改 schema 故无法构造新的非级联 FK 行为触发该 catch，
    // 此处守响应面清洁契约：200 成功 body 与「删已删 run」的 404 notFound 文案均不得含驱动层 SQL/参数泄漏子串。
    // 兜底映射本身由 run-delete.ts 的 catch（Failed query|SQLITE_CONSTRAINT|FOREIGN KEY → HttpError 稳定码）源码守门。
    const gone = await app.request(`/api/v1/runs/${runId}`, { method: 'DELETE', headers: hdr(OWNER) })
    const goneTxt = JSON.stringify(await gone.json())
    const leaked = /Failed query|SQLITE_CONSTRAINT|FOREIGN KEY|\bparams:/i
    check(gone.status === 404 && !leaked.test(JSON.stringify(body)) && !leaked.test(goneTxt),
      `删除响应面零 SQL/参数泄漏：200 body 与删已删 run 的 404 文案均无驱动层原文（gone 实际 ${gone.status}）`)
  },

  // ============ 引擎-删除联动：取消即终态（内存同步摘除）/ 活跃保护不回退 / 删后残链一次性收口 ============
  scheduling: async () => {
    const { db } = await import('../src/db')
    const { pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { app } = await import('../src/app')
    const { engine } = await import('../src/pipeline/engine')
    const { registerAction } = await import('../src/pipeline/action-registry')
    const OWNER = 'probe-m79-sched-owner'
    const hdr = (cid: string) => ({ 'Content-Type': 'application/json', 'X-Caller-Id': cid })
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))
    const now = Date.now()

    // 夹具：探针自登记的长挂起动作（零出网零付费，走引擎自身异步接管路径）；
    // 模板以 run 快照形态直插（templateForRun 快照优先，不动出厂模板目录）。
    let release!: () => void
    const hold = new Promise<void>((res) => { release = res })
    // 持取对象承载闭包写回：直接 let 变量会被类型收窄判成 never（动作回调的执行对控制流分析不可见）
    const cap = {
      task: null as { id: number; projectId: number; runId: number | null; stepId: number | null; status: string } | null,
      taskErr: null as string | null,
    }
    registerAction('probe_m79_hold', async (holdCtx) => {
      // 双次写日志：入动作即写一次（run 存活期应落盘，否则「删后不复现」不可证伪）；释放后再写一次（删除已提交，应被静默丢弃）
      holdCtx.log('动作进入（run 存活期，日志应落盘）')
      // 任务登记对照：run 存活时 ctx.createTask 应正常登记——缺这枚对照，「拒绝」可能只是登记面本身失效
      try { cap.task = await holdCtx.createTask({ kind: 'probe_hold', params: JSON.stringify({ marker: 'm79-alive' }) }) } catch { cap.task = null }
      await hold
      holdCtx.log('动作在删除提交后恢复（残链日志应被静默丢弃）')
      // run 已列入删除且链在途：任务登记必须响亮失败（抛错），静默放行会造出无人认领清理的孤儿 pending 行
      try { await holdCtx.createTask({ kind: 'probe_hold', params: JSON.stringify({ marker: 'm79-post-delete' }) }); cap.taskErr = 'not-thrown' } catch (e) { cap.taskErr = (e as Error).message }
      return { assetIds: [] }
    })
    try {
      const [proj] = await db.insert(projects).values({ name: 'm79-sched', genre: 'other', templateKey: 'm79-hold', status: 'active', settings: JSON.stringify({ _caller: OWNER }), tags: '[]', createdAt: now, updatedAt: now } as never).returning()
      const snapshot = JSON.stringify({
        key: 'm79-hold', version: 1, name: 'M79 执行链夹具', genre: 'other', inputs: [],
        steps: [{ key: 'hold', action: 'probe_m79_hold', title: '长挂起步', inputs: {}, after: [] }],
      })
      const [runRow] = await db.insert(pipelineRuns).values({ projectId: proj!.id, templateKey: 'm79-hold', chainKind: 'route', templateSnapshot: snapshot, status: 'queued', input: JSON.stringify({ _caller: OWNER }), createdAt: now, updatedAt: now } as never).returning()
      const runId = runRow!.id
      engine.startRun(runId)
      let entered = false
      for (let i = 0; i < 100 && !entered; i++) {
        const [r] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
        entered = r?.status === 'running' && engine.isRunning(runId)
        if (!entered) await sleep(50)
      }
      check(entered, '夹具进入：引擎已异步接管该 run 并停在长挂起动作内（真产出态，非直插模拟）')
      const { existsSync } = await import('node:fs')
      const { join } = await import('node:path')
      const { RUN_LOGS_DIR } = await import('../src/env')
      const logPath = join(RUN_LOGS_DIR, `${runId}.log`)
      // running 态由链在动作启动前落库，首行日志紧随其后——短轮询消除写入先后竞态
      let logged = false
      for (let i = 0; i < 20 && !logged; i++) { logged = existsSync(logPath); if (!logged) await sleep(50) }
      check(logged, `夹具动作在动作内正常落盘（预写对照，否则「删后不复现」不可证伪）：run ${runId}.log 已生成`)
      // 取消/删除前留步骤行快照：对照针要拿登记行的 stepId 与真实步骤逐位对账
      const [stepRow] = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))

      // 保护不回退（必须先于 cancel 判）：真在产出的未取消 run → DELETE 依旧 409 run_active
      const busy = await app.request(`/api/v1/runs/${runId}?confirm_foreign=1`, { method: 'DELETE', headers: hdr(OWNER) })
      const busyBody = (await busy.json()) as { error?: { code?: string } }
      check(busy.status === 409 && busyBody.error?.code === 'run_active', `保护不回退：真在跑且未取消的 run DELETE → 409 run_active（该闸防误删在产出的活，本轮只修「已取消仍算活跃」；实际 ${busy.status}/${busyBody.error?.code}）`)

      // 真实取消端点 → 取消即终态：内存执行态同步摘除，立即删除不再吃 run_active
      const before = engine.activeCount()
      const cancel = await app.request(`/api/v1/runs/${runId}/cancel`, { method: 'POST', headers: hdr(OWNER) })
      check(cancel.status === 200, `真实 POST /runs/:id/cancel → 200（实际 ${cancel.status}）`)
      const afterCancel = engine.activeCount()
      check(!engine.isRunning(runId) && afterCancel <= before - 1, `取消即终态：isRunning 立即 false 且 activeCount ${before}→${afterCancel}（内存同步摘除，不等执行链 finally；并发残链自然收口允许计数多降）`)

      // 观察窗（覆盖 删除 → 残链动作释放 → 收口 全程）：引擎输出中提及该 run 的错误/异常行 ≤1
      const lines: string[] = []
      const sinks = { error: console.error, warn: console.warn, log: console.log }
      for (const k of ['error', 'warn', 'log'] as const) console[k] = ((...a: unknown[]) => { lines.push(a.map(String).join(' ')) }) as never
      let del: Response
      let releaseStarted = false
      try {
        del = await app.request(`/api/v1/runs/${runId}?confirm_foreign=1`, { method: 'DELETE', headers: hdr(OWNER) })
        const delBody = (await del.json()) as { error?: { code?: string } }
        check(del.status === 200 && !delBody.error, `真实取消 → 立即 DELETE（同 caller + confirm_foreign=1）→ 200（修复前吃 409 run_active；实际 ${del.status}/${delBody.error?.code ?? ''}）`)
        // 残链仍在动作内：物理删先行完成，随后才放开挂起让残链撞上「行已删」
        releaseStarted = true
        release()
        await sleep(2000)
      } finally {
        if (!releaseStarted) release()
        for (const k of ['error', 'warn', 'log'] as const) (console as unknown as Record<string, unknown>)[k] = sinks[k]
        // 劫持窗结束：被捕获的输出原样补发 stdout——劫持只用于统计引擎噪声行，不得吞掉窗内探针自写的断言行（否则 stdout 计数与自报数脱节）
        for (const l of lines) sinks.log(l)
      }
      const noisy = lines.filter((l) => l.includes(`run ${runId}`) && /error|failed|Failed query|异常|不存在/i.test(l)).length
      const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))
      const runRows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
      check(stepRows.length === 0 && runRows.length === 0, `删后观察窗（动作释放后 2s）：残链零步骤补写、run 未被重建也未被 pump 拉回 queued（steps=${stepRows.length} runs=${runRows.length}）`)
      check(!existsSync(logPath), `删除提交后残链不重建孤儿日志：动作释放后的 ctx.log 被静默丢弃，run ${runId}.log 未在 2s 观察窗内复现（修复前动作日志会造出无人可清的孤儿文件）`)
      const { genTasks: genTasksTable } = await import('../src/db/schema')
      const taskRowsAfter = await db.select().from(genTasksTable).where(eq(genTasksTable.runId, runId))
      check(!!cap.task && cap.task.runId === runId && cap.task.projectId === proj!.id && cap.task.stepId === (stepRow?.id ?? -1) && cap.task.status === 'pending', `任务登记对照针：未删除 run 的 ctx.createTask 照常登记，公共字段逐位落位（projectId=${cap.task?.projectId} stepId=${cap.task?.stepId} 对齐真实步骤 ${stepRow?.id}，status=${cap.task?.status}）`)
      check(cap.taskErr !== null && cap.taskErr !== 'not-thrown' && /已列入物理删除/.test(cap.taskErr) && taskRowsAfter.length === 0, `任务登记单点闸：删除提交后残链的 ctx.createTask 响亮失败（抛错文案含拒绝理由，实际「${(cap.taskErr ?? '').slice(0, 24)}…」）且 gen_tasks 该 run 行数=0（存活期对照行已随 run 级联清掉，删后未再落孤儿 pending 行）`)
      check(noisy <= 1, `错误日志不成循环：观察窗内引擎输出提及该 run 的错误/异常行 ≤1（实际 ${noisy}，修复前为每轮补写刷屏）`)
      check(engine.activeCount() <= before - 1, `全局活跃数不回涨：取消前 ${before} → 现 ${engine.activeCount()}（残链已释放槽位且未复活）`)
    } finally {
      release()
    }
  },

  // ============ 登记单点静态守卫：run 作用域任务写入只来自单一登记入口 / null-runId 白名单逐处仍在且零新增 ============
  writes: async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { dirname, join, relative, sep } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
    const tsFiles: Array<{ path: string; text: string }> = []
    const walk = (dir: string): void => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name)
        if (ent.isDirectory()) walk(p)
        else if (ent.name.endsWith('.ts')) {
          tsFiles.push({ path: relative(srcRoot, p).split(sep).join('/'), text: readFileSync(p, 'utf8') })
        }
      }
    }
    walk(srcRoot)
    const sites = findGenTaskInsertSites(tsFiles)
    const ENTRY_FILE = 'pipeline/context.ts' // 单一登记入口所在文件（makeCreateTask 本体）
    const NULL_RUNID_FILES = ['services/creation/gen/queue.ts', 'services/entity-refgen.ts'] // 非 run 作用域登记白名单
    const runScoped = sites.filter((s) => s.runIdExpr !== 'null')
    const foreign = runScoped.filter((s) => s.path !== ENTRY_FILE)
    const entryCount = runScoped.filter((s) => s.path === ENTRY_FILE).length
    const nullSites = sites.filter((s) => s.runIdExpr === 'null')
    const missingWhitelist = NULL_RUNID_FILES.filter((p) => !nullSites.some((s) => s.path === p))
    const extraNull = nullSites.filter((s) => !NULL_RUNID_FILES.includes(s.path))
    // 变异自证：runId 携带实值的合成样本必须被分类器判成 run 作用域写点（分类器若恒空，上方全绿也是假绿）
    const mutation = findGenTaskInsertSites([
      { path: 'synthetic/rogue.ts', text: "const [row] = await db\n  .insert(genTasks)\n  .values({ projectId: 1, runId: 42, kind: 'x', status: 'pending' })\n" },
    ])
    check(
      foreign.length === 0 && entryCount === 1 && missingWhitelist.length === 0 && extraNull.length === 0
        && mutation.length === 1 && mutation[0]!.runIdExpr !== 'null',
      `任务登记单点守卫：src/ 共 ${sites.length} 处任务表插入点——run 作用域写点仅单一登记入口 1 处（越界 ${foreign.length} 处），null-runId 白名单 ${NULL_RUNID_FILES.length} 处逐处仍在（缺 ${missingWhitelist.length}）且零新增（外 ${extraNull.length}），合成越界样本被正确识别（变异 ${mutation.length === 1 && mutation[0]!.runIdExpr !== 'null' ? '命中' : '漏判'}）`)
  },
} })
