/**
 * 图像实例路由探针
 *   cd apps/server && npx tsx scripts/probe-image-routing.ts [--section=selection|gate]
 *
 * 主题：同一协议行（openai_image）同时挂多个网关实例时，模板显式钉下的图像型号必须路由到
 * 声明该型号的实例；没有任何实例声明时在跑前拦截，而不是把型号发给不认它的网关等供应商 400。
 * 隔离：临时库 + 真实 api_configs 行 + 真实适配层；fetch 全程打桩，零外发。
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('image-routing')

const SECTIONS = ['selection', 'gate'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-image-routing')
const checker = makeChecker(log)
const check = checker.check

const originalFetch = globalThis.fetch
let blocked = 0
globalThis.fetch = (async () => {
  blocked += 1
  throw new Error('路由探针禁止真实外发')
}) as typeof fetch

const MODEL = 'google/gemini-nano-banana-2.1'

interface Seed {
  defaultId: number
  gatewayId: number
}

let seeded: Promise<Seed> | null = null

/** 两条同协议行实例：默认档落在不声明 MODEL 的主机，次档落在声明 MODEL 的网关主机 */
function seed(): Promise<Seed> {
  seeded ??= (async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs } = await import('../src/db/schema')
    const { writeSecret } = await import('../src/services/secrets')
    await initDb()
    const keyRef = 'probe:image-routing'
    writeSecret(keyRef, 'probe-key')
    const now = Date.now()
    const rows = await db
      .insert(apiConfigs)
      .values([
        {
          name: '探针 SiliconFlow 默认档', serviceType: 'image', providerKey: 'openai_image',
          baseUrl: 'https://api.siliconflow.cn/v1', model: 'Tongyi-MAI/Z-Image-Turbo', apiKeyRef: keyRef,
          isDefault: 1, isActive: 1, priority: 0, createdAt: now, updatedAt: now,
        },
        {
          name: '探针 Pollinations 次档', serviceType: 'image', providerKey: 'openai_image',
          baseUrl: 'https://gen.pollinations.ai/v1', model: 'black-forest-labs/flux.1-schnell', apiKeyRef: keyRef,
          isDefault: 0, isActive: 1, priority: 0, createdAt: now, updatedAt: now,
        },
      ])
      .returning({ id: apiConfigs.id })
    return { defaultId: rows[0]!.id, gatewayId: rows[1]!.id }
  })()
  return seeded
}

await runSections({
  log,
  title: 'image-routing',
  checker,
  sections: SECTIONS,
  runners: {
    selection: async () => {
      const { buildImageRequest } = await import('../src/adapters/provider')
      const s = await seed()
      const explicit = await buildImageRequest({ prompt: '首帧', provider: 'openai_image', model: MODEL, size: '1024x1536' })
      check(
        explicit.request.baseUrl.includes('gen.pollinations.ai'),
        `显式钉型号路由到声明该型号的网关（实际 ${explicit.request.baseUrl}）`,
      )
      check(explicit.request.model === MODEL, `显式钉型号原样透传请求体 model（实际 ${explicit.request.model}）`)

      const plain = await buildImageRequest({ prompt: '首帧', provider: 'openai_image', size: '1024x1536' })
      check(
        plain.request.baseUrl.includes('api.siliconflow.cn'),
        `未显式指定型号仍走默认档（实际 ${plain.request.baseUrl}）`,
      )

      const ownModel = await buildImageRequest({ prompt: '首帧', provider: 'openai_image', model: 'Tongyi-MAI/Z-Image-Turbo' })
      check(
        ownModel.request.baseUrl.includes('api.siliconflow.cn'),
        `型号命中实例自身配置时不跨网关改道（实际 ${ownModel.request.baseUrl}）`,
      )

      const unknown = await buildImageRequest({ prompt: '首帧', provider: 'openai_image', model: 'my-lab/custom-relay-model' })
      check(
        unknown.request.baseUrl.includes('api.siliconflow.cn'),
        `目录未登记型号回落默认档（未核实不猜，实际 ${unknown.request.baseUrl}）`,
      )

      const pinned = await buildImageRequest({
        prompt: '首帧', provider: 'openai_image', model: MODEL, pin: { configId: s.defaultId },
      })
      check(
        pinned.request.baseUrl.includes('api.siliconflow.cn'),
        `调用方显式钉实例优先于型号择优（实际 ${pinned.request.baseUrl}）`,
      )
      check(blocked === 0, `择优全程零外发（未拦截出线 ${blocked} 次）`)
    },

    gate: async () => {
      const { db } = await import('../src/db')
      const { apiConfigs, genTasks, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { resolveImageCaps } = await import('../src/services/image-caps')
      const { runAiImage } = await import('../src/pipeline/actions/ai-image')
      const s = await seed()
      await db.update(apiConfigs).set({ isActive: 0 }).where(eq(apiConfigs.id, s.gatewayId))

      const caps = await resolveImageCaps('openai_image', MODEL)
      check(
        typeof caps.routingError === 'string' && caps.routingError.includes('gen.pollinations.ai'),
        `目录型号无声明实例时给出跑前错误并点名声明网关（实际：${String(caps.routingError).slice(0, 100)}）`,
      )
      const unknownCaps = await resolveImageCaps('openai_image', 'my-lab/custom-relay-model')
      check(unknownCaps.routingError === null, '目录未登记型号不拦截（未核实按通道尝试）')
      const inheritCaps = await resolveImageCaps('openai_image', undefined)
      check(inheritCaps.routingError === null, '未显式指定型号不拦截（实例缺省型号自证可达）')

      const now = Date.now()
      const project = (await db.insert(projects).values({ name: '图像路由闸探针', createdAt: now, updatedAt: now }).returning())[0]!
      const run = (
        await db
          .insert(pipelineRuns)
          .values({ projectId: project.id, templateKey: 'match-day-brief', chainKind: 'route', input: JSON.stringify({}), createdAt: now, updatedAt: now })
          .returning()
      )[0]!
      const step = (
        await db
          .insert(pipelineSteps)
          .values({ runId: run.id, seq: 0, stepKey: 'frames', actionKey: 'ai_image', createdAt: now, updatedAt: now })
          .returning()
      )[0]!
      const shots = JSON.stringify([{ id: 'S1', duration: 5, image_prompt: 'a red apple on a white table' }])
      let gateError = ''
      try {
        await runAiImage({
          run, step, template: { key: 'match-day-brief' } as never,
          def: { key: 'frames', action: 'ai_image', title: '首帧出图', inputs: {}, params: {}, batch: { field: 'shots', maxConcurrent: 1, retry: 0 } },
          input: {},
          settings: { image: { provider: 'openai_image', model: MODEL, size: '1024x1536' } },
          log: () => {},
          assetIdsOf: (key) => (key === 'shots' ? [1] : []),
          readText: async () => shots,
          pathOf: async () => '',
          assetsOf: async () => [],
        })
      } catch (err) {
        gateError = err instanceof Error ? err.message : String(err)
      }
      check(
        gateError.includes('gen.pollinations.ai') && gateError.includes(MODEL),
        `出图动作在入队前拦截并点名型号与声明网关（实际：${gateError.slice(0, 140)}）`,
      )
      const tasks = await db.select().from(genTasks).where(eq(genTasks.stepId, step.id))
      check(tasks.length === 0, `跑前闸先于任务入队：零 gen_tasks 行（实际 ${tasks.length}）`)
      check(blocked === 0, `拦截路径零外发（未拦截出线 ${blocked} 次）`)
    },
  },
  cleanup: () => {
    globalThis.fetch = originalFetch
    cleanup()
  },
})
