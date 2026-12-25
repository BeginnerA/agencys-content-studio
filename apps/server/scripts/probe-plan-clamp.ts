/**
 * 方案钳制与规划错误映射门禁（无供应商请求）：
 * - 静态面：镜头档位钳制后若凑不满成片最短总时长（模型最大镜长 × 镜数 < 最短成片），必须响亮拒绝并
 *   点名模型最大镜长、当前镜数、最短时长与两条出路，而不是把违反契约的方案交给 schema；
 *   规划错误映射把「方案契约校验失败」与「AI 配置/响应异常」区分开，不可满足原因不得被兜成通用文案；
 *   已可满足的 4×8=32 形状、人物对白方案按通用规则处理（对白专用分支已退场）、未登记模型（caps=null）路径零漂移。
 * - 真实规划面：离线 LLM 桩 + 默认视频实例（档位上限 8 秒）走真实创建会话端点，确认用户看到的是
 *   可行动原因而不是兼容兜底；同一路径下 4×8=32 方案仍正常产出可确认方案。
 * - 声明的写侧闸：实例 creationCapabilities 的越界/失效形状在保存入口（POST/PUT /api-configs）就 400，
 *   文案与读侧 issue 同源；读侧兜底改用直插库夹具覆盖（历史脏数据仍要在预检被响亮拒绝）。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { flipStringQuotes, isolatedEnv, quotedSource } from './probe-lib'
import { lexSource } from './lex-source'

// 立项信息归一需要真实出厂模板目录来解析专业默认模板；模板只读使用，不写桥接目录。
const { cleanup } = isolatedEnv('plan-clamp', {
  bridge: ['templates', 'prompts'],
})

// 方案默认配乐档是「曲库自动选曲」：预检要求候选非空；放一条只列目录的占位候选（不解码、不播放）。
const bgmDir = join(process.env.CSTUDIO_WORKSPACE!, 'bgm-library')
mkdirSync(bgmDir, { recursive: true })
writeFileSync(join(bgmDir, 'probe-candidate.mp3'), Buffer.alloc(0))
process.env.MONTAGE_BGM_DIR = bgmDir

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

function capabilityOutletWired(preflightSrc: string, planningSrc: string): boolean {
  const pf = lexSource(preflightSrc).code
  const pl = lexSource(planningSrc).code
  const declared = /\bexport\s+(?:async\s+)?(?:function|const)\s+resolveVideoInstanceCapabilities\b/.test(pf)
  const preflightCalls = /\bresolveVideoInstanceCapabilities\s*\([^)]*\.providerKey\b/.test(pf)
  const preflightDeclaredGuard = new RegExp(`\\bcapability\\.kind\\s*===\\s*${quotedSource('declared')}`).test(pf)
  const preflightUnverifiedGuard = new RegExp(`\\bcapability\\.kind\\s*===\\s*${quotedSource('unverified')}`).test(pf)
  const planningCalls = /\bresolveVideoInstanceCapabilities\s*\([^)]*\.providerKey\b/.test(pl)
  const inlineToModelCaps = /\bresolveVideoInstanceCapabilities\s*\([^)]*\)\s*\.\s*modelCaps\b/.test(pl)
  const bound = /\b(?:const|let)\s+(\w+)\s*=\s*resolveVideoInstanceCapabilities\s*\(/.exec(pl)?.[1] ?? ''
  const boundConsumes = !!bound && new RegExp(`\\b${bound}\\s*\\.\\s*modelCaps\\b`).test(pl)
  const noInlineParse = !/\bresolveVideoCaps\s*\(/.test(pl)
  return declared && preflightCalls && preflightDeclaredGuard && preflightUnverifiedGuard && planningCalls && (inlineToModelCaps || boundConsumes) && noInlineParse
}

async function main(): Promise<void> {
  const { clampPlanToCaps } = await import('../src/services/creation-chat/clamp')
  const { creationPlanSchema, PLAN_SHOT_DURATION_MAX } = await import('../src/services/creation-chat/contract')
  const { planningFailureMessage, rejectUnsatisfiablePlan, buildCapsConstraintMessage } = await import('../src/services/creation-chat/planning')
  const { preflightPlan, resolveVideoInstanceCapabilities } = await import('../src/services/creation-chat/preflight')
  const { CreationError } = await import('../src/services/creation-chat/contract')
  type VideoModelCaps = import('../src/adapters/video-capabilities').VideoModelCaps

  const caps = {
    modes: ['i2v', 't2v'],
    durations: [2, 3, 4, 5, 6, 7, 8],
    aspectRatios: ['9:16', '16:9', '1:1'],
    resolutions: ['480p'],
    defaultDuration: 4,
    defaultResolution: '480p',
  } as VideoModelCaps

  // ---- 能力解析单一出口：预检与规划钳制抽取前后判定逐位等价 ----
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
  check(declaredHit.kind === 'declared' && declaredHit.issue === null && declaredHit.caps.durations.join('/') === '4/5' && declaredHit.modelCaps.durations.join('/') === '4/5', '能力解析命中实例显式声明并透出声明档位给规划钳制')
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
  check(declared20.kind === 'declared' && declared20.issue === null && declared20.modelCaps.durations.join('/') === '20', '无背书表供应商的合法显式声明被规划钳制看见')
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

  const narrationPlan = (durations: number[], duration: number, mode: 'slideshow' | 'dynamic' = 'slideshow'): Record<string, unknown> => {
    const lines = durations.map((_, i) => ({
      id: `l${i + 1}`,
      text: `第${i + 1}句旁白`,
    }))
    return {
      title: '钳制探针',
      summary: '验证镜头档位与成片时长契约',
      genre: 'science',
      duration,
      aspectRatio: '9:16',
      language: 'zh-CN',
      mode,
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
  const dialoguePlan = (durations: number[], duration: number): Record<string, unknown> => {
    const lines = durations.map((_, i) => ({
      id: `l${i + 1}`,
      text: `第${i + 1}句对白`,
      speaker: i % 2 === 0 ? 'a' : 'b',
    }))
    return {
      title: '对白钳制探针',
      summary: '验证对白分支总时长重算',
      genre: 'story',
      duration,
      aspectRatio: '9:16',
      language: 'zh-CN',
      mode: 'dynamic',
      style: '探针风格',
      performance: 'dialogue',
      script: lines.map((l) => l.text).join('。'),
      lines,
      cast: [
        { id: 'a', name: '甲', appearance: '短发外套', voice: '温和' },
        { id: 'b', name: '乙', appearance: '长发围巾', voice: '清亮' },
      ],
      shots: durations.map((d, i) => ({
        id: `s${i + 1}`,
        duration: d,
        image_prompt: `画面${i + 1}`,
        motion_prompt: '对话中景',
        lines: [`l${i + 1}`],
        characters: [i % 2 === 0 ? 'a' : 'b'],
      })),
    }
  }

  // ---- 不可满足形状：2 个镜头 × 模型最大 4 秒 = 8 秒 < 最短成片 10 秒 ----
  const smallCaps = { ...caps, durations: [1, 2, 3, 4] } as VideoModelCaps
  const short = clampPlanToCaps(narrationPlan([5, 5], 10) as never, smallCaps, true)
  const u = short.report.unsatisfiable
  check(!!u, '镜头和低于最短成片时钳制报告给出不可满足标记')
  check(u?.kind === 'too_short', `不可满足类型为镜头和过短（实际 ${u?.kind ?? '无'}）`)
  check(u?.maxShotSeconds === 4 && u?.shotCount === 2 && u?.sumSeconds === 8, `拒绝原因带模型最大镜长/镜数/钳后和（${u?.maxShotSeconds}/${u?.shotCount}/${u?.sumSeconds}）`)
  check(u?.minShots === 3 && u!.minShots > u!.shotCount, `给出达到最短成片所需最少镜头数且严格大于现镜头数（实际 ${u?.minShots}）`)
  check(u?.message.includes('2 个镜头即使都按最长档也只能凑到 8 秒') === true, `文案的凑秒上限取可达上限而非当前钳后和（${u?.message.slice(0, 60)}…）`)
  check(creationPlanSchema.safeParse(short.plan).success, '钳制函数不返回违反自身契约的方案（原方案仍合法，拒绝由调用方统一执行）')

  // 调用方（规划链）必须按同一入口拒绝；用户可见文案不得是通用兜底。
  let rejected: unknown = null
  try {
    rejectUnsatisfiablePlan(short.report)
  } catch (err) {
    rejected = err
  }
  const shown = planningFailureMessage(rejected)
  check(rejected instanceof CreationError && rejected.code === 'plan_unsatisfiable', `规划链抛可诊断拒绝（实际 ${rejected instanceof CreationError ? rejected.code : String(rejected)}）`)
  check(shown.includes('单镜最长 4 秒') && shown.includes('2 个镜头') && shown.includes('成片最短总时长 10 秒') && shown.includes('至少 3 个') && shown.includes('增加镜头') && shown.includes('模型'), `拒绝文案点名最大镜长/镜数/最短时长与两条出路（${shown.slice(0, 80)}…）`)
  check(shown.includes('本次请求可能已计费'), '拒绝文案保留计费事实提示')
  check(!shown.includes('规划未完成'), '拒绝文案不是「规划未完成」兼容兜底')

  // 单镜 1 秒档：10 秒下限仍需 10 个镜头（未超镜头上限 16），按 too_short 给出最少镜头数
  const oneSecond = { ...caps, durations: [1] } as VideoModelCaps
  const impossible = clampPlanToCaps(narrationPlan([15, 15], 30) as never, oneSecond, true)
  check(impossible.report.unsatisfiable?.kind === 'too_short' && impossible.report.unsatisfiable.minShots === 10 && impossible.report.unsatisfiable.message.includes('至少 10 个') && impossible.report.unsatisfiable.message.includes('支持更长镜长'), `单镜 1 秒档低于最短成片时按 too_short 给出最少 10 镜（${impossible.report.unsatisfiable?.kind ?? '无'}）`)
  // 排满 16 镜仍不够（单镜最长 0.5 秒 × 16 = 8 秒 < 10 秒）：只能换支持更长镜长的模型
  const halfSecond = { ...caps, durations: [0.5] } as VideoModelCaps
  const shotLimited = clampPlanToCaps(narrationPlan([15, 15], 30) as never, halfSecond, true)
  check(shotLimited.report.unsatisfiable?.kind === 'shot_limit' && shotLimited.report.unsatisfiable.message.includes('支持更长镜长') && shotLimited.report.unsatisfiable.message.includes('16'), `排满镜头上限也不可达时只建议换模型（${shotLimited.report.unsatisfiable?.kind ?? '无'}）`)

  // ---- 可达但钳后和过短：必须补齐，不得误判不可满足 ----
  const fillCaps = { ...caps, durations: [1, 2, 3] } as VideoModelCaps
  const fillable = clampPlanToCaps(narrationPlan([1, 1, 4, 4], 10) as never, fillCaps, true)
  check(!fillable.report.unsatisfiable, '4 镜 snap 后 1+1+3+3=8s、档位最长 3s（可达 12s）不判不可满足')
  check(fillable.plan.duration === 10 && fillable.plan.shots.reduce((n, s) => n + s.duration, 0) === 10 && fillable.plan.shots.map((s) => s.duration).join('/') === '3/1/3/3' && fillable.report.notes.some((n) => n.includes('镜头时长补齐到成片最短 10 秒')), `可达方案被补齐到最短成片且镜头和=成片时长（duration ${fillable.plan.duration} / 镜头 ${fillable.plan.shots.map((s) => s.duration).join('/')}）`)
  check(
    fillable.plan.shots.every((s) => fillCaps.durations.includes(s.duration)),
    '补齐后的单镜时长仍落在模型档位内',
  )
  check(creationPlanSchema.safeParse(fillable.plan).success, '补齐结果满足方案契约')
  const wideCaps = { ...caps, durations: [5, 15] } as VideoModelCaps
  const aboveMin = clampPlanToCaps(narrationPlan([5, 5, 5, 5], 20) as never, wideCaps, true)
  check(!aboveMin.report.unsatisfiable && aboveMin.report.changed === false && aboveMin.plan.duration === 20 && aboveMin.plan.shots.every((s) => s.duration === 5), `4×5=20s 已高于最短成片 10s：原样通过不补齐（duration ${aboveMin.plan.duration}）`)

  // 平台上界内的更长档位必须原样可用：单镜 18 秒在 4–30 秒档位下上取到 20，不再被截到 15
  const longTierCaps = { ...caps, durations: [4, 5, 10, 15, 20, 30] } as VideoModelCaps
  const longSnap = clampPlanToCaps(narrationPlan([18, 18], 36) as never, longTierCaps, true)
  check(!longSnap.report.unsatisfiable && longSnap.plan.duration === 40 && longSnap.plan.shots.every((s) => s.duration === 20) && creationPlanSchema.safeParse(longSnap.plan).success, `更长档位按就近上取落档而非截到旧上界（镜头 ${longSnap.plan.shots.map((s) => s.duration).join('/')} / 总 ${longSnap.plan.duration}）`)

  // 单镜时长平台上界优先于模型档位：档位含上界之外的值时，补齐与上取都不得产出违反契约的镜头
  const overTierCaps = { ...caps, durations: [5, 15, 50] } as VideoModelCaps
  const bounded = clampPlanToCaps(narrationPlan([5, 5], 30) as never, overTierCaps, true)
  check(!bounded.report.unsatisfiable && bounded.plan.duration === 10 && bounded.plan.shots.every((s) => s.duration <= PLAN_SHOT_DURATION_MAX && overTierCaps.durations.includes(s.duration)), `恰在下界不额外补齐且受单镜平台上界约束（镜头 ${bounded.plan.shots.map((s) => s.duration).join('/')}）`)
  check(creationPlanSchema.safeParse(bounded.plan).success, '档位含 50s 时补齐结果仍满足方案契约')
  const snappedOver = clampPlanToCaps(narrationPlan([16, 16], 32) as never, overTierCaps, true)
  check(snappedOver.plan.shots.every((s) => s.duration <= PLAN_SHOT_DURATION_MAX && s.duration !== 50) && creationPlanSchema.safeParse(snappedOver.plan).success, `snap 档位选择同样过滤平台上界之外的档位（镜头 ${snappedOver.plan.shots.map((s) => s.duration).join('/')}）`)

  // 平台上界本身由契约钉死：恰好上界的镜头合法，越出一秒在 schema 层响亮拒绝而非静默夹取
  const atCeiling = creationPlanSchema.safeParse(narrationPlan([PLAN_SHOT_DURATION_MAX, PLAN_SHOT_DURATION_MAX], PLAN_SHOT_DURATION_MAX * 2))
  const overCeiling = creationPlanSchema.safeParse(narrationPlan([PLAN_SHOT_DURATION_MAX + 1, 44], 90))
  const ceilingIssue = overCeiling.success ? null : overCeiling.error.issues.find((i) => i.path[0] === 'shots' && i.path[2] === 'duration')
  check(atCeiling.success && !overCeiling.success && ceilingIssue?.path[1] === 0, `单镜恰好 ${PLAN_SHOT_DURATION_MAX} 秒过契约、${PLAN_SHOT_DURATION_MAX + 1} 秒被 schema 按镜头时长拒绝（实得 ${atCeiling.success ? '接受' : '拒绝'}/${overCeiling.success ? '接受' : '拒绝'}，issue 命中第 ${ceilingIssue ? Number(ceilingIssue.path[1]) + 1 : 0} 镜）`)

  // ---- 超上限：仍按 too_long 拒绝，不把违反契约的方案交给 schema ----
  const tooLong = clampPlanToCaps(narrationPlan([15, 15, 15, 15, 15, 15, 15, 15, 15, 15], 30) as never, wideCaps, true)
  check(tooLong.report.unsatisfiable?.kind === 'too_long' && tooLong.report.unsatisfiable.sumSeconds === 150 && tooLong.plan.duration === 30, `10×15=150s → too_long 且返回原方案不交 schema（和 ${tooLong.report.unsatisfiable?.sumSeconds}）`)
  let tooLongRejected: unknown = null
  try {
    rejectUnsatisfiablePlan(tooLong.report)
  } catch (err) {
    tooLongRejected = err
  }
  check(tooLongRejected instanceof CreationError && tooLongRejected.code === 'plan_unsatisfiable', `超上限方案由规划链统一拒绝（实际 ${tooLongRejected instanceof CreationError ? tooLongRejected.code : String(tooLongRejected)}）`)
  const reachableMsg = tooLong.report.unsatisfiable?.message ?? ''
  check(reachableMsg.includes('最短档 5 秒') && reachableMsg.includes('可降到 50 秒') && reachableMsg.includes('仍可达标') && reachableMsg.includes('缩短单镜时长或减少镜头数量'), `too_long 可达分支给出可达结论与自洽建议（${reachableMsg.slice(0, 100)}…）`)
  const crowdedCaps = { ...caps, durations: [10, 15] } as VideoModelCaps
  const crowdedLong = clampPlanToCaps(narrationPlan([15, 15, 15, 15, 15, 15, 15, 15, 15, 15], 30) as never, crowdedCaps, true)
  const crowdedMsg = crowdedLong.report.unsatisfiable?.message ?? ''
  check(crowdedLong.report.unsatisfiable?.kind === 'too_long' && crowdedMsg.includes('即使都缩到最短档 10 秒也有 100 秒') && crowdedMsg.includes('减到至多 9 个') && crowdedMsg.includes('支持更短单镜档位') && !crowdedMsg.includes('缩短单镜时长'), `too_long 不可达分支不给出自相矛盾的缩镜长建议（${crowdedMsg.slice(0, 100)}…）`)

  // ---- 空可用档位：任何总时长形态都必须响亮拒绝，不得把无档位当成 0 秒档或成功态 ----
  const badTokens = ['0–0', '最短档 0 秒', '缩到最短档 0 秒', '可降到 0 秒', '缩短单镜时长']
  const noTierCaps = { ...caps, durations: [50], defaultDuration: 50 } as VideoModelCaps
  const emptyMid = clampPlanToCaps(narrationPlan([20, 20], 40) as never, noTierCaps, true)
  const emptyMidMsg = emptyMid.report.unsatisfiable?.message ?? ''
  check(emptyMid.report.unsatisfiable?.kind === 'no_usable_duration' && emptyMidMsg.includes('50 秒') && emptyMidMsg.includes('45 秒') && emptyMidMsg.includes('视频模型') && emptyMidMsg.includes('档位配置') && emptyMidMsg.includes('可能已计费') && badTokens.every((t) => !emptyMidMsg.includes(t)), `空可用档位在总时长区间内也响亮拒绝且文案自洽（${emptyMidMsg.slice(0, 90)}…）`)
  const emptyInRange = clampPlanToCaps(narrationPlan([10, 10], 20) as never, noTierCaps, true)
  const emptyInRangeMsg = emptyInRange.report.unsatisfiable?.message ?? ''
  check(emptyInRange.report.unsatisfiable?.kind === 'no_usable_duration' && emptyInRange.report.unsatisfiable.sumSeconds === 20 && badTokens.every((t) => !emptyInRangeMsg.includes(t)), `空可用档位在总时长区间内（镜头和 20s）同样拒绝且不拼 0 秒句子（kind ${emptyInRange.report.unsatisfiable?.kind ?? '无'} / 和 ${emptyInRange.report.unsatisfiable?.sumSeconds ?? '无'}）`)
  // 真正低于最短成片下限（和 4s < 10s）且档位为空：空档位判定先于总时长判定，命中 no_usable_duration 而非 too_short
  const emptyBelowMin = clampPlanToCaps(narrationPlan([2, 2], 4) as never, noTierCaps, true)
  const emptyBelowMinMsg = emptyBelowMin.report.unsatisfiable?.message ?? ''
  check(emptyBelowMin.report.unsatisfiable?.kind === 'no_usable_duration' && emptyBelowMin.report.unsatisfiable.sumSeconds === 4 && emptyBelowMin.report.unsatisfiable.minDuration === 10 && emptyBelowMinMsg.includes('45 秒') && emptyBelowMinMsg.includes('档位配置') && badTokens.every((t) => !emptyBelowMinMsg.includes(t)) && !emptyBelowMinMsg.includes('低于成片最短总时长'), `空可用档位在镜头和 4s 低于最短成片 10s 时仍按空档位优先归 no_usable_duration（kind ${emptyBelowMin.report.unsatisfiable?.kind ?? '无'} / 和 ${emptyBelowMin.report.unsatisfiable?.sumSeconds ?? '无'}）`)
  const emptyOver = clampPlanToCaps(
    narrationPlan(
      Array.from({ length: 6 }, () => 20),
      120,
    ) as never,
    noTierCaps,
    true,
  )
  const emptyOverMsg = emptyOver.report.unsatisfiable?.message ?? ''
  check(emptyOver.report.unsatisfiable?.kind === 'no_usable_duration' && emptyOver.report.unsatisfiable.sumSeconds === 120 && badTokens.every((t) => !emptyOverMsg.includes(t)) && emptyOverMsg.includes('45 秒') && emptyOverMsg.includes('档位配置'), `空可用档位在超上限形态不走 too_long、不拼 0 秒句子（${emptyOverMsg.slice(0, 90)}…）`)
  let emptyRejected: unknown = null
  try {
    rejectUnsatisfiablePlan(emptyMid.report)
  } catch (err) {
    emptyRejected = err
  }
  check(emptyRejected instanceof CreationError && emptyRejected.code === 'plan_unsatisfiable' && emptyRejected.status === 422, `空可用档位复用既有 plan_unsatisfiable 422 拒绝通道（${emptyRejected instanceof CreationError ? `${emptyRejected.code}/${emptyRejected.status}` : String(emptyRejected)}）`)
  const emptyOutTierCaps = { ...caps, durations: [50, 60], defaultDuration: 60 } as VideoModelCaps
  const emptyC = clampPlanToCaps(narrationPlan([16, 16], 32) as never, emptyOutTierCaps, true)
  const emptyCMsg = emptyC.report.unsatisfiable?.message ?? ''
  check(emptyC.report.unsatisfiable?.kind === 'no_usable_duration' && emptyCMsg.includes('50 秒、60 秒') && badTokens.every((t) => !emptyCMsg.includes(t)), `档位全越界且含多个值时不返回成功态方案并逐项列出声明档位（${emptyCMsg.slice(0, 90)}…）`)
  const mixedSnap = clampPlanToCaps(narrationPlan([16, 16, 16, 16], 64) as never, { ...caps, durations: [10, 20, 60] } as VideoModelCaps, true)
  check(!mixedSnap.report.unsatisfiable && mixedSnap.plan.shots.every((s) => s.duration <= PLAN_SHOT_DURATION_MAX && s.duration === 20) && creationPlanSchema.safeParse(mixedSnap.plan).success, `有可用档且含越界档时镜长落在上界内的更高档而非越界档（镜头 ${mixedSnap.plan.shots.map((s) => s.duration).join('/')}）`)

  // ---- 提示词档位清单与执行侧同真源：清单 ⊆ 契约可用档位，全部越界时不列不可用清单 ----
  const mixedPrompt = buildCapsConstraintMessage({ ...caps, durations: [5, 15, 20, 60], defaultDuration: 60 }, true) ?? ''
  const listedText = /镜头时长档位[^：\n]*：([^\n；]+)/.exec(mixedPrompt)?.[1] ?? ''
  const listedDurs = listedText
    .split('/')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n))
  const defaultMatch = /默认推荐 (\d+)s/.exec(mixedPrompt)
  const usableSet = new Set([5, 15, 20])
  check(listedDurs.length > 0 && listedDurs.every((d) => d <= PLAN_SHOT_DURATION_MAX && usableSet.has(d)) && !!defaultMatch && usableSet.has(Number(defaultMatch[1])), `发给模型的单镜档位集合是平台上界内可用档位的子集（列出 ${listedDurs.join('/') || '无'}，默认 ${defaultMatch?.[1] ?? '无'}s）`)
  const blockedPrompt = buildCapsConstraintMessage({ ...caps, durations: [50], defaultDuration: 50 }, true) ?? ''
  check(!!blockedPrompt && blockedPrompt.includes('没有') && blockedPrompt.includes('45') && blockedPrompt.includes('档位配置') && !blockedPrompt.includes('50') && !blockedPrompt.includes('镜头时长档位（秒'), `全部档位越界时提示词不列不可用档位清单且给出可执行出路（${blockedPrompt.slice(0, 90)}…）`)

  // ---- 已可满足路径零漂移 ----
  const ok = clampPlanToCaps(narrationPlan([8, 8, 8, 8], 32) as never, caps, true)
  check(!ok.report.unsatisfiable && ok.report.changed === false && ok.plan.duration === 32, `4×8=32 方案原样通过（duration ${ok.plan.duration}）`)
  check(creationPlanSchema.safeParse(ok.plan).success, '4×8=32 钳制结果满足契约')

  // 声明合法且严格窄于背书表：实例只声明 2 秒档，16 镜 × 2 秒 = 32 秒高于最短成片 10 秒；
  // 有意选定为按声明档位照常通过（4 秒等背书档位不得偷偷补回，也不得误判不可满足）。
  const narrowCapsModel = { ...caps, durations: [2], defaultDuration: 2 } as VideoModelCaps
  const narrowClamped = clampPlanToCaps(
    narrationPlan(
      Array.from({ length: 16 }, () => 2),
      32,
      'dynamic',
    ) as never,
    narrowCapsModel,
    true,
  )
  check(!narrowClamped.report.unsatisfiable && narrowClamped.report.changed === false && narrowClamped.plan.duration === 32 && narrowClamped.plan.shots.length === 16 && narrowClamped.plan.shots.every((s) => s.duration === 2), `声明严格窄于背书表时只按声明档位钳制（16×2=32，镜头 ${narrowClamped.plan.shots.map((s) => s.duration).join('/')}）`)
  check(creationPlanSchema.safeParse(narrowClamped.plan).success, '声明严格窄于背书表的钳制结果满足方案契约')

  // 声明单画幅：模型只支持 1:1 时把 9:16 方案改写为 1:1 并在 notes 留痕（有意选定：可见降级而非硬拒重规划）。
  const aspectOnlyCaps = { ...caps, aspectRatios: ['1:1'] } as VideoModelCaps
  const aspectClamped = clampPlanToCaps(narrationPlan([8, 8, 8, 8], 32, 'dynamic') as never, aspectOnlyCaps, true)
  check(!aspectClamped.report.unsatisfiable && aspectClamped.report.changed === true && aspectClamped.plan.aspectRatio === '1:1' && aspectClamped.report.notes.some((n) => n.includes('画幅 9:16→1:1') && n.includes('当前模型仅支持 1:1')), `声明单画幅触发画幅改写并记入 notes（${aspectClamped.plan.aspectRatio} / ${aspectClamped.report.notes.join('；')}）`)

  // 对白专用钳制分支已退场，对白方案与旁白同样只按实例声明档位钳制。本节 caps 声明的档位是
  // durations=[2..8]，8 已在档内 → 通用规则的正确行为是原样通过（不改写），而不是上取到 10：
  // 10 根本不在声明档位集合里，旧断言的 40/每镜 10 是退场前那条对白专属分支留下的期望。
  // 这枚仍咬得住契约：将来若有人再按对白身份改写镜长（专用分支回潮），此处立刻判红。
  const dialogue = clampPlanToCaps(dialoguePlan([8, 8, 8, 8], 32) as never, caps, true)
  check(!dialogue.report.unsatisfiable && dialogue.plan.duration === 32 && dialogue.plan.shots.every((s) => s.duration === 8) && dialogue.report.changed === false, `人物对白方案按通用档位规则处理，声明档位命中的镜长不被改写（duration ${dialogue.plan.duration} / 镜头 ${dialogue.plan.shots.map((s) => s.duration).join('/')} / changed ${dialogue.report.changed}）`)
  check(creationPlanSchema.safeParse(dialogue.plan).success, '人物对白方案经通用钳制后仍满足历史只读契约（不新写执行）')

  const unregistered = clampPlanToCaps(narrationPlan([10, 10, 10], 30) as never, null, true)
  check(!unregistered.report.unsatisfiable && unregistered.report.changed === false, '未登记模型（caps=null）不做数值钳制，交预检判定')
  check(creationPlanSchema.safeParse(unregistered.plan).success, '未登记模型路径返回的方案本身合法')

  // ---- 契约校验失败与配置异常可区分 ----
  let zodErr: unknown = null
  try {
    creationPlanSchema.parse({
      ...narrationPlan([8, 8, 8, 8], 32),
      duration: 34,
    })
  } catch (err) {
    zodErr = err
  }
  const contractShown = planningFailureMessage(zodErr)
  check(contractShown.includes('契约校验') && contractShown.includes('镜头时长总和必须等于成片时长') && contractShown.includes('可能已计费'), `契约类失败点明具体约束（${contractShown.slice(0, 90)}…）`)
  check(!contractShown.includes('规划未完成'), '契约类失败不再显示「规划未完成」兜底')
  const generic = planningFailureMessage(new Error('socket hang up'))
  check(generic !== contractShown && generic !== shown, '未知异常仍是独立的配置/响应提示（三类文案互不相同）')

  // ---- 真实规划面：用户可见文案与可确认方案 ----
  const origFetch = globalThis.fetch
  let planningReply: unknown = null
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : String(input)
    if (!url.startsWith('http://localhost:0/offline')) throw new Error(`探针禁止外部网络：${url}`)
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: JSON.stringify(planningReply) },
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
    const get = async (path: string): Promise<any> => {
      const res = await app.request(path)
      return res.json()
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

    // 轻松创作批准链已在批次②下线：规划回复 kind:'plan' 不再进入 clamp/preflight/落 ready 方案，
    // 而是改道自主循环直接执行。原「真实规划面 422 plan_unsatisfiable / confirm / retry / 单画幅改写留 note」
    // 等案例随写侧一并退役；此处保留仍生效的能力声明写侧闸、读侧预检（含脏数据兜底）、预填与改道行为断言。
    // 旧版会话创建 HTTP 入口已退场；动态规划面按服务层级直调同一实现（路由 bad_json 契约另由上方新入口断言保留）。
    const { createSession } = await import('../src/services/creation-chat/planning')
    const draftDetail = await createSession({
      content: '做一个 32 秒咖啡科普短片。',
      requestKey: `planclampdraft${Date.now()}`,
      deferPlanning: true,
    })
    const draftSession = draftDetail.session
    const projectId = Number(draftSession?.projectId)
    check(Number.isInteger(projectId) && projectId > 0, `延迟规划草稿会话可建且返回项目 id（id ${projectId}）`)

    const validCaps = {
      model: 'fake-video',
      verified: true,
      modes: ['i2v', 't2v'],
      durations: [8],
      aspectRatios: ['9:16'],
    }
    const validUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: validCaps } })
    if (validUpdate.status >= 400) throw new Error(`声明配置写入失败：HTTP ${validUpdate.status} ${JSON.stringify(validUpdate.json)}`)
    const dynamicPlan32 = narrationPlan([8, 8, 8, 8], 32, 'dynamic')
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
    const { db } = await import('../src/db')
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
    const overTierPf = await preflightPlan(projectId, creationPlanSchema.parse(narrationPlan([10, 8, 8, 6], 32, 'dynamic')))
    const overTierIssue = overTierPf.issues.find((i) => i.code === 'duration_unsupported')
    check(!overTierPf.ready && !!overTierIssue && overTierIssue.message.includes('s1') && overTierIssue.message.includes('10 秒') && overTierIssue.message.includes('4 / 8 秒'), `镜头超出实例顶档时按镜头点名并列出该实例全部可选档位（${overTierIssue?.message ?? '无'}）`)

    // 镜长落在两档之间时按「不低于请求的最短档」取齐，计费秒数随之抬高——这个差额必须可观测，
    // 否则界面上「方案 24 秒、账上 28 秒」无从归因。
    const snapPf = await preflightPlan(projectId, creationPlanSchema.parse(narrationPlan([4, 6, 8, 6], 24, 'dynamic')))
    check(snapPf.ready === true && snapPf.estimate.videoSeconds === 28, `逐镜取齐到实例背书档后计费秒数按档位合计（方案 24 秒，实得 ${snapPf.estimate.videoSeconds} 秒）`)

    // 声明合法且严格窄于背书表：只声明 2 秒档，16 镜 × 2 秒 = 32 秒高于最短成片 10 秒；读侧预检不被更宽档位覆盖。
    const narrowCaps = { ...validCaps, durations: [2] }
    const narrowUpdate = await put(`/api/v1/api-configs/${videoConfigId}`, { extra: { creationCapabilities: narrowCaps } })
    if (narrowUpdate.status >= 400) throw new Error(`窄声明配置写入失败：HTTP ${narrowUpdate.status} ${JSON.stringify(narrowUpdate.json)}`)
    const narrowPlanInput = creationPlanSchema.parse(
      narrationPlan(
        Array.from({ length: 16 }, () => 2),
        32,
        'dynamic',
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

    // plan 形改道：模型仍输出 kind:'plan' 时不再触发 clamp/422 plan_unsatisfiable，转入自主循环执行。
    planningReply = {
      kind: 'plan',
      message: '方案已生成',
      plan: dynamicPlan32,
    }
    const divertedDetail = await createSession({
      content: '做一个 32 秒咖啡科普短片。',
      requestKey: `planclampdivert${Date.now()}`,
    })
    const divertedSession = divertedDetail.session
    const divertedError = String(divertedSession?.error ?? '')
    check(divertedSession?.id > 0 && divertedSession?.status === 'draft' && divertedSession?.plan == null && divertedSession?.planHash == null && divertedSession?.preflight == null, 'plan 形回复改道自主循环：不再落 ready 方案而是回 draft 且无 plan/planHash/preflight')
    check(divertedError.includes('步数上限 20'), `改道循环未交付时以步数上限可见失败收尾（${divertedError.slice(0, 80)}…）`)

    // ---- 能力解析出口结构针：走词法代码视图（注释/字面量不参与），自带负例与形态无关自证 ----
    const preflightSrc = readFileSync(new URL('../src/services/creation-chat/preflight.ts', import.meta.url), 'utf8')
    const planningSrc = readFileSync(new URL('../src/services/creation-chat/planning.ts', import.meta.url), 'utf8')
    check(capabilityOutletWired(preflightSrc, planningSrc), '结构：预检与规划钳制消费同一个能力解析出口（规划侧实际消费 .modelCaps 且不内联背书表解析）')
    const planningCallLine = /^.*\bresolveVideoInstanceCapabilities\s*\(.*$/m.exec(planningSrc)?.[0] ?? ''
    const commentedPlanning = planningCallLine.length > 0 ? planningSrc.replace(planningCallLine, `// ${planningCallLine}`) : planningSrc
    check(planningCallLine.length > 0 && commentedPlanning !== planningSrc && !capabilityOutletWired(preflightSrc, commentedPlanning), '结构针负例：把规划侧调用行替换成同文注释必须判红（注释不冒充真实消费）')
    const wrongFieldPlanning = planningSrc.replace(/\.modelCaps\b/g, '.caps')
    check(wrongFieldPlanning !== planningSrc && !capabilityOutletWired(preflightSrc, wrongFieldPlanning), '结构针负例：规划侧改回消费 .caps 必须判红（锁定 .modelCaps 语义）')
    // 预检侧的调用可能有多处（读侧消费 + 写侧声明闸共用同一出口），逐行只注掉一处不算「不再调用」
    const preflightCallLines = preflightSrc.split(/\r?\n/).filter((line) => line.includes('resolveVideoInstanceCapabilities(') && !/\bexport\s+(?:function|const)\b/.test(line))
    const commentedPreflight = preflightCallLines.reduce((src, line) => src.replace(line, `// ${line}`), preflightSrc)
    check(preflightCallLines.length > 0 && commentedPreflight !== preflightSrc && !capabilityOutletWired(commentedPreflight, planningSrc), '结构针负例：预检侧不再调用该出口必须判红（两端口径不得分叉）')
    const arrowPreflight = preflightSrc.replace(/export\s+function\s+resolveVideoInstanceCapabilities\s*\(([\s\S]*?)\)\s*:\s*VideoCapabilityResolution\s*\{/, 'export const resolveVideoInstanceCapabilities = ($1): VideoCapabilityResolution => {')
    check(arrowPreflight !== preflightSrc && capabilityOutletWired(arrowPreflight, planningSrc), '结构针等价重构自证：export function 改写成 export const 箭头函数仍通过')
    const quoteFlippedPreflight = flipStringQuotes(preflightSrc, '"')
    const quoteFlippedPlanning = flipStringQuotes(planningSrc, '"')
    check(quoteFlippedPreflight.flipped > 0 && quoteFlippedPlanning.flipped > 0 && capabilityOutletWired(quoteFlippedPreflight.src, quoteFlippedPlanning.src), `结构针形态无关：单双引号翻面后仍通过（翻面 ${quoteFlippedPreflight.flipped}/${quoteFlippedPlanning.flipped} 处）`)
    const lfPreflight = preflightSrc.replace(/\r\n/g, '\n')
    const lfPlanning = planningSrc.replace(/\r\n/g, '\n')
    const crlfPreflight = lfPreflight.replace(/\n/g, '\r\n')
    const crlfPlanning = lfPlanning.replace(/\n/g, '\r\n')
    check(lfPreflight !== crlfPreflight && capabilityOutletWired(lfPreflight, lfPlanning) && capabilityOutletWired(crlfPreflight, crlfPlanning), '结构针形态无关：LF 与 CRLF 换行形态下均通过')
    const withSemicolons = (src: string): string => src.replace(/\)(?=\r?\n)/g, ');')
    const semicolonPreflight = withSemicolons(preflightSrc)
    const semicolonPlanning = withSemicolons(planningSrc)
    check(semicolonPreflight !== preflightSrc && semicolonPlanning !== planningSrc && capabilityOutletWired(semicolonPreflight, semicolonPlanning), '结构针形态无关：语句尾追加分号后仍通过')
    const brokenPlanning = planningSrc.replace(/(resolveVideoInstanceCapabilities\s*\()/, '$1\n    ').replace(/\bcapability\s*\.\s*modelCaps\b/, 'capability\n      .modelCaps')
    check(brokenPlanning !== planningSrc && capabilityOutletWired(preflightSrc, brokenPlanning), '结构针形态无关：调用参数与属性链断行后仍通过')
  } finally {
    globalThis.fetch = origFetch
  }

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  cleanup()
  process.exit(failed ? 1 : 0)
}

void main()
