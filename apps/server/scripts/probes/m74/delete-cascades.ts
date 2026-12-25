/**
 * 删除面级联节（走真实删除端点，锁死「登记行随宿主消失、资产本体保留」）。
 *
 * 背景：两张新表的外键都无级联删除——entity_references 挂 characters 与 assets、
 * 一致性结论现住 quality_issues，挂 pipeline_runs；删父行前必须先把引用行清掉，
 * 否则触发外键约束失败。本文件逐一验证实体面、运行面、项目面三处删除各自把引用行带走，
 * 再验资产面（单条彻底删除与清空回收站）把指向该资产的登记行带走、并把派生列回正为
 * 剩余启用行的重算值——资产是被引用的一侧，删它同样要走级联，且不得留下指向已删资产的孤儿。
 * 最后验会话影子项目面（未立项会话连带硬删其资产）与「跳过级联的裸删父行会被外键拒」
 * ——故清理夹具一律走端点，不用裸 `DELETE FROM`。
 *
 * 另有两面锁死项目彻底删除的覆盖面：项目名下的剧集 / 集 / 编排链 / 排产计划 / 返修请求 / 项目级预算告警 / 画布分组与快照必须逐表归零，邻居项目行与「参考图池、未归因账目槽」两个设计内哨兵归属不受牵连；再把 services/project-purge-scope.ts 的归属声明与真实 schema 双向对账（新增挂项目的表未登记即判红），最后全库普查一遍无主行。
 *
 * 评价侧需要触达评分协议层：本文件自带桩 fetch（形态与评分链节一致），结束即还原。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase, newAppearingSnapshot, newImageAsset, newRunFixture, newTaskFixture } from './bootstrap'
import { call, count, flatRefIds, M74_CALLER, recomputeRefIds, rowsOf, test } from './helpers'
import { installStubFetch, replyScore, restoreFetch } from './llm-stub'

async function newProject(name: string): Promise<number> {
  const proj = await call('POST', '/projects', { name })
  assert.equal(proj.status, 201, `项目 ${name} 创建失败：${proj.status} ${proj.body}`)
  return proj.data.project.id as number
}

async function newCharacter(projectId: number, name: string): Promise<number> {
  const ent = await call('POST', '/entities', { project_id: projectId, name, kind: 'character', appearance: '圆脸短发' })
  assert.equal(ent.status, 201, `角色 ${name} 创建失败：${ent.status} ${ent.body}`)
  return ent.data.entity.id as number
}

/** 造一个「登记过分层行、且被评过一致性」的实体 + 一条终态运行：返回各关键标识，供删除前后各读一次计数。 */
async function layeredAndEvaluated(label: string): Promise<{ projectId: number; entityId: number; runId: number; baseAsset: number; shotAsset: number }> {
  const projectId = await newProject(`级联-${label}`)
  const entityId = await newCharacter(projectId, `级联角色${label}`)
  const baseAsset = await newImageAsset(projectId, `${label}基准`)
  const reg = await call('POST', `/entities/${entityId}/references`, { assetId: baseAsset, role: 'base' })
  assert.equal(reg.status, 201, `分层登记应 201，实得 ${reg.status} ${reg.body}`)
  const runId = await newRunFixture(projectId)
  const shotAsset = await newImageAsset(projectId, `${label}出图`)
  await newTaskFixture(projectId, runId, entityId, shotAsset, `shot-${label}`, 1000)
  await newAppearingSnapshot(projectId, runId, [entityId])
  const evalRes = await call('POST', `/runs/${runId}/consistency-eval`)
  assert.equal(evalRes.status, 200, `一致性评价应 200，实得 ${evalRes.status} ${evalRes.body}`)
  return { projectId, entityId, runId, baseAsset, shotAsset }
}

/** 造一个「有两条启用基准登记行」的实体：资产删除面用它验登记行随资产消失、派生列回正。 */
async function layeredWithTwoBaseRefs(label: string): Promise<{ projectId: number; entityId: number; firstAsset: number; secondAsset: number }> {
  const projectId = await newProject(`级联-${label}`)
  const entityId = await newCharacter(projectId, `级联角色${label}`)
  const firstAsset = await newImageAsset(projectId, `${label}将被删`)
  const secondAsset = await newImageAsset(projectId, `${label}将保留`)
  for (const assetId of [firstAsset, secondAsset]) {
    const reg = await call('POST', `/entities/${entityId}/references`, { assetId, role: 'base' })
    assert.equal(reg.status, 201, `登记 ${label} 基准行应 201，实得 ${reg.status} ${reg.body}`)
  }
  return { projectId, entityId, firstAsset, secondAsset }
}

const refRows = (entityId: number): Promise<number> => count('SELECT COUNT(*) AS n FROM entity_references WHERE entity_id = ?', [entityId])
const resultRowsForEntity = (entityId: number): Promise<number> => count("SELECT COUNT(*) AS n FROM quality_issues WHERE lifecycle = 'conclusion' AND target_id = ?", [String(entityId)])
const resultRowsForRun = (runId: number): Promise<number> => count("SELECT COUNT(*) AS n FROM quality_issues WHERE lifecycle = 'conclusion' AND run_id = ?", [runId])

export async function runDeleteCascades(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  installStubFetch()
  try {
    replyScore(8)
    const { sqlite } = await import('../../../src/db')

    // ── 一、实体删除面：两张新表的引用行按 entity_id 归零，资产本体保留 ─────────
    const e = await layeredAndEvaluated('实体')
    await t('实体删除前置：分层行与一致性结果各一行、两张资产在库', async () => {
      assert.equal(await refRows(e.entityId), 1, `分层登记行应一行，实得 ${await refRows(e.entityId)}`)
      assert.equal(await resultRowsForEntity(e.entityId), 1, `一致性结果行应一行，实得 ${await resultRowsForEntity(e.entityId)}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id IN (?, ?)', [e.baseAsset, e.shotAsset]), 2, '两张资产本体在库')
    })

    await t('实体删除 → 分层行与结果行归零、资产本体不受牵连', async () => {
      const del = await call('DELETE', `/entities/${e.entityId}`)
      assert.equal(del.status, 200, `实体删除应 200，实得 ${del.status} ${del.body}`)
      assert.equal(del.data?.ok, true, '删除回显成功标记')
      assert.equal(await refRows(e.entityId), 0, '实体删除后分层登记行归零')
      assert.equal(await resultRowsForEntity(e.entityId), 0, '实体删除后一致性结果行归零')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE id = ?', [e.entityId]), 0, '实体行已消失')
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [e.baseAsset]), 1, '参考图资产本体保留（档案删除不牵连素材）')
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [e.shotAsset]), 1, '出图资产本体保留')
    })

    await t('实体删除后读其分层清单 → 404 宿主缺失', async () => {
      const got = await call('GET', `/entities/${e.entityId}/references`)
      assert.equal(got.status, 404, `宿主消失后清单应 404，实得 ${got.status}`)
      assert.equal(got.code, 'not_found', '缺失码统一')
    })

    // ── 二、运行删除面：结果行按 run_id 归零，实体分层行与资产保留 ─────────────
    const r = await layeredAndEvaluated('运行')
    await t('运行删除前置：结果行挂本 run、实体分层行在位', async () => {
      assert.equal(await resultRowsForRun(r.runId), 1, `一致性结果行应一行，实得 ${await resultRowsForRun(r.runId)}`)
      assert.equal(await refRows(r.entityId), 1, '实体分层行仍在')
    })

    await t('运行删除 → 该 run 结果行归零、实体分层行与资产保留、任务行一并清', async () => {
      const del = await call('DELETE', `/runs/${r.runId}`)
      assert.equal(del.status, 200, `终态运行删除应 200，实得 ${del.status} ${del.body}`)
      assert.equal(await resultRowsForRun(r.runId), 0, '运行删除后其一致性结果行归零')
      assert.equal(await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE id = ?', [r.runId]), 0, '运行行已消失')
      assert.equal(await count("SELECT COUNT(*) AS n FROM gen_tasks WHERE run_id = ?", [r.runId]), 0, '该 run 的出图任务行一并清')
      assert.equal(await refRows(r.entityId), 1, '运行删除不牵连实体的分层登记行（宿主仍在）')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE id = ?', [r.entityId]), 1, '实体本体保留')
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [r.shotAsset]), 1, '产物资产保留（成本/素材不随记录消失）')
    })

    // ── 三、项目彻底删除面：实体、运行、资产三层引用行全清 ────────────────────
    const p = await layeredAndEvaluated('项目')
    await t('项目删除前置：分层行 / 结果行 / 实体 / 运行 / 资产齐备', async () => {
      assert.equal(await refRows(p.entityId), 1, '分层登记行在位')
      assert.equal(await resultRowsForEntity(p.entityId), 1, '一致性结果行在位')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE project_id = ?', [p.projectId]), 1, '项目下实体在位')
      assert.equal(await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [p.projectId]), 1, '项目下运行在位')
    })

    await t('项目彻底删除 → 两张新表引用行与实体 / 运行 / 资产全部归零', async () => {
      const del = await call('DELETE', `/projects/${p.projectId}?purge=1`)
      assert.equal(del.status, 200, `项目彻底删除应 200，实得 ${del.status} ${del.body}`)
      assert.equal(await refRows(p.entityId), 0, '项目删除后实体分层登记行归零')
      assert.equal(await resultRowsForEntity(p.entityId), 0, '项目删除后一致性结果行（按实体）归零')
      assert.equal(await resultRowsForRun(p.runId), 0, '项目删除后一致性结果行（按运行）归零')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE project_id = ?', [p.projectId]), 0, '实体整批消失')
      assert.equal(await count('SELECT COUNT(*) AS n FROM pipeline_runs WHERE project_id = ?', [p.projectId]), 0, '运行整批消失')
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE project_id = ?', [p.projectId]), 0, '资产整批消失')
    })

    await t('项目默认归档不删行（级联面只在彻底删除时发生）', async () => {
      const keep = await layeredAndEvaluated('归档')
      const archive = await call('DELETE', `/projects/${keep.projectId}`)
      assert.equal(archive.status, 200, `归档应 200，实得 ${archive.status} ${archive.body}`)
      assert.equal(archive.data?.mode, 'archived', '回显归档模式')
      assert.equal(await refRows(keep.entityId), 1, '归档不动分层登记行（逻辑删可恢复，非级联删除）')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE id = ?', [keep.entityId]), 1, '归档不删实体本体')
      // 收尾：真正删除该归档项目，避免其引用行残留到外键证明场景
      const purge = await call('DELETE', `/projects/${keep.projectId}?purge=1`)
      assert.equal(purge.status, 200, '归档后彻底删除收尾成功')
    })

    // ── 四、资产删除面：删掉被分层登记的资产，登记行随之消失且派生列回正 ───────
    // 资产是被引用的一侧：彻底删除时必须先把指向它的登记行清掉，否则外键约束拦下整次删除。
    // 这条同时锁死派生不变式——列值恒等于「剩余启用行」的重算结果，绝不残留指向已删资产的孤儿。
    const g = await layeredWithTwoBaseRefs('资产单删')
    await t('资产删除前置：两条分层登记行、扁平列初值等于启用行重算', async () => {
      assert.equal(await count('SELECT COUNT(*) AS n FROM entity_references WHERE entity_id = ?', [g.entityId]), 2, `两条分层登记行建立，实得 ${await count('SELECT COUNT(*) AS n FROM entity_references WHERE entity_id = ?', [g.entityId])}`)
      assert.deepEqual(await flatRefIds(g.entityId), await recomputeRefIds(g.entityId), '扁平列初值等于两条启用行重算')
      assert.deepEqual(await flatRefIds(g.entityId), [g.firstAsset, g.secondAsset], `扁平列初值为两张基准资产，实得 ${JSON.stringify(await flatRefIds(g.entityId))}`)
    })

    await t('彻底删除被引用资产 → 登记行随之消失、扁平列剔除该项并等于剩余行重算', async () => {
      const del = await call('DELETE', `/assets/${g.firstAsset}/purge`)
      assert.equal(del.status, 200, `删被引用资产应 200（非外键 400），实得 ${del.status} ${del.body}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [g.firstAsset]), 0, '被引用资产行已消失')
      assert.equal(
        await count('SELECT COUNT(*) AS n FROM entity_references WHERE asset_id = ?', [g.firstAsset]),
        0,
        '不遗留指向已删资产的分层登记行',
      )
      assert.equal(await refRows(g.entityId), 1, '仅删被点名的那张资产的登记行，另一张仍在位')
      assert.deepEqual(await flatRefIds(g.entityId), await recomputeRefIds(g.entityId), '删被引用资产后扁平列仍等于剩余启用行重算（派生不变式）')
      assert.deepEqual(await flatRefIds(g.entityId), [g.secondAsset], `扁平列已剔除被删资产、仅余另一张，实得 ${JSON.stringify(await flatRefIds(g.entityId))}`)
    })

    // ── 五、清空回收站面：软删即解绑参考，批量硬删同样不留孤儿登记行，派生列保持与启用行一致 ──
    const z = await layeredWithTwoBaseRefs('回收站')
    await t('逻辑删被引用资产 → 分层行与扁平列同步解绑（出图不再拿回收站里的图当参考）', async () => {
      const soft = await call('DELETE', `/assets/${z.firstAsset}`)
      assert.equal(soft.status, 200, `资产先逻辑删入回收站应 200，实得 ${soft.status} ${soft.body}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [z.firstAsset]), 1, '逻辑删后资产行仍在回收站内')
      assert.equal(
        await count('SELECT COUNT(*) AS n FROM entity_references WHERE asset_id = ?', [z.firstAsset]),
        0,
        '逻辑删同样解绑分层登记行（回收站里的资产不可再作为参考）',
      )
      assert.equal(await refRows(z.entityId), 1, '只解绑被删那张资产的登记行，另一张仍在位')
      assert.deepEqual(await flatRefIds(z.entityId), [z.secondAsset], `扁平列同步剔掉已删资产，实得 ${JSON.stringify(await flatRefIds(z.entityId))}`)
    })

    await t('清空回收站 → 回收站内资产被硬删、不留孤儿且扁平列仍等于启用行重算', async () => {
      const empty = await call('POST', `/projects/${z.projectId}/assets/trash/empty`)
      assert.equal(empty.status, 200, `清空回收站应 200（非外键 400），实得 ${empty.status} ${empty.body}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [z.firstAsset]), 0, '回收站清空后资产行消失')
      assert.equal(
        await count('SELECT COUNT(*) AS n FROM entity_references WHERE asset_id = ?', [z.firstAsset]),
        0,
        '清空回收站不留指向已删资产的分层登记行',
      )
      assert.deepEqual(await flatRefIds(z.entityId), await recomputeRefIds(z.entityId), '回收站清空后扁平列仍等于剩余启用行重算（派生不变式）')
      assert.deepEqual(await flatRefIds(z.entityId), [z.secondAsset], `扁平列只剩另一张启用行，实得 ${JSON.stringify(await flatRefIds(z.entityId))}`)
    })

    // 未分层实体的扁平参考列没有分层行可派生：逻辑删/彻底删都必须直接摘掉被删 id，不留悬空引用。
    await t('未分层实体扁平参考：逻辑删解绑、还原不回填、彻底删后不残留悬空 id', async () => {
      const pid = await newProject('级联-扁平参考')
      const entityId = await newCharacter(pid, '级联扁平角色')
      const a1 = await newImageAsset(pid, '扁平将删一')
      const a2 = await newImageAsset(pid, '扁平保留二')
      const put = await call('PUT', `/entities/${entityId}`, { ref_asset_ids: [a1, a2] })
      assert.equal(put.status, 200, `前置写扁平参考应 200，实得 ${put.status} ${put.body}`)
      assert.deepEqual(await flatRefIds(entityId), [a1, a2], '前置：扁平列含两张参考')
      const del = await call('DELETE', `/assets/${a1}`)
      assert.equal(del.status, 200, `逻辑删应 200，实得 ${del.status} ${del.body}`)
      assert.deepEqual(await flatRefIds(entityId), [a2], `逻辑删后扁平列摘除被删 id，实得 ${JSON.stringify(await flatRefIds(entityId))}`)
      const restore = await call('POST', `/assets/${a1}/restore`)
      assert.equal(restore.status, 200, `回收站还原应 200，实得 ${restore.status} ${restore.body}`)
      assert.deepEqual(await flatRefIds(entityId), [a2], '还原只恢复资产本体，参考解绑不回填（界面可重新挂接）')
      await call('DELETE', `/assets/${a1}`)
      const purge = await call('DELETE', `/assets/${a1}/purge`)
      assert.equal(purge.status, 200, `彻底删除应 200，实得 ${purge.status} ${purge.body}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [a1]), 0, '彻底删除后资产行消失')
      assert.deepEqual(await flatRefIds(entityId), [a2], '彻底删除后扁平列不残留悬空 id')
    })

    // ── 六、会话影子项目面：登记过分层行的影子项目仍能整批删除 ────────────────
    // 「删除智能创作会话」是独立入口：未立项的草稿会话会连带硬删其影子项目的资产，
    // 若漏清分层行，被登记过的影子项目会卡在外键上删不掉——本块锁死这条真实删除链。
    // 旧版会话创建 HTTP 入口已退场；夹具按原落库口径直调服务创建（仍带归属戳，供后续删除端点验证级联）。
    const { createSession } = await import('../../../src/services/creation-chat/planning')
    const shadowDetail = await createSession(
      { content: '角色一致性回归用的影子项目', requestKey: 'character-consistency-shadow-project', deferPlanning: true },
      M74_CALLER,
    )
    const shadowId = shadowDetail.session.id
    const shadowProjectId = shadowDetail.session.projectId
    const shadowEntity = await newCharacter(shadowProjectId, '影子项目角色')
    const shadowAsset = await newImageAsset(shadowProjectId, '影子参考图')
    const shadowReg = await call('POST', `/entities/${shadowEntity}/references`, { assetId: shadowAsset, role: 'base' })
    assert.equal(shadowReg.status, 201, `影子项目内登记应 201，实得 ${shadowReg.status} ${shadowReg.body}`)
    const shadowSchedule = await call('POST', `/projects/${shadowProjectId}/schedules`, { name: '影子排产', scheduled_at: Date.now() + 3600_000, input_template: [{ topic: '影子题' }] })
    assert.equal(shadowSchedule.status, 201, `影子项目建排产计划应 201，实得 ${shadowSchedule.status} ${shadowSchedule.body}`)

    await t('删除会话（影子项目整批清）→ 分层行随资产消失、不被外键拒', async () => {
      assert.equal(await refRows(shadowEntity), 1, '删除前分层登记行在位')
      const del = await call('DELETE', `/creation-sessions/${shadowId}`)
      assert.equal(del.status, 200, `删带分层登记的影子项目会话应 200（非外键 400），实得 ${del.status} ${del.body}`)
      assert.equal(del.data?.mode, 'draft_purged', `未立项会话走影子项目整批清，实得 ${JSON.stringify(del.data?.mode)}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [shadowAsset]), 0, '影子项目资产随会话硬删')
      assert.equal(await refRows(shadowEntity), 0, '不留指向已删影子资产的登记行')
      assert.equal(
        await count('SELECT COUNT(*) AS n FROM entity_references WHERE entity_id = ?', [shadowEntity]),
        0,
        '影子项目实体的分层行同批归零',
      )
      assert.equal(await count('SELECT COUNT(*) AS n FROM projects WHERE id = ?', [shadowProjectId]), 0, '影子项目行消失')
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE project_id = ?', [shadowProjectId]), 0, '影子项目的实体行随项目整批消失（清理面与项目彻底删除同源，不留无主实体）')
      assert.equal(await count('SELECT COUNT(*) AS n FROM schedules WHERE project_id = ?', [shadowProjectId]), 0, '影子项目的排产计划同批归零（漏则到期扫描反复认领无主行并刷日志）')
    })

    // ── 七、项目归属覆盖面：剧集 / 编排链 / 排产 / 返修 / 预算告警 / 画布分组快照 ──
    // 这些表都挂项目但曾不在删除清单上：项目行消失后产物行留在库里，排产扫描会反复认领无主计划并刷日志，
    // 链列表在不传项目过滤时还能读到已删项目的链。覆盖面声明见 services/project-purge-scope.ts。
    const cov = await newProject('覆盖面')
    const nb = await newProject('覆盖面-邻居')
    const mkSeries = (pid: number, label: string) => call('POST', `/projects/${pid}/series`, { name: `${label}剧`, total_episodes: 2 })
    const mkSchedule = (pid: number, label: string) =>
      call('POST', `/projects/${pid}/schedules`, { name: `${label}计划`, scheduled_at: Date.now() + 3600_000, input_template: [{ topic: `${label}题` }] })
    const mkChainRows = async (pid: number, label: string): Promise<void> => {
      const { db } = await import('../../../src/db')
      const { budgetAlerts, reworkRequests, workflows } = await import('../../../src/db/schema')
      const now = Date.now()
      const runId = await newRunFixture(pid)
      await db.insert(workflows).values({ projectId: pid, name: `${label}链`, status: 'paused', autoAdvance: 0, segments: '[]', createdAt: now, updatedAt: now })
      await db.insert(reworkRequests).values({
        id: `rework-${label}-${now}`,
        projectId: pid,
        runId,
        stepKey: 'compose',
        requestKey: `${label}-k`,
        requestHash: `${label}-h`,
        state: 'ready',
        createdAt: now,
        updatedAt: now,
      })
      await db.insert(budgetAlerts).values({ scope: 'project', scopeId: pid, kind: 'monthly', budget: 10, spent: 9, ratio: 0.9, createdAt: now })
    }
    const mkCanvasRows = async (pid: number, label: string): Promise<number> => {
      const canvas = await call('POST', `/projects/${pid}/canvases`, { name: `${label}画布` })
      const canvasId = canvas.data?.canvas?.id as number
      assert.ok(canvasId, `建画布应回显 id，实得 ${canvas.status} ${canvas.body}`)
      const asset = await newImageAsset(pid, `${label}画布节点`)
      const node = await call('POST', `/canvases/${canvasId}/nodes`, { kind: 'asset', assetId: asset, x: 0, y: 0 })
      assert.equal(node.status, 201, `画布加节点应 201，实得 ${node.status} ${node.body}`)
      const grp = await call('POST', `/canvases/${canvasId}/groups`, { title: `${label}分组`, nodeIds: [node.data?.node?.id] })
      assert.equal(grp.status, 201, `画布建分组应 201，实得 ${grp.status} ${grp.body}`)
      const snap = await call('POST', `/canvases/${canvasId}/snapshots`, { label: `${label}快照` })
      assert.equal(snap.status, 201, `画布存快照应 201，实得 ${snap.status} ${snap.body}`)
      return canvasId
    }
    const { db: rawDb } = await import('../../../src/db')
    const { assets: assetsTbl, budgetAlerts: alertsTbl } = await import('../../../src/db/schema')
    const { GLOBAL_POOL_ID: GLOBAL } = await import('../../../src/services/global-pool')
    const [poolAsset] = await rawDb
      .insert(assetsTbl)
      .values({ projectId: GLOBAL, kind: 'image', purpose: 'reference_character', name: '参考图池资产', ext: 'png', fileSize: 64, createdAt: Date.now(), updatedAt: Date.now() })
      .returning({ id: assetsTbl.id })
    await rawDb.insert(alertsTbl).values({ scope: 'global', scopeId: null, kind: 'total', budget: 100, spent: 90, ratio: 0.9, createdAt: Date.now() })
    const canvasIds: Record<string, number> = {}
    await t('覆盖面前置：两项目各建剧 / 排产 / 链与返修与告警 / 画布分组快照，另有池资产与全局告警作哨兵', async () => {
      for (const [pid, label] of [[cov, '本'], [nb, '邻']] as Array<[number, string]>) {
        assert.equal((await mkSeries(pid, label)).status, 201, `${label}项目建剧应 201`)
        assert.equal((await mkSchedule(pid, label)).status, 201, `${label}项目建排产计划应 201`)
        await mkChainRows(pid, label)
        canvasIds[label] = await mkCanvasRows(pid, label)
      }
      assert.ok(poolAsset?.id, '参考图池资产（哨兵归属 0）建号成功')
      assert.equal(await count('SELECT COUNT(*) AS n FROM budget_alerts WHERE scope = ?', ['global']), 1, '全局预算告警在库')
      assert.equal(await count('SELECT COUNT(*) AS n FROM series WHERE project_id = ?', [cov]), 1, '本项目剧集在位')
      assert.equal(await count('SELECT COUNT(*) AS n FROM episodes WHERE project_id = ?', [cov]), 2, '本项目两集在位')
      assert.equal(await count('SELECT COUNT(*) AS n FROM canvas_snapshots'), 2, '两项目各一份画布快照')
    })

    await t('项目彻底删除 → 覆盖面表逐表归零且回显行数与实删一致', async () => {
      const del = await call('DELETE', `/projects/${cov}?purge=1`)
      assert.equal(del.status, 200, `彻底删除应 200，实得 ${del.status} ${del.body}`)
      const purged = del.data?.purged ?? {}
      assert.equal(purged.series, 1, `回显剧集删除数 1，实得 ${purged.series}`)
      assert.equal(purged.episodes, 2, `回显集删除数 2，实得 ${purged.episodes}`)
      assert.equal(purged.workflows, 1, `回显编排链删除数 1，实得 ${purged.workflows}`)
      assert.equal(purged.schedules, 1, `回显排产计划删除数 1，实得 ${purged.schedules}`)
      assert.equal(purged.reworkRequests, 1, `回显返修请求删除数 1，实得 ${purged.reworkRequests}`)
      assert.equal(purged.budgetAlerts, 1, `回显项目级预算告警删除数 1，实得 ${purged.budgetAlerts}`)
      assert.equal(purged.canvasGroups, 1, `回显画布分组删除数 1，实得 ${purged.canvasGroups}`)
      assert.equal(purged.canvasSnapshots, 1, `回显画布快照删除数 1，实得 ${purged.canvasSnapshots}`)
      for (const table of ['series', 'episodes', 'workflows', 'schedules', 'rework_requests', 'canvases', 'assets', 'characters', 'memories', 'creation_sessions']) {
        assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`, [cov]), 0, `删除后 ${table} 不留本项目行`)
      }
      // 这三张表没有 project_id 列，只能按各自归属键复查：预算告警看 scope，分组与快照看画布 id。
      assert.equal(await count("SELECT COUNT(*) AS n FROM budget_alerts WHERE scope = 'project' AND scope_id = ?", [cov]), 0, '删除后项目级预算告警归零')
      assert.equal(await count('SELECT COUNT(*) AS n FROM canvas_groups WHERE canvas_id = ?', [canvasIds['本'] ?? 0]), 0, '删除后画布分组不留无主行')
      assert.equal(await count('SELECT COUNT(*) AS n FROM canvas_snapshots WHERE canvas_id = ?', [canvasIds['本'] ?? 0]), 0, '删除后画布快照不留无主行')
    })

    await t('邻居项目同类行、全局告警与参考图池资产不受牵连', async () => {
      assert.equal(await count('SELECT COUNT(*) AS n FROM series WHERE project_id = ?', [nb]), 1, '邻居剧集保留')
      assert.equal(await count('SELECT COUNT(*) AS n FROM episodes WHERE project_id = ?', [nb]), 2, '邻居两集保留')
      assert.equal(await count('SELECT COUNT(*) AS n FROM workflows WHERE project_id = ?', [nb]), 1, '邻居编排链保留')
      assert.equal(await count('SELECT COUNT(*) AS n FROM canvas_groups WHERE canvas_id IN (SELECT id FROM canvases WHERE project_id = ?)', [nb]), 1, '邻居画布分组保留')
      assert.equal(await count('SELECT COUNT(*) AS n FROM budget_alerts WHERE scope = ?', ['global']), 1, '全局预算告警不随项目消失')
      assert.equal(await count('SELECT COUNT(*) AS n FROM assets WHERE id = ?', [poolAsset?.id ?? 0]), 1, '参考图池资产（归属 0 是设计内哨兵，不是项目）不随任一项目消失')
    })

    // ── 八、外键纪律证明：跳过级联的裸删父行会被拒 ──────────────────────────
    await t('裸删带分层登记的实体父行被外键拒（清理必须走端点或服务级联函数）', async () => {
      const d = await layeredAndEvaluated('裸删')
      let rejected = false
      let failMessage = ''
      try {
        await sqlite.execute({ sql: 'DELETE FROM characters WHERE id = ?', args: [d.entityId] })
      } catch (err) {
        rejected = true
        failMessage = (err as Error).message
      }
      assert.ok(rejected, `实体被引用行挂住时裸删父行应被外键拒，实得未抛错（外键缺失则级联纪律不成立）：${failMessage}`)
      assert.ok(/foreign key/i.test(failMessage), `拒绝理由为外键约束，实得 ${failMessage}`)
      assert.equal(await count('SELECT COUNT(*) AS n FROM characters WHERE id = ?', [d.entityId]), 1, '被拒后父行仍在（未造成半删态）')
      const clean = await call('DELETE', `/entities/${d.entityId}`)
      assert.equal(clean.status, 200, '改走级联端点删除成功')
      assert.equal(await refRows(d.entityId), 0, '端点先清引用行再删父行')
    })
    // ── 九、覆盖面声明与真实 schema 双向对账 ─────────────────────────────────
    await t('每张表都登记了归属方式，且带 project_id 的表一律登记为项目归属', async () => {
      const { PURGE_OWNERSHIP } = await import('../../../src/services/project-purge-scope')
      const tables = (await rowsOf<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"))
        .map((r) => r.name)
        .filter((n) => !n.startsWith('__') && /^[a-z0-9_]+$/.test(n))
      assert.ok(tables.length >= 35, `表枚举应拿到全部业务表，实得 ${tables.length} 张（条件写错时会静默零命中）`)
      assert.deepEqual(
        tables.filter((n) => !PURGE_OWNERSHIP[n]),
        [],
        '库里出现未登记归属方式的表：请在 services/project-purge-scope.ts 登记它随项目消失的方式，或说明它属平台级',
      )
      assert.deepEqual(
        Object.keys(PURGE_OWNERSHIP).filter((n) => !tables.includes(n)),
        [],
        '归属声明里列了库里不存在的表名（改名或删表后声明未同步）',
      )
      const mismatched: string[] = []
      for (const name of tables) {
        const cols = (await rowsOf<{ name: string }>(`PRAGMA table_info(${name})`)).map((c) => c.name)
        const owned = cols.includes('project_id')
        const declared = PURGE_OWNERSHIP[name]
        const mode = declared?.mode
        if (owned && mode !== 'project' && mode !== 'project-helper') mismatched.push(`${name} 带 project_id 却标为 ${mode}`)
        if (!owned && (mode === 'project' || mode === 'project-helper')) mismatched.push(`${name} 标为 ${mode} 却没有 project_id 列`)
        if (!(declared?.note ?? '').trim()) mismatched.push(`${name} 缺归属说明`)
      }
      assert.deepEqual(mismatched, [], `归属声明与 schema 不符：${mismatched.join(' / ')}`)
    })

    // ── 十、幽灵行普查：本节跑过的删除链不得留下无主行 ───────────────────────
    await t('全库无主行普查：项目归属列与画布/会话/运行父键都不指向已消失的宿主', async () => {
      const { NON_PROJECT_OWNER_IDS, PURGE_OWNERSHIP } = await import('../../../src/services/project-purge-scope')
      const sentinels = [...NON_PROJECT_OWNER_IDS]
      assert.ok(sentinels.length > 0 && sentinels.every((s) => Number.isInteger(s)), '哨兵归属集非空且为整数（扣除项）')
      const ghosts: string[] = []
      for (const [table, entry] of Object.entries(PURGE_OWNERSHIP)) {
        if (entry.mode !== 'project' && entry.mode !== 'project-helper') continue
        const n = await count(
          `SELECT COUNT(*) AS n FROM ${table} WHERE project_id IS NOT NULL AND project_id NOT IN (${sentinels.join(',')}) AND project_id NOT IN (SELECT id FROM projects)`,
        )
        if (n) ghosts.push(`${table}.project_id=${n}`)
      }
      // 没有项目归属列、只能随宿主行一起消失的子表
      const childChecks: Array<[string, string, string]> = [
        ['pipeline_steps', 'run_id', 'pipeline_runs'],
        ['canvas_nodes', 'canvas_id', 'canvases'],
        ['canvas_edges', 'canvas_id', 'canvases'],
        ['canvas_groups', 'canvas_id', 'canvases'],
        ['canvas_snapshots', 'canvas_id', 'canvases'],
        ['creation_messages', 'session_id', 'creation_sessions'],
        ['creation_turns', 'session_id', 'creation_sessions'],
        ['creation_turn_events', 'session_id', 'creation_sessions'],
        ['quality_issues', 'run_id', 'pipeline_runs'],
        ['quality_scores', 'run_id', 'pipeline_runs'],
        ['quality_gates', 'run_id', 'pipeline_runs'],
        ['repair_runs', 'source_run_id', 'pipeline_runs'],
        ['entity_references', 'entity_id', 'characters'],
        ['episodes', 'series_id', 'series'],
      ]
      for (const [table, col, parent] of childChecks) {
        const n = await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IS NOT NULL AND ${col} NOT IN (SELECT id FROM ${parent})`)
        if (n) ghosts.push(`${table}.${col}->${parent}=${n}`)
      }
      const strayAlerts = await count("SELECT COUNT(*) AS n FROM budget_alerts WHERE scope = 'project' AND scope_id NOT IN (SELECT id FROM projects)")
      if (strayAlerts) ghosts.push(`budget_alerts(scope=project)=${strayAlerts}`)
      assert.deepEqual(ghosts, [], `删除链留下无主行：${ghosts.join(' / ')}`)
    })

    // ── 十一、结构不变量：实体参考不得指向不存在或已删除的资产 ───────────────
    // 扁平 refAssetIds 与分层登记行都不得悬空或被删资产占位：删除链漏解绑时这里会点名具体实体与资产。
    await t('结构不变量：实体参考（扁平列 + 分层行）全指向库内未删除资产', async () => {
      const charRows = await rowsOf<{ id: number; refAssetIds: string }>('SELECT id, ref_asset_ids AS refAssetIds FROM characters')
      const assetRows = await rowsOf<{ id: number; deletedAt: number | null }>('SELECT id, deleted_at AS deletedAt FROM assets')
      const assetsById = new Map(assetRows.map((a) => [Number(a.id), a.deletedAt]))
      const violations: string[] = []
      for (const c of charRows) {
        let ids: number[] = []
        try {
          const v = JSON.parse(c.refAssetIds) as unknown
          if (Array.isArray(v)) ids = v.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        } catch {
          /* 坏 JSON 由别的哨兵管，此处只看可解析引用 */
        }
        for (const id of ids) {
          if (!assetsById.has(id)) violations.push(`character#${c.id}.refAssetIds→缺失资产 ${id}`)
          else if (assetsById.get(id) != null) violations.push(`character#${c.id}.refAssetIds→已删资产 ${id}`)
        }
      }
      const refRows = await rowsOf<{ id: number; entityId: number; assetId: number }>(
        'SELECT id, entity_id AS entityId, asset_id AS assetId FROM entity_references',
      )
      for (const r of refRows) {
        const id = Number(r.assetId)
        if (!assetsById.has(id)) violations.push(`entity_references#${r.id}→缺失资产 ${id}`)
        else if (assetsById.get(id) != null) violations.push(`entity_references#${r.id}→已删资产 ${id}`)
      }
      assert.deepEqual(violations, [], `实体参考悬空或指向已删资产：${violations.join(' / ')}`)
    })
  } finally {
    restoreFetch()
  }
}
