/**
 * 方案钳制与规划错误映射门禁（无供应商请求）：
 * - 静态面：镜头档位钳制后若凑不满成片最短总时长（模型最大镜长 × 镜数 < 最短成片），必须响亮拒绝并
 *   点名模型最大镜长、当前镜数、最短时长与两条出路，而不是把违反契约的方案交给 schema；
 *   规划错误映射把「方案契约校验失败」与「AI 配置/响应异常」区分开，不可满足原因不得被兜成通用文案；
 *   已可满足的 4×8=32 形状、人物对白分支（自身重算总时长）、未登记模型（caps=null）路径零漂移。
 * - 真实规划面：离线 LLM 桩 + 默认视频实例（档位上限 8 秒）走真实创建会话端点，确认用户看到的是
 *   可行动原因而不是兼容兜底；同一路径下 4×8=32 方案仍正常产出可确认方案。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv } from './probe-lib'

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

async function main(): Promise<void> {
  const { clampPlanToCaps } = await import('../src/services/creation-chat/clamp')
  const { creationPlanSchema, PLAN_SHOT_DURATION_MAX } = await import('../src/services/creation-chat/contract')
  const { planningFailureMessage, rejectUnsatisfiablePlan, buildCapsConstraintMessage } = await import('../src/services/creation-chat/planning')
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

  const narrationPlan = (durations: number[], duration: number): Record<string, unknown> => {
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
      mode: 'slideshow',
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

  // ---- 不可满足形状：3 个镜头 × 模型最大 8 秒 < 最短成片 30 秒 ----
  const short = clampPlanToCaps(narrationPlan([10, 10, 10], 30) as never, caps, true)
  const u = short.report.unsatisfiable
  check(!!u, '镜头和低于最短成片时钳制报告给出不可满足标记')
  check(u?.kind === 'too_short', `不可满足类型为镜头和过短（实际 ${u?.kind ?? '无'}）`)
  check(u?.maxShotSeconds === 8 && u?.shotCount === 3 && u?.sumSeconds === 24, `拒绝原因带模型最大镜长/镜数/钳后和（${u?.maxShotSeconds}/${u?.shotCount}/${u?.sumSeconds}）`)
  check(u?.minShots === 4 && u!.minShots > u!.shotCount, `给出达到最短成片所需最少镜头数且严格大于现镜头数（实际 ${u?.minShots}）`)
  check(u?.message.includes('3 个镜头即使都按最长档也只能凑到 24 秒') === true, `文案的凑秒上限取可达上限而非当前钳后和（${u?.message.slice(0, 60)}…）`)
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
  check(shown.includes('8') && shown.includes('3 个镜头') && shown.includes('30') && shown.includes('增加镜头') && shown.includes('模型'), `拒绝文案点名最大镜长/镜数/最短时长与两条出路（${shown.slice(0, 80)}…）`)
  check(shown.includes('本次请求可能已计费'), '拒绝文案保留计费事实提示')
  check(!shown.includes('规划未完成'), '拒绝文案不是「规划未完成」兼容兜底')

  // 排满镜头上限仍不够：只能换支持更长镜长的模型
  const oneSecond = { ...caps, durations: [1] } as VideoModelCaps
  const impossible = clampPlanToCaps(narrationPlan([15, 15], 30) as never, oneSecond, true)
  check(impossible.report.unsatisfiable?.kind === 'shot_limit' && impossible.report.unsatisfiable.message.includes('支持更长镜长') && impossible.report.unsatisfiable.message.includes('16'), `镜头上限也无法满足时只建议换模型（${impossible.report.unsatisfiable?.kind ?? '无'}）`)

  // ---- 可达但钳后和过短：必须补齐，不得误判不可满足 ----
  const wideCaps = { ...caps, durations: [5, 15] } as VideoModelCaps
  const fillable = clampPlanToCaps(narrationPlan([5, 5, 5, 5], 60) as never, wideCaps, true)
  check(!fillable.report.unsatisfiable, '4 镜×5s、档位含 15s（可达 60s）不判不可满足')
  check(fillable.plan.duration === 30 && fillable.plan.shots.reduce((n, s) => n + s.duration, 0) === 30, `可达方案被补齐到最短成片且镜头和=成片时长（duration ${fillable.plan.duration}）`)
  check(
    fillable.plan.shots.every((s) => wideCaps.durations.includes(s.duration)),
    '补齐后的单镜时长仍落在模型档位内',
  )
  check(creationPlanSchema.safeParse(fillable.plan).success, '补齐结果满足方案契约')

  // 契约单镜上界优先于模型档位：档位含 >15 时，补齐与上取都不得产出违反契约的镜头
  const overTierCaps = { ...caps, durations: [5, 15, 20] } as VideoModelCaps
  const bounded = clampPlanToCaps(narrationPlan([5, 5], 30) as never, overTierCaps, true)
  check(!bounded.report.unsatisfiable && bounded.plan.duration === 30 && bounded.plan.shots.every((s) => s.duration <= 15 && overTierCaps.durations.includes(s.duration)), `补齐目标受契约单镜上界约束（镜头 ${bounded.plan.shots.map((s) => s.duration).join('/')}）`)
  check(creationPlanSchema.safeParse(bounded.plan).success, '档位含 20s 时补齐结果仍满足方案契约')
  const snappedOver = clampPlanToCaps(narrationPlan([16, 16], 32) as never, overTierCaps, true)
  check(snappedOver.plan.shots.every((s) => s.duration <= 15) && creationPlanSchema.safeParse(snappedOver.plan).success, `snap 档位选择同样过滤契约外档位（镜头 ${snappedOver.plan.shots.map((s) => s.duration).join('/')}）`)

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
  const noTierCaps = { ...caps, durations: [20], defaultDuration: 20 } as VideoModelCaps
  const emptyMid = clampPlanToCaps(narrationPlan([20, 20], 40) as never, noTierCaps, true)
  const emptyMidMsg = emptyMid.report.unsatisfiable?.message ?? ''
  check(emptyMid.report.unsatisfiable?.kind === 'no_usable_duration' && emptyMidMsg.includes('20 秒') && emptyMidMsg.includes('15 秒') && emptyMidMsg.includes('视频模型') && emptyMidMsg.includes('档位配置') && emptyMidMsg.includes('可能已计费') && badTokens.every((t) => !emptyMidMsg.includes(t)), `空可用档位在总时长区间内也响亮拒绝且文案自洽（${emptyMidMsg.slice(0, 90)}…）`)
  const emptyLow = clampPlanToCaps(narrationPlan([10, 10], 20) as never, noTierCaps, true)
  check(emptyLow.report.unsatisfiable?.kind === 'no_usable_duration' && emptyLow.report.unsatisfiable.sumSeconds === 20, `空可用档位在镜头和低于最短成片时同样拒绝（kind ${emptyLow.report.unsatisfiable?.kind ?? '无'} / 和 ${emptyLow.report.unsatisfiable?.sumSeconds ?? '无'}）`)
  const emptyOver = clampPlanToCaps(
    narrationPlan(
      Array.from({ length: 6 }, () => 20),
      120,
    ) as never,
    noTierCaps,
    true,
  )
  const emptyOverMsg = emptyOver.report.unsatisfiable?.message ?? ''
  check(emptyOver.report.unsatisfiable?.kind === 'no_usable_duration' && emptyOver.report.unsatisfiable.sumSeconds === 120 && badTokens.every((t) => !emptyOverMsg.includes(t)) && emptyOverMsg.includes('15 秒') && emptyOverMsg.includes('档位配置'), `空可用档位在超上限形态不走 too_long、不拼 0 秒句子（${emptyOverMsg.slice(0, 90)}…）`)
  let emptyRejected: unknown = null
  try {
    rejectUnsatisfiablePlan(emptyMid.report)
  } catch (err) {
    emptyRejected = err
  }
  check(emptyRejected instanceof CreationError && emptyRejected.code === 'plan_unsatisfiable' && emptyRejected.status === 422, `空可用档位复用既有 plan_unsatisfiable 422 拒绝通道（${emptyRejected instanceof CreationError ? `${emptyRejected.code}/${emptyRejected.status}` : String(emptyRejected)}）`)
  const emptyOutTierCaps = { ...caps, durations: [16, 20], defaultDuration: 20 } as VideoModelCaps
  const emptyC = clampPlanToCaps(narrationPlan([16, 16], 32) as never, emptyOutTierCaps, true)
  const emptyCMsg = emptyC.report.unsatisfiable?.message ?? ''
  check(emptyC.report.unsatisfiable?.kind === 'no_usable_duration' && emptyCMsg.includes('16 秒、20 秒') && badTokens.every((t) => !emptyCMsg.includes(t)), `档位全越界且含多个值时不返回成功态方案并逐项列出声明档位（${emptyCMsg.slice(0, 90)}…）`)
  const mixedSnap = clampPlanToCaps(narrationPlan([16, 16, 16, 16], 64) as never, { ...caps, durations: [10, 20] } as VideoModelCaps, true)
  check(!mixedSnap.report.unsatisfiable && mixedSnap.plan.shots.every((s) => s.duration <= PLAN_SHOT_DURATION_MAX && s.duration === 10) && creationPlanSchema.safeParse(mixedSnap.plan).success, `有可用档且含越界档时镜长落到可用档内（镜头 ${mixedSnap.plan.shots.map((s) => s.duration).join('/')}）`)

  // ---- 提示词档位清单与执行侧同真源：清单 ⊆ 契约可用档位，全部越界时不列不可用清单 ----
  const mixedPrompt = buildCapsConstraintMessage({ ...caps, durations: [5, 15, 20], defaultDuration: 20 }, true) ?? ''
  const listedText = /镜头时长档位[^：\n]*：([^\n；]+)/.exec(mixedPrompt)?.[1] ?? ''
  const listedDurs = listedText
    .split('/')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n))
  const defaultMatch = /默认推荐 (\d+)s/.exec(mixedPrompt)
  const usableSet = new Set([5, 15])
  check(listedDurs.length > 0 && listedDurs.every((d) => d <= PLAN_SHOT_DURATION_MAX && usableSet.has(d)) && !!defaultMatch && usableSet.has(Number(defaultMatch[1])), `发给模型的单镜档位集合是契约可用档位的子集（列出 ${listedDurs.join('/') || '无'}，默认 ${defaultMatch?.[1] ?? '无'}s）`)
  const blockedPrompt = buildCapsConstraintMessage({ ...caps, durations: [20], defaultDuration: 20 }, true) ?? ''
  check(!!blockedPrompt && blockedPrompt.includes('没有') && blockedPrompt.includes('15') && blockedPrompt.includes('档位配置') && !blockedPrompt.includes('20') && !blockedPrompt.includes('镜头时长档位（秒'), `全部档位越界时提示词不列不可用档位清单且给出可执行出路（${blockedPrompt.slice(0, 90)}…）`)

  // ---- 已可满足路径零漂移 ----
  const ok = clampPlanToCaps(narrationPlan([8, 8, 8, 8], 32) as never, caps, true)
  check(!ok.report.unsatisfiable && ok.report.changed === false && ok.plan.duration === 32, `4×8=32 方案原样通过（duration ${ok.plan.duration}）`)
  check(creationPlanSchema.safeParse(ok.plan).success, '4×8=32 钳制结果满足契约')

  const dialogue = clampPlanToCaps(dialoguePlan([8, 8, 8, 8], 32) as never, caps, true)
  check(!dialogue.report.unsatisfiable && dialogue.plan.duration === 32, `人物对白分支重算总时长不变（duration ${dialogue.plan.duration}）`)
  check(creationPlanSchema.safeParse(dialogue.plan).success, '人物对白钳制结果满足契约')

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
    for (const cfg of configs) {
      const reg = await post('/api/v1/api-configs', cfg)
      if (reg.status >= 400) throw new Error(`实例注册失败：HTTP ${reg.status} ${JSON.stringify(reg.json)}`)
    }

    planningReply = {
      kind: 'plan',
      message: '方案已生成，确认后开始制作',
      plan: narrationPlan([10, 10, 10], 30),
    }
    const shortRun = await post('/api/v1/creation-sessions', {
      content: '做一个 30 秒咖啡科普短片。',
      requestKey: `planclampshort${Date.now()}`,
    })
    const shortSession = shortRun.json?.session
    check(shortRun.status < 400 && shortSession?.status === 'draft' && !shortSession?.planHash, `不可满足方案不被采纳（HTTP ${shortRun.status}，状态 ${shortSession?.status ?? '无'}）`)
    const userErr = String(shortSession?.error ?? '')
    check(userErr.includes('8') && userErr.includes('3 个镜头') && userErr.includes('30') && userErr.includes('增加镜头') && userErr.includes('模型'), `真实规划面给出可行动原因（${userErr.slice(0, 80)}…）`)
    check(!userErr.includes('规划未完成'), '真实规划面不再落到「规划未完成」兜底')

    planningReply = {
      kind: 'plan',
      message: '方案已生成，确认后开始制作',
      plan: narrationPlan([8, 8, 8, 8], 32),
    }
    const okRun = await post('/api/v1/creation-sessions', {
      content: '做一个 32 秒咖啡科普短片。',
      requestKey: `planclampok${Date.now()}`,
    })
    const okSession = okRun.json?.session
    check(okRun.status < 400 && okSession?.status === 'ready' && !!okSession?.planHash, `4×8=32 方案在同一模型档位下正常产出（状态 ${okSession?.status ?? '无'}${okSession?.error ? `，原因 ${String(okSession.error).slice(0, 120)}` : ''}）`)
  } finally {
    globalThis.fetch = origFetch
  }

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  cleanup()
  process.exit(failed ? 1 : 0)
}

void main()
