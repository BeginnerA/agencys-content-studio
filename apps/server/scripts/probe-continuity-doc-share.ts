/**
 * 连续性草稿共享文档资产探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-continuity-doc-share.ts [--section=share]
 *
 * 隔离策略：isolatedEnv('continuity-doc-share', { bridge: ['prompts', 'templates'] }) 一次性临时目录
 * （独立 studio.db + workspace），必须先于任何 src 动态 import；LLM 走离线桩，零真实调用。
 * 断言面：
 * - 两条同 unit 同 rowType 的 draft 登记行共用同一条文档资产：删其一后资产 deleted_at 仍为空、另一条仍可读可写；
 * - 无共享引用时删除草稿照常软删文档资产，并成对写入 updatedAt 与 deletedAt（防守卫恒不删）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { randomUUID } from 'node:crypto'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('continuity-doc-share', { bridge: ['prompts', 'templates'] })

const SECTIONS = ['share', 'overwrite', 'rollback', 'conflict'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-continuity-doc-share')
const checker: Checker = makeChecker(log)
const check = checker.check

async function makeDraftFixture(label: string) {
  const { db } = await import('../src/db')
  const { episodes, pipelineRuns, pipelineSteps, projects, series } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { writeTextAsset } = await import('../src/services/storage')
  const { recordAssetTextVersion } = await import('../src/services/provenance')
  const { previewExtraction, extractEntry } = await import('../src/services/continuity/extract')
  const { withContinuityIO } = await import('../src/services/continuity/runtime')
  type ContinuityIO = import('../src/services/continuity/contract').ContinuityIO
  const now = Date.now()
  const [proj] = await db
    .insert(projects)
    .values({
      name: `continuity-doc-${label}`,
      genre: 'other',
      templateKey: 'probe-continuity',
      status: 'active',
      settings: '{}',
      tags: '[]',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const projectId = proj!.id
  const [ser] = await db
    .insert(series)
    .values({ projectId, name: `series-${label}`, totalEpisodes: 1, createdAt: now, updatedAt: now })
    .returning()
  const [ep] = await db.insert(episodes).values({ projectId, seriesId: ser!.id, number: 1, title: '第一集', status: 'done', createdAt: now, updatedAt: now }).returning()
  const episodeId = ep!.id
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      chainKind: 'route',
      projectId,
      templateKey: 'probe-continuity',
      status: 'completed',
      input: JSON.stringify({ episode_number: 1 }),
      templateSnapshot: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'write_script',
      actionKey: 'ai_text',
      title: '写稿',
      status: 'succeeded',
      output: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const sourceText = '甲受伤。'
  const sourceAsset = await writeTextAsset(projectId, { name: 'episode-script.txt', content: sourceText, purpose: 'script', runId: run!.id, stepId: step!.id })
  const sourceVersion = await recordAssetTextVersion({ asset: sourceAsset, content: sourceText, source: 'generate' })
  await db
    .update(pipelineSteps)
    .set({ output: JSON.stringify({ asset_ids: [sourceAsset.id], gate: { decision: 'approve' } }) })
    .where(eq(pipelineSteps.id, step!.id))
  const pick = { runId: run!.id, stepId: step!.id, assetId: sourceAsset.id, versionId: sourceVersion.id }
  const modelJson = JSON.stringify({
    subjects: [{ key: 'a', label: '甲', entityId: null, aliases: [] }],
    topics: [{ key: 'injury', label: 'injury' }],
    items: [
      {
        id: 'i1',
        topicKey: 'injury',
        type: 'state',
        operation: 'set',
        subjects: ['a'],
        value: '甲受伤',
        previous: null,
        evidence: [{ start: 0, end: 3, quote: '甲受伤' }],
        origin: 'extracted',
        editNote: '',
        included: true,
        channel: 'fact',
      },
    ],
    warnings: [],
    noChanges: false,
  })
  const io: ContinuityIO = {
    endpoint: async () => ({ baseUrl: 'https://probe.invalid/v1', apiKey: 'probe-only', providerKey: 'probe', model: 'probe' }),
    chat: async () => ({ content: modelJson, usage: null, provider: 'probe', model: 'probe' }),
    budget: async () => null,
    usage: async () => {},
    now: () => Date.now(),
    fault: () => {},
  }
  const extractDraft = async (operationKey: string = randomUUID()) =>
    await withContinuityIO(io, async () => {
      const preview = await previewExtraction(projectId, episodeId, pick)
      return await extractEntry(projectId, episodeId, { source: pick, previewHash: preview.previewHash, operationKey, allowModelCall: true, acceptUnpriced: true })
    })
  return { projectId, episodeId, io, extractDraft }
}

await runSections({
  log,
  title: 'CONTINUITY-DOC-SHARE',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成（零真实执行）')
  },
  runners: {
    share: async () => {
      const { db } = await import('../src/db')
      const { assets, episodes, pipelineRuns, pipelineSteps, projects, series, contentContinuityRecords: records } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { writeTextAsset } = await import('../src/services/storage')
      const { recordAssetTextVersion } = await import('../src/services/provenance')
      const { previewExtraction, extractEntry } = await import('../src/services/continuity/extract')
      const { deleteDraftEntry, getEntry, patchEntry } = await import('../src/services/continuity/entries')
      const { withContinuityIO } = await import('../src/services/continuity/runtime')
      const { ContinuityError } = await import('../src/services/continuity/contract')
      type ContinuityIO = import('../src/services/continuity/contract').ContinuityIO

      const now = Date.now()
      const [proj] = await db
        .insert(projects)
        .values({
          name: 'continuity-doc-share',
          genre: 'other',
          templateKey: 'probe-continuity',
          status: 'active',
          settings: '{}',
          tags: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const projectId = proj!.id
      const [ser] = await db.insert(series).values({ projectId, name: 'probe-series', totalEpisodes: 1, createdAt: now, updatedAt: now }).returning()
      const [ep] = await db.insert(episodes).values({ projectId, seriesId: ser!.id, number: 1, title: '第一集', status: 'done', createdAt: now, updatedAt: now }).returning()
      const episodeId = ep!.id
      const [run] = await db
        .insert(pipelineRuns)
        .values({
          chainKind: 'route',
          projectId,
          templateKey: 'probe-continuity',
          status: 'completed',
          input: JSON.stringify({ episode_number: 1 }),
          templateSnapshot: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const [step] = await db
        .insert(pipelineSteps)
        .values({
          runId: run!.id,
          seq: 1,
          stepKey: 'write_script',
          actionKey: 'ai_text',
          title: '写稿',
          status: 'succeeded',
          output: '{}',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const sourceText = '甲受伤。'
      const sourceAsset = await writeTextAsset(projectId, { name: 'episode-script.txt', content: sourceText, purpose: 'script', runId: run!.id, stepId: step!.id })
      const sourceVersion = await recordAssetTextVersion({ asset: sourceAsset, content: sourceText, source: 'generate' })
      await db
        .update(pipelineSteps)
        .set({ output: JSON.stringify({ asset_ids: [sourceAsset.id], gate: { decision: 'approve' } }) })
        .where(eq(pipelineSteps.id, step!.id))
      const pick = { runId: run!.id, stepId: step!.id, assetId: sourceAsset.id, versionId: sourceVersion.id }
      const modelJson = JSON.stringify({
        subjects: [{ key: 'a', label: '甲', entityId: null, aliases: [] }],
        topics: [{ key: 'injury', label: 'injury' }],
        items: [
          {
            id: 'i1',
            topicKey: 'injury',
            type: 'state',
            operation: 'set',
            subjects: ['a'],
            value: '甲受伤',
            previous: null,
            evidence: [{ start: 0, end: 3, quote: '甲受伤' }],
            origin: 'extracted',
            editNote: '',
            included: true,
            channel: 'fact',
          },
        ],
        warnings: [],
        noChanges: false,
      })
      const io: ContinuityIO = {
        endpoint: async () => ({ baseUrl: 'https://probe.invalid/v1', apiKey: 'probe-only', providerKey: 'probe', model: 'probe' }),
        chat: async () => ({ content: modelJson, usage: null, provider: 'probe', model: 'probe' }),
        budget: async () => null,
        usage: async () => {},
        now: () => Date.now(),
        fault: () => {},
      }
      const extractDraft = async (operationKey: string) =>
        await withContinuityIO(io, async () => {
          const preview = await previewExtraction(projectId, episodeId, pick)
          return await extractEntry(projectId, episodeId, { source: pick, previewHash: preview.previewHash, operationKey, allowModelCall: true, acceptUnpriced: true })
        })

      // 第一条草稿经真实提取入口创建，拿到独立文档资产与版本
      const draft1 = await extractDraft(randomUUID())
      const row1 = (await db.select().from(records).where(eq(records.id, draft1.id)))[0]!
      if (!row1 || !row1.documentAssetId || !row1.documentVersionId || !row1.documentHash) throw new Error('提取草稿未产物化文档资产')
      const sharedAssetId = row1.documentAssetId

      // 同 unit 同 rowType 的另一条 draft 登记行共用同一条文档资产（写侧共享允许形态）
      const row2Now = Date.now()
      const [row2] = await db
        .insert(records)
        .values({
          projectId,
          scopeKind: row1.scopeKind,
          scopeId: row1.scopeId,
          unitKind: row1.unitKind,
          unitId: row1.unitId,
          unitOrdinal: row1.unitOrdinal,
          rowType: 'entry',
          status: 'draft',
          revision: 1,
          documentAssetId: row1.documentAssetId,
          documentVersionId: row1.documentVersionId,
          documentHash: row1.documentHash,
          sourceRunId: row1.sourceRunId,
          sourceStepId: row1.sourceStepId,
          sourceAssetId: row1.sourceAssetId,
          sourceVersionId: row1.sourceVersionId,
          sourceHash: row1.sourceHash,
          operationKey: randomUUID(),
          requestHash: 'b'.repeat(64),
          createdAt: row2Now,
          updatedAt: row2Now,
        })
        .returning()
      const sharedRowId = row2!.id

      await deleteDraftEntry(projectId, row1.id)
      const sharedAssetAfterDelete = (await db.select().from(assets).where(eq(assets.id, sharedAssetId)))[0]!
      check(sharedAssetAfterDelete.deletedAt === null, '共享文档资产：删其中一条草稿登记后，仍被其他登记引用的文档资产保持未软删')

      const row2View = await getEntry(projectId, sharedRowId)
      check(row2View.status === 'draft' && !!row2View.doc && row2View.doc.items.length === 1, '共享文档资产：另一条草稿登记删后仍可读且文档内容完整')

      let patched = false
      let patchError = ''
      try {
        const updated = await patchEntry(projectId, sharedRowId, { expectedRevision: row2View.revision, doc: row2View.doc! })
        patched = updated.revision === row2View.revision + 1 && !!updated.doc
      } catch (e) {
        patchError = e instanceof Error ? e.message : String(e)
      }
      const sharedAssetAfterPatch = (await db.select().from(assets).where(eq(assets.id, sharedAssetId)))[0]!
      check(patched && sharedAssetAfterPatch.deletedAt === null, `共享文档资产：剩余草稿登记可继续写入且资产保持可用${patchError ? `（实际错误 ${patchError}）` : ''}`)

      // 无共享引用：新草稿自带独立文档资产，删除时照常软删并成对写 updatedAt
      const draft3 = await extractDraft(randomUUID())
      if (!draft3.document) throw new Error('新草稿未产出文档资产')
      const loneAssetId = draft3.document.assetId
      const fixedNow = 4_242_424
      await withContinuityIO({ ...io, now: () => fixedNow }, () => deleteDraftEntry(projectId, draft3.id))
      const loneAssetAfterDelete = (await db.select().from(assets).where(eq(assets.id, loneAssetId)))[0]!
      let draft3Gone = false
      try {
        await getEntry(projectId, draft3.id)
      } catch (e) {
        draft3Gone = e instanceof ContinuityError && e.status === 404
      }
      check(loneAssetAfterDelete.deletedAt === fixedNow && loneAssetAfterDelete.updatedAt === fixedNow && draft3Gone, '无共享引用：删除草稿照常软删其文档资产并同步写入 updatedAt（删除后登记行不可读）')
    },
    overwrite: async () => {
      const { db } = await import('../src/db')
      const { assets, contentVersions, contentContinuityRecords: records } = await import('../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { existsSync, readdirSync, readFileSync } = await import('node:fs')
      const { dirname, basename } = await import('node:path')
      const { absPathOf } = await import('../src/services/storage')
      const { patchEntry } = await import('../src/services/continuity/entries')
      const { readContinuityVersion } = await import('../src/services/continuity/sources')

      const fx = await makeDraftFixture('overwrite')
      const draft = await fx.extractDraft()
      const row0 = (await db.select().from(records).where(eq(records.id, draft.id)))[0]!
      const asset0 = (await db.select().from(assets).where(eq(assets.id, row0.documentAssetId!)))[0]!
      const firstRel = asset0.relPath!
      const initialText = readFileSync(absPathOf(firstRel), 'utf8')
      const versionsOf = async () =>
        (
          await db
            .select()
            .from(contentVersions)
            .where(and(eq(contentVersions.projectId, fx.projectId), eq(contentVersions.objKind, 'asset'), eq(contentVersions.objId, asset0.id)))
        ).length
      const initialVersions = await versionsOf()
      check(existsSync(absPathOf(firstRel)) && initialVersions >= 1, '覆盖写夹具：初始工作副本文件存在且已有不可变版本')

      const doc1 = structuredClone(draft.doc!)
      doc1.warnings = ['第一次覆盖']
      const updated1 = await patchEntry(fx.projectId, draft.id, { expectedRevision: row0.revision, doc: doc1 })
      const asset1 = (await db.select().from(assets).where(eq(assets.id, asset0.id)))[0]!
      const secondRel = asset1.relPath!
      const content1 = JSON.parse(readFileSync(absPathOf(secondRel), 'utf8')) as { warnings?: string[] }
      const history = await readContinuityVersion(db, fx.projectId, { assetId: asset0.id, versionId: row0.documentVersionId!, hash: row0.documentHash! })
      check(updated1.revision === row0.revision + 1 && asset1.id === asset0.id && secondRel !== firstRel && content1.warnings?.includes('第一次覆盖') === true && history === initialText, '第一次就地改写：文档资产指针切到新工作副本路径，旧不可变版本内容与改写前一致')
      check(!existsSync(absPathOf(firstRel)), '第一次就地改写提交后旧工作副本文件已清理')
      check((await versionsOf()) === initialVersions + 1, '第一次就地改写新增一条不可变版本且不删旧版本')

      const doc2 = structuredClone(updated1.doc!)
      doc2.warnings = ['第二次覆盖']
      const updated2 = await patchEntry(fx.projectId, draft.id, { expectedRevision: updated1.revision, doc: doc2 })
      const asset2 = (await db.select().from(assets).where(eq(assets.id, asset0.id)))[0]!
      const thirdRel = asset2.relPath!
      const content2 = JSON.parse(readFileSync(absPathOf(thirdRel), 'utf8')) as { warnings?: string[] }
      check(updated2.revision === updated1.revision + 1 && thirdRel !== secondRel && content2.warnings?.includes('第二次覆盖') === true, '第二次就地改写：工作副本再次切到新路径且内容为最新版本')
      check(!existsSync(absPathOf(secondRel)) && existsSync(absPathOf(thirdRel)), '第二次就地改写提交后仅保留当前工作副本文件，上一版工作文件已清理')
      check((await versionsOf()) === initialVersions + 2, '第二次就地改写版本链再增一条')

      const sourceDir = dirname(absPathOf(thirdRel))
      const diskNames = readdirSync(sourceDir).sort()
      const rowRels = (await db.select({ relPath: assets.relPath }).from(assets).where(eq(assets.projectId, fx.projectId)))
        .map((r) => r.relPath)
        .filter((p): p is string => !!p && dirname(absPathOf(p)) === sourceDir)
        .map((p) => basename(absPathOf(p)))
        .sort()
      check(JSON.stringify(diskNames) === JSON.stringify(rowRels), '项目工作目录无孤儿文件：目录内文件与资产行指向一一对应')
      check(asset2.deletedAt === null, '覆盖写后文档资产保持可用（未误软删）')
    },
    rollback: async () => {
      const { db } = await import('../src/db')
      const { assets, contentVersions, contentContinuityRecords: records } = await import('../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { existsSync, readdirSync, readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      const { absPathOf, projectAbsDir } = await import('../src/services/storage')
      const { patchEntry } = await import('../src/services/continuity/entries')
      const { withContinuityIO } = await import('../src/services/continuity/runtime')

      const walk = (dir: string): string[] => {
        const out: string[] = []
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, ent.name)
          if (ent.isDirectory()) out.push(...walk(p))
          else out.push(p)
        }
        return out.sort()
      }
      const fx = await makeDraftFixture('rollback')
      const draft = await fx.extractDraft()
      const row0 = (await db.select().from(records).where(eq(records.id, draft.id)))[0]!
      const asset0 = (await db.select().from(assets).where(eq(assets.id, row0.documentAssetId!)))[0]!
      const rel0 = asset0.relPath!
      const fileBefore = readFileSync(absPathOf(rel0), 'utf8')
      const filesBefore = walk(projectAbsDir(fx.projectId))
      const versionsBefore = (
        await db
          .select()
          .from(contentVersions)
          .where(and(eq(contentVersions.projectId, fx.projectId), eq(contentVersions.objKind, 'asset'), eq(contentVersions.objId, asset0.id)))
      ).length

      const doc = structuredClone(draft.doc!)
      doc.warnings = ['回滚前写入']
      let faultMessage = ''
      try {
        await withContinuityIO(
          {
            ...fx.io,
            fault: (point: string) => {
              if (point === 'before_publish') throw new Error('probe-fault-before-publish')
            },
          },
          () => patchEntry(fx.projectId, draft.id, { expectedRevision: row0.revision, doc }),
        )
      } catch (e) {
        faultMessage = e instanceof Error ? e.message : String(e)
      }
      check(faultMessage === 'probe-fault-before-publish', '回滚夹具：发布前故障被透出并令事务失败')
      const rowAfter = (await db.select().from(records).where(eq(records.id, draft.id)))[0]!
      const assetAfter = (await db.select().from(assets).where(eq(assets.id, asset0.id)))[0]!
      const versionsAfter = (
        await db
          .select()
          .from(contentVersions)
          .where(and(eq(contentVersions.projectId, fx.projectId), eq(contentVersions.objKind, 'asset'), eq(contentVersions.objId, asset0.id)))
      ).length
      check(rowAfter.revision === row0.revision && rowAfter.documentAssetId === row0.documentAssetId && rowAfter.documentVersionId === row0.documentVersionId && rowAfter.documentHash === row0.documentHash && rowAfter.updatedAt === row0.updatedAt, '回滚后登记行文档指针与修订号无漂移')
      check(assetAfter.relPath === rel0 && assetAfter.sha256 === asset0.sha256 && assetAfter.updatedAt === asset0.updatedAt && assetAfter.fileSize === asset0.fileSize && assetAfter.deletedAt === null, '回滚后文档资产行无漂移')
      check(versionsAfter === versionsBefore, '回滚后版本记录数不变')
      const filesAfter = walk(projectAbsDir(fx.projectId))
      check(JSON.stringify(filesAfter) === JSON.stringify(filesBefore), '回滚后项目目录文件清单与写前完全一致（本次新写文件被回收，旧文件未被误删）')
      check(existsSync(absPathOf(rel0)) && readFileSync(absPathOf(rel0), 'utf8') === fileBefore, '回滚后当前工作副本文件内容原样保留')
    },
    conflict: async () => {
      const { db } = await import('../src/db')
      const { assets, contentVersions, contentContinuityRecords: records } = await import('../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { existsSync, readdirSync, readFileSync } = await import('node:fs')
      const { join, relative } = await import('node:path')
      const { absPathOf, projectAbsDir } = await import('../src/services/storage')
      const { deleteDraftEntry, getEntry, patchEntry } = await import('../src/services/continuity/entries')
      const { withContinuityIO } = await import('../src/services/continuity/runtime')
      const { ContinuityError } = await import('../src/services/continuity/contract')

      const walk = (dir: string): string[] => {
        const out: string[] = []
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, ent.name)
          if (ent.isDirectory()) out.push(...walk(p))
          else out.push(p)
        }
        return out.sort()
      }
      const norm = (p: string): string => p.replace(/\\/g, '/')
      const fx = await makeDraftFixture('conflict')
      const draft = await fx.extractDraft()
      const row0 = (await db.select().from(records).where(eq(records.id, draft.id)))[0]!
      const asset0 = (await db.select().from(assets).where(eq(assets.id, row0.documentAssetId!)))[0]!
      const firstRel = asset0.relPath!
      const versionsBefore = (
        await db
          .select()
          .from(contentVersions)
          .where(and(eq(contentVersions.projectId, fx.projectId), eq(contentVersions.objKind, 'asset'), eq(contentVersions.objId, asset0.id)))
      ).length
      const docA = structuredClone(draft.doc!)
      docA.warnings = ['并发甲']
      const docB = structuredClone(draft.doc!)
      docB.warnings = ['并发乙']
      const results = await Promise.allSettled([patchEntry(fx.projectId, draft.id, { expectedRevision: row0.revision, doc: docA }), patchEntry(fx.projectId, draft.id, { expectedRevision: row0.revision, doc: docB })])
      const fulfilled = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof patchEntry>>> => r.status === 'fulfilled')
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      const conflictErr = rejected[0]?.reason as { code?: string; status?: number } | undefined
      check(fulfilled.length === 1 && rejected.length === 1 && rejected[0]!.reason instanceof ContinuityError && conflictErr?.code === 'continuity_conflict' && conflictErr?.status === 409, '同修订并发改写：恰一成功、另一以 409 冲突拒绝')
      const winner = fulfilled[0]!.value
      const rowFinal = (await db.select().from(records).where(eq(records.id, draft.id)))[0]!
      const assetFinal = (await db.select().from(assets).where(eq(assets.id, asset0.id)))[0]!
      const finalRel = assetFinal.relPath!
      const finalContent = JSON.parse(readFileSync(absPathOf(finalRel), 'utf8')) as { warnings?: string[] }
      check(rowFinal.revision === row0.revision + 1 && rowFinal.documentAssetId === asset0.id && rowFinal.documentVersionId === winner.document!.versionId && rowFinal.documentHash === winner.document!.hash, '并发改写后登记行采用胜者文档版本，修订号只增一次')
      check(assetFinal.relPath !== firstRel && existsSync(absPathOf(finalRel)) && !existsSync(absPathOf(firstRel)) && finalContent.warnings?.some((w) => w === '并发甲' || w === '并发乙') === true, '并发改写后仅保留胜者的工作副本文件，原工作文件已清理')
      const versionsAfter = (
        await db
          .select()
          .from(contentVersions)
          .where(and(eq(contentVersions.projectId, fx.projectId), eq(contentVersions.objKind, 'asset'), eq(contentVersions.objId, asset0.id)))
      ).length
      check(versionsAfter === versionsBefore + 1, '并发改写只新增胜者的一条版本记录，失败方无残留')
      const root = projectAbsDir(fx.projectId)
      const prefix = `${fx.projectId}/`
      const strip = (p: string): string => {
        const n = norm(p)
        return n.startsWith(prefix) ? n.slice(prefix.length) : n
      }
      const disk = new Set(walk(root).map((p) => norm(relative(root, p))))
      const assetRels = (await db.select({ relPath: assets.relPath }).from(assets).where(eq(assets.projectId, fx.projectId)))
        .map((r) => r.relPath)
        .filter((p): p is string => !!p)
        .map(strip)
      const versionRels = (await db.select({ relPath: contentVersions.relPath }).from(contentVersions).where(eq(contentVersions.projectId, fx.projectId)))
        .map((r) => r.relPath)
        .filter((p): p is string => !!p)
        .map(strip)
      const expected = new Set([...assetRels, ...versionRels])
      check(disk.size === expected.size && [...disk].every((f) => expected.has(f)) && [...expected].every((f) => disk.has(f)), '并发改写后项目目录无孤儿文件：磁盘文件与资产/版本引用严格一致')
      const readable = await getEntry(fx.projectId, draft.id)
      check(readable.revision === rowFinal.revision && readable.doc?.warnings?.some((w) => w === '并发甲' || w === '并发乙') === true, '并发改写后登记行仍可读且内容与胜者一致')

      const fixedNow = 5_525_252
      await withContinuityIO({ ...fx.io, now: () => fixedNow }, () => deleteDraftEntry(fx.projectId, draft.id))
      const deletedAsset = (await db.select().from(assets).where(eq(assets.id, asset0.id)))[0]!
      let gone = false
      try {
        await getEntry(fx.projectId, draft.id)
      } catch (e) {
        gone = e instanceof ContinuityError && e.status === 404
      }
      check(deletedAsset.deletedAt === fixedNow && deletedAsset.updatedAt === fixedNow && gone, '并发改写后删除草稿：无共享引用时照常软删文档资产（引用计数联动不回归）')
    },
  },
})
