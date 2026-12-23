/**
 * 趋势对比端点契约探针（/stats/compare 的两期口径）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-stats-compare.ts [--section=compare|defaults]
 *
 * 验的东西：「近 N 天 vs 上一周期」里上一周期必须真的是上一周期。
 *   - 本期与上期各自落在自己的时间窗内计数（运行数、完成率、成本、发布数与播放量）；
 *   - delta 三项等于两期手算差，不恒为 0；
 *   - 响应字段集合与键序保持不变（前端 ReviewPanel 直接按字段名取值）；
 *   - 另一侧：/stats/overview 与 buildOverview 默认调用仍是累计口径，不被对比窗口带跑。
 *
 * 隔离策略：isolatedEnv('stats-compare') 一次性临时库，夹具行按距今天数倒填时间戳，
 * 全部数值是探针自造的确定值，期望由夹具常量手算得出（不复用被测代码的算法）。
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('stats-compare')

const SECTIONS = ['compare', 'defaults'] as const

const DAY = 86_400_000
const DAYS = 30

/** 本期窗口内（距今 5 天） */
const CUR = 5 * DAY
/** 上一周期窗口内（距今 40 天，落在 [now-60d, now-30d) ） */
const PREV = 40 * DAY
/** 两个窗口之外（距今 80 天）——用来证明窗口真的在筛，而不是全表计数 */
const OLD = 80 * DAY

// ---- 夹具手算期望（改动前后都不变，全部由下面的插入语句直接决定） ----
const EXP = {
  curRuns: 3,
  curRate: 0.6667, // 2 completed / 3 终态
  prevRuns: 2,
  prevRate: 0.5, // 1 completed / 2 终态
  oldRuns: 1,
  curCost: 0.75,
  prevCost: 1,
  oldCost: 3,
  curPubs: 1,
  curViews: 100,
  curInteractions: 20, // likes 10 + comments 5 + favorites 3 + shares 2
  prevPubs: 2,
  prevViews: 60, // 40 + 20
  prevInteractions: 4, // 只有 likes:4 那条有互动产物
  oldPubs: 1,
}

const near = (a: unknown, b: number): boolean => typeof a === 'number' && Math.abs(a - b) < 1e-6

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-stats-compare')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const { app } = await import('../src/app')
  const { initDb } = await import('../src/db')
  await initDb()
  const { db } = await import('../src/db')
  const { pipelineRuns, projects, publications, usageRecords } = await import('../src/db/schema')

  const req = async (method: string, path: string): Promise<{ status: number; text: string; data: any }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await app.request('/api/v1' + path, { method })
    const text = await res.text()
    let data: any = null // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text)
    } catch {
      /* 非 JSON 响应保留原文 */
    }
    return { status: res.status, text, data }
  }

  const seed = async (): Promise<number> => {
    const t = Date.now()
    const pid = (
      await db
        .insert(projects)
        .values({
          name: '环比探针项目',
          genre: 'other',
          templateKey: 'probe-stats-compare',
          settings: '{}',
          tags: '[]',
          createdAt: t,
          updatedAt: t,
        })
        .returning()
    )[0]!.id

    const mkRun = async (status: string, at: number): Promise<void> => {
      await db.insert(pipelineRuns).values({
        chainKind: 'route',
        projectId: pid,
        templateKey: 'probe-stats-compare',
        status,
        input: '{}',
        createdAt: at,
        updatedAt: at,
        completedAt: at,
      })
    }
    const mkCost = async (cost: number, at: number): Promise<void> => {
      await db.insert(usageRecords).values({
        projectId: pid,
        kind: 'llm',
        quantity: 1,
        unit: 'tokens_in',
        unitPrice: cost,
        cost,
        currency: 'CNY',
        meta: '{}',
        createdAt: at,
      })
    }
    const mkPub = async (
      at: number,
      metrics: Record<string, number>,
      publishedAt: number | null,
    ): Promise<void> => {
      await db.insert(publications).values({
        projectId: pid,
        platform: 'douyin',
        url: `https://probe.example/${at}`,
        publishedAt,
        metrics: JSON.stringify(metrics),
        createdAt: at,
        updatedAt: at,
      })
    }

    // 本期：3 运行（2 成功 1 失败）/ 成本 0.5+0.25 / 1 发布（views 100）
    await mkRun('completed', t - CUR)
    await mkRun('completed', t - CUR + 1000)
    await mkRun('failed', t - CUR + 2000)
    await mkCost(0.5, t - CUR)
    await mkCost(0.25, t - CUR)
    await mkPub(t - CUR, { views: 100, likes: 10, comments: 5, favorites: 3, shares: 2 }, t - CUR + 60_000)

    // 上期：2 运行（1 成功 1 失败）/ 成本 1 / 2 发布（views 40+20，其中一条 publishedAt 缺失退回登记时间）
    await mkRun('completed', t - PREV)
    await mkRun('failed', t - PREV + 1000)
    await mkCost(1, t - PREV)
    await mkPub(t - PREV, { views: 40, likes: 4 }, t - PREV + 60_000)
    await mkPub(t - PREV + 2000, { views: 20 }, null)

    // 两期之外：1 运行 / 成本 3 / 1 发布 —— 出现在任何一期都说明窗口没生效
    await mkRun('completed', t - OLD)
    await mkCost(3, t - OLD)
    await mkPub(t - OLD, { views: 9999 }, t - OLD)
    return pid
  }

  const runners: Record<string, () => Promise<void>> = {
    compare: async () => {
      const pid = await seed()
      const res = await req('GET', `/stats/compare?days=${DAYS}&project_id=${pid}`)
      check(res.status === 200, `对比端点返回 200（实得 ${res.status}；${res.text.slice(0, 120)}）`)
      const body = res.data ?? {}
      const cur = body.current ?? {}
      const prev = body.previous ?? {}
      const delta = body.delta ?? {}

      // 形状闸：字段集合与键序逐位不变（前端按名取值，多删一个字段就是白屏）
      check(
        Object.keys(body).join(',') === 'days,current,previous,delta',
        `顶层键序不变（实得 ${Object.keys(body).join(',')}）`,
      )
      check(
        Object.keys(cur).join(',') === 'runs,cost,publications' &&
          Object.keys(prev).join(',') === 'runs,cost,publications',
        `两期对象键序不变（current ${Object.keys(cur).join('/')} previous ${Object.keys(prev).join('/')}）`,
      )
      check(
        Object.keys(cur.runs ?? {}).join(',') === 'total,byStatus,successRate' &&
          Object.keys(prev.runs ?? {}).join(',') === 'total,byStatus,successRate',
        `runs 键序不变（实得 ${Object.keys(cur.runs ?? {}).join(',')}）`,
      )
      check(
        Object.keys(cur.cost ?? {}).join(',') === 'total,last30d' &&
          Object.keys(prev.cost ?? {}).join(',') === 'total,last30d',
        `cost 键序不变（实得 ${Object.keys(cur.cost ?? {}).join(',')}）`,
      )
      check(
        Object.keys(cur.publications ?? {}).join(',') === 'total,views,interactions',
        `publications 键序不变（实得 ${Object.keys(cur.publications ?? {}).join(',')}）`,
      )
      check(
        Object.keys(delta).join(',') === 'runsTotal,costTotal,successRate',
        `delta 键序不变（实得 ${Object.keys(delta).join(',')}）`,
      )
      check(body.days === DAYS, `回显 days=${DAYS}（实得 ${body.days}）`)

      // 本期 = 距今 30 天窗口
      check(cur.runs?.total === EXP.curRuns, `本期运行数 ${EXP.curRuns}（实得 ${cur.runs?.total}）`)
      check(
        near(cur.runs?.successRate, EXP.curRate),
        `本期完成率 ${EXP.curRate}（实得 ${cur.runs?.successRate}）`,
      )
      check(near(cur.cost?.total, EXP.curCost), `本期成本 ${EXP.curCost}（实得 ${cur.cost?.total}）`)
      check(
        cur.publications?.total === EXP.curPubs && cur.publications?.views === EXP.curViews,
        `本期发布 ${EXP.curPubs} 条 / 播放 ${EXP.curViews}（实得 ${JSON.stringify(cur.publications)}）`,
      )
      check(
        cur.publications?.interactions === EXP.curInteractions,
        `本期互动 ${EXP.curInteractions}（实得 ${cur.publications?.interactions}）`,
      )

      // 上期 = 再往前 30 天，必须是上一周期的数，不是本期副本
      check(prev.runs?.total === EXP.prevRuns, `上期运行数 ${EXP.prevRuns}（实得 ${prev.runs?.total}）`)
      check(
        near(prev.runs?.successRate, EXP.prevRate),
        `上期完成率 ${EXP.prevRate}（实得 ${prev.runs?.successRate}）`,
      )
      check(near(prev.cost?.total, EXP.prevCost), `上期成本 ${EXP.prevCost}（实得 ${prev.cost?.total}）`)
      check(
        prev.publications?.total === EXP.prevPubs && prev.publications?.views === EXP.prevViews,
        `上期发布 ${EXP.prevPubs} 条 / 播放 ${EXP.prevViews}（实得 ${JSON.stringify(prev.publications)}）`,
      )
      check(
        prev.publications?.interactions === EXP.prevInteractions,
        `上期互动 ${EXP.prevInteractions}（实得 ${prev.publications?.interactions}）`,
      )
      check(
        prev.runs?.total !== cur.runs?.total,
        `上期运行数与本期不同（两期同值即窗口没生效：${prev.runs?.total} vs ${cur.runs?.total}）`,
      )
      check(
        (prev.runs?.byStatus?.completed ?? 0) === 1 && (prev.runs?.byStatus?.failed ?? 0) === 1,
        `上期 byStatus 只含上一周期（期望 completed 1 / failed 1，实得 ${JSON.stringify(prev.runs?.byStatus)}）`,
      )

      // delta 三项 = 手算两期差
      check(
        delta.runsTotal === EXP.curRuns - EXP.prevRuns,
        `delta.runsTotal = ${EXP.curRuns - EXP.prevRuns}（实得 ${delta.runsTotal}）`,
      )
      check(near(delta.costTotal, EXP.curCost - EXP.prevCost), `delta.costTotal = -0.25（实得 ${delta.costTotal}）`)
      check(
        near(delta.successRate, EXP.curRate - EXP.prevRate),
        `delta.successRate = 0.1667（实得 ${delta.successRate}）`,
      )
      check(
        !(delta.runsTotal === 0 && delta.successRate === 0 && delta.costTotal === 0),
        `delta 不是恒零三件套（实得 ${JSON.stringify(delta)}）`,
      )
    },

    defaults: async () => {
      const t = Date.now()
      const pid = (
        await db
          .insert(projects)
          .values({
            name: '累计口径项目',
            genre: 'other',
            templateKey: 'probe-stats-compare',
            settings: '{}',
            tags: '[]',
            createdAt: t,
            updatedAt: t,
          })
          .returning()
      )[0]!.id
      for (const [status, at] of [
        ['completed', t - CUR],
        ['failed', t - PREV],
        ['completed', t - OLD],
      ] as Array<[string, number]>) {
        await db.insert(pipelineRuns).values({
          chainKind: 'route',
          projectId: pid,
          templateKey: 'probe-stats-compare',
          status,
          input: '{}',
          createdAt: at,
          updatedAt: at,
          completedAt: at,
        })
      }
      await db.insert(usageRecords).values({
        projectId: pid,
        kind: 'image',
        quantity: 1,
        unit: 'image',
        unitPrice: 0.4,
        cost: 0.4,
        currency: 'CNY',
        meta: '{}',
        createdAt: t - OLD,
      })
      await db.insert(publications).values({
        projectId: pid,
        platform: 'bilibili',
        metrics: '{"views":7}',
        createdAt: t - OLD,
        updatedAt: t - OLD,
      })

      const ov = await req('GET', `/stats/overview?project_id=${pid}&days=${DAYS}`)
      const o = ov.data ?? {}
      check(ov.status === 200, `概览端点返回 200（实得 ${ov.status}）`)
      check(
        o.runs?.total === 3 && (o.runs?.byStatus?.completed ?? 0) === 2,
        `概览运行数仍是全时间 3 条（实得 ${JSON.stringify(o.runs?.byStatus)}）`,
      )
      check(near(o.cost?.total, 0.4), `概览成本合计含窗口外记录（期望 0.4，实得 ${o.cost?.total}）`)
      check(o.publications?.total === 1, `概览发布数含窗口外记录（期望 1，实得 ${o.publications?.total}）`)
      check(
        Array.isArray(o.activity) && o.activity.length === DAYS,
        `概览活跃度按 days 补零（期望 ${DAYS} 天，实得 ${o.activity?.length}）`,
      )

      const { buildOverview } = await import('../src/services/stats')
      const direct = await buildOverview({ projectId: pid, days: DAYS })
      check(
        direct.runs.total === 3 && near(direct.runs.successRate, EXP.curRate),
        `buildOverview 默认调用与概览端点同口径（实得 ${direct.runs.total} / ${direct.runs.successRate}；完成率期望 ${EXP.curRate}）`,
      )
    },
  }

  await runSections({ log, title: 'Stats-Compare', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
