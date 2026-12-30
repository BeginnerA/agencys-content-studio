/**
 * 画布执行径设置轴探针（离线 fetch 桩 + 隔离库，零真实外发/零计费）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-canvas-settings-axis.ts [--section=pure|readers|behavior]
 *
 * 病灶（本探针逐条钉住修复后的安全属性）：
 *   画布 LLM 节点把温度写成「节点没填就 0.8」、输出预算写成兜底档，配音节点只私读
 *   `settings.audio.voice` 一段——于是项目设置页改了温度、运行详情页热调了声线，画布这条执行径
 *   照旧按旧值出网（同一份设置在流水线径里是生效的），且产物回执记录的也不是真正生效值。
 *
 * 修复后的契约：
 *   pure    ：层序与形态判据与流水线同源 —— 节点 spec > 集级热调 `_params` > 项目 settings > 内置兜底档；
 *            「算不算填了值」共用一条判据（空白串/null 未填，0 与 false 是实值，非法形态继续回落下层）；
 *            声线命中层如实带进声线链（热调标 run、项目设置标 settings），混标即回执说谎。
 *   readers ：「读项目 settings」只有一处真源，其余读侧一律委托，不得再各写一份 SELECT + parse。
 *   behavior：从真实入口（POST /nodes/:id/run、POST /runs/:id/params、POST /tasks/:id/retry）一路跑到
 *            出网请求体与产物回执 —— 项目温度/预算、热调声线都真的落到供应商那一侧。
 *
 * 画布特有口径（不是一条通用规则）：内置动态模板 canvas-exec 的 defaults 恒为空对象，所以画布的
 * 层序从项目档起算，不存在「模板默认遮蔽项目设置」的形态。
 *
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'
import { bytes, json, makeWaitTerminal, MP3_BYTES } from './probes/kit-resilience-lib'

const SECTIONS = ['pure', 'readers', 'behavior'] as const
const { tmp: TMP, cleanup: envCleanup } = isolatedEnv('canvas-axis')

/** 剥注释：源码形态针必须只判代码，注释里复述旧形状不算回归 */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\/[^'"`\n]*$/gm, '')

/** 自写一份「只取 settings 列」的读法 —— 真源之外再出现即视为委托没接上（多行/尾逗号写法同判） */
const RAW_SETTINGS_READ = /select\(\s*\{\s*settings:\s*projects\.settings\s*,?\s*\}\s*\)/

async function main(): Promise<void> {
  const { initDb, db, sqlite } = await import('../src/db')
  await initDb()
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-canvas-settings-axis')
  const checker = makeChecker(log)
  const { check } = checker

  const runners: Record<string, () => Promise<void>> = {}

  // ============================ pure：层序与形态判据 ============================
  runners.pure = async () => {
    const { resolveSettingsLayers } = await import('../src/pipeline/run-settings')
    type RunSettings = import('../src/pipeline/run-settings').RunSettings
    type RunParams = import('../src/services/run-params').RunParams
    const { CANVAS_LLM_DEFAULT_TEMPERATURE, CANVAS_LLM_FALLBACK, canvasAudioAxis, canvasLlmOptions } = await import('../src/services/creation/gen/canvas-settings')
    const { LLM_SAFE_MAX_TOKENS } = await import('../src/services/llm')
    const { resolveVoiceChain } = await import('../src/pipeline/actions/tts')
    const { parseEmotionMapOverride } = await import('../src/services/tts')

    /** 画布层序：无 defaults 轴，只有项目档与集级热调两层可读 */
    const layers = (settings: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => resolveSettingsLayers(undefined, settings as RunSettings, run as unknown as RunParams, {})
    const llm = (settings: Record<string, unknown> = {}, run: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => canvasLlmOptions(layers(settings, run), spec as never)
    const aud = (settings: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => canvasAudioAxis(layers(settings, run))
    /** 轴命中值 → 声线链（实例档固定 InstanceVoice / openai_audio+tts-1，未命中即落实例） */
    const chain = (axis: ReturnType<typeof aud>, specVoice?: string) =>
      resolveVoiceChain({
        paramVoice: specVoice,
        runVoice: axis.voice?.layer === 'run' ? axis.voice.value : undefined,
        settingsVoice: axis.voice?.layer === 'settings' ? axis.voice.value : undefined,
        instanceVoice: 'InstanceVoice',
        cloneIndex: new Map(),
        providerKey: 'openai_audio',
        model: 'tts-1',
      })

    // —— 温度 / 输出预算 ——
    const proj = llm({ llm: { temperature: 0.23, max_tokens: 31_000 } })
    check(proj.temperature === 0.23 && proj.maxTokens === 31_000, '项目设置的温度与输出预算落到画布 LLM 节点（不再自守 0.8 / 兜底档）')
    const specWin = llm({ llm: { temperature: 0.23, max_tokens: 31_000 } }, { llm: { temperature: 0.5, max_tokens: 900 } }, { temperature: 1.5, maxTokens: 8_000 })
    check(specWin.temperature === 1.5 && specWin.maxTokens === 8_000, '节点自己写的值是逐节点显式意图：压过热调与项目设置（与流水线「步骤 params 高于 settings」同序）')
    const hotTune = llm({ llm: { temperature: 0.9 } }, { llm: { temperature: 0.05 } })
    check(hotTune.temperature === 0.05, '集级热调 `_params.llm.temperature` 压过项目设置')
    const illegalFalls = llm({ llm: { temperature: 0.4 } }, { llm: { temperature: 'x' } })
    check(illegalFalls.temperature === 0.4, '热调值形态非法时按「这层没填」继续回落项目档，不拿它去出网')
    const zeroIsValue = llm({ llm: { temperature: 0 } })
    check(zeroIsValue.temperature === 0, '温度 0（确定性输出口径）是实值，不被「假值即未填」吞掉')
    const blankNotFilled = llm({ llm: { temperature: '   ', max_tokens: '' } })
    check(blankNotFilled.temperature === CANVAS_LLM_DEFAULT_TEMPERATURE && blankNotFilled.maxTokens === LLM_SAFE_MAX_TOKENS, '空白串按未填处理：轴上无一命中 → 落内置兜底档（温度与预算都是）')
    const nullClears = llm({ llm: { temperature: 0.4 } }, { llm: { temperature: null } })
    check(nullClears.temperature === 0.4, '热调里的 null 是「清除覆盖」信号，不当实值遮蔽项目档')
    const badBudget = llm({ llm: { max_tokens: 0 } }, { llm: { max_tokens: -5 } })
    check(badBudget.maxTokens === LLM_SAFE_MAX_TOKENS, '输出预算只接受正整数：0 与负数按未填回落兜底档')
    check(CANVAS_LLM_FALLBACK.maxTokens === LLM_SAFE_MAX_TOKENS, '未配预算的兜底档引用 LLM 出口真源常数（画布侧不再各写一份数字）')
    check(CANVAS_LLM_DEFAULT_TEMPERATURE === 0.8, '三层皆未填时的温度保持画布既有默认 0.8（接回层序不改历史默认值）')
    check(layers({ llm: { temperature: 0.4 } }).defaults.llm === undefined, '画布层序没有 defaults 轴：canvas-exec 模板 defaults 恒空，项目档即最低一层')

    // —— 声线：命中层与来源标签 ——
    const fromProject = aud({ audio: { voice: 'ProjectVoice' } })
    check(fromProject.voice?.layer === 'settings' && fromProject.voice.value === 'ProjectVoice', '项目声线命中层标 settings（不是 run）')
    const projChain = chain(fromProject)
    check(projChain.voice === 'ProjectVoice' && projChain.source === 'settings', '项目声线进声线链后确实生效，且回执来源为 settings')
    const fromRun = aud({ audio: { voice: 'ProjectVoice' } }, { audio: { voice: 'HotVoice' } })
    check(fromRun.voice?.layer === 'run' && chain(fromRun).source === 'run', '热调声线标 run 并压过项目设置（两层分开标，否则「声音来自哪一层」会说谎）')
    const specVoice = chain(aud({ audio: { voice: 'ProjectVoice' } }, { audio: { voice: 'HotVoice' } }), 'NodeVoice')
    check(specVoice.voice === 'NodeVoice' && specVoice.source === 'params', '节点自己写的声线仍是最高一级，回执来源为 params')
    const noVoice = aud({ audio: { voice: '   ' } }, { audio: { voice: null } })
    check(noVoice.voice === null && chain(noVoice).source === 'instance', '空白/null 声线不算填：穿透到实例档')
    check(chain(aud()).voice === 'InstanceVoice', '设置轴无声线时实例档兜底不变（本次整改不引入新的兜底）')
    const trimmed = aud({ audio: { voice: ' Cherry ' } })
    check(trimmed.voice?.value === 'Cherry', '声线照旧裁剪前后空白：写入侧只校验「是字符串」，不裁剪会把空白带到供应商请求体')
    const cloneRef = aud({ audio: { voice: 'clone:7' } })
    const cloneChain = chain(cloneRef)
    check(cloneRef.voice?.value === 'clone:7', '克隆引用令牌原样出轴：合法性与音色库匹配由声线链分级，轴不做语义消歧')
    check(cloneChain.cloneSkipped.includes('settings=clone:7') && cloneChain.voice === 'InstanceVoice', '音色库未命中的克隆引用：记入 cloneSkipped 并继续降级，不静默当声线出网')
    const nonAscii = aud({ audio: { voice: '沉稳亲和的女声' } })
    check(chain(nonAscii).voice === 'InstanceVoice', '非 ASCII 语义短语按机器令牌守卫跳过该级（与声线链既有口径一致，不在轴里另判一套）')

    // —— 语速 / 情绪映射 ——
    check(aud({ audio: { speed: 0.95 } }).speed === 0.95, '项目语速落到画布配音节点')
    check(aud({ audio: { speed: 0.95 } }, { audio: { speed: 1.2 } }).speed === 1.2, '热调语速压过项目语速')
    check(aud({ audio: { speed: '快一点' } }).speed === undefined, '语速非数字按未填处理（不把文本发给供应商）')
    const map = aud({ audio: { emotion_map: { 紧张: 'fear' } } })
    const parsedMap = parseEmotionMapOverride(map.emotionMap)
    check(parsedMap?.['紧张'] === 'fear', '项目情绪映射随层序透出，并复用 tts 的单点收窄')
    check(parseEmotionMapOverride(aud({ audio: { emotion_map: ['a'] } }).emotionMap) === undefined, '情绪映射形态非法（数组）→ 收窄为未声明，不下发未知字段')

    // 针的自证：上面这些常量若被写死，判据不会变绿——用一组「值相同但层不同」的输入证明标签来自真实解算
    const sameValueDiffLayer = aud({ audio: { voice: 'Same' } }, { audio: { voice: 'Same' } })
    check(sameValueDiffLayer.voice?.layer === 'run', '同名值仍按最高生效层标注（标签不是从值反推的）')
  }

  // ============================ readers：真源委托结构针 ============================
  runners.readers = async () => {
    const truthSource = 'src/services/project-settings.ts'
    const truth = readFileSync(resolve(truthSource), 'utf8')
    check(/export async function readProjectSettings\(/.test(truth) && /export function projectSettingsBlock\(/.test(truth), '项目设置真源导出「整表读取」与「按组取段」两个入口')
    check((truth.match(RAW_SETTINGS_READ) ?? []).length === 1, 'SELECT settings 列的写法在全仓只出现在真源一处')

    // 委托名单：每一枚都曾经自写一份读取（含软删过滤差异），现在必须走真源
    const delegates = ['src/services/chain-preflight.ts', 'src/services/continuity/targets.ts', 'src/services/voice-effective.ts', 'src/services/entity-refgen.ts', 'src/services/creation/pinned.ts', 'src/services/creation/gen/canvas-settings.ts', 'src/pipeline/engine.ts']
    for (const file of delegates) {
      const src = codeOnly(readFileSync(resolve(file), 'utf8'))
      check(src.includes('readProjectSettings('), `${file} 委托真源读取项目设置`)
      check(!RAW_SETTINGS_READ.test(src), `${file} 不再自写 settings 列读取`)
    }

    const ttsSrc = codeOnly(readFileSync(resolve('src/services/tts.ts'), 'utf8'))
    check(!ttsSrc.includes('function projectAudioSettings'), '配音服务不再私有一份「只取 audio 段」的项目读取实现')

    const execSrc = codeOnly(readFileSync(resolve('src/services/creation/gen/execute.ts'), 'utf8'))
    check(execSrc.includes('canvasLlmOptions(') && execSrc.includes('canvasAudioAxis(') && execSrc.includes('loadCanvasSettingsLayers('), '画布两条执行径（LLM / 配音）都从同一枚轴读取面取值')
    check(!/temperature:\s*spec\.temperature\s*\?\?\s*0\.8/.test(execSrc), '出网请求体不再写死「节点没填就 0.8」')
    check(!execSrc.includes('projectAudioSettings('), '画布执行径不再调用已删除的私读入口')

    // 跨文件字面量契约：轴产出的层标签必须与声线链的入参名成对存在，改一侧名就判红
    const axisSrc = codeOnly(readFileSync(resolve('src/services/creation/gen/canvas-settings.ts'), 'utf8'))
    const chainSrc = codeOnly(readFileSync(resolve('src/pipeline/actions/tts.ts'), 'utf8'))
    check(/layer:\s*hit\.layer\s*===\s*'run'\s*\?\s*'run'\s*:\s*'settings'/.test(axisSrc), '轴只产出 run / settings 两种层标签（与声线链的取值档一致，模板默认档画布不存在）')
    check(chainSrc.includes('runVoice?: string') && chainSrc.includes('settingsVoice?: string'), '声线链在册的取值档名未漂移')
    check(execSrc.includes("runVoice: axisVoice?.layer === 'run'") && execSrc.includes("settingsVoice: axisVoice?.layer === 'settings'"), '执行径按命中层分档递进，不把两层混成一个入参')

    // 反向针自身有牙：写成代码必须命中，写成注释必须放行（否则上面的委托名单是恒绿的）
    const RAW_SAMPLE = 'const rows = await db.select({ settings: projects.settings }).from(projects)'
    check(RAW_SETTINGS_READ.test(RAW_SAMPLE), 'settings 列反向针有牙：自写读法命中')
    check(RAW_SETTINGS_READ.test('select({settings: projects.settings})') && RAW_SETTINGS_READ.test('select({\n  settings: projects.settings,\n})'), 'settings 列反向针与空格/换行/尾逗号写法无关（排版改动不能把自写读法洗成合规）')
    const commentOnly = `// ${RAW_SAMPLE}`
    check(RAW_SETTINGS_READ.test(commentOnly) && !RAW_SETTINGS_READ.test(codeOnly(commentOnly)), 'settings 列反向针只判代码：注释复述旧形状不算回归')
    check(codeOnly('// const a = readProjectSettings(1)').includes('readProjectSettings(') === false, '委托正向针不被注释喂绿')
  }

  // ============================ behavior：真实入口到出网请求体 ============================
  runners.behavior = async () => {
    const { apiConfigs, assets, canvases, canvasNodes, genTasks, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { ensureProjectDirs } = await import('../src/services/storage')
    const { LLM_SAFE_MAX_TOKENS } = await import('../src/services/llm')
    const { app } = await import('../src/app')
    const T0 = Date.now()
    const STUB_KEY = 'probe-key-canvas-axis'
    process.env[STUB_KEY] = 'sk-probe-canvas-axis'

    const pid = (await db.insert(projects).values({ name: '画布设置轴探针', genre: 'other', templateKey: 'mengbao-episode', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning())[0]!.id as number
    ensureProjectDirs(pid)
    const canvasId = (await db.insert(canvases).values({ projectId: pid, name: '轴画布', createdAt: T0, updatedAt: T0 }).returning())[0]!.id as number
    await db.insert(apiConfigs).values([
      { providerKey: 'openai_text', serviceType: 'llm', name: 'axis llm', baseUrl: 'http://axis-llm.local/v1', apiKeyRef: `env:${STUB_KEY}`, model: 'probe-model', extra: '{}', priority: 0, isDefault: 1, isActive: 1, createdAt: T0, updatedAt: T0 },
      { providerKey: 'openai_audio', serviceType: 'audio', name: 'axis audio', baseUrl: 'http://axis-audio.local/v1', apiKeyRef: `env:${STUB_KEY}`, model: 'tts-1', extra: JSON.stringify({ voice: 'InstanceVoice' }), priority: 0, isDefault: 1, isActive: 1, createdAt: T0, updatedAt: T0 },
    ])

    const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const init: RequestInit = { method }
      if (body !== undefined) {
        init.headers = { 'content-type': 'application/json' }
        init.body = JSON.stringify(body)
      }
      const res = await app.request(path, init)
      let parsed: any = null
      try {
        parsed = await res.json()
      } catch {
        /* 非 JSON */
      }
      return { status: res.status, body: parsed }
    }

    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const waitTerminal = makeWaitTerminal({ db, genTasks, eq, sleep })
    const setSettings = async (settings: Record<string, unknown>): Promise<void> => {
      await db
        .update(projects)
        .set({ settings: JSON.stringify(settings), updatedAt: Date.now() })
        .where(eq(projects.id, pid))
    }
    const mkNode = async (spec: Record<string, unknown>): Promise<number> => {
      const res = await jreq('POST', `/api/v1/canvases/${canvasId}/nodes`, { kind: 'gen', spec, x: 0, y: 0 })
      if (!res.body?.node?.id) throw new Error(`建节点失败：${JSON.stringify(res.body)}`)
      return res.body.node.id as number
    }

    type Wire = { url: string; body: any }
    let wire: Wire[] = []
    let llmStatus = 200
    let audioStatus = 200
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      const parsed = init?.body ? JSON.parse(String(init.body)) : null
      if (url.includes('/chat/completions')) {
        wire.push({ url, body: parsed })
        if (llmStatus !== 200) return json({ error: { message: 'stub llm down' } }, llmStatus)
        return json({ choices: [{ message: { content: '【轴探针】正文' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
      }
      if (url.includes('/audio/speech')) {
        wire.push({ url, body: parsed })
        if (audioStatus !== 200) return json({ error: { message: 'stub audio down' } }, audioStatus)
        return bytes(MP3_BYTES, 'audio/mpeg')
      }
      throw new Error(`未预期的出网请求：${url}`)
    }) as typeof fetch

    const llmWire = (): Wire | undefined => wire.filter((w) => w.url.includes('/chat/completions')).at(-1)
    const audioWire = (): Wire | undefined => wire.filter((w) => w.url.includes('/audio/speech')).at(-1)
    const assetParams = async (taskId: number): Promise<any> => {
      const task = (await db.select().from(genTasks).where(eq(genTasks.id, taskId)))[0] as { resultAssetId?: number | null } | undefined
      if (!task?.resultAssetId) return null
      const row = (await db.select({ params: assets.params }).from(assets).where(eq(assets.id, task.resultAssetId)))[0]
      return row?.params ? JSON.parse(row.params) : null
    }

    try {
      // —— LLM 径：项目设置 → 出网请求体 ——
      const llmNode = await mkNode({ genKind: 'llm', prompt: '按资料写口播稿' })
      await setSettings({ llm: { temperature: 0.23, max_tokens: 31_000 } })
      let r = await jreq('POST', `/api/v1/nodes/${llmNode}/run`)
      check(r.status === 200, `LLM 节点经真实入口执行（实得 ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.message ?? '')}）`)
      let taskId = r.body.taskId as number
      await waitTerminal(taskId)
      let body = llmWire()?.body
      check(body?.temperature === 0.23 && body?.max_tokens === 31_000, '项目设置的温度/输出预算落到出网请求体（改设置页不再作废）')
      let receipt = await assetParams(taskId)
      check(receipt?.temperature === 0.23 && receipt?.maxTokens === 31_000, '产物回执记录生效值而非节点自填值（与出网同形）')

      // —— 改项目设置后下一次执行立刻生效（无跨任务缓存）——
      await setSettings({ llm: { temperature: 0.35 } })
      r = await jreq('POST', `/api/v1/nodes/${llmNode}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      body = llmWire()?.body
      check(body?.temperature === 0.35, '同一节点第二次执行读到新的项目温度（设置改动对下一节点即生效）')
      check(body?.max_tokens === LLM_SAFE_MAX_TOKENS, '项目只配温度时输出预算仍落兜底档（层序没有把预算位改坏）')

      // —— 节点 spec 压过项目设置 ——
      await setSettings({ llm: { temperature: 0.9 } })
      const specNode = await mkNode({ genKind: 'llm', prompt: '节点自己写了温度', temperature: 1.5, maxTokens: 8_000 })
      r = await jreq('POST', `/api/v1/nodes/${specNode}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      body = llmWire()?.body
      check(body?.temperature === 1.5 && body?.max_tokens === 8_000, '节点显式写的温度/预算压过项目设置（逐节点意图优先）')

      // —— 集级热调：失败 run 调参后重跑，新值落到出网 ——
      await setSettings({ llm: { temperature: 0.9 } })
      llmStatus = 500
      r = await jreq('POST', `/api/v1/nodes/${llmNode}/run`)
      taskId = r.body.taskId as number
      const runId = r.body.runId as number
      await waitTerminal(taskId)
      const failedTask = (await db.select({ status: genTasks.status }).from(genTasks).where(eq(genTasks.id, taskId)))[0]
      check(failedTask?.status === 'failed', '制造热调前提：首次执行失败（run 进入可热调状态）')
      llmStatus = 200
      const patch = await jreq('PATCH', `/api/v1/runs/${runId}/params`, { params: { llm: { temperature: 0.05 } } })
      check(patch.status === 200, `运行详情页热调入口接受画布 run 的 llm 参数（实得 ${patch.status} ${JSON.stringify(patch.body?.error ?? patch.body?.message ?? '')}）`)
      r = await jreq('POST', `/api/v1/tasks/${taskId}/retry`)
      check(r.status === 200, `失败任务重试入口通过（实得 ${r.status}）`)
      await waitTerminal(taskId)
      body = llmWire()?.body
      check(body?.temperature === 0.05, '热调值经重试落到出网请求体（压过项目设置的 0.9）')

      // —— 配音径：项目声线 → 出网 + 来源标签 ——
      const audioNode = await mkNode({ genKind: 'audio', prompt: '开场旁白探针文本' })
      await setSettings({ audio: { voice: 'ProjectVoice' } })
      r = await jreq('POST', `/api/v1/nodes/${audioNode}/run`)
      check(r.status === 200, `配音节点经真实入口执行（实得 ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.message ?? '')}）`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      let aBody = audioWire()?.body
      check(aBody?.voice === 'ProjectVoice', '项目声线落到配音出网请求体（不再只认实例档）')
      receipt = await assetParams(taskId)
      check(receipt?.voiceSource === 'settings', '产物回执把声线来源标为 settings')

      // —— 配音径热调 ——
      audioStatus = 500
      r = await jreq('POST', `/api/v1/nodes/${audioNode}/run`)
      taskId = r.body.taskId as number
      const audioRunId = r.body.runId as number
      await waitTerminal(taskId)
      audioStatus = 200
      const aPatch = await jreq('PATCH', `/api/v1/runs/${audioRunId}/params`, { params: { audio: { voice: 'HotVoice' } } })
      check(aPatch.status === 200, `热调入口接受画布 run 的 audio.voice（实得 ${aPatch.status} ${JSON.stringify(aPatch.body?.error ?? aPatch.body?.message ?? '')}）`)
      await jreq('POST', `/api/v1/tasks/${taskId}/retry`)
      await waitTerminal(taskId)
      aBody = audioWire()?.body
      check(aBody?.voice === 'HotVoice', '热调声线经重试落到出网请求体（压过项目设置）')
      receipt = await assetParams(taskId)
      check(receipt?.voiceSource === 'run', '热调命中时回执来源标为 run（与项目档命中区分开）')

      // —— 节点 spec 声线最高 ——
      const specAudioNode = await mkNode({ genKind: 'audio', prompt: '节点自己写了声线', voice: 'NodeVoice' })
      r = await jreq('POST', `/api/v1/nodes/${specAudioNode}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      aBody = audioWire()?.body
      receipt = await assetParams(taskId)
      check(aBody?.voice === 'NodeVoice' && receipt?.voiceSource === 'params', '节点显式声线压过项目设置，回执来源为 params')

      // —— 语速 ——
      await setSettings({ audio: { voice: 'ProjectVoice', speed: 0.95 } })
      const speedNode = await mkNode({ genKind: 'audio', prompt: '项目语速探针文本' })
      r = await jreq('POST', `/api/v1/nodes/${speedNode}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      aBody = audioWire()?.body
      receipt = await assetParams(taskId)
      check(aBody?.speed === 0.95 && receipt?.speed === 0.95, '项目语速既落到出网请求体也记进产物回执（同一份生效值）')

      // 负例：轴上没有任何设置时，行为与整改前逐字一致（实例档兜底、0.8 温度）
      await setSettings({})
      const bareNode = await mkNode({ genKind: 'llm', prompt: '无设置兜底探针' })
      r = await jreq('POST', `/api/v1/nodes/${bareNode}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      body = llmWire()?.body
      check(body?.temperature === 0.8, '设置轴全空时温度仍是既有默认 0.8（本次整改不改无配置形态）')
    } finally {
      globalThis.fetch = realFetch
    }
  }

  await runSections({
    log,
    title: '画布执行径设置轴',
    checker,
    sections: SECTIONS,
    runners,
    cleanup: () => {
      try {
        sqlite.close()
      } catch {
        /* 句柄已由 libsql 持有 */
      }
      try {
        envCleanup()
      } catch {
        console.log(`临时目录未完全清理（Windows libsql 句柄；下次运行自动清理）: ${TMP}`)
      }
    },
  })
}

void main()
