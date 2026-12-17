/**
 * 门禁面板的取数时序与状态可见性。
 *
 * 要拦的改坏有两类：
 * - 阶段条由「本 run 有没有可校验产物」推导，跟「这个阶段跑过检查没有」是两件事。详情端点
 *   只承认后者：没有门禁行的阶段一律回 404。面板若在阶段没有门禁行时就去取详情，红字会把
 *   服务端给接口调用方的拒因原文摊在使用者面前——一次点击只剩一句读不通的话。
 *   这里先用真实路由把「可见但未检查」这一档钉成契约，再要求面板的取数函数在发请求前早退。
 * - 面板把 error.message 原样显示出来，所以这条 404 文案本身也要钉住：含中文、说清「这个阶段还没跑过
 *   门禁检查」，而不是只把一个资源名丢给人看。
 * - 阶段状态图标取了未在图标集登记的名字：图标渲染成空 svg，「尚未检查」在阶段条上没有任何可见标记。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, type Checker } from '../../probe-lib'
import { getSeededRunId, initDatabase } from './bootstrap'
import { test } from './helpers'

const webSource = (...parts: string[]): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', ...parts), 'utf8')

/** 取捕获组：把 matchAll 结果里的 `string | undefined` 收成 `string`。 */
function captured(match: RegExpExecArray, ...indexes: number[]): string[] {
  return indexes.map((i) => match[i]).filter((v): v is string => typeof v === 'string')
}

/** 响应体按记录取用，断言只碰少数几个字段。 */
async function jsonOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>
}

/** 图标集登记的名字（键在两空格缩进行首，值可能换行，故只按行首键名取）。 */
function registeredIcons(): Set<string> {
  const src = webSource('components', 'common', 'Icon.vue')
  return new Set([...src.matchAll(/^ {2}'?([a-z][a-z0-9_-]*)'?:/gm)].flatMap((m) => captured(m, 1)))
}

/** 面板里出现的全部图标名：静态属性、三元两个分支、状态映射的返回值。 */
function usedIcons(panelSrc: string): string[] {
  const staticNames = [...panelSrc.matchAll(/\sname="([a-z][a-z0-9_-]*)"/g)].flatMap((m) => captured(m, 1))
  const ternaryNames = [...panelSrc.matchAll(/:name="[^"]*?\?\s*'([a-z][a-z0-9_-]*)'\s*:\s*'([a-z][a-z0-9_-]*)'/g)].flatMap((m) => captured(m, 1, 2))
  const body = panelSrc.match(/function statusIcon\([\s\S]*?\n\}/)?.[0] ?? ''
  const mappedNames = [...body.matchAll(/return '([a-z][a-z0-9_-]*)'/g)].flatMap((m) => captured(m, 1))
  return [...staticNames, ...ternaryNames, ...mappedNames]
}

export async function runPanel(checker: Checker) {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  const { db } = await import('../../../src/db')
  const { qualityGates, qualityIssues } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { qualityGatesRoutes } = await import('../../../src/routes/quality-gates')
  const { Hono } = await import('hono')

  const app = new Hono()
  app.route('/', qualityGatesRoutes)
  const runId = await getSeededRunId()
  const clearRows = async () => {
    await db.delete(qualityIssues).where(eq(qualityIssues.runId, runId))
    await db.delete(qualityGates).where(eq(qualityGates.runId, runId))
  }

  await t('未跑过检查：列表把有产物的阶段列为可见，同一阶段详情按契约回 404（可见 ≠ 已有结论）', async () => {
    await clearRows()
    const list = await app.request(`/runs/${runId}/quality-gates?episodeIdx=0`)
    assert.equal(list.status, 200, `列表端点状态 ${list.status}`)
    const data = await jsonOf(list)
    assert.deepEqual(data['gates'], [], '一次检查都没跑时不该有任何门禁行')
    assert.deepEqual(data['applicableStages'], ['outline', 'dialogue'], `适用阶段应来自本 run 实际产物，实得 ${JSON.stringify(data['applicableStages'])}`)
    const detail = await app.request(`/runs/${runId}/quality-gates/outline?episodeIdx=0`)
    assert.equal(detail.status, 404, `无门禁行的阶段详情状态 ${detail.status}`)
    const err = (await jsonOf(detail))['error'] as { code?: string; message?: string } | undefined
    assert.equal(err?.code, 'not_found', `拒因代码 ${err?.code}`)
    assert.ok((err?.message ?? '').startsWith('阶段「outline」尚未出结论'), `拒因文案要指回「还没跑过门禁检查」这件事，实得：${JSON.stringify(err?.message)}`)
  })

  await t('跑过检查后同一阶段详情回 200（404 只表示尚未检查，不是阶段非法）', async () => {
    await clearRows()
    const trigger = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })
    assert.equal(trigger.status, 201, `触发状态 ${trigger.status}`)
    const detail = await app.request(`/runs/${runId}/quality-gates/outline?episodeIdx=0`)
    assert.equal(detail.status, 200, `检查后详情状态 ${detail.status}`)
    await clearRows()
  })

  const panelSrc = webSource('components', 'run', 'QualityGatePanel.vue')
  const loader = panelSrc.match(/async function loadStageIssues\([\s\S]*?\n\}/)?.[0] ?? ''
  const guardAt = loader.indexOf('gateForStage(')
  const fetchAt = loader.indexOf('qualityGatesApi.getStage(')

  await t('阶段详情只在已有门禁行时才取：取数函数在发请求前按门禁行早退', async () => {
    assert.ok(loader.length > 0, '未找到 loadStageIssues 函数体')
    assert.ok(guardAt >= 0, 'loadStageIssues 必须先看该阶段有没有门禁行')
    assert.ok(fetchAt >= 0, 'loadStageIssues 仍是唯一的详情取数点')
    assert.ok(guardAt < fetchAt, '早退必须排在发请求之前，否则注定 404 的请求照发')
    assert.equal((panelSrc.match(/qualityGatesApi\.getStage\(/g) ?? []).length, 1, '详情取数只允许一处调用，别处再调就是第二条未受闸的通道')
  })

  await t('未检查的阶段有中文说明，不把服务端机读文案当错误摊出来', async () => {
    assert.ok(/!selectedGate/.test(panelSrc), '面板要有「该阶段没有门禁行」的分支')
    assert.ok(/尚未检查[\s\S]{0,80}运行全部检查/.test(panelSrc), '未检查分支要指回「运行全部检查」这个动作，而不是只说没数据')
    assert.ok(!/stageIssues\.length === 0\s*&&\s*gates\.length > 0/.test(panelSrc), '「无问题」占位要按本阶段的门禁行判定，不能拿全量门禁列表非空当替身')
  })

  await t('面板用到的图标名都在图标集里登记（未登记的名字渲染成空 svg）', async () => {
    const known = registeredIcons()
    const unknown = [...new Set(usedIcons(panelSrc))].filter((n) => !known.has(n))
    assert.deepEqual(unknown, [], `未登记的图标名：${unknown.join(', ')}`)
  })
}
