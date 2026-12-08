/**
 * 门禁重跑状态保持节（真实端点 + 真实库 + 桩评分链，零外发）。
 *
 * 门禁是「本轮测量」与「跨重跑状态」两类数据的叠加点，重跑只该刷新前者：
 *   - 全量触发会清掉本次不适用阶段的行，但跨重跑持久的一致性结论行属另一类生命周期。
 *     被同一条清理语句删掉后，只读面板变空，下一次重跑还会把「已评价过的低分」读成「未评价」，
 *     连人工豁免的对象一起消失；
 *   - 阶段重跑先清表再重建测量行。人工豁免是对「这条检查项在这个对象上」的裁定，
 *     同一问题再次复现时裁定应继续生效；清表重建把裁定和门禁状态一起归零，等于逼用户重复豁免；
 *   - 成片质量核验按检查键把时长/字幕类发现分派到别的阶段，一次末段执行会写入不属于末段的行。
 *     这些行既要由所属阶段的门禁计入（否则真实阻断两处都不计），又要在重跑时被同一个检查器族
 *     替换掉（否则重复行累积、计数虚高），清理范围还不能裸按阶段名——那会连带清掉同阶段里
 *     别的检查器本轮没跑到的发现。
 *   - 全量触发收尾要清掉「本次不适用阶段」的遗留行，但删范围不能裸按阶段名：末段质检按检查键把时长/字幕类
 *     发现写在别的阶段上，本轮刚产出的阻断行若随「该阶段不适用」一起删掉，真实阻断在库里和任何门禁面板上
 *     都不存在（面板只渲染服务端下发的阶段集合，红点凭空消失比留下一行旧红更坏）。
 *
 * 夹具口径：项目 / 角色 / 分层基准 / 一致性评价 / 门禁触发 / 豁免全部经真实端点写入；
 * 运行记录、出图任务行与「模板改版后遗留的历史阶段行」没有可调用形态，沿用同目录引导文件的直建惯例；
 * 跨阶段归属一节的可解码成片由本地 ffmpeg 合成，资产行的文件路径与时间轴快照直写
 * （导入端点不落 params、资产改写端点不允许改路径），核验与门禁计账本身全走真实服务。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Checker } from '../../probe-lib'
import {
  initDatabase,
  newAppearingSnapshot,
  newImageAsset,
  newRunFixture,
  newRunOutput,
  newTaskFixture,
} from './bootstrap'
import { call, count, rowsOf, test, type CallResult } from './helpers'
import { installStubFetch, replyScore, restoreFetch } from './llm-stub'

async function newProject(name: string): Promise<number> {
  const proj = await call('POST', '/projects', { name })
  assert.equal(proj.status, 201, `项目 ${name} 创建失败：${proj.status} ${proj.body}`)
  return proj.data.project.id as number
}

async function newEntity(projectId: number, name: string): Promise<number> {
  const ent = await call('POST', '/entities', { project_id: projectId, name, kind: 'character', appearance: '圆脸短发' })
  assert.equal(ent.status, 201, `角色 ${name} 创建失败：${ent.status} ${ent.body}`)
  return ent.data.entity.id as number
}

/**
 * 造一条末段适用的运行（正文 / 分镜图 / 字幕 / 成片各一份产物）并跑一轮一致性评价：
 * 低分回放让末段同时留下「依赖结论行的一致性阻断」和「不依赖结论行的成片核验阻断」，
 * 前者用于验证结论行存活，后者用于单独验证豁免字段的跨重跑接回。
 */
async function newEvaluatedGateRun(label: string, score: number): Promise<{ runId: number; entityId: number }> {
  const project = await newProject(`门禁重跑项目${label}`)
  const entity = await newEntity(project, `重跑主角${label}`)
  const base = await newImageAsset(project, `重跑基准${label}`)
  const reg = await call('POST', `/entities/${entity}/references`, { assetId: base, role: 'base' })
  assert.equal(reg.status, 201, `基准登记应 201，实得 ${reg.status} ${reg.body}`)

  const runId = await newRunFixture(project)
  const shot = await newImageAsset(project, `重跑出图${label}`)
  await newTaskFixture(project, runId, entity, shot, 'shot-rerun', 1000)
  await newAppearingSnapshot(project, runId, [entity])
  await newRunOutput(project, runId, { kind: 'text', purpose: 'script', name: `重跑正文${label}.md` })
  await newRunOutput(project, runId, { kind: 'image', purpose: 'shot_image', name: `重跑分镜${label}.png` })
  await newRunOutput(project, runId, { kind: 'text', purpose: 'subtitle', name: `重跑字幕${label}.srt` })
  await newRunOutput(project, runId, { kind: 'video', purpose: 'final_video', name: `重跑成片${label}.mp4` })

  replyScore(score)
  const evalRes = await call('POST', `/runs/${runId}/consistency-eval`)
  assert.equal(evalRes.status, 200, `一致性评价应 200，实得 ${evalRes.status} ${evalRes.body}`)
  return { runId, entityId: entity }
}

/** 持久结论行数（与只读面板同一查询口径） */
function conclusionCount(runId: number): Promise<number> {
  return count("SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND lifecycle = 'conclusion'", [runId])
}

// ── QC 可跑通夹具（本地 lavfi 合成真实短片，零模型零网络）────────────────────
// 成片的「文件本体 + params.timeline 快照」没有可调用形态（导入端点不落 params，
// 资产改写端点不允许改 relPath/params），沿用同目录引导文件的直建惯例；
// 被测面（QC 编排、适配分派、门禁计数）全部走真实服务与真实端点。

/** 本地 ffmpeg 合成一段可解码短片（音视频流齐备，标 synthetic，不碰生产样片）。 */
async function synthClip(absPath: string, durSec: number): Promise<boolean> {
  const { resolveFfmpeg } = await import('../../../src/services/ffmpeg')
  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) return false
  mkdirSync(dirname(absPath), { recursive: true })
  const r = spawnSync(
    ffmpeg,
    [
      '-n', '-v', 'error',
      '-f', 'lavfi', '-i', `color=c=blue:s=160x240:r=25:d=${durSec}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${durSec}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      absPath,
    ],
    { encoding: 'utf8', timeout: 60_000, windowsHide: true },
  )
  return r.status === 0
}

/**
 * 造一条「成片可读、时轴存在但时长漂移」的末段：声明 totalSec 比实长短片长数秒，
 * 让 QC 的 duration_vs_timeline 判 failed。该键按阶段分派落在对白阶段行上，
 * 于是末段阶段自身没有阻断行、阻断只存在于别的阶段——跨阶段产出的归属由此可观测。
 */
async function newQcDriftRun(
  label: string,
  declaredSec: number,
  opts: { dialogueSubject?: boolean } = {},
): Promise<{ runId: number; measured: number }> {
  const project = await newProject(`门禁归属项目${label}`)
  const runId = await newRunFixture(project)
  await newRunOutput(project, runId, { kind: 'text', purpose: 'script', name: `归属正文${label}.md` })
  await newRunOutput(project, runId, { kind: 'image', purpose: 'shot_image', name: `归属分镜${label}.png` })
  // 字幕产物是对白阶段的适用对象：不写它，对白阶段本轮就不该被执行（跨阶段产出吞行场景）
  if (opts.dialogueSubject !== false) {
    await newRunOutput(project, runId, { kind: 'text', purpose: 'subtitle', name: `归属字幕${label}.srt` })
  }

  const { absPathOf, relPathOf } = await import('../../../src/services/storage')
  const { probeMediaDuration, resolveFfprobe } = await import('../../../src/services/ffmpeg')
  const { db } = await import('../../../src/db')
  const { assets } = await import('../../../src/db/schema')
  const name = `m74-drift-${label}-final.mp4`
  const relPath = relPathOf(project, 'final_video', name)
  const abs = absPathOf(relPath)
  const built = await synthClip(abs, 2)
  if (!built || !resolveFfprobe()) throw new Error(`QC 归属夹具无法本地合成/探测短片：${label}`)
  const measured = probeMediaDuration(abs) ?? 0
  if (measured <= 0) throw new Error(`QC 归属夹具实测时长为零：${label}`)

  const now = Date.now()
  const params = {
    timeline: {
      totalSec: declaredSec,
      segments: [{ shotId: 'shot-1', kind: 'video', durSec: declaredSec }],
      // 字幕行落在声明总长内：字幕对齐项判过，本夹具的对白阶段阻断只来自时长漂移
      lines: [{ timelineStart: 0.2, durSec: 1 }],
      subtitle: { font: 'sans' },
    },
  }
  const [row] = await db
    .insert(assets)
    .values({
      projectId: project,
      runId,
      kind: 'video',
      purpose: 'final_video',
      name,
      relPath,
      mime: 'video/mp4',
      ext: 'mp4',
      sha256: createHash('sha256').update(readFileSync(abs)).digest('hex'),
      fileSize: statSync(abs).size,
      duration: measured,
      params: JSON.stringify(params),
      tags: '[]',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  if (!row) throw new Error(`成片资产登记失败：${label}`)
  return { runId, measured }
}

/** 某阶段的测量行（归属核对用：阶段、检查器、严重度、豁免位一次取齐） */
function measurementRows(runId: number, stage: string): Promise<MeasurementRow[]> {
  return rowsOf<MeasurementRow>(
    "SELECT id, checker, severity, exempted, exempt_reason AS exemptReason, exempted_by AS exemptedBy FROM quality_issues WHERE run_id = ? AND stage = ? AND lifecycle = 'measurement' ORDER BY id",
    [runId, stage],
  )
}

/** 某阶段的门禁行（无行即抛错，避免把「门禁行不存在」当成通过） */
async function gateRow(runId: number, stage: string): Promise<{ status: string; blockingCount: number; warningCount: number; exemptCount: number }> {
  const rows = await rowsOf<{ status: string; blockingCount: number; warningCount: number; exemptCount: number }>(
    'SELECT status, blocking_count AS blockingCount, warning_count AS warningCount, exempt_count AS exemptCount FROM quality_gates WHERE run_id = ? AND stage = ?',
    [runId, stage],
  )
  const row = rows[0]
  if (!row) throw new Error(`run ${runId} 无 ${stage} 阶段门禁行`)
  return row
}

interface MeasurementRow {
  id: number
  checker: string
  severity: string
  exempted: number
  exemptReason: string | null
  exemptedBy: string | null
}

/** 末段测量行（逐条核对豁免位与严重度是否跨重跑保持） */
function finalMeasurementRows(runId: number): Promise<MeasurementRow[]> {
  return rowsOf<MeasurementRow>(
    "SELECT id, checker, severity, exempted, exempt_reason AS exemptReason, exempted_by AS exemptedBy FROM quality_issues WHERE run_id = ? AND stage = 'final' AND lifecycle = 'measurement' ORDER BY id",
    [runId],
  )
}

async function finalGateRow(runId: number): Promise<{ status: string; blockingCount: number; exemptCount: number }> {
  const rows = await rowsOf<{ status: string; blockingCount: number; exemptCount: number }>(
    "SELECT status, blocking_count AS blockingCount, exempt_count AS exemptCount FROM quality_gates WHERE run_id = ? AND stage = 'final'",
    [runId],
  )
  const row = rows[0]
  if (!row) throw new Error(`run ${runId} 无末段门禁行`)
  return row
}

/** 触发一次全量门禁（重跑走同一端点，不另造调用形态），并断言末段在本次适用阶段内 */
async function triggerGates(runId: number): Promise<CallResult> {
  const res = await call('POST', `/runs/${runId}/quality-gates`, { episodeIdx: 0 })
  assert.equal(res.status, 201, `门禁触发应 201，实得 ${res.status} ${res.body}`)
  const applicable: string[] = res.data?.applicableStages ?? []
  assert.ok(applicable.includes('final'), `末段应适用，实得 ${JSON.stringify(applicable)}`)
  return res
}

export async function runGateRerun(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  installStubFetch()
  try {
    // ── 一、全量门禁触发不得清掉跨重跑的持久结论行 ──────────────────────────
    const kept = await newEvaluatedGateRun('结论', 4)
    assert.equal(await conclusionCount(kept.runId), 1, '评价后应有一条持久结论行（夹具前置）')

    await triggerGates(kept.runId)

    await t('全量门禁触发后持久结论行存活（清理只针对本轮测量行）', async () => {
      const after = await conclusionCount(kept.runId)
      assert.equal(after, 1, `触发后台结论行仍在，实得 ${after}`)
      const rows = await rowsOf<{ stage: string; lifecycle: string }>(
        "SELECT stage, lifecycle FROM quality_issues WHERE run_id = ? AND lifecycle = 'conclusion'",
        [kept.runId],
      )
      assert.equal(rows[0]?.stage, 'conclusion', `结论行阶段标注为结论态，实得 ${JSON.stringify(rows[0])}`)
    })

    await t('结论行存活时只读面板仍回显评分（不塌成空集）', async () => {
      const read = await call('GET', `/runs/${kept.runId}/character-consistency`)
      assert.equal(read.status, 200, `只读端点应 200，实得 ${read.status}`)
      const entities = read.data?.entities ?? []
      assert.equal(entities.length, 1, `出镜实体仍有一行结果，实得 ${entities.length}`)
      assert.equal(entities[0]?.score, 4, `评分回显不变，实得 ${JSON.stringify(entities[0]?.score)}`)
    })

    await t('不适用阶段的遗留测量行仍被清理（保护结论行不得放宽清理语义）', async () => {
      // 本运行没有分集台账，分集阶段不适用；改版前跑过全量检查留下的历史行必须仍被清掉。
      const { sqlite } = await import('../../../src/db')
      await sqlite.execute({
        sql: `INSERT INTO quality_issues (run_id, episode_idx, stage, checker, dimension, severity, check_type, evidence, lifecycle, created_at)
              VALUES (?, 0, 'episode', 'continuity.confirmed', 'continuity.confirmed', 'blocking', 'deterministic', '{}', 'measurement', ?)`,
        args: [kept.runId, Date.now()],
      })
      assert.equal(
        await count("SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND stage = 'episode'", [kept.runId]),
        1,
        '前置：不适用阶段留有一条历史测量行',
      )
      await triggerGates(kept.runId)
      assert.equal(
        await count("SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND stage = 'episode'", [kept.runId]),
        0,
        '历史测量行按原语义清理',
      )
      assert.equal(await conclusionCount(kept.runId), 1, '同一次触发不得带走结论行')
    })

    // ── 二、阶段重跑保留人工豁免字段（用与结论行无关的成片核验阻断项单独归因）──
    const waived = await newEvaluatedGateRun('豁免', 4)
    await triggerGates(waived.runId)

    const firstRows = await finalMeasurementRows(waived.runId)
    await t('前置：末段留下可豁免的阻断项，其中成片核验阻断不依赖结论行', () => {
      const blocking = firstRows.filter((r) => r.severity === 'blocking')
      assert.ok(
        blocking.some((r) => r.checker === 'qc.verdict'),
        `末段应有成片核验阻断项，实得 ${blocking.map((r) => r.checker).join('/') || '无阻断'}`,
      )
      assert.ok(
        blocking.some((r) => r.checker === 'character.consistency'),
        `低分应留下一致性阻断项，实得 ${blocking.map((r) => r.checker).join('/') || '无阻断'}`,
      )
    })

    const verdict = firstRows.find((r) => r.checker === 'qc.verdict')
    const exemptRes = verdict
      ? await call('POST', `/quality-gates/issues/${verdict.id}/exempt`, { reason: '人工核定：成片偏差可接受' })
      : undefined
    if (exemptRes) assert.equal(exemptRes.status, 200, `豁免应 200，实得 ${exemptRes.status} ${exemptRes.body}`)

    await t('豁免一条阻断项后门禁仍失败、豁免计数进库', () => {
      assert.ok(verdict && exemptRes, '豁免动作依赖成片核验阻断项存在')
      assert.equal(exemptRes.data?.gate?.status, 'fail', `仍有未豁免阻断项时门禁保持失败，实得 ${JSON.stringify(exemptRes.data?.gate)}`)
      assert.equal(exemptRes.data?.gate?.exemptCount, 1, `豁免计数一进库，实得 ${JSON.stringify(exemptRes.data?.gate)}`)
    })

    await triggerGates(waived.runId)

    await t('重跑后已豁免问题的豁免字段按检查项接回新行', async () => {
      const after = await finalMeasurementRows(waived.runId)
      const carried = after.filter((r) => r.exempted === 1)
      assert.equal(carried.length, 1, `重跑后恰好一条带豁免位，实得 ${carried.map((r) => r.checker).join('/') || '无'}`)
      assert.equal(carried[0]?.checker, 'qc.verdict', '接回的是当初被豁免的那个检查项')
      assert.equal(carried[0]?.exemptReason, '人工核定：成片偏差可接受', '豁免理由逐字保留')
      assert.equal(carried[0]?.exemptedBy, 'user', '豁免人沿用豁免端点写入的操作者')
    })

    await t('重跑不放宽匹配：未豁免的阻断项不被代填豁免位', async () => {
      const after = await finalMeasurementRows(waived.runId)
      const untouched = after.filter((r) => r.severity === 'blocking' && r.checker !== 'qc.verdict')
      assert.ok(
        untouched.length >= 1,
        `应仍有其它未豁免阻断项作对照，实得 ${after.map((r) => `${r.checker}/${r.severity}/ex=${r.exempted}`).join(' ')}`,
      )
      for (const row of untouched) {
        assert.equal(row.exempted, 0, `${row.checker} 未被豁免，重跑不得代填豁免位`)
        assert.equal(row.exemptReason, null, `${row.checker} 不应继承他人豁免理由`)
      }
    })

    await t('重跑后台门禁计数与落库逐条一致（状态由同一推导得出）', async () => {
      const gate = await finalGateRow(waived.runId)
      const after = await finalMeasurementRows(waived.runId)
      const blocking = after.filter((r) => r.severity === 'blocking')
      assert.equal(gate.blockingCount, blocking.length, `阻断计数与落库一致，实得 ${gate.blockingCount} 对 ${blocking.length}`)
      assert.equal(gate.exemptCount, 1, `重跑后台门禁仍记一条豁免，实得 ${gate.exemptCount}`)
      assert.equal(gate.status, blocking.length > 1 ? 'fail' : 'exempt', `未豁免阻断项决定状态，实得 ${gate.status}`)
    })

    // ── 三、末段阻断全部豁免后重跑维持已豁免态 ────────────────────────────
    const blockingNow = (await finalMeasurementRows(waived.runId)).filter((r) => r.severity === 'blocking')
    for (const issue of blockingNow.filter((r) => r.exempted === 0)) {
      const res = await call('POST', `/quality-gates/issues/${issue.id}/exempt`, { reason: '人工核定：末段全部放行' })
      assert.equal(res.status, 200, `豁免 ${issue.checker} 应 200，实得 ${res.status} ${res.body}`)
    }
    await t('前置：末段阻断全部豁免后台门禁为已豁免', async () => {
      const gate = await finalGateRow(waived.runId)
      assert.equal(gate.status, 'exempt', `全部阻断豁免后台门禁为已豁免，实得 ${gate.status}`)
      assert.equal(gate.exemptCount, blockingNow.length, `豁免计数等于阻断条数，实得 ${gate.exemptCount} 对 ${blockingNow.length}`)
    })

    await triggerGates(waived.runId)

    await t('全部豁免后重跑仍读已豁免（不退回失败、不丢豁免计数）', async () => {
      const gate = await finalGateRow(waived.runId)
      assert.equal(gate.status, 'exempt', `重跑后台门禁保持已豁免，实得 ${gate.status}`)
      assert.equal(gate.exemptCount, blockingNow.length, `重跑后豁免计数等于末段阻断条数，实得 ${gate.exemptCount} 对 ${blockingNow.length}`)
      assert.equal(gate.blockingCount, blockingNow.length, `阻断总数不受豁免影响，实得 ${gate.blockingCount}`)
    })

    // ── 四、对照组：从未豁免的运行重跑逐位不变 ────────────────────────────
    const plain = await newEvaluatedGateRun('对照', 4)
    await triggerGates(plain.runId)
    const plainFirst = await finalMeasurementRows(plain.runId)
    const plainGateFirst = await finalGateRow(plain.runId)
    await triggerGates(plain.runId)
    const plainSecond = await finalMeasurementRows(plain.runId)
    const plainGateSecond = await finalGateRow(plain.runId)

    await t('对照组（从未豁免）重跑前后问题集合与门禁逐位相同', () => {
      const shape = (rows: MeasurementRow[]) => rows.map((r) => `${r.checker}|${r.severity}|${r.exempted}`).sort().join(',')
      assert.equal(shape(plainSecond), shape(plainFirst), `重跑幂等，实得首轮 ${shape(plainFirst)} / 次轮 ${shape(plainSecond)}`)
      assert.equal(plainGateSecond.status, plainGateFirst.status, `门禁状态首轮次轮一致，实得 ${plainGateFirst.status} / ${plainGateSecond.status}`)
      assert.equal(plainGateSecond.blockingCount, plainGateFirst.blockingCount, '阻断计数首轮次轮一致')
      assert.equal(plainGateSecond.exemptCount, 0, '从未豁免的运行重跑后豁免计数仍为零')
    })

    // ── 五、跨阶段产出的门禁归属 ──────────────────────────────────────────
    // 成片质量核验按检查键把时长/字幕类发现分派到对白阶段行上，末段一次执行会写入别的阶段的行。
    // 这类行必须由它所属阶段的门禁计入：只数入参阶段会把真实阻断两处都不计，
    // 裸按阶段集合清理又会把别的检查器的行连带清掉。
    const drift = await newQcDriftRun('归属', 9)
    await triggerGates(drift.runId)

    await t('前置：合成成片的时长漂移经核验落成对白阶段阻断行', async () => {
      const dialogue = await measurementRows(drift.runId, 'dialogue')
      const drifted = dialogue.filter((r) => r.checker === 'qc.duration_vs_timeline')
      assert.equal(
        drifted.length,
        1,
        `时长漂移落一条对白阶段行，实得对白行 ${dialogue.map((r) => `${r.checker}/${r.severity}`).join(' ') || '无'} / 末段行 ${(await measurementRows(drift.runId, 'final')).map((r) => `${r.checker}/${r.severity}`).join(' ') || '无'}`,
      )
      assert.equal(drifted[0]?.severity, 'blocking', `实测与声明差超容差即阻断，实得 ${drifted[0]?.severity}`)
      const final = await measurementRows(drift.runId, 'final')
      assert.ok(
        final.every((r) => r.severity !== 'blocking'),
        `末段阶段自身不留阻断行（该阻断只能按归属落在对白阶段），实得 ${final.filter((r) => r.severity === 'blocking').map((r) => r.checker).join('/') || '无阻断'}`,
      )
    })

    await t('跨阶段产出行由所属阶段门禁计入（对白门禁失败，不允许两处都不计）', async () => {
      const gate = await gateRow(drift.runId, 'dialogue')
      assert.equal(gate.status, 'fail', `对白门禁计入该阻断，实得 ${JSON.stringify(gate)}`)
      assert.ok(gate.blockingCount >= 1, `对白门禁阻断计数非零，实得 ${gate.blockingCount}`)
    })

    await t('同一问题行只计一次（末段门禁只数末段自己的行集合）', async () => {
      const gate = await gateRow(drift.runId, 'final')
      const final = await measurementRows(drift.runId, 'final')
      assert.equal(
        gate.blockingCount,
        final.filter((r) => r.severity === 'blocking').length,
        `末段阻断计数等于末段行集合，实得 ${gate.blockingCount} 对 ${final.filter((r) => r.severity === 'blocking').length}`,
      )
      assert.equal(
        gate.warningCount,
        final.filter((r) => r.severity === 'warning').length,
        `末段告警计数等于末段行集合，实得 ${gate.warningCount} 对 ${final.filter((r) => r.severity === 'warning').length}`,
      )
      assert.equal(gate.status, 'pass', `末段无自身阻断即为通过（阻断已计在对白门禁），实得 ${gate.status}`)
    })

    await t('末段重跑不累积跨阶段重复行（全量触发与单阶段重跑两种入口）', async () => {
      await triggerGates(drift.runId)
      const rows = await rowsOf<{ n: number }>(
        "SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND checker = 'qc.duration_vs_timeline'",
        [drift.runId],
      )
      assert.equal(Number(rows[0]?.n), 1, `两次全量触发后该检查键仍只有一行，实得 ${rows[0]?.n}`)

      // 单阶段入口：只重跑末段时，别的阶段里的自身产出行同样要被本轮结果替换，不得叠加
      const { runStage } = await import('../../../src/services/stage-check')
      await runStage(drift.runId, 0, 'final')
      await runStage(drift.runId, 0, 'final')
      const twice = await rowsOf<{ n: number }>(
        "SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND checker = 'qc.duration_vs_timeline'",
        [drift.runId],
      )
      assert.equal(Number(twice[0]?.n), 1, `末段两次重跑后该检查键仍只有一行，实得 ${twice[0]?.n}`)

      const gate = await gateRow(drift.runId, 'dialogue')
      assert.equal(gate.blockingCount, 1, `对白门禁阻断计数不随重跑翻倍，实得 ${JSON.stringify(gate)}`)
    })

    await t('末段重跑按检查器归属圈定清理，不连带清除对白阶段自有检查器的行', async () => {
      const { sqlite } = await import('../../../src/db')
      await sqlite.execute({
        sql: `INSERT INTO quality_issues (run_id, episode_idx, stage, checker, dimension, severity, check_type, evidence, lifecycle, created_at)
              VALUES (?, 0, 'dialogue', 'review.findings', 'review.findings', 'warning', 'deterministic', '{"unresolvedCount":1}', 'measurement', ?)`,
        args: [drift.runId, Date.now()],
      })
      const { runStage } = await import('../../../src/services/stage-check')
      await runStage(drift.runId, 0, 'final')
      const rows = await rowsOf<{ n: number }>(
        "SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND stage = 'dialogue' AND checker = 'review.findings'",
        [drift.runId],
      )
      assert.equal(Number(rows[0]?.n), 1, `末段重跑后对白阶段自有行仍在，实得 ${rows[0]?.n}`)
      const gate = await gateRow(drift.runId, 'dialogue')
      assert.ok(gate.warningCount >= 1, `所属阶段门禁随保留行重算，实得 ${JSON.stringify(gate)}`)
    })

    await t('对白阶段重跑只清自己检查器的行（保留末段产出的跨阶段行）', async () => {
      const { runStage } = await import('../../../src/services/stage-check')
      await runStage(drift.runId, 0, 'dialogue')
      const dialogue = await measurementRows(drift.runId, 'dialogue')
      assert.ok(
        dialogue.some((r) => r.checker === 'qc.duration_vs_timeline'),
        `对白重跑不得清掉末段检查器产出的行，实得 ${dialogue.map((r) => `${r.checker}/${r.severity}`).join(' ') || '无行'}`,
      )
      assert.ok(
        !dialogue.some((r) => r.checker === 'review.findings'),
        `对白阶段自有检查器的行按本轮结果重建，实得 ${dialogue.map((r) => r.checker).join(' ') || '无行'}`,
      )
    })

    await t('跨阶段问题行的豁免在末段重跑后保持', async () => {
      const before = await measurementRows(drift.runId, 'dialogue')
      const target = before.find((r) => r.checker === 'qc.duration_vs_timeline' && r.severity === 'blocking')
      if (!target) throw new Error('前置：对白阶段存在可豁免的时长漂移阻断行')
      const exempt = await call('POST', `/quality-gates/issues/${target.id}/exempt`, { reason: '人工核定：时长差为片尾留白' })
      assert.equal(exempt.status, 200, `豁免应 200，实得 ${exempt.status} ${exempt.body}`)
      assert.equal(exempt.data?.gate?.status, 'exempt', `豁免后对白门禁为已豁免，实得 ${JSON.stringify(exempt.data?.gate)}`)

      await triggerGates(drift.runId)
      const after = await measurementRows(drift.runId, 'dialogue')
      const kept = after.filter((r) => r.checker === 'qc.duration_vs_timeline')
      assert.equal(kept.length, 1, `重跑后该检查键仍一行，实得 ${kept.length}`)
      assert.equal(kept[0]?.exempted, 1, `跨阶段行的豁免位随重跑接回，实得 ${kept[0]?.exempted}`)
      const gate = await gateRow(drift.runId, 'dialogue')
      assert.equal(gate.status, 'exempt', `重跑后对白门禁保持已豁免，实得 ${JSON.stringify(gate)}`)
    })

    // ── 六、不适用阶段不得吞掉本轮写出的跨阶段产出行（门禁可见性）──────────────
    // 全量触发后按「阶段不适用」整批删行，末段质检按检查键派发到对白阶段的阻断行会被一起删掉：
    // 该阶段本轮没执行、门禁行也一起删，于是真实阻断在库里和面板上都不存在。
    // 清理范围必须由「阶段不适用 ∩ 检查器族本轮没跑」共同决定，聚合行跟着存活行走。
    const orphan = await newQcDriftRun('吞行', 9, { dialogueSubject: false })
    const orphanTrigger = await triggerGates(orphan.runId)

    await t('前置：本运行对白阶段不适用（无字幕/配音/审片问题），末段适用', async () => {
      // 判据取服务端的适用性判定本身：响应里的阶段集合已含「因保留行而可见」的阶段，不能用它自证。
      const { applicableStagesOf } = await import('../../../src/services/stage-check')
      const executed = await applicableStagesOf(orphan.runId, 0)
      assert.ok(!executed.includes('dialogue'), `对白阶段本轮不适用，实得 ${JSON.stringify(executed)}`)
      assert.ok(executed.includes('final'), `末段阶段适用，实得 ${JSON.stringify(executed)}`)
    })

    await t('末段质检写在对白阶段的阻断行不被全量触发清掉', async () => {
      const rows = await measurementRows(orphan.runId, 'dialogue')
      assert.ok(
        rows.some((r) => r.checker === 'qc.duration_vs_timeline' && r.severity === 'blocking'),
        `本轮产出的跨阶段阻断行应存活，实得对白行 ${rows.map((r) => `${r.checker}/${r.severity}`).join(' ') || '无行'}`,
      )
    })

    await t('保留行所在阶段的门禁行不被连带删除且计入该阻断', async () => {
      const gate = await gateRow(orphan.runId, 'dialogue')
      assert.equal(gate.status, 'fail', `对白门禁计入该阻断，实得 ${JSON.stringify(gate)}`)
      assert.ok(gate.blockingCount >= 1, `对白门禁阻断计数非零，实得 ${gate.blockingCount}`)
    })

    await t('存活阶段的门禁随触发响应与只读端点可见（面板据此渲染阶段条）', async () => {
      const listed: Array<{ stage: string }> = orphanTrigger.data?.gates ?? []
      assert.ok(
        listed.some((g) => g.stage === 'dialogue'),
        `触发响应带出对白阶段门禁行，实得 ${listed.map((g) => g.stage).join('/') || '无'}`,
      )
      const read = await call('GET', `/runs/${orphan.runId}/quality-gates`)
      assert.equal(read.status, 200, `只读端点应 200，实得 ${read.status}`)
      const readStages: string[] = read.data?.applicableStages ?? []
      assert.ok(readStages.includes('dialogue'), `只读阶段集合含存活行阶段，实得 ${JSON.stringify(readStages)}`)
      const readGates: Array<{ stage: string }> = read.data?.gates ?? []
      assert.ok(readGates.some((g) => g.stage === 'dialogue'), `只读闸门列表带出该阶段，实得 ${readGates.map((g) => g.stage).join('/')}`)
      // 阶段条被点开时走单阶段端点：闸门行随存活行保留，这里不能判 404。
      const single = await call('GET', `/runs/${orphan.runId}/quality-gates/dialogue`)
      assert.equal(single.status, 200, `存活阶段的单阶段端点应 200，实得 ${single.status} ${single.body?.slice(0, 80)}`)
      const singleIssues: Array<{ checker: string }> = single.data?.issues ?? []
      assert.ok(
        singleIssues.some((i) => i.checker === 'qc.duration_vs_timeline'),
        `单阶段端点带出该阻断，实得 ${singleIssues.map((i) => i.checker).join('/') || '无问题'}`,
      )
    })

    await t('对照：对白阶段自有检查器的遗留行仍被清理（保留本轮产出，不放宽清理）', async () => {
      const { sqlite } = await import('../../../src/db')
      await sqlite.execute({
        sql: `INSERT INTO quality_issues (run_id, episode_idx, stage, checker, dimension, severity, check_type, evidence, lifecycle, created_at)
              VALUES (?, 0, 'dialogue', 'review.findings', 'review.findings', 'blocking', 'deterministic', '{"unresolvedCount":2}', 'measurement', ?)`,
        args: [orphan.runId, Date.now()],
      })
      assert.equal(
        await count("SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND checker = 'review.findings'", [orphan.runId]),
        1,
        '前置：对白阶段留有一条本轮没执行的检查器阻断行',
      )
      await triggerGates(orphan.runId)
      assert.equal(
        await count("SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND checker = 'review.findings'", [orphan.runId]),
        0,
        '本轮未执行的检查器族行按原语义清理',
      )
      const kept = await rowsOf<{ n: number }>(
        "SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND checker = 'qc.duration_vs_timeline'",
        [orphan.runId],
      )
      assert.equal(Number(kept[0]?.n), 1, `本轮产出行既不丢也不累积，实得 ${kept[0]?.n}`)
      const gate = await gateRow(orphan.runId, 'dialogue')
      assert.equal(gate.blockingCount, 1, `清掉遗留行后该阶段阻断计数随之回落，实得 ${JSON.stringify(gate)}`)
    })
    // ── 七、宽前缀不得把上一轮的行认成本轮产出（孤儿门禁永续显红）──────────────
    // 末段质检族的声明是宽前缀 'qc.'，于是上一轮对白阶段检查器写出的 qc.subtitle_alignment 行
    // 也按前缀命中「本轮族」。只按前缀判归属，那个阶段的门禁行就永远删不掉、永远显红，
    // 而该阶段本轮既没执行也没有新产出。归属还得看写入时刻：本轮起点之后写的行才是本轮产出。
    // 无漂移夹具（声明=实测）让本轮末段不产出任何对白阶段行，孤儿场景才成立。
    const legacy = await newQcDriftRun('宽前缀', 2, { dialogueSubject: false })
    {
      const { sqlite } = await import('../../../src/db')
      await sqlite.execute({
        sql: `INSERT INTO quality_issues (run_id, episode_idx, stage, checker, dimension, severity, check_type, evidence, lifecycle, created_at)
              VALUES (?, 0, 'dialogue', 'qc.subtitle_alignment', 'qc.subtitle_alignment', 'blocking', 'deterministic', '{"reason":"上一轮遗留的对白阶段阻断"}', 'measurement', ?)`,
        args: [legacy.runId, Date.now() - 120_000],
      })
    }
    await t('前置：对白阶段本轮不适用，库里只留一条上一轮写下的宽前缀阻断行', async () => {
      const { applicableStagesOf } = await import('../../../src/services/stage-check')
      const executed = await applicableStagesOf(legacy.runId, 0)
      assert.ok(!executed.includes('dialogue'), `对白阶段本轮不适用，实得 ${JSON.stringify(executed)}`)
      const rows = await measurementRows(legacy.runId, 'dialogue')
      assert.deepEqual(
        rows.map((r) => r.checker),
        ['qc.subtitle_alignment'],
        `触发前对白阶段只该有那条遗留行，实得 ${rows.map((r) => r.checker).join(' ') || '无行'}`,
      )
    })

    const legacyTrigger = await triggerGates(legacy.runId)

    await t('上一轮写下的宽前缀行在本轮触发后被淘汰（不永续占位）', async () => {
      const left = await count(
        "SELECT COUNT(*) AS n FROM quality_issues WHERE run_id = ? AND stage = 'dialogue' AND lifecycle = 'measurement'",
        [legacy.runId],
      )
      assert.equal(left, 0, `对白阶段遗留测量行应清零，实得 ${left}`)
    })

    await t('孤儿阶段的门禁行随清场删除（阶段条不再挂一条无来源的红）', async () => {
      const gates = await rowsOf<{ n: number }>(
        "SELECT COUNT(*) AS n FROM quality_gates WHERE run_id = ? AND stage = 'dialogue'",
        [legacy.runId],
      )
      assert.equal(Number(gates[0]?.n), 0, `对白阶段不应再有门禁行，实得 ${gates[0]?.n}`)
    })

    await t('孤儿阶段不回显进触发响应与只读端点，单阶段端点判 404', async () => {
      const listed: Array<{ stage: string }> = legacyTrigger.data?.gates ?? []
      assert.ok(
        !listed.some((g) => g.stage === 'dialogue'),
        `触发响应不应带出对白阶段门禁行，实得 ${listed.map((g) => g.stage).join('/')}`,
      )
      const read = await call('GET', `/runs/${legacy.runId}/quality-gates`)
      const readStages: string[] = read.data?.applicableStages ?? []
      assert.ok(!readStages.includes('dialogue'), `只读阶段集合不应含对白阶段，实得 ${JSON.stringify(readStages)}`)
      const single = await call('GET', `/runs/${legacy.runId}/quality-gates/dialogue`)
      assert.equal(single.status, 404, `无存活行的阶段单查仍判 404，实得 ${single.status}`)
    })

    // 触发响应与只读端点必须给同一阶段序（且都按流水线顺序回排）：右栏阶段条与「运行全部检查」
    // 的按钮反馈共用一份顺序，否则同一次触发前后阶段条会自己跳序，读者以为门禁状态变了。
    await t('触发响应与只读端点的阶段序一致', async () => {
      const { STAGE_ORDER } = await import('../../../src/services/stage-check')
      const posted: string[] = (legacyTrigger.data?.gates ?? []).map((g: { stage: string }) => g.stage)
      const read = await call('GET', `/runs/${legacy.runId}/quality-gates`)
      const got: string[] = (read.data?.gates ?? []).map((g: { stage: string }) => g.stage)
      assert.ok(posted.length > 0, `触发响应应带回排好的门禁行，实得 ${posted.length} 行`)
      assert.deepEqual(got, posted, `只读端点阶段序须与触发响应逐位相同，触发 ${posted.join('/')} / 只读 ${got.join('/')}`)
      const idx = (stage: string): number => (STAGE_ORDER as readonly string[]).indexOf(stage)
      assert.ok(
        posted.every((stage, i) => i === 0 || idx(stage) >= idx(posted[i - 1] as string)),
        `阶段序按流水线顺序递增，实得 ${posted.join('/')}`,
      )
    })

    await t('对照：本轮写出的跨阶段行按写入时刻保留（时间判据不误删本轮产出）', async () => {
      const readAt = () =>
        rowsOf<{ createdAt: number; severity: string }>(
          'SELECT created_at AS createdAt, severity FROM quality_issues WHERE run_id = ? AND checker = ?',
          [orphan.runId, 'qc.duration_vs_timeline'],
        )
      const before = await readAt()
      assert.equal(before.length, 1, `前置：本轮已写出一条跨阶段阻断行，实得 ${before.length}`)
      const firstAt = Number(before[0]?.createdAt)
      await triggerGates(orphan.runId)
      const after = await readAt()
      assert.equal(after.length, 1, `重跑后该跨阶段行仍存活（不被时间判据删成零行），实得 ${after.length}`)
      assert.ok(Number(after[0]?.createdAt) >= firstAt, `存活行的写入时刻不倒退（前 ${firstAt} / 后 ${after[0]?.createdAt}）`)
      const gate = await gateRow(orphan.runId, 'dialogue')
      assert.ok(gate.blockingCount >= 1, `该阶段门禁仍计入本轮这条阻断，实得 ${gate.blockingCount}`)
    })

  } finally {
    restoreFetch()
  }
}
