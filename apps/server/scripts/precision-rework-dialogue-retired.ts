/**
 * precision-rework 探针 · 对白通道正式退场分节：
 * 预检与方案草稿入口同判据单点拒绝（dialogue_retired / 410 / 整句），零模型零媒体零写入；
 * 规划提示词与死配置资产清理；历史契约只读解析保留；已删不可达体不再导出。
 * 零网络、零付费；真实服务函数 + 隔离库。
 */
import type { Checker } from './probe-lib'

export async function runDialogueRetiredSection(checker: Checker): Promise<void> {
  const { check } = checker
  const contract = await import('../src/services/creation-chat/contract')
  const preflight = await import('../src/services/creation-chat/preflight')
  const draftMod = await import('../src/services/creation-chat/agent-plan-draft')
  const planning = await import('../src/services/creation-chat/planning')
  const recipe = await import('../src/services/creation-chat/recipe')
  const { CreationError } = contract
  const texts = ['信怎么不见了？', '我把信放在抽屉里了。', '可是抽屉里没有啊。', '别着急，我陪你一起找。']
  const basePlan = {
    title: '对白退场探针',
    summary: '验证对白入口退场',
    genre: 'story' as const,
    duration: 32,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'dynamic' as const,
    style: '生活写实',
    script: texts.join('\n'),
    performance: 'dialogue' as const,
    lines: texts.map((text, i) => ({ id: `l${i + 1}`, text, speaker: i % 2 ? 'b' : 'a' })),
    shots: texts.map((_, i) => ({ id: `s${i + 1}`, duration: 8, image_prompt: '两人同框', motion_prompt: '对话', lines: [`l${i + 1}`], characters: ['a', 'b'] })),
    cast: [
      { id: 'a', name: '小林', appearance: '短发', voice: '青年女性，清亮自然' },
      { id: 'b', name: '小陈', appearance: '黑发', voice: '青年男性，温和低沉' },
    ],
    refs: [],
  }
  const narration = {
    ...basePlan,
    performance: undefined,
    cast: undefined,
    mode: 'slideshow' as const,
    lines: texts.map((text, i) => ({ id: `l${i + 1}`, text })),
    shots: basePlan.shots.map((s) => ({ ...s, characters: undefined })),
  }

  check(contract.isDialoguePlan(basePlan) && !contract.isDialoguePlan(narration) && !contract.isDialoguePlan(null) && !contract.isDialoguePlan({ performance: 'narration' }), '对白退场判据单点：isDialoguePlan 只认 performance=dialogue，旁白/空值/缺键均为 false')
  check(contract.DIALOGUE_RETIRED_CODE === 'dialogue_retired' && contract.DIALOGUE_RETIRED_MESSAGE.length > 10, `对白退场领域码与整句文案由契约单点导出（code=${contract.DIALOGUE_RETIRED_CODE}）`)

  const fetch0 = globalThis.fetch
  let netCalls = 0
  globalThis.fetch = (async () => {
    netCalls += 1
    throw new Error('探针禁止外部网络')
  }) as typeof fetch
  try {
    let preflightErr: unknown = null
    try {
      await preflight.preflightPlan(987654321, contract.creationPlanSchema.parse(basePlan))
    } catch (err) {
      preflightErr = err
    }
    check(preflightErr instanceof CreationError && preflightErr.code === contract.DIALOGUE_RETIRED_CODE && preflightErr.status === 410 && preflightErr.message === contract.DIALOGUE_RETIRED_MESSAGE && netCalls === 0, `preflightPlan 对白方案入口单点拒绝：dialogue_retired / 410 / 整句，且在不存在的项目上直接拒绝（未到 LLM/媒体/ASR/预算；实得 ${String((preflightErr as { code?: string } | null)?.code)}/${String((preflightErr as { status?: number } | null)?.status)} net=${netCalls}）`)

    const dlgDraft = draftMod.buildPlanDraft(basePlan)
    const narrationDraft = draftMod.buildPlanDraft(narration)
    check(dlgDraft.rejection?.code === contract.DIALOGUE_RETIRED_CODE && dlgDraft.rejection?.status === 410 && dlgDraft.rejection?.message === contract.DIALOGUE_RETIRED_MESSAGE && dlgDraft.structured === false && dlgDraft.planJson === null, 'buildPlanDraft 对白方案同点拒绝：rejection 携同一领域码/410/整句，且不产出结构化草稿')
    check(narrationDraft.rejection === null && narrationDraft.structured === true, 'buildPlanDraft 旁白方案不受对白退场闸影响（对照放行）')

    const noVideoPrompt = planning.buildCapsConstraintMessage(null, false) ?? ''
    check(!noVideoPrompt.includes('人物对白') && !noVideoPrompt.includes('performance=dialogue'), '规划能力约束文案不再兜售对白能力')

    const { readFileSync, existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { REPO_ROOT } = await import('./probe-lib')
    const planningSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/planning.ts'), 'utf8')
    check(!planningSrc.includes('【人物对白能力】') && !planningSrc.includes('resolveDialogueAsrPolicy') && !planningSrc.includes('resolveNativeDialogueCaps'), '规划提示词源已删三段对白能力注入与对白 ASR 策略/原生对白能力读取')
    check(!existsSync(join(REPO_ROOT, 'apps/server/src/services/dialogue-asr-policy.ts')), '对白严格 ASR 策略服务体已删（后端零读者后整文件移除）')
    check(contract.creationPlanSchema.safeParse(basePlan).success, '历史对白方案 schema 仍可只读解析（不破坏历史 plan/recipe 哈希）')

    let frozenErr = ''
    try {
      await recipe.frozenSettings({ templateKey: 'easy-dialogue', chainKind: 'easy' } as never, 'dialogue_subtitle')
    } catch (err) {
      frozenErr = err instanceof Error ? err.message : String(err)
    }
    check(frozenErr.includes('退场'), `frozenSettings 已退场为拒绝桩（${frozenErr}）`)
    check(netCalls === 0, '对白退场拒绝路径全程零外部请求')
  } finally {
    globalThis.fetch = fetch0
  }
}
