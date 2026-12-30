/**
 * 材料准备探针（赛事口播的「手动素材 / 自动联网」双模式）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-research-pack.ts
 *
 * 判据：
 *   ① 纯函数：方言判定（三家主机 + 未知主机）、显式覆盖、素材合并的分隔与来源标注、
 *      检索文档的「来源」段落、检索提示词的必填字段校验；
 *   ② 手动模式：多份素材合并为一份汇编，内容与文件名都在，零网络调用；
 *   ③ 自动模式：请求体带检索字段（智谱 tools.web_search），响应顶层 web_search 归一为来源，
 *      落「检索材料」与「来源.json」两件产物，来源 URL 另登记为网址资产（不进本步产物清单）；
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
  sections: ['pure', 'manual', 'capability', 'auto'],
  runners: {
    pure: async () => {
      const mod = await import('../src/pipeline/actions/research')
      const { resolveSearchVendor } = (await import('../src/services/llm')) as unknown as {
        resolveSearchVendor?: (param: unknown, endpoint: { providerKey: string; baseUrl: string }) => { vendor: string; notes: string }
      }
      const { mergeMaterials, composeResearchDoc, buildResearchUserPrompt } = mod as unknown as {
        mergeMaterials?: (sections: Array<{ name: string; text: string }>) => string
        composeResearchDoc?: (facts: string, citations: Array<{ url: string; title?: string; snippet?: string }>) => string
        buildResearchUserPrompt?: (tpl: string, vars: { match: string; publishDate?: string; characterName?: string }) => string
      }
      check(typeof resolveSearchVendor === 'function' && typeof mergeMaterials === 'function' && typeof composeResearchDoc === 'function' && typeof buildResearchUserPrompt === 'function', '材料准备与联网方言解析的纯函数都已导出（方言解析上收 services/llm，能力矩阵驱动）')
      if (
        typeof resolveSearchVendor !== 'function' ||
        typeof mergeMaterials !== 'function' ||
        typeof composeResearchDoc !== 'function' ||
        typeof buildResearchUserPrompt !== 'function'
      ) return

      const zhipu = resolveSearchVendor('auto', { providerKey: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' })
      check(zhipu.vendor === 'zhipu', 'auto + providerKey=zhipu → 智谱方言（矩阵驱动，不看域名）')
      const deepseek = resolveSearchVendor('auto', { providerKey: 'deepseek_llm', baseUrl: 'https://api.deepseek.com/v1' })
      check(deepseek.vendor === 'deepseek' && deepseek.notes.includes('deepseek-flash'), 'deepseek_llm → deepseek 方言并透出模型限制备注')
      const aliyun = resolveSearchVendor('auto', { providerKey: 'aliyun_bailian_llm', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
      check(aliyun.vendor === 'aliyun_responses', '百炼 → 改走 Responses 协议方言（compatible-mode 无来源）')
      let dsThrown = false
      try {
        resolveSearchVendor('auto', { providerKey: 'dashscope', baseUrl: 'x' })
      } catch (e) {
        dsThrown = String((e as Error).message).includes('aliyun_responses')
      }
      check(dsThrown, '旧 dashscope 键（无来源）→ 拒绝并指向 aliyun_responses')
      let ollamaThrown = false
      try {
        resolveSearchVendor('auto', { providerKey: 'ollama_llm', baseUrl: 'x' })
      } catch (e) {
        ollamaThrown = String((e as Error).message).includes('检索服务')
      }
      check(ollamaThrown, 'Ollama → 拒绝并提示自行接检索服务（可行动错误）')
      let minimaxThrown = false
      try {
        resolveSearchVendor('auto', { providerKey: 'minimax_llm', baseUrl: 'x' })
      } catch (e) {
        minimaxThrown = String((e as Error).message).includes('暂未启用') || String((e as Error).message).includes('Beta')
      }
      check(minimaxThrown, 'MiniMax → 拒绝并说明 Beta 未启用')
      let unknownThrown = false
      try {
        resolveSearchVendor('auto', { providerKey: 'whatever', baseUrl: 'x' })
      } catch (e) {
        unknownThrown = String((e as Error).message).includes('可选')
      }
      check(unknownThrown, '未知 providerKey → 拒绝并列出可选键')
      const explicit = resolveSearchVendor('google', { providerKey: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' })
      check(explicit.vendor === 'google', '显式方言覆盖矩阵判定')
      let badThrown = false
      try {
        resolveSearchVendor('bing', { providerKey: 'zhipu', baseUrl: 'x' })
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
      const [run] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: proj!.id, templateKey: 'x', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 }).returning()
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
    capability: async () => {
      const { db, initDb } = await import('../src/db')
      await initDb()
      const { apiConfigs } = await import('../src/db/schema')
      const { writeSecret } = await import('../src/services/secrets')
      const { resolveLlmEndpoint } = await import('../src/services/llm')
      writeSecret('probe-llm-key', 'probe-key')
      const T0 = 1_800_000_000_200
      await db.insert(apiConfigs).values([
        { providerKey: 'ollama_llm', name: '默认本地', serviceType: 'llm', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5', apiKeyRef: 'probe-llm-key', extra: '{}', pricing: '{}', priority: 0, isDefault: 1, isActive: 1, createdAt: T0, updatedAt: T0 },
        { providerKey: 'zhipu', name: '检索专用', serviceType: 'llm', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6', apiKeyRef: 'probe-llm-key', extra: '{}', pricing: '{}', priority: 0, isDefault: 0, isActive: 1, createdAt: T0, updatedAt: T0 },
      ])
      const def = await resolveLlmEndpoint()
      check(def.providerKey === 'ollama_llm', '缺省解析取默认实例')
      const sel = await resolveLlmEndpoint({ providerKey: 'zhipu' })
      check(sel.providerKey === 'zhipu' && sel.model === 'glm-4.6' && sel.apiKey === 'probe-key', 'llm_provider 指定实例 → 取该实例的端点/模型/密钥')
      let bad = false
      try {
        await resolveLlmEndpoint({ providerKey: 'nope' })
      } catch (e) {
        bad = String((e as Error).message).includes('ollama_llm')
      }
      check(bad, '指定不存在的实例 → 报错并列出可用键')
    },
    auto: async () => {
      const { db, initDb } = await import('../src/db')
      await initDb()
      const { pipelineRuns, pipelineSteps, projects, assets } = await import('../src/db/schema')
      const { readTextAsset } = await import('../src/services/storage')
      const { webResearch, research } = await import('../src/pipeline/actions/research')
      const { and, eq } = await import('drizzle-orm')
      const T0 = 1_800_000_000_100
      const [proj] = await db.insert(projects).values({ name: 'research-auto', genre: 'other', templateKey: 'x', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning()
      const [run] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: proj!.id, templateKey: 'x', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 }).returning()
      const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'research', actionKey: 'research', status: 'running', createdAt: T0, updatedAt: T0 }).returning()

      const endpoint = { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'probe-key', model: 'glm-4.6', providerKey: 'zhipu' }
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
          const msg = String((e as Error).message)
          noCite = msg.includes('citations') && msg.includes('响应顶层字段') && msg.includes('choices')
        }
        check(noCite, '无来源引用 → 抛错（拒绝无来源材料，并带出响应顶层字段便于定位）')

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

        // llm_provider：默认实例是 ollama（矩阵判不支持），指定 zhipu 实例后走通
        const defaultCtx = makeCtx({ projectId: proj!.id, runId: run!.id, stepId: step!.id, input: { data_mode: 'auto', match: '意甲 A vs B' }, log: () => {} })
        let defThrown = false
        try {
          await research(defaultCtx)
        } catch (e) {
          defThrown = String((e as Error).message).includes('检索服务') || String((e as Error).message).includes('Ollama')
        }
        check(defThrown, '默认实例不支持联网 → 发请求前报可行动错误')
        const selBefore = calls.length
        const selCtx = makeCtx({
          projectId: proj!.id,
          runId: run!.id,
          stepId: step!.id,
          input: { data_mode: 'auto', match: '意甲 A vs B' },
          log: () => {},
          params: { search_vendor: 'auto', llm_provider: 'zhipu' },
        })
        await research(selCtx)
        check(calls.length === selBefore + 1 && calls[calls.length - 1]!.body['model'] === 'glm-4.6', 'llm_provider 指定的实例被用于检索（模型取自该实例）')
        const linkRows = await db
          .select()
          .from(assets)
          .where(and(eq(assets.projectId, proj!.id), eq(assets.kind, 'link')))
        check(linkRows.length === 1, '检索来源登记成一条网址资产（同 URL 去重，不因多次调用重复入库）')
        const linkParams = JSON.parse(String(linkRows[0]?.params ?? '{}')) as { link?: { url?: string } }
        const linkTags = JSON.parse(String(linkRows[0]?.tags ?? '[]')) as string[]
        check(linkParams.link?.url === 'https://example.com/a', '网址资产带检索回原 URL')
        check(linkTags.includes('research'), '网址资产带 research 标签（来源可追溯到联网检索这一步）')
        check(linkRows.every((r) => !res.assetIds.includes(r.id)), '网址资产不进本步产物清单（下游把产物喂模型，链接无正文）')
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
  params?: Record<string, unknown>
}): import('../src/pipeline/context').StepContext {
  return {
    run: { id: opts.runId, projectId: opts.projectId, templateKey: 'x', input: '{}' },
    step: { id: opts.stepId, runId: opts.runId, stepKey: 'research', actionKey: 'research' },
    template: { defaults: {} },
    def: { key: 'research', action: 'research', params: opts.params ?? { search_vendor: 'auto' } },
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