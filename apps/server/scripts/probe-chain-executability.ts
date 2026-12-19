/**
 * 链路可执行性探针
 *   cd apps/server && npx tsx scripts/probe-chain-executability.ts [--section=model|template|preflight|config-gate]
 *
 * 主题（治本验收）：
 *  - model：型号可执行性单一真源（适配器型号族守卫 + 退场表 + 适配器在册）
 *  - template：出厂模板不再钉供应商；validateTemplateText 拒绝 defaults.<channel>.provider
 *  - preflight：建 run 咽喉（createRunRow + HTTP 建 run）与续跑前预检对脏默认实例当场拒绝；
 *    在 AI 配置把默认视频实例切到可执行实例后同一链路通过（默认切换真正生效）
 *  - config-gate：POST/PUT api-configs 拒绝适配器不支持的型号族（model_unsupported），
 *    退场型号仍 model_retired；列表视图透出 executability
 *
 * 隔离：临时库 + 真实模板目录桥接（只读）；零外发（fetch 全程打桩）。
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'

// 不桥接模板目录：本探针自建的最小模板写在隔离工作区，避免污染真实仓库；出厂模板校验直读真实目录
const { cleanup } = isolatedEnv('chain-executability')

const SECTIONS = ['model', 'template', 'preflight', 'config-gate'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-chain-executability')
const checker = makeChecker(log)
const check = checker.check

const originalFetch = globalThis.fetch
let egress = 0
globalThis.fetch = (async () => {
  egress += 1
  throw new Error('链路可执行性探针禁止真实外发')
}) as typeof fetch

const REPO_TEMPLATES_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'workspace', 'templates')

const CK = 'probe-chain-key'

interface Seeded {
  projectId: number
  dirtyVideoId: number
  cleanVideoId: number
}

let seeded: Promise<Seeded> | null = null

/** 种子：项目 + 脏默认视频行(1.5) + 干净视频行(2.0) + image/audio/llm 可执行默认行 */
function seed(): Promise<Seeded> {
  seeded ??= (async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs, projects } = await import('../src/db/schema')
    const { writeSecret } = await import('../src/services/secrets')
    const { TEMPLATES_DIR } = await import('../src/env')
    await initDb()
    writeSecret(CK, 'probe-key-offline')
    const now = Date.now()
    const base = { apiKeyRef: CK, baseUrl: 'http://127.0.0.1:1/v1', extra: '{}', pricing: '{}', priority: 0, createdAt: now, updatedAt: now }
    const [dirty, clean, img, aud, llm] = await db
      .insert(apiConfigs)
      .values([
        { ...base, name: '探针脏视频默认', serviceType: 'video', providerKey: 'volcengine_video', model: 'doubao-seedance-1-5-pro-251215', isDefault: 1, isActive: 1 },
        { ...base, name: '探针干净视频', serviceType: 'video', providerKey: 'volcengine_video', model: 'doubao-seedance-2-0-mini-260615', isDefault: 0, isActive: 1 },
        { ...base, name: '探针图像', serviceType: 'image', providerKey: 'openai_image', model: 'Tongyi-MAI/Z-Image-Turbo', isDefault: 1, isActive: 1 },
        { ...base, name: '探针音频', serviceType: 'audio', providerKey: 'aliyun_bailian_tts', model: 'qwen-audio-3.1-tts-flash', extra: JSON.stringify({ voice: 'longanhuan_v3.1' }), isDefault: 1, isActive: 1 },
        { ...base, name: '探针 LLM', serviceType: 'llm', providerKey: 'deepseek_llm', model: 'deepseek-flash', isDefault: 1, isActive: 1 },
      ])
      .returning({ id: apiConfigs.id })
    const project = (await db.insert(projects).values({ name: '链路可执行性探针项目', templateKey: 'probe-chain-video', settings: '{}', status: 'active', createdAt: now, updatedAt: now }).returning())[0]!

    // 最小 ai_video 模板：不钉供应商，仅通道参数（供 preflight 检查默认实例）
    mkdirSync(TEMPLATES_DIR, { recursive: true })
    writeFileSync(join(TEMPLATES_DIR, 'probe-chain-video.yaml'), ['key: probe-chain-video', 'builtin: false', 'version: 1', 'name: 链路可执行性探针模板', 'description: 仅用于探针的最小 ai_video 模板', 'genre: talking_head', 'scene: produce', 'inputs: []', 'defaults:', '  video: { duration: 14, resolution: "720p", aspect_ratio: "9:16" }', 'steps:', '  - key: motion', '    action: ai_video', '    title: 逐镜图生视频', '    inputs: {}', '    params: {}', ''].join('\n'), 'utf8')
    return { projectId: project.id, dirtyVideoId: dirty!.id, cleanVideoId: clean!.id }
  })()
  return seeded
}

/** 仅保留一个视频默认行 */
async function setVideoDefault(id: number): Promise<void> {
  const { db } = await import('../src/db')
  const { apiConfigs } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  await db.update(apiConfigs).set({ isDefault: 0 }).where(eq(apiConfigs.serviceType, 'video'))
  await db.update(apiConfigs).set({ isDefault: 1 }).where(eq(apiConfigs.id, id))
}

await runSections({
  log,
  title: 'chain-executability',
  checker,
  sections: SECTIONS,
  runners: {
    model: async () => {
      const { modelExecutability } = await import('../src/adapters/model-executability')

      const bad = modelExecutability('video', 'volcengine_video', 'doubao-seedance-1-5-pro-251215')
      check(!bad.executable && bad.code === 'model_unsupported', `火山视频 1.5 → model_unsupported（实得 ${bad.code ?? '可执行'}）`)
      check((bad.message ?? '').includes('Seedance 2.x') && (bad.message ?? '').includes('doubao-seedance-1-5-pro-251215'), '拒绝文案给出支持族与当前型号')

      const ok = modelExecutability('video', 'volcengine_video', 'doubao-seedance-2-0-mini-260615')
      check(ok.executable === true && ok.code === undefined, '火山视频 2.x → 可执行')

      const empty = modelExecutability('video', 'volcengine_video', null)
      check(empty.executable === true, '空型号交给适配器默认档，不拦')

      const retired = modelExecutability('audio', 'aliyun_bailian_tts', 'qwen-tts')
      check(!retired.executable && retired.code === 'model_retired' && (retired.message ?? '').includes('qwen-tts'), '退场真源仍优先：retired 不被适配器判定吞掉')

      const noAdapter = modelExecutability('video', 'not_a_video_provider', 'x-model')
      check(!noAdapter.executable && noAdapter.code === 'model_unsupported', '未接入视频适配器的供应商被拦截')

      const retiredAdapter = modelExecutability('video', 'openai_video', 'MiniMaxAI/MiniMax-H3')
      check(!retiredAdapter.executable && retiredAdapter.code === 'model_unsupported' && (retiredAdapter.message ?? '').includes('退役'), '适配器自身已退役（Sora 线路）同样判不可执行，不因型号名健康而放行')

      const kitSrc = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), '..', 'node_modules', '@agencys', 'ai-provider-kit', 'src', 'protocols', 'video', 'volcengine-video.ts'), 'utf8')
      check(kitSrc.includes("const SEEDANCE2_MODEL_PREFIX = 'doubao-seedance-2'"), '宿主族守卫与 kit 适配器前缀同源（probe 直读 kit 源码核对）')
    },

    template: async () => {
      const { validateTemplateText } = await import('../src/pipeline/loader')
      const { parse: parseYaml } = await import('yaml')

      const files = readdirSync(REPO_TEMPLATES_DIR).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
      check(files.length > 0, `出厂模板目录可读（${files.length} 份）`)
      const pinned: string[] = []
      for (const f of files) {
        const text = readFileSync(join(REPO_TEMPLATES_DIR, f), 'utf8')
        const raw = parseYaml(text) as Record<string, unknown>
        const defaults = (raw['defaults'] ?? {}) as Record<string, Record<string, unknown>>
        for (const g of ['video', 'image', 'audio', 'llm']) {
          if (defaults[g] && typeof defaults[g] === 'object' && 'provider' in defaults[g]) pinned.push(`${f}:defaults.${g}.provider`)
        }
      }
      check(pinned.length === 0, `全部出厂模板 defaults 不含 provider 钉（实际：${pinned.join('、') || '无'}）`)

      const base = readFileSync(join(REPO_TEMPLATES_DIR, 'quick-video.yaml'), 'utf8')
      const injected = base.replace('image: { size: "1536x1024" }', 'image: { provider: openai_image, size: "1536x1024" }')
      check(injected !== base, '注入负例：模板文本已改写')
      const res = validateTemplateText(injected, 'quick-video')
      check(!res.ok && res.errors.some((e) => e.includes('defaults.image.provider')), `模板钉供应商被加载期校验拒绝（实得 ${res.errors.join('；') || '放行'}）`)
    },

    preflight: async () => {
      const { db } = await import('../src/db')
      const { pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { loadTemplate } = await import('../src/pipeline/loader')
      const { preflightChain, preflightExistingRun } = await import('../src/services/chain-preflight')
      const { createRunRow, InvalidRunInputError } = await import('../src/services/run-create')
      const { app } = await import('../src/app')
      const jreq = makeJreq(app)
      const s = await seed()
      const template = loadTemplate('probe-chain-video')

      await setVideoDefault(s.dirtyVideoId)
      const bad = await preflightChain({ template, input: {}, projectId: s.projectId })
      check(bad.length === 1 && bad[0]!.code === 'model_unsupported' && bad[0]!.channel === 'video' && bad[0]!.stepKey === 'motion', `脏默认视频实例 → 预检给出 model_unsupported（实得 ${JSON.stringify(bad.map((i) => i.code))}）`)
      check((bad[0]!.message ?? '').includes('Seedance 2.x'), '预检 issue 文案含可行动指引')

      let createErr: unknown = null
      try {
        await createRunRow({ projectId: s.projectId, templateKey: 'probe-chain-video', input: {} })
      } catch (err) {
        createErr = err
      }
      check(createErr instanceof InvalidRunInputError && createErr.code === 'chain_preflight_failed', `createRunRow 对不可执行链路 400 chain_preflight_failed（实得 ${String((createErr as Error)?.message ?? '通过')}）`)
      const createMsg = String((createErr as Error)?.message ?? '')
      check(createMsg.includes('步骤 未命名阶段（键：motion）') && !createMsg.includes('步骤 motion '), `createRunRow 预检错误文案步骤名经 stepDisplayTitle（实得 ${createMsg}）`)

      await setVideoDefault(s.cleanVideoId)
      const good = await preflightChain({ template, input: {}, projectId: s.projectId })
      check(good.length === 0, `AI 配置默认视频实例切到 2.x 可执行行后预检通过（实得 ${JSON.stringify(good)}）`)
      const run = await createRunRow({ projectId: s.projectId, templateKey: 'probe-chain-video', input: {} })
      check(!!run.id, '可执行链路 createRunRow 通过')

      // 续跑/重跑入口共用 preflightExistingRun：默认实例又被切回脏行时，既有 run 复检必须拦住
      await setVideoDefault(s.dirtyVideoId)
      const existingIssues = await preflightExistingRun(run)
      check(
        existingIssues.some((i) => i.code === 'model_unsupported'),
        '既有 run 复检（续跑/重跑口径）对脏默认实例给出 issue',
      )
      await setVideoDefault(s.cleanVideoId)

      // 显式覆盖层（run _params.video.model）同样过可执行性判定
      const overrideBad = await preflightChain({ template, input: { _params: { video: { model: 'doubao-seedance-1-5-pro-251215' } } }, projectId: s.projectId })
      check(
        overrideBad.some((i) => i.code === 'model_unsupported' && i.model === 'doubao-seedance-1-5-pro-251215'),
        'run 参数覆盖不可执行型号也被预检拦截',
      )

      // HTTP 建 run 入口同一条咽喉：脏默认 → 400 chain_preflight_failed；切干净 → 202
      await setVideoDefault(s.dirtyVideoId)
      const denied = await jreq('POST', `/api/v1/projects/${s.projectId}/runs`, { template_key: 'probe-chain-video', input: {} })
      check(denied.status === 400 && denied.body?.error?.code === 'chain_preflight_failed', `HTTP 建 run 对不可执行链路 400 chain_preflight_failed（实得 ${denied.status}/${denied.body?.error?.code ?? ''}）`)
      check(String(denied.body?.error?.message ?? '').includes('Seedance 2.x'), 'HTTP 错误消息带型号族指引')
      const deniedMsg = String(denied.body?.error?.message ?? '')
      check(deniedMsg.includes('步骤 未命名阶段（键：motion）') && !deniedMsg.includes('步骤 motion '), 'HTTP 预检错误消息步骤名经 stepDisplayTitle（不含裸 stepKey）')
      await setVideoDefault(s.cleanVideoId)
      const accepted = await jreq('POST', `/api/v1/projects/${s.projectId}/runs`, { template_key: 'probe-chain-video', input: {} })
      check(accepted.status === 202, `修复默认实例后 HTTP 建 run 202（实得 ${accepted.status}/${accepted.body?.error?.code ?? ''}）`)
      const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, s.projectId))
      check(rows.length >= 2, `成功建出的 run 落库（实得 ${rows.length} 行）`)
      check(egress === 0, `预检全程零外发（拦截出线 ${egress} 次）`)
    },

    'config-gate': async () => {
      const { db } = await import('../src/db')
      const { apiConfigs } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const jreq = makeJreq(app)
      const s = await seed()

      const created = await jreq('POST', '/api/v1/api-configs', {
        provider_key: 'volcengine_video',
        service_type: 'video',
        name: '探针新建1.5',
        model: 'doubao-seedance-1-5-pro-251215',
        extra: {},
      })
      check(created.status === 400 && created.body?.error?.code === 'model_unsupported', `POST api-configs 拒绝适配器不支持的型号族（实得 ${created.status}/${created.body?.error?.code ?? ''}）`)
      check(String(created.body?.error?.message ?? '').includes('Seedance 2.x'), '拒绝文案说明支持族')

      const okCreate = await jreq('POST', '/api/v1/api-configs', {
        provider_key: 'volcengine_video',
        service_type: 'video',
        name: '探针新建2.x',
        model: 'doubao-seedance-2-0-mini-260615',
        extra: {},
      })
      check(okCreate.status === 201, `POST api-configs 放行可执行 2.x 型号（实得 ${okCreate.status}）`)
      const newId = Number(okCreate.body?.config?.id)
      check(Number.isInteger(newId) && newId > 0 && egress === 0, '新建成功且零外发')

      const badPut = await jreq('PUT', `/api/v1/api-configs/${newId}`, { model: 'doubao-seedance-1-5-pro-251215' })
      check(badPut.status === 400 && badPut.body?.error?.code === 'model_unsupported', `PUT 改选不支持型号族被拒（实得 ${badPut.status}/${badPut.body?.error?.code ?? ''}）`)
      const still = (await db.select().from(apiConfigs).where(eq(apiConfigs.id, newId)))[0]
      check(still?.model === 'doubao-seedance-2-0-mini-260615', '被拒 PUT 未改写库内型号')

      const retired = await jreq('POST', '/api/v1/api-configs', {
        provider_key: 'aliyun_bailian_tts',
        service_type: 'audio',
        name: '探针退场',
        model: 'qwen-tts',
        extra: {},
      })
      check(retired.status === 400 && retired.body?.error?.code === 'model_retired', `退场型号仍按 model_retired 拒绝（实得 ${retired.status}/${retired.body?.error?.code ?? ''}）`)

      const list = await jreq('GET', '/api/v1/api-configs')
      const dirtyRow = (list.body?.items ?? []).find((i: { id: number }) => i.id === s.dirtyVideoId)
      check(!!dirtyRow && dirtyRow.executability?.executable === false && dirtyRow.executability?.code === 'model_unsupported', '配置列表视图透出存量脏行不可执行（executability）')
      const cleanRow = (list.body?.items ?? []).find((i: { id: number }) => i.id === s.cleanVideoId)
      check(!!cleanRow && cleanRow.executability?.executable === true, '配置列表视图对可执行行给出 executable=true')
    },
  },
  cleanup: () => {
    globalThis.fetch = originalFetch
    cleanup()
  },
})
