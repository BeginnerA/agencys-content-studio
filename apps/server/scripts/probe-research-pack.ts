/**
 * 材料准备探针（赛事口播的「手动素材 / 自动联网」双模式）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-research-pack.ts
 *
 * 判据：
 *   ① 纯函数：方言判定（三家主机 + 未知主机）、显式覆盖、素材合并的分隔与来源标注、
 *      检索文档的「来源」段落、检索提示词的必填字段校验；
 *   ② 手动模式：多份素材合并为一份汇编，内容与文件名都在，零网络调用；
 *   ③ 自动模式：请求体带检索字段（智谱 tools.web_search），响应顶层 web_search 归一为来源，
 *      落「检索材料」与「来源.json」两件产物；
 *   ④ 失败即抛：缺赛事、缺素材、无来源引用一律报错，不出无来源材料（不静默降级）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('research', { bridge: ['prompts'] })

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-research-pack')
const checker: Checker = makeChecker(log)
const check = checker.check

const ZHIPU_RESPONSE = {
  choices: [{ message: { content: '佛罗伦萨近 6 轮主场 4 胜 1 平 1 负。' }, finish_reason: 'stop' }],
  web_search: [{ link: 'https://example.com/a', title: '意甲数据站', content: '主场战绩统计' }],
  usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
}

await runSections({
  log,
  title: 'RESEARCH',
  checker,
  cleanup,
  sections: ['pure', 'manual', 'auto'],
  runners: {
    pure: async () => {
      const mod = await import('../src/pipeline/actions/research')
      const { detectSearchVendor, resolveSearchVendor, mergeMaterials, composeResearchDoc, buildResearchUserPrompt } =
        mod as unknown as {
          detectSearchVendor?: (baseUrl: string) => string | null
          resolveSearchVendor?: (param: unknown, baseUrl: string) => string
          mergeMaterials?: (sections: Array<{ name: string; text: string }>) => string
          composeResearchDoc?: (facts: string, citations: Array<{ url: string; title?: string; snippet?: string }>) => string
          buildResearchUserPrompt?: (tpl: string, vars: { match: string; publishDate?: string; characterName?: string }) => string
        }
      check(typeof detectSearchVendor === 'function' && typeof mergeMaterials === 'function' && typeof composeResearchDoc === 'function' && typeof buildResearchUserPrompt === 'function' && typeof resolveSearchVendor === 'function', '材料准备模块导出五个纯函数')
      if (
        typeof detectSearchVendor !== 'function' ||
        typeof resolveSearchVendor !== 'function' ||
        typeof mergeMaterials !== 'function' ||
        typeof composeResearchDoc !== 'function' ||
        typeof buildResearchUserPrompt !== 'function'
      ) return

      check(detectSearchVendor('https://open.bigmodel.cn/api/paas/v4') === 'zhipu', 'bigmodel.cn → 智谱方言')
      check(detectSearchVendor('https://dashscope.aliyuncs.com/compatible-mode/v1') === 'dashscope', 'dashscope.aliyuncs.com → 百炼方言')
      check(detectSearchVendor('https://api.openai.com/v1') === 'openai', 'api.openai.com → OpenAI 方言')
      check(detectSearchVendor('https://api.deepseek.com/v1') === null, '普通兼容网关 → 判不出（null）')
      check(detectSearchVendor('not a url') === null, '非法 URL → null')

      const resolved = resolveSearchVendor('auto', 'https://open.bigmodel.cn/api/paas/v4')
      check(resolved === 'zhipu', 'auto → 按主机判定')
      const explicit = resolveSearchVendor('dashscope', 'https://open.bigmodel.cn/api/paas/v4')
      check(explicit === 'dashscope', '显式方言覆盖主机判定')
      let listThrown = false
      try {
        resolveSearchVendor('auto', 'https://api.deepseek.com/v1')
      } catch (e) {
        listThrown = String((e as Error).message).includes('search_vendor') && String((e as Error).message).includes('zhipu')
      }
      check(listThrown, '未知主机 → 报错并点名 search_vendor 与三方言')
      let badThrown = false
      try {
        resolveSearchVendor('bing', 'https://api.openai.com/v1')
      } catch {
        badThrown = true
      }
      check(badThrown, '显式方言非法 → 抛错')

      const merged = mergeMaterials([
        { name: 'a.md', text: '事实一' },
        { name: 'b.txt', text: '事实二' },
      ])
      check(merged.includes('a.md') && merged.includes('b.txt') && merged.includes('事实一') && merged.includes('事实二'), '素材合并保留文件名与正文')
      check(merged.includes('---'), '素材之间带分隔线')
      let emptyMerge = false
      try {
        mergeMaterials([])
      } catch {
        emptyMerge = true
      }
      check(emptyMerge, '零素材合并 → 抛错（不产出空汇编）')

      const doc = composeResearchDoc(' 事实甲 [1] ', [
        { url: 'https://example.com/a', title: '来源 A' },
        { url: 'https://example.com/b' },
      ])
      check(doc.includes('事实甲') && doc.includes('## 来源'), '检索文档含事实与来源段')
      check(doc.includes('[来源 A](https://example.com/a)') && doc.includes('(https://example.com/b)'), '来源写成 markdown 链接（缺标题仍保留 URL）')
      check(!composeResearchDoc('事实乙', []).includes('## 来源'), '无来源 → 不渲染来源段')

      const prompt = buildResearchUserPrompt('提示词模板：测试', { match: '意甲 佛罗伦萨 vs 卡利亚里', publishDate: '2026-12-10', characterName: '主播' })
      check(prompt.includes('意甲 佛罗伦萨 vs 卡利亚里') && prompt.includes('2026-12-10') && prompt.includes('主播'), '检索提示词带上赛事/日期/人物')
      let noMatch = false
      try {
        buildResearchUserPrompt('提示词模板：测试', { match: '  ' })
      } catch {
        noMatch = true
      }
      check(noMatch, '赛事为空 → 抛错')
    },
    manual: async () => {
      const { db, initDb } = await import('../src/db')
      await initDb()
      const { pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { writeTextAsset, readTextAsset } = await import('../src/services/storage')
      const { packMaterials } = await import('../src/pipeline/actions/research')
      const T0 = 1_800_000_000_000
      const [proj] = await db.insert(projects).values({ name: 'research-manual', genre: 'other', templateKey: 'x', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: proj!.id, templateKey: 'x', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 }).returning()
      const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'research', actionKey: 'research', status: 'running', createdAt: T0, updatedAt: T0 }).returning()
      const a1 = await writeTextAsset(proj!.id, { name: '首回合.md', content: '佛罗伦萨主场 2:1 取胜。', purpose: 'text', stepId: step!.id })
      const a2 = await writeTextAsset(proj!.id, { name: '伤停.txt', content: '卡利亚里两主力停赛。', purpose: 'text', stepId: step!.id })

      const logs: string[] = []
      const ctx = makeCtx({ projectId: proj!.id, runId: run!.id, stepId: step!.id, input: { materials: [a1.id, a2.id], data_mode: 'manual' }, log: (m) => logs.push(m) })
      const res = await packMaterials(ctx)
      check(res.assetIds.length === 1, '手动模式产出一份汇编资产')
      const text = await readTextAsset(res.assetIds[0]!)
      check(text.includes('首回合.md') && text.includes('佛罗伦萨主场 2:1 取胜。') && text.includes('伤停.txt') && text.includes('卡利亚里两主力停赛。'), '汇编含两份素材的文件名与正文')

      const emptyCtx = makeCtx({ projectId: proj!.id, runId: run!.id, stepId: step!.id, input: { data_mode: 'manual' }, log: () => {} })
      let thrown = false
      try {
        await packMaterials(emptyCtx)
      } catch (e) {
        thrown = String((e as Error).message).includes('input.materials') && String((e as Error).message).includes('为空')
      }
      check(thrown, '手动模式零素材 → 报错点名 input.materials 为空（区别于全非文本）')
    },
    auto: async () => {
      const { db, initDb } = await import('../src/db')
      await initDb()
      const { pipelineRuns, pipelineSteps, projects, assets } = await import('../src/db/schema')
      const { readTextAsset } = await import('../src/services/storage')
      const { webResearch, research } = await import('../src/pipeline/actions/research')
      const { eq } = await import('drizzle-orm')
      const T0 = 1_800_000_000_100
      const [proj] = await db.insert(projects).values({ name: 'research-auto', genre: 'other', templateKey: 'x', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: proj!.id, templateKey: 'x', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 }).returning()
      const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'research', actionKey: 'research', status: 'running', createdAt: T0, updatedAt: T0 }).returning()

      const endpoint = { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'probe-key', model: 'glm-4.6', providerKey: 'probe' }
      const calls: Array<{ url: string; body: Record<string, unknown> }> = []
      const realFetch = globalThis.fetch
      const stub = async (input: unknown, init?: { body?: string }): Promise<Response> => {
        calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
        return new Response(JSON.stringify(ZHIPU_RESPONSE), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      globalThis.fetch = stub as unknown as typeof fetch
      try {
        const ctx = makeCtx({
          projectId: proj!.id,
          runId: run!.id,
          stepId: step!.id,
          input: { data_mode: 'auto', match: '意甲 佛罗伦萨 vs 卡利亚里', publish_date: '2026-12-10', character_name: '主播' },
          log: () => {},
        })
        const res = await research(ctx, { endpointOverride: endpoint })
        check(calls.length === 1, '自动模式发一次检索对话')
        const tools = calls[0]!.body['tools'] as Array<{ type?: string }> | undefined
        check(Array.isArray(tools) && tools[0]?.type === 'web_search', '请求体带智谱 web_search 工具（方言生效）')
        check(res.assetIds.length === 2, '自动模式产出两份资产（材料 + 来源）')
        const doc = await readTextAsset(res.assetIds[0]!)
        check(doc.includes('佛罗伦萨近 6 轮主场') && doc.includes('## 来源') && doc.includes('https://example.com/a'), '材料含模型事实与来源链接')
        const [srcAsset] = await db.select().from(assets).where(eq(assets.id, res.assetIds[1]!))
        const src = JSON.parse(await readTextAsset(res.assetIds[1]!)) as { citations?: Array<{ url: string }>; vendor?: string }
        check(srcAsset?.purpose === 'research_sources', '来源资产 purpose=research_sources（可被发布/审片定位）')
        check(src.vendor === 'zhipu' && src.citations?.[0]?.url === 'https://example.com/a', '来源 JSON 记录方言与引用 URL')

        // 无来源 → 抛错
        const emptyStub = async (): Promise<Response> =>
          new Response(JSON.stringify({ choices: [{ message: { content: '无来源事实' } }], usage: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        globalThis.fetch = emptyStub as unknown as typeof fetch
        let noCite = false
        try {
          await webResearch(ctx, endpoint)
        } catch (e) {
          noCite = String((e as Error).message).includes('citations')
        }
        check(noCite, '无来源引用 → 抛错（拒绝无来源材料）')

        // 缺赛事 → 在发请求前失败
        const before = calls.length
        globalThis.fetch = stub as unknown as typeof fetch
        let noMatch = false
        const badCtx = makeCtx({ projectId: proj!.id, runId: run!.id, stepId: step!.id, input: { data_mode: 'auto' }, log: () => {} })
        try {
          await research(badCtx, { endpointOverride: endpoint })
        } catch (e) {
          noMatch = String((e as Error).message).includes('input.match')
        }
        check(noMatch, '缺赛事 → 报错点名 input.match')
        check(calls.length === before, '缺赛事在发请求之前失败（零计费）')
      } finally {
        globalThis.fetch = realFetch
      }
    },
  },
})

/** 最小 StepContext：只实现 action 实际用到的面（其余以抛错占位，误用即暴露） */
function makeCtx(opts: {
  projectId: number
  runId: number
  stepId: number
  input: Record<string, unknown>
  log: (msg: string) => void
}): import('../src/pipeline/context').StepContext {
  return {
    run: { id: opts.runId, projectId: opts.projectId, templateKey: 'x', input: '{}' },
    step: { id: opts.stepId, runId: opts.runId, stepKey: 'research', actionKey: 'research' },
    template: { defaults: {} },
    def: { key: 'research', action: 'research', params: { search_vendor: 'auto' } },
    input: opts.input,
    settings: { llm: {} },
    log: opts.log,
    assetIdsOf(key: string): number[] {
      const v = opts.input[key]
      if (v === undefined || v === null) return []
      return (Array.isArray(v) ? v : [v]).map(Number).filter((n) => Number.isInteger(n) && n > 0)
    },
    readText: async (id: number) => (await import('../src/services/storage')).readTextAsset(id),
    pathOf: async () => {
      throw new Error('probe ctx: pathOf 未实现')
    },
    assetsOf: async (ids: number[]) => {
      const { db } = await import('../src/db')
      const { assets } = await import('../src/db/schema')
      const { inArray } = await import('drizzle-orm')
      return db.select().from(assets).where(inArray(assets.id, ids))
    },
  } as unknown as import('../src/pipeline/context').StepContext
}