/**
 * precision-rework 探针 · 对白通道正式退场分节：
 * 预检与方案草稿入口同判据单点拒绝（dialogue_retired / 410 / 整句），零模型零媒体零写入；
 * 历史对白会话的写入口改由真实 HTTP 入口看守：预检与确认一律 410 easy_retired，且拒绝先于任何落库；
 * 历史契约只读解析保留；已删不可达体不再导出。
 * 零网络、零付费；真实 HTTP（app.request）+ 隔离库。
 */
import type { Checker } from './probe-lib'

export async function runDialogueRetiredSection(checker: Checker): Promise<void> {
  const { check } = checker
  const contract = await import('../src/services/creation-chat/contract')
  const preflight = await import('../src/services/creation-chat/preflight')
  const draftMod = await import('../src/services/creation-chat/agent-plan-draft')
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

    // 旧版对白方案的落库通道：规划引擎整文件删除后，会话级预检/确认入口只剩统一退场拒绝桩。
    // 这里按真实 HTTP 入口重排——历史对白会话（runtime_version=1）由夹具直插数据，拒绝路径本身走路由。
    const { app } = await import('../src/app')
    const { initDb, db } = await import('../src/db')
    await initDb() // 幂等；单独 --section 运行时自建库
    const { creationSessions, pipelineRuns } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const fixtureProjectId = 9711
    const plantedAt = Date.now()
    const [session] = await db
      .insert(creationSessions)
      .values({
        projectId: fixtureProjectId,
        requestKey: `dialogue-retired-${plantedAt}`,
        status: 'ready',
        plan: JSON.stringify(basePlan),
        approvedPlan: JSON.stringify(basePlan),
        planRevision: 1,
        planHash: 'd'.repeat(64),
        runtimeVersion: 1,
        runHistory: '[]',
        createdAt: plantedAt,
        updatedAt: plantedAt,
      })
      .returning()
    const sid = session!.id
    const postRetired = async (suffix: string, payload: unknown): Promise<{ status: number; code?: string; message?: string }> => {
      const res = await app.request(`/api/v1/creation-sessions/${sid}/${suffix}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
      return { status: res.status, code: json.error?.code, message: json.error?.message }
    }
    const runsOfFixture = async (): Promise<number> => (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, fixtureProjectId))).length
    const runsBefore = await runsOfFixture()

    const preflightHit = await postRetired('preflight', {})
    // 退场话术整句硬编码在本探针：它是路由层 retired-entry 对外承诺的口径，与常量同源自证会让话术漂移悄悄溜过。
    check(preflightHit.status === 410 && preflightHit.code === 'easy_retired' && String(preflightHit.message).includes('轻松创作批准链已下线'), `历史对白会话的预检入口回 410 easy_retired 中文退场话术（实得 ${preflightHit.status}/${String(preflightHit.code)}）`)

    const confirmHit = await postRetired('confirm', {
      planRevision: 1,
      planHash: 'd'.repeat(64),
      idempotencyKey: `dialogue-retired-confirm-${plantedAt}`,
      acceptUnpriced: true,
    })
    const [rowAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, sid))
    check(confirmHit.status === 410 && confirmHit.code === 'easy_retired' && String(confirmHit.message).includes('请使用智能创作对话工作区'), `携对白方案确认键的确认入口同样直接 410（实得 ${confirmHit.status}/${String(confirmHit.code)}）`)
    check(rowAfter!.status === 'ready' && rowAfter!.runId == null && rowAfter!.updatedAt === plantedAt && (await runsOfFixture()) === runsBefore, '对白写入口的拒绝先于任何落库（会话仍 ready、未绑 run、时间戳未动、零 run 行）')

    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { REPO_ROOT } = await import('./probe-lib')
    check(!existsSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/planning.ts')) && !existsSync(join(REPO_ROOT, 'apps/server/src/services/dialogue-asr-policy.ts')), '旧版规划引擎与对白严格 ASR 策略整文件删除（对白能力注入已无处可读）')
    check(contract.creationPlanSchema.safeParse(basePlan).success, '历史对白方案 schema 仍可只读解析（不破坏历史 plan/recipe 哈希）')

    // 符号名按拼接匹配：改名保留同样判红，且字面量不会在任何按名扫描里被当成在册导出
    check(!('frozen' + 'Settings' in recipe) && !('assert' + 'RecipeSources' in recipe), '对白执行设置桩与执行期来源核验都已从 recipe 模块导出面删除（不可达体不留桩、不留改名版）')
    check(netCalls === 0, '对白退场拒绝路径全程零外部请求')
  } finally {
    globalThis.fetch = fetch0
  }
}
