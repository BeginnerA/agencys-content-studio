import type { Checker } from '../../probe-lib'
import type { CreationPlan } from '../../../src/services/creation-chat/contract'

export async function probeDialoguePreflight({ check }: Checker, plan: CreationPlan): Promise<void> {
  const { db, initDb } = await import('../../../src/db')
  const { apiConfigs, assets, creationSessions, genTasks, pipelineRuns, pipelineSteps, projects, usageRecords } = await import('../../../src/db/schema')
  const { preflightPlan } = await import('../../../src/services/creation-chat/preflight')
  const { eq } = await import('drizzle-orm')
  const { creationPlanSchema, CreationError, DIALOGUE_RETIRED_CODE, DIALOGUE_RETIRED_MESSAGE } = await import('../../../src/services/creation-chat/contract')
  await initDb()
  await db.delete(apiConfigs)
  process.env.PROBE_M44_KEY = 'offline-m44'
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: '对白预检退场', createdAt: now, updatedAt: now }).returning()
  const add = async (serviceType: string, providerKey: string, model: string, extra: object, pricing: object) => {
    const [row] = await db.insert(apiConfigs).values({ name: '离线预检', serviceType, providerKey, model, extra: JSON.stringify(extra), pricing: JSON.stringify(pricing),
      baseUrl: 'http://localhost:0/v1', apiKeyRef: 'env:PROBE_M44_KEY', isActive: 1, isDefault: 1, createdAt: now, updatedAt: now }).returning()
    return row!
  }
  const fetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('预检禁止联网') }
  const errOf = async (fn: () => Promise<unknown>): Promise<unknown> => {
    try { await fn(); return null } catch (err) { return err }
  }
  const snap = async (): Promise<string> => JSON.stringify(await Promise.all([
    db.select().from(apiConfigs), db.select().from(pipelineRuns), db.select().from(pipelineSteps), db.select().from(genTasks),
    db.select().from(assets), db.select().from(usageRecords), db.select().from(creationSessions),
  ]))
  try {
    check(creationPlanSchema.safeParse(plan).success && plan.performance === 'dialogue', '历史对白方案仍可按只读 schema 解析（入口拒绝不靠收紧历史契约）')
    const before = await snap()
    const noConfigErr = await errOf(() => preflightPlan(project!.id, plan))
    check(noConfigErr instanceof CreationError && noConfigErr.code === DIALOGUE_RETIRED_CODE && noConfigErr.status === 410 && noConfigErr.message === DIALOGUE_RETIRED_MESSAGE,
      `对白方案进 preflight 入口单点拒绝：dialogue_retired / 410 / 整句（不依赖 LLM/媒体/ASR 配置；实得 ${String((noConfigErr as { code?: string } | null)?.code)}/${String((noConfigErr as { status?: number } | null)?.status)}）`)
    check(calls === 0, '对白预检入口拒绝前零外部请求（零模型、零媒体、零 ASR）')
    check(before === await snap(), '对白预检拒绝零写入（api_configs/run/step/task/asset/usage/session 逐字节不变）')
    const ghostErr = await errOf(() => preflightPlan(987654321, plan))
    check(ghostErr instanceof CreationError && ghostErr.code === DIALOGUE_RETIRED_CODE && ghostErr.status === 410 && ghostErr.message === DIALOGUE_RETIRED_MESSAGE, '不存在的项目同样先落 410 dialogue_retired（拒绝早于项目读取与预算检查）')
    const overloadedErr = await errOf(() => preflightPlan(project!.id, creationPlanSchema.parse({ ...plan, lines: plan.lines.map((l) => ({ ...l, text: '字'.repeat(100) })) })))
    check(overloadedErr instanceof CreationError && overloadedErr.code === DIALOGUE_RETIRED_CODE && overloadedErr.status === 410 && overloadedErr.message === DIALOGUE_RETIRED_MESSAGE, '台词超载的对白方案也在容量校验前先落 410 dialogue_retired')
    check((await db.select().from(apiConfigs)).length === 0 && (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project!.id))).length === 0 && (await db.select().from(assets).where(eq(assets.projectId, project!.id))).length === 0 && (await db.select().from(creationSessions).where(eq(creationSessions.projectId, project!.id))).length === 0, '对白预检拒绝不补配置、不建 run、不落资产或会话')

    await add('llm', 'openai_compatible', 'offline-text', {}, {})
    await add('image', 'gemini_image', 'gemini-2.5-flash-image', {}, { image: 0.2 })
    await add('audio', 'openai_audio', 'tts-1', { voice: 'alloy' }, { char: 0.01 })
    const narrationRaw = {
      ...plan,
      performance: undefined,
      cast: undefined,
      mode: 'slideshow' as const,
      lines: plan.lines.map((l, i) => ({ id: `l${i + 1}`, text: l.text })),
      shots: plan.shots.map((s) => ({ ...s, characters: undefined })),
    }
    const narration = creationPlanSchema.parse(narrationRaw)
    check(narration.performance === undefined && narration.cast === undefined, '旁白方案不带对白专属字段（历史契约解析照常）')
    const narrationPf = await preflightPlan(project!.id, narration)
    check(narrationPf.ready && narrationPf.dialogueMode === null, `旁白预检不受对白退场闸误伤（ready=${String(narrationPf.ready)} dialogueMode=${String(narrationPf.dialogueMode)}）`)
    check(narrationPf.execution !== null && narrationPf.execution.asr === undefined && narrationPf.execution.estimatedDialogue === undefined, '旁白执行快照不含对白 ASR/估算标记（退场路线不再新写）')
    check(calls === 0, '旁白预检与全部对白拒绝路径均零外部请求')
  } finally { globalThis.fetch = fetch }
}
