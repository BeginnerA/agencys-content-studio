/**
 * 预算告警接通探针（用量写入咽喉 → 自动检阈 → 告警行与事件 → 面板可见）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-budget-alerts.ts [--section=inventory|throat|resilience|panel]
 *
 * 各节钉住的契约：
 *   inventory ：告警触发只有一个咽喉。用量表的写入点、检阈的调用点都必须是已知集合，
 *               新增旁路写入或给某个调用方单独补一次检阈，都会在这里判红。
 *   throat    ：有价用量落库后自动完成检阈——无人调用任何手动端点也要越阈写 budget_alerts 行并经
 *               进程内事件总线发出 budget.alert；同 scope+kind 在 24h 内去抖，不同档（项目/全局）互不压制。
 *   resilience：未计价用量不参与已花费；告警链自身故障时业务写入照常、失败只进日志、不冒泡成
 *               unhandledRejection；表恢复后手动补查可继续工作。
 *   panel     ：预算面板以低频轮询把新告警带进可见面——静默刷新不闪加载态、编辑草稿不被后台读数
 *               覆盖、页面隐藏时不空转、回到页面立即补一次、卸载时清理定时器与监听。
 *
 * 面板为何轮询而不订阅事件：服务端事件桥按 run/project 房间投递，全局告警没有项目归属，在投递前
 * 就被丢弃；预算面板是跨项目看板，挂载时不在任何房间里。订阅通道拿不到全部告警，轮询是现成机制里
 * 唯一能兑现「不刷新页面也能看到新告警」的那个。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录（独立 studio.db + workspace，模板目录 junction 只读桥接，
 * 立项走真实 POST /projects）。零真实网络与零计费：用量单价由探针显式传入，不依赖定价配置。
 * 故障节临时改名告警表，收尾还原并关闭库连接。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup: envCleanup } = isolatedEnv('budget-alerts', { bridge: ['templates'] })

const SECTIONS = ['inventory', 'throat', 'resilience', 'panel'] as const

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const near = (v: unknown, target: number): boolean => typeof v === 'number' && Math.abs(v - target) <= 1e-6
/** 异步咽喉的判定窗口：只在「等它发生」时用，超时即判红，不做静默跳过 */
async function waitFor(cond: () => Promise<boolean>, ms = 1_500): Promise<boolean> {
  const deadline = Date.now() + ms
  for (;;) {
    if (await cond()) return true
    if (Date.now() >= deadline) return false
    await sleep(20)
  }
}

/**
 * 服务端源码扫描：code = 注释与字符串剥离后的代码视图；strings = 该文件的字符串字面量原文清单。
 * 两面都要：绕开 Drizzle 表对象的写法（直接拼表名的 SQL）在代码视图里看不见，只能从字符串面抓。
 * 写入点/调用点盘点共用这一次扫描，避免每节各读一遍全仓。
 */
function scanServerSrc(): Array<{ rel: string; code: string; strings: string[] }> {
  const root = join(REPO_ROOT, 'apps', 'server', 'src')
  const out: Array<{ rel: string; code: string; strings: string[] }> = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) walk(abs)
      else if (entry.isFile() && entry.name.endsWith('.ts')) {
        const lexed = lexSource(readFileSync(abs, 'utf8'))
        out.push({
          rel: relative(root, abs).replace(/\\/g, '/'),
          code: lexed.code,
          strings: lexed.strings.map((s) => s.content),
        })
      }
    }
  }
  walk(root)
  return out
}

async function main(): Promise<void> {
  const { db, initDb, sqlite } = await import('../src/db')
  const { createLogger } = await import('../src/logger')
  const { budgetAlerts, usageRecords } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { app } = await import('../src/app')
  const { recordUsage } = await import('../src/services/usage')
  const { onStudioEvent } = await import('../src/services/events')

  const log = createLogger('probe-budget-alerts')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  await initDb()

  // ---- 观测面：事件总线、warn 日志、未处理拒绝计数 ----
  const events: Array<Record<string, any>> = []
  const off = onStudioEvent((e) => {
    if ((e as { type?: string }).type === 'budget.alert') events.push(e as unknown as Record<string, any>)
  })
  const origWarn = console.warn
  const warns: string[] = []
  console.warn = (...args: unknown[]): void => {
    warns.push(args.map((a) => String(a)).join(' '))
  }
  let rejects = 0
  const onRejection = (): void => {
    rejects += 1
  }
  process.on('unhandledRejection', onRejection)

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
      /* 非 JSON */
    }
    return { status: res.status, body: json }
  }
  /** 告警读取面优先走端点（前端用的就是它），不带 project_id 时含全局行 */
  const alertsViaApi = async (projectId?: number): Promise<Array<Record<string, any>>> => {
    const res = await jreq('GET', projectId ? `/api/v1/budget/alerts?project_id=${projectId}` : '/api/v1/budget/alerts')
    return res.body?.items ?? []
  }
  /** 用量行回读（真实表，不经咽喉函数）：用于证明写入确实落库 */
  const countUsageRows = async (projectId: number): Promise<number> =>
    (await db.select({ id: usageRecords.id }).from(usageRecords).where(eq(usageRecords.projectId, projectId))).length

  const newProject = async (name: string): Promise<number> => {
    const res = await jreq('POST', '/api/v1/projects', { name, template_key: 'mengbao-episode' })
    return res.status === 201 ? Number(res.body?.project?.id) : 0
  }

  // ---------------- section: inventory ----------------
  // 盘点口径：写入面与检阈调用面都按「已知集合完全相等」判定，新增文件判红而不是被忽略。
  // 写入面同时匹配两种形态：Drizzle 表对象写法 insert(usageRecords)，以及绕过表对象直接写表名的
  // SQL 形态（'usage_records' 字符串，只存在于 strings 面）。表定义文件本身算第三种命中，属预期。
  //
  // 唯一旁路（ASR 字幕）的代价，登记在这里而不是别处：dialogue-subtitle 把用量行与付费产物写进同一
  // 事务，改走咽喉会拆掉原子性（产物回滚时计费行必须一起消失），代价是这次落库不触发自动检阈。
  // 服务端没有针对它的定时兜底，所以这条旁路自己永远不会把面板点亮：budget_alerts 行只在下一次
  // 有价用量经咽喉落库时、或有人手动调 POST /budget/check-alerts 时才被写下；面板的 60s 轮询负责
  // 把那些已写下的告警不带刷新地读进来（编辑态除外，见 panel 节）。
  // 该旁路所在的动作体已不注册进任何槽位，派发入口取不到实现——现行产品链跑不到这段写入。
  // 登记不随之删除，是为了钉住接回条件：谁把这段付费体重新接回注册表，谁就得同步回答「绕过咽喉的检阈缺口」怎么办。
  const sectionInventory = async (): Promise<void> => {
    const files = scanServerSrc()
    const usageWriters = files
      .filter((f) => /insert\(\s*usageRecords\s*\)/.test(f.code) || f.strings.some((s) => s.includes('usage_records')))
      .map((f) => f.rel)
      .sort()
    check(
      usageWriters.join(',') === 'db/schema.ts,services/creation-chat/actions/dialogue-subtitle.ts,services/usage.ts',
      `用量表的写入面只有「表定义 + 咽喉 + 一处同事务旁路（旁路所在动作体已无派发通道）」，两种写法形态一并清点（实得 ${usageWriters.join(' + ') || '无'}）`,
    )
    const bypass = files.find((f) => f.rel.endsWith('actions/dialogue-subtitle.ts'))
    check(
      !!bypass && /tx\.insert\(\s*usageRecords\s*\)/.test(bypass.code),
      '唯一旁路用的是事务句柄：付费产物与计费行必须同事务消失，改走咽喉会拆掉原子性，故保留并在此登记',
    )
    // 旁路所在动作体的可达性（源码面 + 运行时面各钉一枚）：key 既不在任何注册点出现，组合根装配后派发入口也取不到实现
    // ——这段计费写入在现行产品链上到不了。接回注册表即判红，接回方必须同步处理「绕过咽喉不触发自动检阈」这个缺口。
    check(!/\bregister(Chain)?Action\s*\([^)]*\bdialogueSubtitle\b/.test(files.map((f) => f.code).join('\n')), '旁路所在的动作体没有注册进任何槽位（接回注册即判红）')
    // 先接组合根再取实现：跳过它则「取不到实现」在未装配的进程里恒真（自证失效）。
    const { bootstrapActions } = await import('../src/bootstrap-actions')
    bootstrapActions()
    const { getAction } = await import('../src/pipeline/action-registry')
    let bypassDispatch = ''
    try {
      getAction('dialogue_subtitle')
    } catch (err) {
      bypassDispatch = (err as Error).message
    }
    check(bypassDispatch.includes('未注册'), `派发入口取不到旁路动作实现（实际 ${bypassDispatch || '未抛错'}）`)
    const alertCallers = files.filter((f) => /checkAlerts\s*\(/.test(f.code)).map((f) => f.rel).sort()
    check(
      alertCallers.join(',') === 'routes/schedules.ts,services/budget.ts,services/usage.ts',
      `检阈只出现在「定义处 + 手动补查路由 + 用量咽喉」三处，没有第四个调用方各自补查，也没有定时兜底补算旁路（实得 ${alertCallers.join(' + ')}）`,
    )
  }

  // ---------------- section: throat ----------------
  const sectionThroat = async (): Promise<void> => {
    const pid = await newProject('预算告警探针项目')
    check(pid > 0, `探针项目经 POST /projects 就绪（项目 id ${pid}）`)
    const saved = await jreq('PUT', '/api/v1/budget', { projects: { [String(pid)]: { total: 100 } }, alertRatio: 0.8 })
    check(
      saved.status === 200 && saved.body?.budget?.projects?.[String(pid)]?.total === 100,
      `预算配置就绪：项目总额 100 元、告警阈值 80%（状态 ${saved.status}）`,
    )

    await recordUsage({ projectId: pid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 50, meta: { probe: 'budget-alerts' } })
    const lowCheck = await jreq('POST', '/api/v1/budget/check-alerts', { project_id: pid })
    const lowRows = await alertsViaApi(pid)
    check(
      lowCheck.status === 200 && lowRows.length === 0 && events.length === 0,
      `已用 50% 未达阈值时检阈确实跑过（手动补查仍返回 ${lowCheck.status}）却既不写行也不发事件（告警 ${lowRows.length} 条 / 事件 ${events.length} 条）`,
    )

    await recordUsage({ projectId: pid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 40, meta: { probe: 'budget-alerts' } })
    const appeared = await waitFor(async () => (await alertsViaApi(pid)).length === 1)
    const row = (await alertsViaApi(pid))[0] ?? {}
    check(
      appeared && row.scope === 'project' && row.scopeId === pid && row.kind === 'total' && row.budget === 100
        && near(row.spent, 90) && near(row.ratio, 0.9),
      `越阈后无人调用任何端点即自动写出告警行（实得 ${JSON.stringify({ scope: row.scope, scopeId: row.scopeId, kind: row.kind, budget: row.budget, spent: row.spent, ratio: row.ratio })}）`,
    )
    const eventSeen = await waitFor(async () => events.length === 1)
    const evt = events[0] ?? {}
    check(
      eventSeen && evt.type === 'budget.alert' && evt.alertId === row.id && evt.projectId === pid && near(evt.ratio, 0.9),
      `同一条告警经进程内事件总线可见且与表行同 id（实得 ${JSON.stringify({ type: evt.type, alertId: evt.alertId, projectId: evt.projectId, ratio: evt.ratio })}）`,
    )

    await recordUsage({ projectId: pid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 5, meta: { probe: 'budget-alerts' } })
    const again = await jreq('POST', '/api/v1/budget/check-alerts', { project_id: pid })
    await sleep(150)
    const debounced = await alertsViaApi(pid)
    check(
      again.status === 200 && debounced.length === 1 && events.length === 1,
      `同 scope+kind 在 24h 内去抖：继续加用量并再查一次后仍是 1 行 1 事件（实得 ${debounced.length} 行 / ${events.length} 事件）`,
    )

    await jreq('PUT', '/api/v1/budget', { projects: { [String(pid)]: { total: 100 } }, global: { monthly: 100 }, alertRatio: 0.8 })
    await recordUsage({ projectId: pid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 1, meta: { probe: 'budget-alerts' } })
    const globalSeen = await waitFor(async () => (await alertsViaApi()).length === 2)
    const all = await alertsViaApi()
    const globalRow = all.find((r) => r.scope === 'global') ?? {}
    check(
      globalSeen && globalRow.kind === 'monthly' && globalRow.scopeId === null && near(globalRow.spent, 96) && near(globalRow.ratio, 0.96),
      `全局月度档独立成行，不被项目档的去抖压制（实得 ${JSON.stringify({ kind: globalRow.kind, scopeId: globalRow.scopeId, spent: globalRow.spent, ratio: globalRow.ratio })}）`,
    )
    const scoped = await alertsViaApi(pid)
    check(
      scoped.length === 1 && all.length === 2,
      `按项目过滤的告警读取不含全局行（项目 ${scoped.length} 条 / 全部 ${all.length} 条）`,
    )
  }

  // ---------------- section: resilience ----------------
  const sectionResilience = async (): Promise<void> => {
    const pid = await newProject('预算告警探针项目B')
    check(pid > 0, `未计价档项目就绪（项目 id ${pid}）`)
    await jreq('PUT', '/api/v1/budget', { projects: { [String(pid)]: { total: 10 } }, alertRatio: 0.8 })

    await recordUsage({ projectId: pid, kind: 'llm', quantity: 4_000_000, unit: 'tokens_in', unitPrice: null, meta: { probe: 'budget-alerts' } })
    const manual = await jreq('POST', '/api/v1/budget/check-alerts', { project_id: pid })
    const unpricedRows = await alertsViaApi(pid)
    const unpricedUsage = await countUsageRows(pid)
    check(
      manual.status === 200 && unpricedUsage === 1 && unpricedRows.length === 0,
      `未计价用量落库留痕但不计入已花费：400 万 tokens 无单价 → 用量 ${unpricedUsage} 行、告警 ${unpricedRows.length} 条`,
    )
    await recordUsage({ projectId: pid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 9, meta: { probe: 'budget-alerts' } })
    const crossed = await waitFor(async () => (await alertsViaApi(pid)).length === 1)
    check(
      crossed,
      `同项目随后出现有价越阈用量即告警（未计价那一步没把通道堵死，也没让巨量 tokens 误报）`,
    )

    // 「未计价用量不触发检阈」这道闸只有一个可观测面：阈值为 0 时任何一次检阈都会写行。
    // 先证明零告警，再用同项目同配置的手动补查证明这个零来自触发被跳过，而不是检阈看不见该项目。
    const zeroPid = await newProject('预算告警探针项目C')
    check(zeroPid > 0, `故障档与零阈值对照组项目就绪（项目 id ${zeroPid}）`)
    await jreq('PUT', '/api/v1/budget', { projects: { [String(zeroPid)]: { total: 100 } }, alertRatio: 0 })
    await recordUsage({ projectId: zeroPid, kind: 'tts', quantity: 5_000, unit: 'char', unitPrice: null, meta: { probe: 'budget-alerts' } })
    await sleep(150)
    const skippedRows = await alertsViaApi(zeroPid)
    const control = await jreq('POST', '/api/v1/budget/check-alerts', { project_id: zeroPid })
    const controlRows = await alertsViaApi(zeroPid)
    check(
      skippedRows.length === 0 && control.status === 200 && controlRows.length === 1,
      `阈值 0 的项目只写未计价用量时无告警，同配置手动补查立即写 1 行（自动 ${skippedRows.length} 条 / 对照组 ${controlRows.length} 条）`,
    )

    const rejectsBefore = rejects
    await sqlite.execute('ALTER TABLE budget_alerts RENAME TO probe_hidden_budget_alerts')
    try {
      let readable = true
      try {
        await db.select({ id: budgetAlerts.id }).from(budgetAlerts).limit(1)
      } catch {
        readable = false
      }
      check(!readable, '故障夹具确实生效：告警表在本段期内不可读（改名成功，不是静默没执行）')
      await recordUsage({ projectId: zeroPid, kind: 'image', quantity: 1, unit: 'image', unitPrice: 2, meta: { probe: 'budget-alerts' } })
      const faultRows = await db.select({ cost: usageRecords.cost }).from(usageRecords).where(eq(usageRecords.projectId, zeroPid))
      check(
        faultRows.length === 2 && near(faultRows[1]?.cost, 2),
        `告警链故障时业务写入照常落库且计价完整（用量 ${faultRows.length} 行 / 末行 cost ${faultRows[1]?.cost}）`,
      )
      await sleep(200)
      const alertFails = warns.filter((w) => w.includes('预算告警检查失败') && w.includes('"scope":"usage"')).length
      const writeFails = warns.filter((w) => w.includes('用量记录失败')).length
      check(
        alertFails >= 1 && writeFails === 0,
        `失败面只落在告警链：warn 中「预算告警检查失败」${alertFails} 条、「用量记录失败」${writeFails} 条`,
      )
      check(rejects === rejectsBefore, `后台检查失败未冒泡成未处理拒绝（本段新增 ${rejects - rejectsBefore} 条）`)
    } finally {
      await sqlite.execute('ALTER TABLE probe_hidden_budget_alerts RENAME TO budget_alerts')
    }
    const back = await jreq('POST', '/api/v1/budget/check-alerts', { project_id: zeroPid })
    const finalRows = await alertsViaApi(zeroPid)
    check(
      back.status === 200 && finalRows.length === 1,
      `表恢复后手动补查继续可用，故障期的缺口受 24h 去抖不双写（状态 ${back.status} / 告警 ${finalRows.length} 条）`,
    )
  }

  // ---------------- section: panel ----------------
  const sectionPanel = async (): Promise<void> => {
    const { createRequire } = await import('node:module')
    const requireWeb = createRequire(join(REPO_ROOT, 'apps/web/package.json'))
    const vue = requireWeb('vue')
    const { parse, compileScript } = requireWeb('vue/compiler-sfc')
    const ts = requireWeb('typescript')
    const file = join(REPO_ROOT, 'apps/web/src/views/stats/BudgetPanel.vue')
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    const compiled = ts.transpileModule(compileScript(descriptor, { id: 'budget-alerts-panel' }).content, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText

    // 后端读数夹具：告警列表会长新行，等价于「用量咽喉刚写出了第二条告警」
    const mkAlert = (n: number): Record<string, unknown> => ({
      id: n, scope: 'project', scopeId: 1, kind: 'total', budget: 100, spent: 80 + n, ratio: 0.8 + n / 100, createdAt: Date.now(),
    })
    let alertRows: Array<Record<string, unknown>> = [mkAlert(1)]
    let failNextOverview = false
    const loadingAtAlertCall: Array<boolean | undefined> = []
    const budgetApi = {
      overview: async (): Promise<unknown> => {
        if (failNextOverview) {
          failNextOverview = false
          throw new Error('后端不可达')
        }
        return { config: { projects: { '1': { total: 100 } }, alertRatio: 0.8 }, projects: [], global: { monthly: null } }
      },
      alerts: async (): Promise<{ items: Array<Record<string, unknown>> }> => {
        loadingAtAlertCall.push(ui?.loading?.value)
        return { items: alertRows.slice() }
      },
      save: async (): Promise<unknown> => ({}),
    }
    const projectApi = { list: async (): Promise<{ items: unknown[] }> => ({ items: [] }) }

    const mounted: Array<() => void> = []
    const disposed: Array<() => void> = []
    const timers: Array<{ id: number; fn: () => void; ms: number }> = []
    const live = new Set<number>()
    const listeners: Array<{ ev: string; fn: () => void }> = []
    const fakeDoc = {
      hidden: false,
      addEventListener: (ev: string, fn: () => void): void => {
        listeners.push({ ev, fn })
      },
      removeEventListener: (ev: string, fn: () => void): void => {
        const i = listeners.findIndex((l) => l.ev === ev && l.fn === fn)
        if (i >= 0) listeners.splice(i, 1)
      },
    }
    const prev = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, document: (globalThis as any).document }
    let nextTimerId = 1
    let ui: any = null
    ;(globalThis as any).setInterval = (fn: () => void, ms: number): number => {
      const id = nextTimerId++
      live.add(id)
      timers.push({ id, fn, ms })
      return id
    }
    ;(globalThis as any).clearInterval = (id: number): void => {
      live.delete(id)
    }
    ;(globalThis as any).document = fakeDoc
    const scope = vue.effectScope()
    try {
      const exportsObj: { default?: { setup: (props: unknown, ctx: unknown) => any } } = {}
      // 面板脚本已上提为同名 composable（≤800 行红线拆分），这里按同一套假依赖把它取回来，
      // 否则 setup 只剩解构、轮询行为就钉不到实现上。
      function fakeRequire(id: string): any {
        if (id === 'vue') {
          return { ...vue, onMounted: (fn: () => void) => mounted.push(fn), onBeforeUnmount: (fn: () => void) => disposed.push(fn) }
        }
        if (id.endsWith('.vue')) return { default: {} }
        if (id.endsWith('/api')) return { budgetApi, projectApi }
        if (id.endsWith('/format')) return { fmtCost: (n: number) => `${n}`, fmtTime: () => '' }
        if (id.endsWith('/use-budget-panel')) {
          const tsFile = join(dirname(file), 'use-budget-panel.ts')
          const js = ts.transpileModule(readFileSync(tsFile, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
          }).outputText
          const local: Record<string, unknown> = {}
          new Function('require', 'exports', js)(fakeRequire, local)
          return local
        }
        // 归属标签（哨兵项目 → 「无项目归属」）收在 lib 单点真源里，这里装载真实模块而不是给桩：
        // 桩会让面板判据钉在被伪造的标签函数上，跨包键名漂移就没人拦了。
        if (id.endsWith('/usage-scope')) {
          const libFile = join(dirname(file), '..', '..', 'lib', 'usage-scope.ts')
          const libJs = ts.transpileModule(readFileSync(libFile, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
          }).outputText
          const libLocal: Record<string, unknown> = {}
          new Function('require', 'exports', libJs)(fakeRequire, libLocal)
          return libLocal
        }
        throw new Error(`面板意外依赖：${id}`)
      }
      new Function('require', 'exports', compiled)(fakeRequire, exportsObj)
      ui = scope.run(() => exportsObj.default!.setup({}, { expose: (): void => {} }))
      for (const fn of mounted) fn()
      await sleep(5)
      // 标签真源三态直接调用真实模块（不用桩）：无主桶给人读标签、真实项目优先用名称、缺名称才回落编号。
      const labelMod = fakeRequire('/usage-scope')
      check(
        labelMod.projectUsageLabel(-1, true) === labelMod.UNATTRIBUTED_USAGE_LABEL &&
          labelMod.projectUsageLabel(String(labelMod.RESERVED_USAGE_PROJECT_ID), undefined) === labelMod.UNATTRIBUTED_USAGE_LABEL,
        `无主桶无论按标记还是按哨兵键判定都走归属标签，不出现负编号（实得 ${labelMod.projectUsageLabel(-1, true)} / ${labelMod.projectUsageLabel('-1')}）`,
      )
      check(
        labelMod.projectUsageLabel('7', false, '赛事口播') === '赛事口播' &&
          labelMod.projectUsageLabel('7', false) === '项目 #7' &&
          labelMod.projectUsageLabel('7', false, '   ') === '项目 #7',
        `真实项目行优先显示项目名，名称缺失或空白才回落编号（实得 ${labelMod.projectUsageLabel('7', false, '赛事口播')} / ${labelMod.projectUsageLabel('7', false)} / ${labelMod.projectUsageLabel('7', false, '   ')}）`,
      )
      // 名称优先级链（真模块执行）：服务端带名压过清单映射；空串/空白不许当有效名直通界面
      check(
        labelMod.pickUsageProjectName('服务端名', '清单名') === '服务端名' &&
          labelMod.pickUsageProjectName('   ', '清单名') === '清单名' &&
          labelMod.pickUsageProjectName('', null) === undefined &&
          labelMod.pickUsageProjectName(null, '  ') === undefined,
        `服务端名 > 本地清单映射 > undefined 回落编号，空串/空白一律按无名字处理（实得 ${labelMod.pickUsageProjectName('   ', '清单名')} / ${labelMod.pickUsageProjectName('', null)}）`,
      )
      check(
        labelMod.projectUsageLabel('7', false, labelMod.pickUsageProjectName('  ', null)) === '项目 #7',
        '链与标签真源串起来后空白名仍出编号回落，界面不可能渲染出空标签（实得「' + labelMod.projectUsageLabel('7', false, labelMod.pickUsageProjectName('  ', null)) + '」）',
      )
      check(
        ui?.loading?.value === false && ui?.alerts?.value?.length === 1 && timers.length === 1,
        `挂载即完成首帧读数并注册低频轮询（告警 ${ui?.alerts?.value?.length} 条 / 定时器 ${timers.length} 个 / 周期 ${timers[0]?.ms}ms）`,
      )
      check(
        timers[0]?.ms === 60_000,
        `轮询周期钉在分钟级（实测 ${timers[0]?.ms}ms）：告警是分钟级时效，改成秒级会把跨项目看板变成高频打点`,
      )

      alertRows = [...alertRows, mkAlert(2)]
      timers[0]?.fn()
      await sleep(5)
      check(
        ui?.alerts?.value?.length === 2 && loadingAtAlertCall[1] === false,
        `不刷新页面、只等下一个轮询周期，新告警即进入面板且后台读数发生在非加载态（告警 ${ui?.alerts?.value?.length} 条 / 首帧与轮询的加载标记 ${JSON.stringify(loadingAtAlertCall.slice(0, 2))}）`,
      )

      ui.editing.value = true
      alertRows = [...alertRows, mkAlert(3)]
      timers[0]?.fn()
      await sleep(5)
      check(ui?.alerts?.value?.length === 2, '编辑预算草稿期间后台读数不覆盖面板当前内容（告警仍为 2 条）')
      ui.editing.value = false

      fakeDoc.hidden = true
      timers[0]?.fn()
      await sleep(5)
      const hiddenRead = ui?.alerts?.value?.length
      fakeDoc.hidden = false
      for (const l of listeners.filter((x) => x.ev === 'visibilitychange')) l.fn()
      await sleep(5)
      check(
        hiddenRead === 2 && ui?.alerts?.value?.length === 3,
        `页面隐藏时轮询不空转、回到页面立即补一次刷新（隐藏期 ${hiddenRead} 条 → 切回后 ${ui?.alerts?.value?.length} 条）`,
      )

      failNextOverview = true
      alertRows = [...alertRows, mkAlert(4)]
      timers[0]?.fn()
      await sleep(5)
      check(ui?.alerts?.value?.length === 3 && ui?.err?.value === '', `后台刷新失败时保留上一次读数且不弹错误条（告警仍 ${ui?.alerts?.value?.length} 条 / 错误文案「${ui?.err?.value}」）`)

      for (const fn of disposed) fn()
      check(live.size === 0 && listeners.length === 0, `卸载后定时器与可见性监听均已清理（存活定时器 ${live.size} 个 / 残留监听 ${listeners.length} 个）`)
    } finally {
      scope.stop()
      globalThis.setInterval = prev.setInterval
      globalThis.clearInterval = prev.clearInterval
      ;(globalThis as any).document = prev.document
    }
  }

  await runSections({
    log,
    title: '预算告警接通',
    checker,
    sections: SECTIONS,
    runners: { inventory: sectionInventory, throat: sectionThroat, resilience: sectionResilience, panel: sectionPanel },
    cleanup: () => {
      off()
      console.warn = origWarn
      process.off('unhandledRejection', onRejection)
      try {
        sqlite.close()
      } catch {
        /* 已关闭 */
      }
      envCleanup()
    },
  })
}

void main()
