import { and, eq } from 'drizzle-orm'
import type { Checker } from '../../probe-lib'
import type { CreationPlan } from '../../../src/services/creation-chat/contract'
import { seedDialogueRun } from './fixture'

/**
 * 会话侧对白重新合成退场针（服务层）。
 *
 * 该入口的拒绝闸在工作台写面单点（src/services/shot/reset.ts 的 assertNotEasyRework，经会话侧
 * 重新合成入口的 shot 层适配抛出）：批准链已下线，重合成会把已交付的 run 恢复排队并让下游真实计费，
 * 故一律在任何写之前 410 easy_retired。文案与单步重跑、镜头返修同句同码。
 *
 * 原五枚针钉的是「重合成真的重置了字幕与合成、清了旧审阅、复用 ASR、触发一次续跑」，
 * 现按退场态改写：种子态仍必须是真的已交付现场，否则 410 只是夹具不完整的假绿；
 * 其余钉拒绝形状、五表零写（含运行 input 未被预写）、零续跑、零联网、带参数与重放同落 410。
 */
const RETIRED_MESSAGE = '所属运行来自已下线的轻松创作批准链，不再提供单步重跑、镜头返修或重新合成；历史产物可在运行详情与素材库查看'

async function seedDeliveredDialogue(plan: CreationPlan) {
  const { db } = await import('../../../src/db')
  const { genTasks, pipelineSteps } = await import('../../../src/db/schema')
  const f = await seedDialogueRun(plan)
  const now = Date.now()
  const rows = await db.insert(pipelineSteps).values(f.template.steps.map((s, seq) => ({
    runId: f.run.id, seq, stepKey: s.key, actionKey: s.action, title: s.title,
    status: s.key === 'frames' ? 'skipped' : 'succeeded', createdAt: now, updatedAt: now,
  }))).returning()
  const byKey = new Map(rows.map((r) => [r.stepKey, r] as const))
  const captions = byKey.get('captions')!
  const compose = byKey.get('compose')!
  const clip = f.recipe.sources[0]!.id
  // 转写步与合成步都产出过成片资产（output 非空），最终审阅已完成
  await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [clip], gate: 'approved' }) }).where(eq(pipelineSteps.id, captions.id))
  await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [clip], gate: 'approved' }) }).where(eq(pipelineSteps.id, compose.id))
  await db.insert(genTasks).values(plan.shots.map((s) => ({
    projectId: f.project.id, runId: f.run.id, stepId: captions.id, kind: 'asr', provider: 'openai_audio', model: 'whisper-1',
    prompt: '', params: JSON.stringify({ shotId: s.id }), status: 'succeeded', attempts: 1, resultAssetId: clip, createdAt: now, updatedAt: now,
  })))
  return { f, db, genTasks, pipelineSteps, captions, compose, clip }
}

export async function probeDialogueRecompose({ check }: Checker, plan: CreationPlan): Promise<void> {
  const { recomposeCreation } = await import('../../../src/services/creation-chat/candidates')
  const { engine } = await import('../../../src/pipeline/engine')
  const { db } = await import('../../../src/db')
  const { creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const startRun = engine.startRun
  let starts = 0
  engine.startRun = ((runId: number) => { void runId; starts++; return 'started' }) as typeof engine.startRun
  const fetch0 = globalThis.fetch
  let netCalls = 0
  globalThis.fetch = async (...a: Parameters<typeof fetch>) => { netCalls++; return fetch0(...a) }
  try {
    const { f, clip } = await seedDeliveredDialogue(plan)
    const [seedRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
    const seedSteps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, f.run.id))
    const seedAsr = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'asr')))
    const capStep = seedSteps.find((s) => s.stepKey === 'captions')!
    const compStep = seedSteps.find((s) => s.stepKey === 'compose')!
    check(seedRun!.status === 'failed' && f.run.chainKind === 'easy' && seedSteps.every((s) => (s.stepKey === 'frames' ? s.status === 'skipped' : s.status === 'succeeded'))
      && capStep.output !== null && compStep.output !== null,
      `种子态：对白批准链已交付（链型=${String(f.run.chainKind)}，转写与合成步都带已批准产出），重合成入口面对的是可合成的完整现场`)
    check(seedAsr.length === plan.shots.length && seedAsr.every((t) => t.status === 'succeeded' && t.attempts === 1 && t.resultAssetId === clip),
      `种子态：${seedAsr.length} 枚逐镜转写任务全部成功并挂着原声资产，重合成若真跑会保留它们、返修类入口则会失效它们（退场后两者都不该发生）`)
    const snap = async () => JSON.stringify({
      session: await db.select().from(creationSessions).where(eq(creationSessions.id, f.session.id)),
      run: await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id)),
      steps: await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, f.run.id)),
      tasks: await db.select().from(genTasks).where(eq(genTasks.runId, f.run.id)),
      messages: await db.select().from(creationMessages).where(eq(creationMessages.sessionId, f.session.id)),
    })
    const before = await snap()
    const beforeNet = netCalls
    const errOf = async (p: Promise<unknown>) => await p.then(() => null, (e: unknown) => e as { code?: string; status?: number; message?: string; name?: string })
    const rej = await errOf(recomposeCreation(f.session.id, { idempotencyKey: 'm44-rc-1' }))
    const afterRej = await snap()
    const [runAfter] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
    check(rej?.code === 'easy_retired' && rej?.status === 410 && rej?.message === RETIRED_MESSAGE,
      `重新合成入口退场：抛 ${String(rej?.name)} code=${String(rej?.code)} status=${String(rej?.status)}，文案与工作台写面单点真源整句逐字相等（长度 ${String(rej?.message ?? '').length}）`)
    check(before === afterRej && runAfter!.status !== 'queued',
      `拒绝零写：会话/运行/步骤/任务/留言五表快照逐字节相等（不变=${String(before === afterRej)}），运行状态停在 ${String(runAfter!.status)} 而非排队，转写与合成的已批准产出与审阅门未被剥离`)
    // 带可选合成参数的请求 + 同幂等键重放：拒绝前预写与拒绝回执都不得留下差异，且全程零联网零续跑
    const burn = await errOf(recomposeCreation(f.session.id, { idempotencyKey: 'm44-rc-2', subtitleBurn: false }))
    const replay = await errOf(recomposeCreation(f.session.id, { idempotencyKey: 'm44-rc-2', subtitleBurn: false }))
    const afterBurn = await snap()
    check(burn?.code === 'easy_retired' && burn?.status === 410 && burn?.message === RETIRED_MESSAGE && replay?.status === 410
      && before === afterBurn && starts === 0 && netCalls === beforeNet,
      `字幕烧录开关不再先写后拒：带可选参数的请求与同幂等键重放都落同一 410（code=${String(burn?.code)} status=${String(burn?.status)}/${String(replay?.status)} 不变=${String(before === afterBurn)}），退场决策阶段零联网（联网 ${netCalls - beforeNet} 次）零启动（starts=${starts}）`)
  } finally { engine.startRun = startRun; globalThis.fetch = fetch0 }
}
