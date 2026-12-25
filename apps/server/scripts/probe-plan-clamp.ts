/**
 * 视频实例能力声明的读写两侧闸门禁（无供应商请求）：
 * - 读侧能力解析出口：预检按「实例显式声明 → 平台背书表 → 未核实」三态给结论，越界声明附可行动拒绝；
 *   声明 model 与实例不符回落背书表；像素通道不按档位消费画质，故不索要档位声明。
 * - 声明的写侧闸：实例 creationCapabilities 的越界/失效形状在保存入口（POST/PUT /api-configs）就 400，
 *   文案与读侧 issue 同源；读侧兜底改用直插库夹具覆盖（历史脏数据仍要在预检被响亮拒绝）。
 * - 真实读侧面：离线端点 + 默认视频实例走真实配置写入入口，确认画幅/档位越界在预检按声明事实点名，
 *   模板预填与预检消费同一个能力出口。
 * - 结构针：声明闸、读侧预检与工具面方案骨架三处都消费同一个能力解析出口，判定单点不分叉。
 *
 * 方案钳制（按实例档位改写镜头时长/画幅）与规划失败文案映射随旧版轻松创作批准链退场：钳制函数与其
 * 唯一调用方都已删除，运行时再无入口，相关分节连同静态面断言一并摘除。仍存活的入口是自主循环——它把
 * 方案交给预检，所以本探针改打预检这一侧的同源判据。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readFileSync } from 'node:fs'
import { isolatedEnv, flipStringQuotes, quotedSource } from './probe-lib'
import { lexSource } from './lex-source'

// 立项信息归一需要真实出厂模板目录来解析专业默认模板；模板只读使用，不写桥接目录。
const { cleanup } = isolatedEnv('plan-clamp', {
  bridge: ['templates', 'prompts'],
})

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

/**
 * 声明闸接线结构判据：读侧出口已导出写侧判定、写侧判定复用同一出口取声明态、
 * 且对「按档位消费」与「不按档位消费」两类通道分别说话。
 */
function capsGateWired(preflightSrc: string, apiConfigsSrc: string): boolean {
  const pf = lexSource(preflightSrc).code
  const cfg = lexSource(apiConfigsSrc).code
  const outletDeclared = /\bexport\s+(?:async\s+)?(?:function|const)\s+resolveVideoInstanceCapabilities\b/.test(pf)
  const gateExported = /\bexport\s+(?:async\s+)?(?:function|const)\s+videoCapsDeclarationIssues\b/.test(pf)
  const gateUsesOutlet = /\bresolveVideoInstanceCapabilities\s*\(/.test(gateBodyOf(pf))
  const tierGuard = new RegExp(`\\bcapability\\.kind\\s*===\\s*${quotedSource('declared')}`).test(pf)
  const unverifiedGuard = new RegExp(`\\bcapability\\.kind\\s*===\\s*${quotedSource('unverified')}`).test(pf)
  const routeCallsGate = /\bvideoCapsDeclarationIssues\s*\(/.test(cfg)
  return outletDeclared && gateExported && gateUsesOutlet && tierGuard && unverifiedGuard && routeCallsGate
}

/** 取一个顶层导出的函数体源码（花括号配平），function 与 const 箭头两种等价形态都认；取不到时返回空串让调用方判红而不是静默放行 */
function gateBodyOf(src: string): string {
  const head = /export\s+(?:async\s+)?(?:function\s+videoCapsDeclarationIssues\b|const\s+videoCapsDeclarationIssues\s*=)/.exec(src)
  if (!head || head.index === undefined) return ''
  const open = src.indexOf('{', head.index)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(head.index, i + 1)
    }
  }
  return ''
}

/**
 * 工具面骨架的结构判据：骨架生成器从方案校验器派生边界、消费同一个单镜平台上界常数，
 * 并把生成的骨架回灌方案校验器自证（钳制函数退场后，这是「方案不会违反契约上界」仅剩的运行时生产者）。
 */
function planSkeletonWired(shapeSrc: string): boolean {
  const sh = lexSource(shapeSrc).code
  const derivedFromContract = /\bPLAN_SHAPE_SCHEMA\b/.test(sh) && /\bcreationPlanShapeSchema\b/.test(sh)
  const usesShotCeiling = /\bnum\(\s*shotDuration\.maximum\s*,\s*PLAN_SHOT_DURATION_MAX\s*\)/.test(sh)
  const selfValidated = /\bchecked\.success\b/.test(sh) && /\bcreationPlanSchema\.safeParse\b/.test(sh)
  return derivedFromContract && usesShotCeiling && selfValidated
}

async function main(): Promise<void> {
  const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
  const { preflightPlan, resolveVideoInstanceCapabilities } = await import('../src/services/creation-chat/preflight')
  const { CreationError } = await import('../src/services/creation-chat/contract')

  // ---- 能力解析出口的三态结论：声明态透出档位、越界声明给可行动拒绝、无声明回落背书表 ----
  const minimaxRange = Array.from({ length: 12 }, (_, i) => i + 4).join('/')
  const minimaxDeclared = {
    model: 'MiniMax-H3',
    verified: true,
    modes: ['i2v', 't2v'],
    durations: [4, 5],
    aspectRatios: ['9:16'],
    resolution: '768P',
  }
  const declaredHit = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', { creationCapabilities: minimaxDeclared })
  check(declaredHit.kind === 'declared' && declaredHit.issue === null && declaredHit.caps.durations.join('/') === '4/5' && declaredHit.modelCaps.durations.join('/') === '4/5', '能力解析命中实例显式声明并透出声明档位给读侧预检')
  const badDeclarationDuration = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {
    creationCapabilities: { ...minimaxDeclared, durations: [20] },
  })
  check(badDeclarationDuration.kind === 'declared' && badDeclarationDuration.issue instanceof CreationError && badDeclarationDuration.issue.code === 'duration_unsupported' && badDeclarationDuration.issue.status === 422 && badDeclarationDuration.issue.message === `声明时长超出「minimax_video / MiniMax-H3」适配器支持档位（${minimaxRange} 秒），请校正能力声明`, `声明时长越出背书表时拒绝码/状态/文案与抽取前逐位一致（${badDeclarationDuration.kind === 'declared' ? (badDeclarationDuration.issue?.code ?? '无') : badDeclarationDuration.kind}）`)
  const badDeclarationResolution = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {
    creationCapabilities: { ...minimaxDeclared, resolution: '480p' },
  })
  check(badDeclarationResolution.kind === 'declared' && badDeclarationResolution.issue?.code === 'capabilities_unverified' && badDeclarationResolution.issue?.status === 422 && badDeclarationResolution.issue?.message === '声明分辨率超出适配器支持档位（768p/2k），请校正', '声明分辨率越出背书表时拒绝码/状态/文案点名该模型的真实档位集')
  const endorsedFallback = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {})
  check(endorsedFallback.kind === 'endorsed' && endorsedFallback.caps.durations.length === 12 && endorsedFallback.caps.durations[0] === 4 && endorsedFallback.caps.resolution === '768p' && endorsedFallback.modelCaps.defaultResolution === '768p', '无实例声明时回落平台背书表，档位以 canonical 小写形态登记（线上大写由下发归一负责）')
  const mismatchedFallback = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {
    creationCapabilities: { ...minimaxDeclared, model: 'other-model' },
  })
  check(mismatchedFallback.kind === 'endorsed' && mismatchedFallback.modelCaps.durations.length === 12, '声明 model 不匹配当前实例时回落平台背书表')
  const unverifiedCaps = resolveVideoInstanceCapabilities('comfyui_video', 'probe-workflow', {})
  check(unverifiedCaps.kind === 'unverified' && unverifiedCaps.error.code === 'capabilities_unverified' && unverifiedCaps.error.status === 422 && unverifiedCaps.error.message === '视频模型能力待核实：该模型暂无平台背书档位，可在该视频实例「高级 · 其他透传参数」JSON 的 creationCapabilities 中声明精确 model、verified、modes、durations、aspectRatios（该通道不按档位消费画质，无需声明 resolution），或更换已支持模型', '无声明且无背书表时 capabilities_unverified 拒绝码/状态一致，文案指向前端实际入口且按通道消费形态说话（像素通道不再索要档位）')
  const unverifiedTierHint = resolveVideoInstanceCapabilities('unknown_video', 'probe-x', {})
  check(unverifiedTierHint.kind === 'unverified' && unverifiedTierHint.error.message.includes('和 resolution（可选档：'), '按档位消费的未核实通道仍被要求声明 resolution（提示与值域同源）')
  const declared20 = resolveVideoInstanceCapabilities('comfyui_video', 'probe-workflow', {
    creationCapabilities: { model: 'probe-workflow', verified: true, modes: ['t2v'], durations: [20], aspectRatios: ['9:16'], resolution: '720p' },
  })
  check(declared20.kind === 'declared' && declared20.issue === null && declared20.modelCaps.durations.join('/') === '20', '无背书表供应商的合法显式声明被读侧预检看见')
  const siliconflowMulti = resolveVideoInstanceCapabilities('siliconflow_video', 'Wan2.2-I2V-A14B', {
    creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [8, 10], aspectRatios: ['9:16'], resolution: '720p' },
  })
  check(siliconflowMulti.kind === 'declared' && siliconflowMulti.issue?.code === 'duration_unsupported' && siliconflowMulti.issue?.status === 422 && siliconflowMulti.issue?.message === '当前硅基流动适配器不下发 duration，仅允许声明一个经核实的固定产出时长', '硅基流动多档位声明的固定时长拒绝与抽取前逐位一致')
  const siliconflowSingle = resolveVideoInstanceCapabilities('siliconflow_video', 'Wan2.2-I2V-A14B', {
    creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16'], resolution: '720p' },
  })
  check(siliconflowSingle.kind === 'declared' && siliconflowSingle.issue === null, '硅基流动单档位声明通过能力校验')

  // ---- 声明的写侧闸门：保存实例时就判，不再等 run 在预检里炸（那时请求可能已计费） ----
  const pfModule: Record<string, unknown> = await import('../src/services/creation-chat/preflight')
  const gate = pfModule.videoCapsDeclarationIssues as ((p: string, m: string | null | undefined, raw: unknown) => string[]) | undefined
  check(typeof gate === 'function', '实例能力声明有写侧闸出口（videoCapsDeclarationIssues 已就位）')
  const declareIssues = (p: string, m: string | null | undefined, raw: unknown): string[] => (gate ? gate(p, m, raw) : ['写侧闸未就位'])
  if (gate) {
    check(declareIssues('minimax_video', 'MiniMax-H3', undefined).length === 0, '未声明合法（回落平台背书表，写侧不该拦）')
    const legalWrite = declareIssues('minimax_video', 'MiniMax-H3', minimaxDeclared)
    check(legalWrite.length === 0, `落在背书档位内的合法声明可保存（实得 ${legalWrite.join('；') || '放行'}）`)
    const inertWrite = declareIssues('minimax_video', 'MiniMax-H3', { ...minimaxDeclared, model: 'other-model' })
    check(
      inertWrite.some((e) => e.includes('other-model') && e.includes('MiniMax-H3')),
      `声明 model 与实例不符在保存时就点名（过去读侧静默回落，实得 ${inertWrite.join('；') || '放行'}）`,
    )
    const overWrite = declareIssues('minimax_video', 'MiniMax-H3', { ...minimaxDeclared, durations: [20] })
    check(
      overWrite.some((e) => e.includes('请校正能力声明')),
      `越界时长在写侧复用读侧同一文案（实得 ${overWrite.join('；') || '放行'}）`,
    )
    const shapeWrite = declareIssues('minimax_video', 'MiniMax-H3', { ...minimaxDeclared, verified: false })
    check(shapeWrite.length > 0, `结构非法（verified 非 true）保存被拒（实得 ${shapeWrite.join('；') || '放行'}）`)
    const whWrite = declareIssues('comfyui_video', 'probe-workflow', { model: 'probe-workflow', verified: true, modes: ['t2v'], durations: [20], aspectRatios: ['9:16'], resolution: '720p' })
    check(
      whWrite.some((e) => e.includes('resolution')),
      `像素通道记画质档位在写侧被点名（读侧本就会置空，实得 ${whWrite.join('；') || '放行'}）`,
    )
    const noModelWrite = declareIssues('minimax_video', '', minimaxDeclared)
    check(noModelWrite.length > 0, `实例未填模型时声明不生效，写侧拒绝而非留一根死配置（实得 ${noModelWrite.join('；') || '放行'}）`)
  }
  const cfgRouteSrc = lexSource(readFileSync(new URL('../src/routes/api-configs.ts', import.meta.url), 'utf8')).code
  const entries = (cfgRouteSrc.match(/\bassertVideoCapsOrThrow\s*\(/g) ?? []).length
  const judges = (cfgRouteSrc.match(/\bvideoCapsDeclarationIssues\s*\(/g) ?? []).length
  // 接线按入口计数（定义处那次不算）：判定调用只有一处，任何第二个入口想自己再判一遍都会改变这两个数
  check(entries - 1 === 2 && judges === 1, `新建与更新两个入口都过同一声明闸且判定单点（实得 ${entries - 1} 个入口 / ${judges} 处判定调用）`)
  check(!/\bvideoCapabilitiesSchema\b/.test(cfgRouteSrc), '路由不自行解析声明结构（判定单点在能力解析出口）')

  const dynamicPlan = (durations: number[], duration: number): Record<string, unknown> => {
    const lines = durations.map((_, i) => ({
      id: `l${i + 1}`,
      text: `第${i + 1}句旁白`,
    }))
    return {
      title: '能力声明探针',
      summary: '验证读侧预检按实例声明档位判定',
      genre: 'science',
      duration,
      aspectRatio: '9:16',
      language: 'zh-CN',
      mode: 'dynamic',
      style: '探针风格',
      script: lines.map((l) => l.text).join('。'),
      lines,
      shots: durations.map((d, i) => ({
        id: `s${i + 1}`,
        duration: d,
        image_prompt: `画面${i + 1}`,
        motion_prompt: '缓慢推近',
        lines: [`l${i + 1}`],
      })),
    }
  }

  // ---- 真实入口面：离线端点 + 声明写侧闸 + 读侧预检 + 模板预填 ----
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : String(input)
    if (!url.startsWith('http://localhost:0/offline')) throw new Error(`探针禁止外部网络：${url}`)
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: '{}' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  try {
    const { initDb } = await import('../src/db')
    await initDb()
    const { bootstrapActions } = await import('../src/bootstrap-actions')
    bootstrapActions()
    const { app } = await import('../src/app')
    const post = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let json: any = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json }
    }
    const put = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
      const res = await app.request(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let json: any = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json }
    }
    const badJson = await app.request('/api/v1/creation-sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    const badJsonBody = (await badJson.json()) as { error?: { code?: string } }
    check(badJson.status === 400 && badJsonBody.error?.code === 'bad_json', '端点夹具经由 HTTP 路由入口：畸形 JSON 由路由 bad_json 拒绝而非直达服务函数')
    const configs = [
      {
        provider_key: 'deepseek_llm',
        service_type: 'llm',
        name: '探针离线 LLM',
        base_url: 'http://localhost:0/offline',
        api_key: 'probe-key',
        model: 'probe-llm',
        is_default: true,
      },
      {
        provider_key: 'localai_video',
        service_type: 'video',
        name: '探针离线视频',
        base_url: 'http://localhost:0/offline',
        api_key: 'probe-key',
        model: 'fake-video',
        is_default: true,
      },
      {
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: '探针离线语音',
        base_url: 'http://localhost:0/offline',
        api_key: 'probe-key',
        model: 'probe-tts',
        extra: { voice: 'probe-voice' },
        pricing: { char: 0.1 },
        is_default: true,
      },
      {
        provider_key: 'openai_image',
        service_type: 'image',
        name: '探针离线图像',
        base_url: 'http://localhost:0/offline',
        api_key: 'probe-key',
        model: 'probe-img',
        pricing: { image: 0.1 },
        is_default: true,
      },
    ]
    let videoConfigId = 0
    for (const cfg of configs) {
      const reg = await post('/api/v1/api-configs', cfg)
      if (reg.status >= 400) throw new Error(`实例注册失败：HTTP ${reg.status} ${JSON.stringify(reg.json)}`)
      if (cfg.service_type === 'video') videoConfigId = Number(reg.json?.config?.id)
    }

    // 旧版会话创建入口随批准链退场（410 easy_retired 由专项退场探针看守）；读侧预检仍在自主循环的
    // preflight 工具里被真实调用，故项目改为直插——断言面仍是生产代码 preflightPlan，不是自造结论。
    const { db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    const nowTs = Date.now()
    const [projectRow] = await db.insert(projects).values({ name: '能力声明探针', brief: 'b', genre: 'other', templateKey: 'mengbao-episode', status: 'active', settings: '{}', tags: '[]', createdAt: nowTs, updatedAt: nowTs }).returning()
    const projectId = Number(projectRow!.id)
    check(Number.isInteger(projectId) && projectId > 0, `读侧预检夹具项目可建且返回项目 id（id ${projectId}）`)

    const validCaps = {
      model: 'fake-video',
      verified: true,
      modes: ['i2v', 't2v'],
      durations: [8],
      aspectRatios: ['9:16'],
    }
    const validUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: validCaps } })
    if (validUpdate.status >= 400) throw new Error(`声明配置写入失败：HTTP ${validUpdate.status} ${JSON.stringify(validUpdate.json)}`)
    const dynamicPlan32 = dynamicPlan([8, 8, 8, 8], 32)
    const validPf = await preflightPlan(projectId, creationPlanSchema.parse(dynamicPlan32))
    check(validPf.ready === true, `落在背书表内的实例声明下 4×8=32 方案预检通过（ready=${validPf.ready}）`)
    const aspectPf = await preflightPlan(projectId, creationPlanSchema.parse({ ...dynamicPlan32, aspectRatio: '16:9' }))
    check(!aspectPf.ready && aspectPf.issues[0]?.code === 'aspect_unsupported' && aspectPf.issues[0]?.message === '已核实的视频模型不支持本方案画幅，请修改方案', `画幅拒绝的码与文案与抽取前逐位一致（${aspectPf.issues[0]?.code ?? '无'}：${aspectPf.issues[0]?.message ?? '无'}）`)
    const prefillRes = await app.request(`/api/v1/templates/mengbao-episode/prefill?project_id=${projectId}`)
    const prefillJson: any = await prefillRes.json().catch(() => null)
    const prefillVideo = prefillJson?.overrides?.video
    check(prefillRes.status === 200 && prefillVideo?.providerKey === 'localai_video' && prefillVideo?.model === 'fake-video' && JSON.stringify(prefillVideo?.durations) === '[8]' && prefillVideo?.defaultDuration === 8 && prefillVideo?.consumption === 'wh' && JSON.stringify(prefillVideo?.selectableResolutions) === '[]' && prefillVideo?.defaultResolution === null, `预填视频覆盖消费同一实例声明出口，且像素通道不给档位候选（期望时长档 [8]/默认 8/候选空，实得 ${JSON.stringify(prefillVideo?.durations ?? null)}/默认 ${prefillVideo?.defaultDuration ?? '无'}/候选 ${JSON.stringify(prefillVideo?.selectableResolutions ?? null)}）`)

    // 越界声明现在在保存入口就被拒（写侧闸与读侧同源文案）；读侧兜底仍要覆盖，
    // 故绕开入口直插库模拟历史脏数据 / 手工改库，验证预检依旧响亮拒绝而不是静默放行。
    const badCaps = { ...validCaps, durations: [20] }
    const badUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: badCaps } })
    const badWriteMsg = String(badUpdate.json?.error?.message ?? '')
    check(badUpdate.status === 400 && badUpdate.json?.error?.code === 'bad_capabilities' && badWriteMsg.includes('请校正能力声明'), `越界声明在保存入口按 400 拒绝并复用读侧文案（HTTP ${badUpdate.status}，码 ${badUpdate.json?.error?.code ?? '无'}）`)
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    await db
      .update(apiConfigs)
      .set({ extra: JSON.stringify({ creationCapabilities: badCaps }) })
      .where(eq(apiConfigs.id, videoConfigId))
    const badCapability = resolveVideoInstanceCapabilities('localai_video', 'fake-video', { creationCapabilities: badCaps })
    const badIssue = badCapability.kind === 'declared' ? badCapability.issue : null
    check(badCapability.kind === 'declared' && !!badIssue && badIssue.code === 'duration_unsupported' && badIssue.message.includes('2/3/4/5/6/7/8 秒') && badIssue.message.includes('请校正能力声明'), `越界声明的预检 issue 点名适配器合法档位与校正动作（${badIssue?.message ?? '无'}）`)
    const badPf = await preflightPlan(projectId, creationPlanSchema.parse(dynamicPlan32))
    const badPfIssue = badPf.issues.find((i) => i.code === 'duration_unsupported')
    check(!!badIssue && !badPf.ready && !!badPfIssue && badPfIssue.message.includes(badIssue.message) && badPfIssue.message.includes('2/3/4/5/6/7/8 秒') && !badPfIssue.message.includes('15 秒'), `脏数据越界声明的读侧预检透出与能力出口同源的可行动文案（${badPfIssue?.message.slice(0, 110) ?? '无'}…）`)
    await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: validCaps } })

    // 单镜平台上界高于实例顶档时，收窄仍以实例档位为准；拒绝要按镜头点名并列出可选档位，
    // 让自主循环一次就能把该镜改到合法档。
    const tierCaps = { ...validCaps, durations: [4, 8] }
    const tierUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: tierCaps } })
    if (tierUpdate.status >= 400) throw new Error(`多档声明配置写入失败：HTTP ${tierUpdate.status} ${JSON.stringify(tierUpdate.json)}`)
    const overTierPf = await preflightPlan(projectId, creationPlanSchema.parse(dynamicPlan([10, 8, 8, 6], 32)))
    const overTierIssue = overTierPf.issues.find((i) => i.code === 'duration_unsupported')
    check(!overTierPf.ready && !!overTierIssue && overTierIssue.message.includes('s1') && overTierIssue.message.includes('10 秒') && overTierIssue.message.includes('4 / 8 秒'), `镜头超出实例顶档时按镜头点名并列出该实例全部可选档位（${overTierIssue?.message ?? '无'}）`)

    // 镜长落在两档之间时按「不低于请求的最短档」取齐，计费秒数随之抬高——这个差额必须可观测，
    // 否则界面上「方案 24 秒、账上 28 秒」无从归因。
    const snapPf = await preflightPlan(projectId, creationPlanSchema.parse(dynamicPlan([4, 6, 8, 6], 24)))
    check(snapPf.ready === true && snapPf.estimate.videoSeconds === 28, `逐镜取齐到实例背书档后计费秒数按档位合计（方案 24 秒，实得 ${snapPf.estimate.videoSeconds} 秒）`)

    // 声明合法且严格窄于背书表：只声明 2 秒档，16 镜 × 2 秒 = 32 秒高于最短成片 10 秒；读侧预检不被更宽档位覆盖。
    const narrowCaps = { ...validCaps, durations: [2] }
    const narrowUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: narrowCaps } })
    if (narrowUpdate.status >= 400) throw new Error(`窄声明配置写入失败：HTTP ${narrowUpdate.status} ${JSON.stringify(narrowUpdate.json)}`)
    const narrowPlanInput = creationPlanSchema.parse(
      dynamicPlan(
        Array.from({ length: 16 }, () => 2),
        32,
      ),
    )
    const narrowPf = await preflightPlan(projectId, narrowPlanInput)
    check(narrowPf.ready === true && narrowPlanInput.shots.length === 16 && narrowPlanInput.shots.every((s) => s.duration === 2) && narrowPlanInput.duration === 32, `声明严格窄于背书表时 16×2=32 预检照常通过（ready=${narrowPf.ready}）`)

    // 声明单画幅：实例只声明 1:1 时读侧预检按声明事实拒绝 9:16 方案（规划期 clamp 改写随 plan 形退场）。
    const aspectCaps = { ...validCaps, aspectRatios: ['1:1'] }
    const aspectUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: aspectCaps } })
    if (aspectUpdate.status >= 400) throw new Error(`单画幅声明配置写入失败：HTTP ${aspectUpdate.status} ${JSON.stringify(aspectUpdate.json)}`)
    const aspectOnlyPf = await preflightPlan(projectId, creationPlanSchema.parse(dynamicPlan32))
    const aspectOnlyIssue = aspectOnlyPf.issues.find((i) => i.code === 'aspect_unsupported')
    check(!aspectOnlyPf.ready && !!aspectOnlyIssue, '声明单画幅时 9:16 方案在读侧预检按声明事实拒绝（不静默改写）')

    // ---- 结构针：声明闸与读侧预检消费同一个能力解析出口；工具面骨架从方案契约派生并自证 ----
    const preflightSrc = readFileSync(new URL('../src/services/creation-chat/preflight.ts', import.meta.url), 'utf8')
    const apiConfigsSrc = readFileSync(new URL('../src/routes/api-configs.ts', import.meta.url), 'utf8')
    const shapeSrc = readFileSync(new URL('../src/services/creation-chat/agent-plan-shape.ts', import.meta.url), 'utf8')
    check(capsGateWired(preflightSrc, apiConfigsSrc), '结构：写侧声明闸导出并复用同一个能力解析出口，且对已声明/未核实两态分别说话')
    check(planSkeletonWired(shapeSrc), '结构：工具面骨架从方案校验器派生边界、消费同一单镜平台上界常数并回灌校验器自证')
    // 负例：把声明闸里对出口的调用行替换成同文注释必须判红（注释不冒充真实消费）
    const gateBodySrc = gateBodyOf(lexSource(preflightSrc).code)
    const gateCallLine = /^.*\bresolveVideoInstanceCapabilities\s*\(.*$/m.exec(gateBodySrc)?.[0] ?? ''
    const commentedGate = gateCallLine.length > 0 ? preflightSrc.replace(gateCallLine, `// ${gateCallLine}`) : preflightSrc
    check(gateCallLine.length > 0 && commentedGate !== preflightSrc && !capsGateWired(commentedGate, apiConfigsSrc), '结构针负例：声明闸不再调用能力出口时改注释必须判红（注释不冒充真实消费）')
    // 负例：保存入口不再调用声明闸必须判红（读写口径不得分叉）
    const routeCallsGateLine = /^.*\bvideoCapsDeclarationIssues\s*\(.*$/m.exec(apiConfigsSrc)?.[0] ?? ''
    const commentedRoute = routeCallsGateLine.length > 0 ? apiConfigsSrc.replace(routeCallsGateLine, `// ${routeCallsGateLine}`) : apiConfigsSrc
    check(routeCallsGateLine.length > 0 && commentedRoute !== apiConfigsSrc && !capsGateWired(preflightSrc, commentedRoute), '结构针负例：保存入口不再调用声明闸必须判红（判定单点不得绕开）')
    // 形态无关自证：等价重构与引号/换行/分号形态都不影响判定（函数名与冒号间允许换行，覆盖多行签名写法）
    const arrowPreflight = preflightSrc.replace(/export\s+function\s+(videoCapsDeclarationIssues)\s*\(([\s\S]*?)\)\s*:\s*string\[\]\s*\{/, 'export const $1 = ($2): string[] => {')
    check(arrowPreflight !== preflightSrc && capsGateWired(arrowPreflight, apiConfigsSrc), '结构针等价重构自证：export function 改写成 export const 箭头函数仍通过')
    const quoteFlippedPreflight = flipStringQuotes(preflightSrc, '"')
    const quoteFlippedRoute = flipStringQuotes(apiConfigsSrc, '"')
    check(quoteFlippedPreflight.flipped > 0 && quoteFlippedRoute.flipped > 0 && capsGateWired(quoteFlippedPreflight.src, quoteFlippedRoute.src), `结构针形态无关：单双引号翻面后仍通过（翻面 ${quoteFlippedPreflight.flipped}/${quoteFlippedRoute.flipped} 处）`)
    const lfPreflight = preflightSrc.replace(/\r\n/g, '\n')
    const crlfPreflight = lfPreflight.replace(/\n/g, '\r\n')
    const lfRoute = apiConfigsSrc.replace(/\r\n/g, '\n')
    const crlfRoute = lfRoute.replace(/\n/g, '\r\n')
    check(lfPreflight !== crlfPreflight && capsGateWired(lfPreflight, lfRoute) && capsGateWired(crlfPreflight, crlfRoute), '结构针形态无关：LF 与 CRLF 换行形态下均通过')
    const withSemicolons = (src: string): string => src.replace(/\)(?=\r?\n)/g, ');')
    const semicolonPreflight = withSemicolons(preflightSrc)
    const semicolonRoute = withSemicolons(apiConfigsSrc)
    check(semicolonPreflight !== preflightSrc && semicolonRoute !== apiConfigsSrc && capsGateWired(semicolonPreflight, semicolonRoute), '结构针形态无关：语句尾追加分号后仍通过')
    const brokenShape = shapeSrc.replace(/\bnum\(\s*shotDuration\.maximum\s*,/, 'num(\n      shotDuration.maximum,')
    check(brokenShape !== shapeSrc && planSkeletonWired(brokenShape), '结构针形态无关：骨架取上界的属性链断行后仍通过')
    const wrongCeilingShape = shapeSrc.replace(/\bPLAN_SHOT_DURATION_MAX\b/g, 'PLAN_DURATION_MAX')
    check(wrongCeilingShape !== shapeSrc && !planSkeletonWired(wrongCeilingShape), '结构针负例：骨架改抄成片上界而非单镜上界必须判红')
  } finally {
    globalThis.fetch = origFetch
  }

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  cleanup()
  process.exit(failed ? 1 : 0)
}

void main()
