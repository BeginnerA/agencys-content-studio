/**
 * 两枚创作开关「全局默认层」门禁（离线，零付费）：
 * - 静态面：两级解析收口在服务端策略模块（全局键名单点声明、不带下划线前缀）；
 *   两枚读侧确实改为调用该策略（不是各留一份单级判定）。
 * - 纯合成分节：项目显式值 > 全局默认 > 内置默认的优先级与脏值口径；
 *   **未配置全局时与旧单级读侧逐位一致**（自愈仍要求项目显式 true；记忆仍默认注入）。
 * - 行为面（真模块执行，端点写入）：
 *   ① 未写全局键时自愈仍要求项目显式 true（缺键/false 的失败 run 零留痕零重投）；
 *   ② 未写全局键时记忆仍默认注入；
 *   ③ 写全局「自愈开」后未设键项目判为开启并进入重投链路、项目显式 false 仍拒绝；
 *   ④ 写全局「记忆关」后未设键项目不注入、项目显式 true 仍注入；
 *   ⑤ 全局值经真实 PUT 端点读写、项目覆盖经真实 PATCH 端点清除后回到跟随全局（刷新后仍在）。
 *   全局与项目两侧配置全部走 HTTP 端点，不直插 settings/projects 表。
 *   ⑥ 未启用态的收尾判定只在读侧定案，不开写事务（握着写锁的只读判定会顶死并发的失败收口写）；
 *   同处配一枚「项目显式开启仍进认领写事务」的反向对照，防该判据恒真。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL/SKIP 词元。
 */
import { isolatedEnv, REPO_ROOT } from './probe-lib'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const env = isolatedEnv('switch-defaults')

let passed = 0
let failed = 0
function check(cond: boolean, msg: string): void {
  if (cond) {
    passed += 1
    console.log(`PASS  ${msg}`)
  } else {
    failed += 1
    console.log(`FAIL  ${msg}`)
  }
}

const SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const readSrc = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readDirents(dir)) {
    const full = join(dir, entry.name)
    if (entry.dir) out.push(...walkTs(full))
    else if (entry.file && entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

function readDirents(dir: string): Array<{ name: string; dir: boolean; file: boolean }> {
  return readdirSync(dir, { withFileTypes: true }).map((e) => ({
    name: e.name,
    dir: e.isDirectory(),
    file: e.isFile(),
  }))
}

/**
 * 全局键字面量的散落面（策略模块的 `X = '键名'` 单点声明之外不许再出现）。
 * 行级判定并豁免留痕字段形态（`actor:`/`source:` 右侧的同形串是自愈留痕标签/来源枚举，不是 settings 键）。
 */
function keyScatter(needle: string): string[] {
  const out: string[] = []
  const self = join('services', 'switch-defaults.ts').replace(/\\/g, '/')
  for (const abs of walkTs(SRC)) {
    const rel = relative(SRC, abs).replace(/\\/g, '/')
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      if (!line.includes(needle)) continue
      if (/\b(actor|source)\s*:/.test(line)) continue
      if (rel === self && line.includes(`= ${needle}`)) continue
      out.push(`${rel}: ${line.trim().slice(0, 60)}`)
    }
  }
  return out
}

function staticFace(): void {
  console.log('== 静态面：两级链收口与键名纪律 ==')
  const sw = readSrc(join('services', 'switch-defaults.ts'))
  check(sw.includes("export const AUTO_HEAL_GLOBAL_KEY = 'auto_heal'"), '自愈全局键在策略模块单点声明')
  check(sw.includes("export const MEMORY_CONTEXT_GLOBAL_KEY = 'memory_context'"), '记忆全局键在策略模块单点声明')
  check(keyScatter("'auto_heal'").length === 0, `自愈全局键字面量不散落（越点：${keyScatter("'auto_heal'").join('；') || '无'}）`)
  check(keyScatter("'memory_context'").length === 0, `记忆全局键字面量不散落（越点：${keyScatter("'memory_context'").join('；') || '无'}）`)
  const heal = readSrc(join('services', 'run-autoheal.ts'))
  check(heal.includes('resolveAutoHealSwitch(project?.settings, globalAutoHeal)'), '自愈收尾判定接两级链（读全局后合成，不再只看项目键）')
  check(heal.includes('readGlobalSwitchEnabled(AUTO_HEAL_GLOBAL_KEY)'), '自愈在进事务前读一次全局默认')
  check(heal.includes("export const AUTO_HEAL_SETTING_KEY = '_auto_heal'"), '项目内部键声明未动（run-autoheal 侧原样保留）')
  const mem = readSrc(join('services', 'creation-chat', 'memory-context.ts'))
  check(mem.includes('resolveMemoryContextSwitch('), '记忆注入读侧接两级链')
  check(mem.includes('readGlobalSwitchEnabled(MEMORY_CONTEXT_GLOBAL_KEY)'), '记忆注入读侧消费全局默认键')
}

/** 失败 run 夹具（终态直插；被测动作 handleAutoHealSettled 走真实模块入口）。
 *  模板用夹具注册的真实可加载模板（离线端点实例让步骤快速失败）：
 *  断模板会让引擎在加载处反复异常重入，合法模板走步骤失败收敛路径，链一次性终止。 */
async function seedFailedRun(db: any, pipelineRuns: any, projectId: number): Promise<number> {
  const t = Date.now()
  const rows: any[] = await retryWrite(() =>
    db
      .insert(pipelineRuns)
      .values({
        projectId,
        templateKey: 'probe-switch-text',
        status: 'failed',
        input: '{}',
        error: 'HTTP 502 provider busy',
        chainKind: 'route',
        createdAt: t,
        updatedAt: t,
        completedAt: t,
      })
      .returning(),
  )
  const row = rows[0]
  if (!row) throw new Error('失败 run 夹具插入未回读')
  return row.id
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 写操作退避重试：重投夹具触发的引擎异步尾巴会短暂占写（SQLITE_BUSY），
 * 与后续夹具写入互踩；等待尾巴落盘后重试，判定面不受调度时序影响。
 */
async function retryWrite<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown
  const isBusy = (e: unknown): boolean => {
    for (let cur = e as { message?: string; code?: string; cause?: unknown } | null | undefined; cur; cur = cur.cause as typeof cur) {
      if (String(cur.message ?? '').includes('SQLITE_BUSY') || String(cur.code ?? '').includes('SQLITE_BUSY')) return true
    }
    return false
  }
  for (let i = 0; i < 8; i += 1) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (!isBusy(err)) throw err
      await sleep(300)
    }
  }
  throw lastErr
}

async function behaviorFace(): Promise<void> {
  console.log('== 行为面：真模块执行 + 端点写入 ==')
  const { initDb, db } = await import('../src/db')
  await initDb()
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  bootstrapActions()
  const { app } = await import('../src/app')
  const { memories, pipelineRuns, projects } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { readAutoHealEnabled } = await import('../src/services/run-autoheal')
  const sw = await import('../src/services/switch-defaults')
  const { buildProjectMemoryContext, MEMORY_CONTEXT_HEADER } = await import('../src/services/creation-chat/memory-context')
  const { handleAutoHealSettled } = await import('../src/services/run-autoheal')
  // 「这笔 run 是否已用过再入额度」的判定取键真源导出的额度谓词：本探针多处用它做收尾清理与正／反向对照，
  // 自己复刻同形比较就会在产品语义收窄时静默失真（对照成立但闸已挪走）。
  const { usesAutoHealReentryQuota } = await import('../src/services/internal-run-keys')

  // 夹具模板直接落盘到隔离工作区（引擎按文件加载即产品路径）；不占 POST /templates 端点覆盖，
  // 端点台账余量与本探针无关。离线 LLM 实例经真实端点注册（该端点早被在册探针覆盖，余量不变）。
  const tplDir = join(env.tmp, 'workspace', 'templates')
  mkdirSync(tplDir, { recursive: true })
  writeFileSync(join(tplDir, 'probe-switch-text.yaml'), ['key: probe-switch-text', 'name: 探针开关文本', 'steps:', '  - key: say', '    action: ai_text', '    title: 生成文本', '    inputs: {}', '    params:', '      prompt_inline: "写一段探针文本"'].join('\n'), 'utf8')
  const regCfg = await app.request('/api/v1/api-configs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider_key: 'deepseek_llm',
      service_type: 'llm',
      name: '探针离线 LLM',
      base_url: 'http://localhost:0/offline',
      api_key: 'probe-key',
      model: 'probe-llm',
      is_default: true,
    }),
  })
  if (regCfg.status >= 400) throw new Error(`离线 LLM 实例注册失败 HTTP ${regCfg.status}`)

  const putSetting = async (key: string, value: unknown): Promise<number> => {
    // 500 视同 busy 尾巴互踩（服务端把 DB 锁错误转成 500），退避后重试同一 PUT（幂等写）
    let status = 500
    for (let i = 0; i < 8; i += 1) {
      const res = await app.request(`/api/v1/settings/${key}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      })
      status = res.status
      if (status < 500) break
      await sleep(300)
    }
    return status
  }
  const mkProject = async (name: string, settings?: Record<string, unknown>): Promise<number> => {
    const t = Date.now()
    const [row] = await retryWrite(() =>
      db
        .insert(projects)
        .values({
          name,
          genre: 'drama_short',
          status: 'active',
          settings: JSON.stringify(settings ?? {}),
          tags: '[]',
          createdAt: t,
          updatedAt: t,
        } as never)
        .returning(),
    )
    if (!row) throw new Error('项目夹具插入未回读')
    return row.id
  }
  const patchProject = async (id: number, settings: Record<string, unknown>): Promise<number> => {
    let status = 500
    for (let i = 0; i < 8; i += 1) {
      const res = await app.request(`/api/v1/projects/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings }),
      })
      status = res.status
      if (status < 500) break
      await sleep(300)
    }
    return status
  }
  const getProjectSettings = async (id: number): Promise<Record<string, unknown>> => {
    const res = await app.request(`/api/v1/projects/${id}`)
    const json = (await res.json()) as { project?: { settings?: unknown } }
    const raw = json.project?.settings
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) as Record<string, unknown>
      } catch {
        return {}
      }
    }
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  }
  const runSettle = async (runId: number): Promise<void> => {
    try {
      await handleAutoHealSettled(runId)
    } catch {
      /* 重投发出后的模板缺失属夹具形态，判定面只看到达没到达重投留痕 */
    }
    // 引擎重投链对离线端点的失败收敛有毫秒级尾巴，等一下再操作下一枚夹具；
    // 已重投的 run 统一置 cancelled 终态，杜绝引擎队列再取到夹具形态的在途 run。
    await sleep(800)
    const logged = await healLog(runId)
    // 收尾清理问的是「这次是否真的登记／投出过再入」——已用过额度就得把夹具形态的在途 run 置终态，
    // 故读额度谓词（含回滚留下的停止痕），而不是只认派发／重投两枚字面量。
    if (logged.some(usesAutoHealReentryQuota)) {
      await retryWrite(() => db.update(pipelineRuns).set({ status: 'cancelled', updatedAt: Date.now() }).where(eq(pipelineRuns.id, runId)))
      await sleep(400)
    }
  }
  const healLog = async (runId: number): Promise<Array<{ decision: string; reason?: string }>> => {
    const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
    try {
      const input = JSON.parse(run?.input ?? '{}') as { _autoHeal?: unknown }
      return Array.isArray(input._autoHeal) ? (input._autoHeal as Array<{ decision: string; reason?: string }>) : []
    } catch {
      return []
    }
  }
  const runStatus = async (runId: number): Promise<string> => {
    const [run] = await db.select({ status: pipelineRuns.status }).from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
    return (run?.status ?? 'missing') as string
  }
  const seedMemory = async (projectId: number): Promise<void> => {
    const t = Date.now()
    await retryWrite(() =>
      db.insert(memories).values({
        projectId,
        type: 'summary',
        name: '开关探针',
        content: `ACS-SWITCH-MEM-${projectId} 既定画风`,
        embedding: null,
        embeddingModel: null,
        meta: '{}',
        createdAt: t,
        updatedAt: t,
      }),
    )
  }

  // ---- 纯合成：优先级与逐位一致 ----
  console.log('-- 纯合成分节 --')
  check(sw.resolveAutoHealSwitch({ _auto_heal: true }, null).enabled === true, '自愈：无全局时项目显式 true 开（与旧单级同）')
  check(sw.resolveAutoHealSwitch({}, null).enabled === false && sw.resolveAutoHealSwitch({ _auto_heal: false }, null).enabled === false, '自愈：无全局时缺键/false 关（与旧单级同）')
  check(sw.resolveAutoHealSwitch({ _auto_heal: true }, false).enabled === true && sw.resolveAutoHealSwitch({ _auto_heal: false }, true).enabled === false, '自愈：项目显式值压过全局（开压关、关压开都赢）')
  check(sw.resolveAutoHealSwitch({}, true).enabled === true && sw.resolveAutoHealSwitch({}, true).source === 'global', '自愈：未设键跟随全局开，来源标注 global')
  check(sw.resolveMemoryContextSwitch({}, null).enabled === true && sw.resolveMemoryContextSwitch({ _memory_context: false }, null).enabled === false, '记忆：无全局时缺键开、显式 false 关（与旧单级同）')
  check(sw.resolveMemoryContextSwitch({ _memory_context: true }, false).enabled === true && sw.resolveMemoryContextSwitch({ _memory_context: false }, true).enabled === false, '记忆：项目显式值压过全局')
  check(sw.resolveMemoryContextSwitch({}, false).enabled === false && sw.resolveMemoryContextSwitch({}, false).source === 'global', '记忆：未设键跟随全局关')
  check(sw.resolveAutoHealSwitch({ _auto_heal: 'true' }, null).enabled === false && sw.resolveMemoryContextSwitch({ _memory_context: 'false' }, null).enabled === true, '脏值不算显式值：按未设置向下继承（写侧闸已拒非布尔）')
  check(sw.resolveAutoHealSwitch(JSON.stringify({ _auto_heal: true }), null).enabled === true, '项目 settings 传 JSON 文本同样可判（与库内存储形态一致）')
  // 逐位一致等式：全局未配置时两级结果 === 旧单级视图（对全部常见形态）
  const shapes: unknown[] = [undefined, null, {}, 'not json', [], { _auto_heal: true }, { _auto_heal: false }, { _auto_heal: 'yes' }, { _auto_heal: 1 }, JSON.stringify({ _auto_heal: true })]
  const drift = shapes.filter((s) => sw.resolveAutoHealSwitch(s, null).enabled !== readAutoHealEnabled(s))
  check(drift.length === 0, `未配置全局时自愈两级结果与旧单级逐位一致（偏差形态 ${drift.length} 个）`)
  check(sw.parseGlobalSwitchValue('{"enabled":true}') === true && sw.parseGlobalSwitchValue('{"enabled":"yes"}') === null, '全局值仅严格布尔算配置，脏值=未配置')

  // ---- ① 未写全局键：自愈仍要求项目显式 true ----
  console.log('-- 判据① 未写全局：缺键项目不重投，显式 true 才重投 --')
  const p1a = await mkProject('switch-①-缺键')
  const r1a = await seedFailedRun(db, pipelineRuns, p1a)
  await runSettle(r1a)
  check((await healLog(r1a)).length === 0, `全局未配置 + 项目未设键：失败 run 零自愈留痕（实得 ${(await healLog(r1a)).length} 条）`)
  check((await runStatus(r1a)) === 'failed', `全局未配置 + 项目未设键：run 停在失败态（实际 ${await runStatus(r1a)}）`)
  const p1b = await mkProject('switch-①-显式false', { _auto_heal: false })
  const r1b = await seedFailedRun(db, pipelineRuns, p1b)
  await runSettle(r1b)
  check((await healLog(r1b)).length === 0, '全局未配置 + 项目显式 false：零自愈留痕')
  const p1c = await mkProject('switch-①-显式true', { _auto_heal: true })
  const r1c = await seedFailedRun(db, pipelineRuns, p1c)
  await runSettle(r1c)
  const log1c = await healLog(r1c)
  check(log1c.some(usesAutoHealReentryQuota), '旧行为正对照：项目显式 true 时进入重投链路')

  // ---- ② 未写全局键：记忆默认注入 ----
  console.log('-- 判据② 未写全局：记忆默认注入 --')
  const p2 = await mkProject('switch-②-缺键')
  await seedMemory(p2)
  const ctx2 = await buildProjectMemoryContext(p2)
  check(typeof ctx2 === 'string' && ctx2.startsWith(MEMORY_CONTEXT_HEADER) && ctx2.includes(`ACS-SWITCH-MEM-${p2}`), '全局未配置 + 项目未设键：规划注入照旧带上项目记忆')
  const p2off = await mkProject('switch-②-显式false', {
    _memory_context: false,
  })
  await seedMemory(p2off)
  check((await buildProjectMemoryContext(p2off)) === null, '全局未配置 + 项目显式 false：不注入（旧口径保持）')

  // ---- ③ 写全局「自愈开」 ----
  console.log('-- 判据③ 全局开：未设键项目重投、显式 false 仍拒绝 --')
  const putAuto = await putSetting('auto_heal', { enabled: true })
  check(putAuto < 400, `全局自愈默认经 PUT /settings/auto_heal 写入成功（HTTP ${putAuto}）`)
  const p3 = await mkProject('switch-③-缺键随全局')
  const r3 = await seedFailedRun(db, pipelineRuns, p3)
  await runSettle(r3)
  const log3 = await healLog(r3)
  check(
    log3.some((e) => usesAutoHealReentryQuota(e) && e.reason === 'provider_rejected'),
    `全局开 + 项目未设键：失败 run 判为开启并进入重投链路（留痕 ${log3.length} 条）`,
  )
  const p3off = await mkProject('switch-③-显式false压全局', {
    _auto_heal: false,
  })
  const r3off = await seedFailedRun(db, pipelineRuns, p3off)
  await runSettle(r3off)
  check((await healLog(r3off)).length === 0, '全局开 + 项目显式 false：仍拒绝重投（项目覆盖压过全局）')
  const pol3 = await sw.resolveAutoHealPolicy(p3)
  check(pol3.enabled === true && pol3.source === 'global', '策略解析按来源标注：未设键项目来源=global')
  const pol3off = await sw.resolveAutoHealPolicy(p3off)
  check(pol3off.enabled === false && pol3off.source === 'project', '策略解析按来源标注：显式 false 项目来源=project')

  // ---- ④ 写全局「记忆关」 ----
  console.log('-- 判据④ 全局关：未设键项目不注入、显式 true 仍注入 --')
  const putMem = await putSetting('memory_context', { enabled: false })
  check(putMem < 400, `全局记忆默认经 PUT /settings/memory_context 写入成功（HTTP ${putMem}）`)
  const p4 = await mkProject('switch-④-缺键随全局')
  await seedMemory(p4)
  check((await buildProjectMemoryContext(p4)) === null, '全局关 + 项目未设键：规划不带项目记忆')
  const p4on = await mkProject('switch-④-显式true压全局', {
    _memory_context: true,
  })
  await seedMemory(p4on)
  const ctx4 = await buildProjectMemoryContext(p4on)
  check(typeof ctx4 === 'string' && ctx4.includes(`ACS-SWITCH-MEM-${p4on}`), '全局关 + 项目显式 true：仍注入（项目覆盖压过全局）')
  const pol4 = await sw.resolveMemoryContextPolicy(p4)
  check(pol4.enabled === false && pol4.source === 'global', '记忆策略来源标注：未设键项目来源=global')

  // 独立正例：全局显式「开」时缺键项目走全局值注入（不只靠共用合成函数的纯合成三角覆盖）
  check((await putSetting('memory_context', { enabled: true })) < 400, '全局记忆默认写显式开（供正例）')
  const p4pos = await mkProject('switch-④-缺键随全局开')
  await seedMemory(p4pos)
  const ctx4pos = await buildProjectMemoryContext(p4pos)
  check(typeof ctx4pos === 'string' && ctx4pos.includes(`ACS-SWITCH-MEM-${p4pos}`), '全局显式开 + 项目缺键：规划带上项目记忆（两级链正例真读侧）')
  const pol4pos = await sw.resolveMemoryContextPolicy(p4pos)
  check(pol4pos.enabled === true && pol4pos.source === 'global', '记忆策略来源标注：缺键项目随全局显式开，来源=global')
  check((await putSetting('memory_context', { enabled: false })) < 400, '复位全局记忆为关（后续判据依赖此态）')

  // ---- 全局脏值 / 显式清除 ----
  console.log('-- 全局值损坏与清除 --')
  check((await putSetting('auto_heal', { enabled: 'yes' })) < 400, '全局脏值经端点可写入（由读侧按未配置解释，不在写侧设闸）')
  const pDirty = await mkProject('switch-脏全局回落')
  const rDirty = await seedFailedRun(db, pipelineRuns, pDirty)
  await runSettle(rDirty)
  check((await healLog(rDirty)).length === 0, '全局值 { enabled: "yes" } 按未配置回落：缺键项目不自愈（内置默认关）')
  check((await putSetting('auto_heal', null)) < 400, '全局键可写 null 表达清除（服务端无删除端点，null 按未配置解析）')
  const polCleared = await sw.resolveAutoHealPolicy(pDirty)
  check(polCleared.enabled === false && polCleared.source === 'default', '全局写 null 后来源回落 default')

  // ---- ⑤ 界面三态的真实端点链路：跟随全局 = 键不再出现且刷新后仍在 ----
  console.log('-- 判据⑤ 跟随全局：PATCH 清键后 GET 无键、陈旧回写不复活覆盖 --')
  check((await putSetting('auto_heal', { enabled: true })) < 400, '恢复全局自愈开（供跟随全局判据）')
  check((await putSetting('memory_context', { enabled: false })) < 400, '恢复全局记忆关（供跟随全局判据）')
  const p5 = await mkProject('switch-⑤-先覆盖后跟随', {
    _auto_heal: false,
    _memory_context: true,
  })
  check((await patchProject(p5, { _auto_heal: null, _memory_context: null })) === 200, 'PATCH 显式 null 清除两枚项目覆盖')
  const afterClear = await getProjectSettings(p5)
  check(!('_auto_heal' in afterClear) && !('_memory_context' in afterClear), `清除后项目行不再带这两枚键（实得键集 ${Object.keys(afterClear).join('/') || '空'}）`)
  const pol5auto = await sw.resolveAutoHealPolicy(p5)
  const pol5mem = await sw.resolveMemoryContextPolicy(p5)
  check(pol5auto.enabled === true && pol5auto.source === 'global' && pol5mem.enabled === false && pol5mem.source === 'global', '清键即回到跟随全局（来源标注 global）')
  check((await patchProject(p5, { video: { fps: 30 } })) === 200, '后续带无关键的 PATCH 成功（陈旧回写形态）')
  const afterStale = await getProjectSettings(p5)
  check(!('_auto_heal' in afterStale) && !('_memory_context' in afterStale), '无关键回写后两枚键仍不出现（合并规则不复活旧覆盖）')
  const r5 = await seedFailedRun(db, pipelineRuns, p5)
  await runSettle(r5)
  check((await healLog(r5)).some(usesAutoHealReentryQuota), '跟随全局后的失败 run 按全局开生效重投（界面态与生效态一致）')
  const ctx5 = await buildProjectMemoryContext(p5)
  check(ctx5 === null, '跟随全局后的规划按全局关不注入（界面态与生效态一致）')
  await seedMemory(p5)
  check((await buildProjectMemoryContext(p5)) === null, '跟随全局 + 项目有记忆行：全局关仍不注入（排除空记忆导致的假阴性）')

  // ---- 未启用态的写锁占用面：判定只走读侧，不开写事务 ----
  console.log('-- 未启用自愈：收尾判定不开写事务（附显式开启仍开写事务的反向对照）--')
  check((await putSetting('auto_heal', null)) < 400, '清除全局自愈默认回到内置关（供只读预判判据）')
  // 观察点：把 db.transaction 换成计数外壳——被测模块按 db.transaction(...) 属性调用，钩子即生效。
  // 判据只看行为（这次收尾判定开没开写事务），不读内部队列长度之类实现细节。
  const hookTarget = db as unknown as { transaction: (...args: unknown[]) => Promise<unknown> }
  const nativeTransaction = hookTarget.transaction
  let txCalls = 0
  hookTarget.transaction = (...args: unknown[]): Promise<unknown> => {
    txCalls += 1
    return nativeTransaction.apply(hookTarget, args)
  }
  try {
    // 静置：先让前面判据遗留的引擎重投尾巴落定，避免把无关事务算进本轮观测窗口
    await sleep(2000)
    const pNoTx = await mkProject('switch-未启用不开写事务')
    const rNoTx = await seedFailedRun(db, pipelineRuns, pNoTx)
    txCalls = 0
    try {
      await handleAutoHealSettled(rNoTx)
    } catch {
      /* 判定面只看有没开写事务，异常形态由既有分节覆盖 */
    }
    const txWhileDisabled = txCalls
    check(txWhileDisabled === 0 && (await healLog(rNoTx)).length === 0, `自愈未启用的默认态下，对失败 run 调用收尾判定不开任何写事务（实开 ${txWhileDisabled} 笔、自愈留痕 ${(await healLog(rNoTx)).length} 条）`)
    // 反向对照：同一枚钩子在开关显式开启的项目上必须计到写事务，否则上一条恒真（钩子没接上也会「通过」）
    const pOnTx = await mkProject('switch-启用仍开写事务对照', { _auto_heal: true })
    const rOnTx = await seedFailedRun(db, pipelineRuns, pOnTx)
    txCalls = 0
    try {
      await handleAutoHealSettled(rOnTx)
    } catch {
      /* 重投发出后的模板缺失属夹具形态 */
    }
    const txWhileEnabled = txCalls
    const logOnTx = await healLog(rOnTx)
    if (logOnTx.some(usesAutoHealReentryQuota)) {
      await retryWrite(() => db.update(pipelineRuns).set({ status: 'cancelled', updatedAt: Date.now() }).where(eq(pipelineRuns.id, rOnTx)))
      await sleep(400)
    }
    check(txWhileEnabled >= 1 && logOnTx.some(usesAutoHealReentryQuota), `反向对照：项目显式开启自愈时同一次收尾判定仍进认领路径并开启写事务（实开 ${txWhileEnabled} 笔、留痕 ${logOnTx.length} 条、额度类留痕 ${logOnTx.filter(usesAutoHealReentryQuota).length} 条）——证明上一条不是恒真`)
  } finally {
    // 撤钩：db.transaction 回到模块原型实现，不给后续清理留包装
    delete (hookTarget as Partial<typeof hookTarget>).transaction
  }
}

async function main(): Promise<void> {
  staticFace()
  await behaviorFace()
  console.log(`\n合计：passed=${passed} failed=${failed}`)
  env.cleanup()
  process.exit(failed ? 1 : 0)
}

main()
