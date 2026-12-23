import { and, eq } from 'drizzle-orm'
import type { Checker } from '../../probe-lib'
import type { CreationPlan } from '../../../src/services/creation-chat/contract'
import { seedDialogueRun } from './fixture'

const NEW_MOTION = '镜头缓推，两人转向书架，神情焦急地翻找'

/**
 * 会话侧镜头返修退场针（服务层）。
 *
 * 真源文案整句现抄自 src/services/creation-chat/rework.ts 的退场常量：两个入口（解析步、确认步）都在
 * 会话与请求形状校验之后、任何写入之前无条件抛 410 easy_retired，按通道身份生效，不按链型或会话状态分档。
 * 这里因此不再钉「返修真的落库」的结果态，改钉：拒绝形状、零写、零续跑、幂等键重放无痕、契约面未被咽掉。
 *
 * 夹具仍按完整批准链种子化（逐镜视频与转写全部成功）：否则 410 可能只是「会话根本没有 run」的假绿。
 * engine.startRun 打桩保留，用来证明退场后一次续跑都不触发，不跑媒体、不付费。
 */
const RETIRED_MESSAGE = '所属运行来自已下线的轻松创作批准链，不再提供单步重跑、镜头返修或重新合成；历史产物可在运行详情与素材库查看'

async function seedCompletedDialogue(plan: CreationPlan) {
  const { db } = await import('../../../src/db')
  const { genTasks, pipelineSteps } = await import('../../../src/db/schema')
  const { compileDialogueShot } = await import('../../../src/services/creation-chat/dialogue')
  const f = await seedDialogueRun(plan)
  const now = Date.now()
  const rows = await db.insert(pipelineSteps).values(f.template.steps.map((s, seq) => ({
    runId: f.run.id, seq, stepKey: s.key, actionKey: s.action, title: s.title,
    status: s.key === 'frames' ? 'skipped' : 'succeeded',
    createdAt: now, updatedAt: now,
  }))).returning()
  const byKey = new Map(rows.map((r) => [r.stepKey, r] as const))
  const motion = byKey.get('motion')!
  const captions = byKey.get('captions')!
  const clipAsset = f.recipe.sources[0]!.id
  const videoTasks = plan.shots.map((s) => ({
    projectId: f.project.id, runId: f.run.id, stepId: motion.id, kind: 'video', provider: 'volcengine_video',
    model: 'doubao-seedance-2-0-260128', prompt: compileDialogueShot(plan, s.id).prompt,
    params: JSON.stringify({ shotId: s.id, dialogueHash: compileDialogueShot(plan, s.id).dialogueHash }),
    status: 'succeeded', attempts: 1, taskId: 'vid-' + s.id, resultAssetId: clipAsset, createdAt: now, updatedAt: now,
  }))
  const asrTasks = plan.shots.map((s) => ({
    projectId: f.project.id, runId: f.run.id, stepId: captions.id, kind: 'asr', provider: 'openai_audio', model: 'whisper-1',
    prompt: '', params: JSON.stringify({ shotId: s.id }), status: 'succeeded', attempts: 1, resultAssetId: clipAsset, createdAt: now, updatedAt: now,
  }))
  await db.insert(genTasks).values([...videoTasks, ...asrTasks])
  return { f, db, genTasks, pipelineSteps, compileDialogueShot }
}

export async function probeDialogueRework({ check }: Checker, plan: CreationPlan): Promise<void> {
  const { applyRework, planRework } = await import('../../../src/services/creation-chat/rework')
  const { engine } = await import('../../../src/pipeline/engine')
  const startRun = engine.startRun
  let starts = 0
  engine.startRun = ((runId: number) => { void runId; starts++; return 'started' }) as typeof engine.startRun
  try {
    const { f, db, genTasks, pipelineSteps, compileDialogueShot } = await seedCompletedDialogue(plan)
    const { creationMessages, creationSessions, pipelineRuns } = await import('../../../src/db/schema')
    const now = Date.now()
    // 种子态一：整条批准链已跑完并收敛，退场拒绝面对的是「本来可以返修」的现场
    const seedSteps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, f.run.id))
    check(f.run.chainKind === 'easy' && seedSteps.length === f.template.steps.length
      && seedSteps.every((s) => (s.stepKey === 'frames' ? s.status === 'skipped' : s.status === 'succeeded')),
      `种子态：对白批准链已整轮收敛（chainKind=${String(f.run.chainKind)}，步骤 ${seedSteps.length}/${f.template.steps.length} 枚成功或显式跳过），退场 410 不是空夹具的假绿`)
    // 种子态二：逐镜视频与转写任务齐备，目标镜仍带着原始批准请求（返修若真跑，此处提示词会变）
    const seedVideos = await db.select().from(genTasks).where(and(eq(genTasks.kind, 'video'), eq(genTasks.runId, f.run.id)))
    const seedAsr = await db.select().from(genTasks).where(and(eq(genTasks.kind, 'asr'), eq(genTasks.runId, f.run.id)))
    const seedS2 = seedVideos.find((t) => JSON.parse(String(t.params)).shotId === 's2')!
    check(seedVideos.length === plan.shots.length && seedVideos.every((t) => t.status === 'succeeded' && t.attempts === 1 && !!t.taskId && !!t.resultAssetId)
      && seedAsr.length === plan.shots.length && seedAsr.every((t) => t.status === 'succeeded')
      && seedS2.prompt === compileDialogueShot(plan, 's2').prompt && !seedS2.prompt!.includes(NEW_MOTION),
      `种子态：${seedVideos.length} 枚逐镜视频与 ${seedAsr.length} 枚转写任务都是已成功的批准请求，目标镜仍持有改写前的原始重编译提示词（返修入口面对的是可返修的完整现场）`)
    // 快照口径沿用同目录审阅退场针：整表选行拼串后逐字节比对，不自行换一套摘要
    const snap = async () => JSON.stringify({
      session: await db.select().from(creationSessions).where(eq(creationSessions.id, f.session.id)),
      run: await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id)),
      steps: await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, f.run.id)),
      tasks: await db.select().from(genTasks).where(eq(genTasks.runId, f.run.id)),
      messages: await db.select().from(creationMessages).where(eq(creationMessages.sessionId, f.session.id)),
    })
    const keyCount = async () => (await db.select().from(creationMessages)
      .where(and(eq(creationMessages.sessionId, f.session.id), eq(creationMessages.requestKey, 'm44-rw-1')))).length
    const errOf = async (p: Promise<unknown>) => await p.then(() => null, (e: unknown) => e as { code?: string; status?: number; message?: string; name?: string })
    const applyBody = {
      planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rw-1', acceptUnpriced: false,
      ops: [{ shot_id: 's2', motion_prompt: NEW_MOTION }],
    }
    const before = await snap()
    const beforeKeys = await keyCount()
    const rej = await errOf(applyRework(f.session.id, applyBody))
    const afterRej = await snap()
    const afterKeys = await keyCount()
    check(rej?.code === 'easy_retired' && rej?.status === 410 && rej?.name === 'CreationError' && rej?.message === RETIRED_MESSAGE,
      `确认返修入口退场：抛 CreationError 且 code=${String(rej?.code)} status=${String(rej?.status)}，文案与写面真源整句逐字相等（长度 ${String(rej?.message ?? '').length}）`)
    check(before === afterRej && beforeKeys === 0 && afterKeys === 0,
      `拒绝零写：会话/运行/步骤/任务/留言五表快照逐字节相等（不变=${String(before === afterRej)}），幂等键 m44-rw-1 拒绝前 ${beforeKeys} 条、拒绝后 ${afterKeys} 条，既不写返修留言也不重置任何任务`)
    check(starts === 0,
      `退场后零续跑：确认返修不触发达 engine.startRun（starts=${starts}），已下线批准链不会被拒绝动作复活排队`)
    // 同幂等键重放：第二次拒绝不得留下与第一次不同的任何痕迹
    const replay = await errOf(applyRework(f.session.id, applyBody))
    const afterReplay = await snap()
    check(replay?.code === 'easy_retired' && replay?.status === 410 && replay?.message === RETIRED_MESSAGE && before === afterReplay && starts === 0,
      `同幂等键重放落同一 410 且无痕（code=${String(replay?.code)} status=${String(replay?.status)} 不变=${String(before === afterReplay)} starts=${starts}）：退场拒绝不写回执，重放也不会二次放行`)
    // 解析入口与确认入口共用单点闸：第一步同样拿不到解析结果
    const planRej = await errOf(planRework(f.session.id, { instruction: '第 2 镜：改成夜晚街景，霓虹反光', requestKey: 'm44-rw-plan-1' }))
    const afterPlan = await snap()
    check(planRej?.code === 'easy_retired' && planRej?.status === 410 && planRej?.message === RETIRED_MESSAGE && before === afterPlan && starts === 0,
      `解析入口与确认入口同闸同句：planRework 也落 410（code=${String(planRej?.code)} status=${String(planRej?.status)} 不变=${String(before === afterPlan)}），不再调用模型解析、不产生预览留言`)
    // 退场按通道身份生效：未绑定运行的会话此前会先落 409 no_run，现在先落 410
    const [orphan] = await db.insert(creationSessions).values({
      projectId: f.project.id, requestKey: 'm44-rw-orphan', status: 'started', plan: JSON.stringify(plan),
      planRevision: 1, planHash: f.session.planHash, preflight: '{}', createdAt: now, updatedAt: now,
    }).returning()
    const orphanRej = await errOf(applyRework(orphan!.id, applyBody))
    check(orphanRej?.code === 'easy_retired' && orphanRej?.status === 410 && orphanRej?.message === RETIRED_MESSAGE && starts === 0,
      `退场不按链型与会话状态分档：没有 runId、没有批准方案的会话也落同一 410（code=${String(orphanRej?.code)} status=${String(orphanRej?.status)}），闸在任何归属判定之前`)
    // 契约面未被退场咽掉：未知字段仍在 410 之前被形状校验挡下
    const shapeRej = await errOf(applyRework(f.session.id, { ...applyBody, unexpected_field: 1 }))
    const afterShape = await snap()
    check(shapeRej?.name === 'ZodError' && shapeRej?.code === undefined && before === afterShape && starts === 0,
      `形状校验仍先于退场拒绝：未知字段落 ZodError 而不是被 410 一并咽掉（name=${String(shapeRej?.name)} code=${String(shapeRej?.code)} 不变=${String(before === afterShape)}）`)
  } finally { engine.startRun = startRun }
}
