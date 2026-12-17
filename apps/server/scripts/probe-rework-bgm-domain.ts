/**
 * BGM 身份域与存量成片时间轴兜底探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-rework-bgm-domain.ts
 *
 * 隔离策略：isolatedEnv('rework-bgm-domain') 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import；零网络零付费零供应商调用。
 * 断言面：
 * - 返修合成输入：同一源曲重选（源 id 或绑定行 id 两种等价输入）无差异、no_effect 拒绝、不新建绑定行，
 *   同一源曲重绑后基准指纹与预览指纹不漂移；真换绑另一首走源资产域差异与回执；
 *   参考优先链与自动链两种成片的基准与回执判据一致；绑定行目标归一化不产生链式绑定。
 * - 审片复检：同曲重绑（新绑定行 id、同业务源）不报换绑；换另一首曲必报换绑（防恒不判）。
 * - 存量成片时间轴：有/无快照 × params.bgm.asset_id 落绑定行/落源行四格 BGM 均进时间轴；
 *   绑定行缺文件路径时经 source_asset_id 回退源行；取不到路径时响亮 warn 并降级为无 BGM。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { writeFileSync } from 'node:fs'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('rework-bgm-domain')

const SECTIONS = ['domain'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-rework-bgm-domain')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'REWORK-BGM-DOMAIN',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成（零真实执行）')
  },
  runners: {
    domain: async () => {
      const { eq } = await import('drizzle-orm')
      const { db } = await import('../src/db')
      const { assets, pipelineRuns, pipelineSteps, projects, reviewFindings } = await import('../src/db/schema')
      const { bindBgmFromAsset } = await import('../src/services/compose-config')
      const cap = await import('../src/services/rework/capability')
      const cip = await import('../src/services/rework/compose-input-preview')
      const engineMod = await import('../src/pipeline/engine')
      const apply = await import('../src/services/rework/compose-input-apply')
      const { resolveEditTimeline } = await import('../src/services/edit-exchange/timeline-source')
      const { buildBaseSnapshot, parseTimelineAudio } = await import('../src/services/review/snapshot')
      const { parseFinalTimeline } = await import('../src/services/review/scope')
      const { recheckFinding } = await import('../src/services/review/service')
      const { absPathOf, ensureProjectDirs, relPathOf } = await import('../src/services/storage')

      const started: number[] = []
      engineMod.engine.startRun = ((runId: number) => {
        started.push(runId)
        return 'started'
      }) as typeof engineMod.engine.startRun
      engineMod.engine.pumpGlobal = (async () => {}) as typeof engineMod.engine.pumpGlobal
      globalThis.fetch = (async (): Promise<Response> => {
        throw new Error('rework-bgm-domain 探针禁止任何网络调用')
      }) as typeof fetch

      const now = Date.now()
      let tick = 0
      const ts = (): number => now + ++tick
      const [proj] = await db
        .insert(projects)
        .values({
          name: 'rework-bgm-domain',
          genre: 'other',
          templateKey: 'probe-rework-bgm-domain',
          settings: '{}',
          tags: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const projectId = proj!.id
      ensureProjectDirs(projectId)

      const mkRun = async (templateKey = 'probe-rework-bgm-domain'): Promise<number> => {
        const rows = await db
          .insert(pipelineRuns)
          .values({
            projectId,
            templateKey,
            chainKind: 'route',
            status: 'completed',
            input: '{}',
            createdAt: ts(),
            updatedAt: ts(),
          })
          .returning()
        return rows[0]!.id
      }
      const mkAsset = async (runId: number | null, kind: string, purpose: string | null, name: string, o: { relPath?: string | null; params?: unknown; sha256?: string; duration?: number; deletedAt?: number | null } = {}): Promise<number> => {
        const rows = await db
          .insert(assets)
          .values({
            projectId,
            runId,
            kind,
            purpose,
            name,
            relPath: o.relPath === undefined ? null : o.relPath,
            mime: kind === 'audio' ? 'audio/mpeg' : kind === 'video' ? 'video/mp4' : kind === 'image' ? 'image/png' : 'application/json',
            ext: kind === 'audio' ? 'mp3' : kind === 'video' ? 'mp4' : kind === 'image' ? 'png' : 'json',
            sha256: o.sha256 ?? null,
            fileSize: 10,
            duration: o.duration ?? null,
            params: o.params === undefined ? '{}' : typeof o.params === 'string' ? o.params : JSON.stringify(o.params),
            tags: '[]',
            deletedAt: o.deletedAt ?? null,
            createdAt: ts(),
            updatedAt: ts(),
          })
          .returning()
        return rows[0]!.id
      }
      const mkSource = async (name: string, sha: string): Promise<{ id: number; relPath: string; sha256: string }> => {
        const relPath = relPathOf(projectId, 'music', `${name}.mp3`)
        const id = await mkAsset(null, 'audio', 'music', name, { relPath, params: {}, sha256: sha })
        return { id, relPath, sha256: sha }
      }
      const mkFinalRun = async (finalParams: Record<string, unknown>, extra?: { templateKey?: string }): Promise<{ runId: number; finalId: number }> => {
        const runId = await mkRun(extra?.templateKey)
        const finalId = await mkAsset(runId, 'video', 'final_video', 'final.mp4', {
          relPath: relPathOf(projectId, 'final_video', `final-${runId}.mp4`),
          params: finalParams,
          sha256: `final-${runId}`,
          duration: 9,
        })
        await db.insert(pipelineSteps).values({ runId, seq: 1, stepKey: 'compose', actionKey: 'ffmpeg_merge', status: 'succeeded', output: JSON.stringify({ asset_ids: [finalId] }), attempts: 1, createdAt: ts(), updatedAt: ts() })
        return { runId, finalId }
      }
      const assetCount = async (): Promise<number> => (await db.select().from(assets)).length
      const activeBindings = async (runId: number) => (await db.select().from(assets).where(eq(assets.runId, runId))).filter((a) => a.purpose === 'bgm' && a.deletedAt === null)
      const readyOf = (res: Awaited<ReturnType<typeof cip.buildComposeInputPreview>>) => {
        if (!('preview' in res)) throw new Error(`预览未就绪：${res.outcome} ${'code' in res ? res.code : ''}`)
        return res
      }
      const preview = (runId: number, requestKey: string, changes: unknown[]) => cip.buildComposeInputPreview({ runId, requestKey, changes })

      const srcA = await mkSource('bgm-a', 'sha-bgm-a')
      const srcB = await mkSource('bgm-b', 'sha-bgm-b')

      /* ── 自动链：绑定行指向源 A，同一源曲重选与重绑无差异、指纹稳定 ── */
      const auto = await mkFinalRun({})
      const boundA = await bindBgmFromAsset(auto.runId, srcA.id)
      const baseAuto = await cap.assessComposeInputCapability(auto.runId, 'compose')
      check(!!baseAuto.baseline && baseAuto.baseline.bgm.assetId === srcA.id && baseAuto.baseline.bgm.sha256 === 'sha-bgm-a', '自动链基准：在用 BGM 归一为源资产 id/sha（不是绑定行 id）')
      check(boundA.id !== srcA.id && boundA.purpose === 'bgm', '夹具：绑定行独立于源资产')

      const countBeforeNoop = await assetCount()
      const boundARowBefore = (await db.select().from(assets).where(eq(assets.id, boundA.id)).limit(1))[0]!
      const noopBySource = await preview(auto.runId, 'auto-noop-src', [{ kind: 'bgm', assetId: srcA.id }])
      const noopByBinding = await preview(auto.runId, 'auto-noop-bind', [{ kind: 'bgm', assetId: boundA.id }])
      check(noopBySource.outcome === 'blocked' && noopBySource.code === 'no_effect', '自动链：选当前正在用的同一源曲 → no_effect 整体拒')
      check(noopByBinding.outcome === 'blocked' && noopByBinding.code === 'no_effect', '自动链：传当前绑定行 id → 归一化到同一源曲仍 no_effect（等价输入）')
      const countAfterNoop = await assetCount()
      const boundARowAfter = (await db.select().from(assets).where(eq(assets.id, boundA.id)).limit(1))[0]!
      check(countAfterNoop === countBeforeNoop && boundARowAfter.deletedAt === null && boundARowAfter.updatedAt === boundARowBefore.updatedAt, '同曲重选被拒：零新建资产、零软删、原绑定行不变')
      check(noopBySource.outcome === 'blocked' && noopBySource.errors?.some((e) => e.code === 'no_effect') === true, '同曲重选拒绝原因明确为 no_effect')

      const fpBeforeRebind = baseAuto.baseline!.fingerprint
      const driftPvBefore = readyOf(await preview(auto.runId, 'auto-drift-a', [{ kind: 'compose-config', patch: { bgm_volume: 0.4 } }]))
      const boundA2 = await bindBgmFromAsset(auto.runId, srcA.id)
      const afterRebind = await cap.assessComposeInputCapability(auto.runId, 'compose')
      const driftPvAfter = readyOf(await preview(auto.runId, 'auto-drift-b', [{ kind: 'compose-config', patch: { bgm_volume: 0.4 } }]))
      check(boundA2.id !== boundA.id && boundA2.id !== srcA.id, '同一源曲重绑会生成新绑定行（身份 id 确实换了）')
      check(!!afterRebind.baseline && afterRebind.baseline.bgm.assetId === srcA.id && afterRebind.baseline.fingerprint === fpBeforeRebind, '同曲重绑后基准仍指源资产且依赖指纹不漂移（绑定行 id 不入指纹）')
      check(driftPvAfter.preview.previewHash === driftPvBefore.preview.previewHash, '同曲重绑前后同一变更预览的 previewHash 不漂移')
      const recheckFp = await cap.computeFingerprintForComposeInputRecheck(auto.runId, 'compose')
      check(recheckFp === fpBeforeRebind, '消费期复验与基准指纹同源一致')
      const stillNoop = await preview(auto.runId, 'auto-noop-after-rebind', [{ kind: 'bgm', assetId: boundA2.id }])
      check(stillNoop.outcome === 'blocked' && stillNoop.code === 'no_effect', '重绑后传新绑定行 id 仍判同源 no_effect')

      /* ── 自动链：真换绑另一首源曲 → 差异与回执都在源资产域，旧绑定软删、源资产不删 ── */
      const pvSwitchAuto = readyOf(await preview(auto.runId, 'auto-switch-b', [{ kind: 'bgm', assetId: srcB.id }]))
      check(pvSwitchAuto.preview.bgmAssetId === srcA.id && pvSwitchAuto.preview.diffs.some((d) => d.kind === 'bgm' && d.before === srcA.id && d.after === srcB.id), '自动链预览：基准与新目标均源资产域，差异 源A→源B')
      const applyAuto = await apply.applyComposeInputRework({ requestId: pvSwitchAuto.requestId, previewHash: pvSwitchAuto.preview.previewHash })
      check(applyAuto.outcome === 'applied', '自动链换绑确认成功')
      const autoReceipt = applyAuto.outcome === 'applied' ? applyAuto.result : null
      check(autoReceipt?.bgmFrom === srcA.id && autoReceipt.bgmTo === srcB.id, '自动链回执 bgmFrom/bgmTo 均为源资产 id（同域）')
      const activeAfterSwitch = await activeBindings(auto.runId)
      const newBindingRow = activeAfterSwitch[0]
      const oldA2 = (await db.select().from(assets).where(eq(assets.id, boundA2.id)).limit(1))[0]!
      const srcARow = (await db.select().from(assets).where(eq(assets.id, srcA.id)).limit(1))[0]!
      const srcBRow = (await db.select().from(assets).where(eq(assets.id, srcB.id)).limit(1))[0]!
      check(activeAfterSwitch.length === 1 && oldA2.deletedAt !== null && newBindingRow!.id !== srcB.id, '换绑后在用绑定行唯一、旧绑定行软删可回溯')
      check(started.includes(auto.runId), '确认提交后调用引擎启动本 run（一次）')
      check(newBindingRow!.purpose === 'bgm' && JSON.parse(newBindingRow!.params ?? '{}').source_asset_id === srcB.id, '新绑定行 params.source_asset_id 指回新源资产')
      check(srcARow.deletedAt === null && srcBRow.deletedAt === null && srcBRow.purpose === 'music', '源资产行保持未删且用途未被改写')

      /* ── 目标校验：传另一 run 的绑定行 id 归一化到其源资产，不形成链式绑定 ── */
      const inherited = await mkFinalRun({})
      await bindBgmFromAsset(inherited.runId, srcA.id)
      const donor = await mkFinalRun({})
      const donorBindingB = await bindBgmFromAsset(donor.runId, srcB.id)
      const pvViaBinding = readyOf(await preview(inherited.runId, 'target-via-binding', [{ kind: 'bgm', assetId: donorBindingB.id }]))
      check(
        pvViaBinding.preview.diffs.some((d) => d.kind === 'bgm' && d.before === srcA.id && d.after === srcB.id),
        '传绑定行 id 作为目标：归一化为其源资产 id 后出差异（源A→源B）',
      )
      const applyViaBinding = await apply.applyComposeInputRework({ requestId: pvViaBinding.requestId, previewHash: pvViaBinding.preview.previewHash })
      const inheritedActive = await activeBindings(inherited.runId)
      const inheritedSrcId = inheritedActive[0] ? JSON.parse(inheritedActive[0].params ?? '{}').source_asset_id : null
      check(applyViaBinding.outcome === 'applied' && applyViaBinding.result.bgmTo === srcB.id && inheritedActive.length === 1 && inheritedSrcId === srcB.id, '确认后回执 bgmTo 为源 id、新绑定行 source_asset_id 直指源资产（非另一绑定行）')
      const bgmRowsAll = (await db.select().from(assets)).filter((a) => a.purpose === 'bgm')
      const chainViolations: string[] = []
      for (const r of bgmRowsAll) {
        const sid = JSON.parse(r.params ?? '{}').source_asset_id
        const target = (await db.select().from(assets).where(eq(assets.id, sid)).limit(1))[0]
        if (!target || target.purpose === 'bgm') chainViolations.push(`${r.id}->${String(sid)}`)
      }
      check(bgmRowsAll.length > 0 && chainViolations.length === 0, `不变量：全部绑定行 source_asset_id 均指向非绑定源资产${chainViolations.length ? `（违规 ${chainViolations.join(',')}）` : ''}`)

      /* ── 身份收窄：无回指 purpose=bgm 历史行在返修预览中视作普通音频源 ── */
      const legacyRun = await mkFinalRun({})
      await bindBgmFromAsset(legacyRun.runId, srcA.id)
      const legacyUserBgm = await mkAsset(null, 'audio', 'bgm', 'legacy-user.mp3', { relPath: relPathOf(projectId, 'bgm', 'legacy-user.mp3'), params: {}, sha256: 'sha-legacy-user' })
      const pvLegacy = await preview(legacyRun.runId, 'legacy-user-bgm-target', [{ kind: 'bgm', assetId: legacyUserBgm }])
      const legacyReady = 'preview' in pvLegacy ? pvLegacy : null
      const legacyBlocker = !legacyReady && 'outcome' in pvLegacy ? `${pvLegacy.outcome} ${'code' in pvLegacy ? String(pvLegacy.code) : ''}` : 'unknown'
      check(!!legacyReady && legacyReady.preview.diffs.some((d) => d.kind === 'bgm' && d.before === srcA.id && d.after === legacyUserBgm), `返修预览：无回指 purpose=bgm 历史行作为 BGM 目标不被绑定行文案拒绝且按源资产 id 出差异（实际 ${legacyReady ? 'ready' : legacyBlocker}）`)

      /* ── 参考优先链：无绑定行、成片 timeline.bgm 指用户源资产；与自动链判据一致 ── */
      const refCfg = (src: { id: number; relPath: string }): Record<string, unknown> => ({
        timeline: {
          v: 1,
          fps: 25,
          width: 1080,
          height: 1920,
          totalSec: 9,
          introSec: 0,
          outroSec: 0,
          segments: [],
          lines: [],
          sfx: [],
          bgm: { assetId: src.id, relPath: src.relPath, volume: 0.5, fadeSec: 0 },
          subtitle: null,
          transition: null,
          watermark: false,
        },
        bgm: { asset_id: src.id, volume: 0.5, fade: 0 },
      })
      const refRun = await mkFinalRun(refCfg(srcA))
      const baseRef = await cap.assessComposeInputCapability(refRun.runId, 'compose')
      check(!!baseRef.baseline && baseRef.baseline.bgm.assetId === srcA.id && baseRef.baseline.bgm.sha256 === 'sha-bgm-a', '参考优先链基准：无绑定行时回退成片生效源资产 id/sha')
      check((await activeBindings(refRun.runId)).length === 0, '参考优先链夹具：该 run 无绑定行')
      const refNoop = await preview(refRun.runId, 'ref-noop', [{ kind: 'bgm', assetId: srcA.id }])
      check(refNoop.outcome === 'blocked' && refNoop.code === 'no_effect', '参考优先链：选当前源曲 → no_effect')
      const pvRefSwitch = readyOf(await preview(refRun.runId, 'ref-switch', [{ kind: 'bgm', assetId: srcB.id }]))
      check(
        pvRefSwitch.preview.diffs.some((d) => d.kind === 'bgm' && d.before === srcA.id && d.after === srcB.id),
        '参考优先链预览差异源A→源B（源资产域）',
      )
      const applyRef = await apply.applyComposeInputRework({ requestId: pvRefSwitch.requestId, previewHash: pvRefSwitch.preview.previewHash })
      const refReceipt = applyRef.outcome === 'applied' ? applyRef.result : null
      check(refReceipt?.bgmFrom === srcA.id && refReceipt.bgmTo === srcB.id, '参考优先链回执 bgmFrom/bgmTo 同为源资产 id')
      check(autoReceipt !== null && refReceipt !== null && autoReceipt.bgmFrom === refReceipt.bgmFrom && autoReceipt.bgmTo === refReceipt.bgmTo, '参考优先链与自动链成片：换绑回执判据在源资产域一致')

      /* ── 审片复检：同曲重绑不报换绑；换另一首必报换绑 ── */
      const mkTimelineParams = (bgmAssetId: number, volume = 0.5): Record<string, unknown> => ({
        timeline: {
          v: 1,
          fps: 25,
          width: 1080,
          height: 1920,
          totalSec: 6,
          introSec: 0,
          outroSec: 0,
          segments: [{ shotId: 's1', assetId: srcA.id, kind: 'image', durSec: 6, startSec: 0, lineIds: [], silenceSec: 0 }],
          lines: [],
          sfx: [],
          bgm: { assetId: bgmAssetId, relPath: srcA.relPath, volume, fadeSec: 0 },
          subtitle: null,
          transition: null,
          watermark: false,
        },
      })
      const mkReviewRun = async (oldBgmId: number, newBgmId: number, oldBgmSha: string, newBgmSha: string): Promise<{ runId: number; fid: number; oldFinalId: number; newFinalId: number; shaMap: Record<number, string> }> => {
        const runId = await mkRun()
        const oldBinding = await mkAsset(runId, 'audio', 'bgm', 'old-b.mp3', { relPath: relPathOf(projectId, 'bgm', `old-${runId}.mp3`), params: { source_asset_id: oldBgmId }, sha256: oldBgmSha, deletedAt: ts() })
        const newBinding = await mkAsset(runId, 'audio', 'bgm', 'new-b.mp3', { relPath: relPathOf(projectId, 'bgm', `new-${runId}.mp3`), params: { source_asset_id: newBgmId }, sha256: newBgmSha })
        const oldFinalId = await mkAsset(runId, 'video', 'final_video', 'old-final.mp4', { relPath: relPathOf(projectId, 'final_video', `old-final-${runId}.mp4`), params: mkTimelineParams(oldBinding), sha256: `old-final-${runId}` })
        const newFinalId = await mkAsset(runId, 'video', 'final_video', 'new-final.mp4', { relPath: relPathOf(projectId, 'final_video', `new-final-${runId}.mp4`), params: mkTimelineParams(newBinding), sha256: `new-final-${runId}` })
        await db.insert(pipelineSteps).values({ runId, seq: 1, stepKey: 'compose', actionKey: 'ffmpeg_merge', status: 'succeeded', output: JSON.stringify({ asset_ids: [newFinalId] }), attempts: 1, createdAt: ts(), updatedAt: ts() })
        const shaMap: Record<number, string> = { [oldBinding]: oldBgmSha, [newBinding]: newBgmSha, [oldBgmId]: oldBgmId === srcA.id ? 'sha-bgm-a' : oldBgmSha, [newBgmId]: newBgmId === srcA.id ? 'sha-bgm-a' : newBgmId === srcB.id ? 'sha-bgm-b' : newBgmSha }
        const lookup = (id: number | null): string | null => (id === null ? null : (shaMap[id] ?? null))
        const oldParams = mkTimelineParams(oldBinding)
        const audioOld = parseTimelineAudio(JSON.stringify(oldParams))
        const snap = buildBaseSnapshot({
          stepKey: 'compose',
          finalAssetId: oldFinalId,
          finalSha256: `old-final-${runId}`,
          timeline: parseFinalTimeline(JSON.stringify(oldParams)),
          scope: { kind: 'global' },
          audio: audioOld,
          assetSha: lookup,
        })
        const fid = (
          await db
            .insert(reviewFindings)
            .values({
              projectId,
              runId,
              stepKey: 'compose',
              baseFinalAssetId: oldFinalId,
              scopeKind: 'global',
              category: 'audio',
              severity: 'minor',
              note: '背景音乐听感复核',
              status: 'open',
              baseSnapshot: JSON.stringify(snap),
              createdAt: ts(),
              updatedAt: ts(),
            })
            .returning()
        )[0]!.id
        return { runId, fid, oldFinalId, newFinalId, shaMap }
      }
      const sameRebind = await mkReviewRun(srcA.id, srcA.id, 'sha-bgm-a', 'sha-bgm-a')
      const viewSame = await recheckFinding(sameRebind.runId, sameRebind.fid)
      const sameState = viewSame.recheck?.state
      const sameNote = viewSame.recheck?.note ?? ''
      check(sameState === 'unchanged' && !sameNote.includes('换绑'), `同曲重绑（新绑定行 id、同源同内容）复检不报 BGM 换绑（实际 ${sameState}：${sameNote}）`)
      const otherSong = await mkReviewRun(srcA.id, srcB.id, 'sha-bgm-a', 'sha-bgm-b')
      const viewOther = await recheckFinding(otherSong.runId, otherSong.fid)
      const otherState = viewOther.recheck?.state
      const otherNote = viewOther.recheck?.note ?? ''
      check(otherState === 'changed' && otherNote.includes('BGM 换绑'), `换另一首曲复检必报 BGM 换绑（实际 ${otherState}：${otherNote}）`)
      check(otherNote.includes(`#${srcA.id}`) && otherNote.includes(`#${srcB.id}`), '换绑提示展示源资产 id（源资产域）')

      /* ── 存量成片时间轴：四格矩阵（有/无快照 × 绑定行/源行）与响亮降级 ── */
      const mkTimelineFixture = async (opts: { withSnapshot: boolean; bgmTarget: number | null; missingBgmId?: number }): Promise<{ runId: number; bgmTarget: number | null }> => {
        const runId = await mkRun()
        const dirKey = `r${runId}`
        const imgRel1 = relPathOf(projectId, 'shot_image', `${dirKey}-a.png`)
        const imgRel2 = relPathOf(projectId, 'shot_image', `${dirKey}-b.png`)
        const img1 = await mkAsset(runId, 'image', 'shot_image', `${dirKey}-a.png`, { relPath: imgRel1, params: { shotId: 's1' }, sha256: `img-a-${runId}` })
        const img2 = await mkAsset(runId, 'image', 'shot_image', `${dirKey}-b.png`, { relPath: imgRel2, params: { shotId: 's2' }, sha256: `img-b-${runId}` })
        writeFileSync(absPathOf(imgRel1), Buffer.alloc(16, 1))
        writeFileSync(absPathOf(imgRel2), Buffer.alloc(16, 2))
        const voiceRel1 = relPathOf(projectId, 'voice', `${dirKey}-v1.mp3`)
        const voiceRel2 = relPathOf(projectId, 'voice', `${dirKey}-v2.mp3`)
        const voice1 = await mkAsset(runId, 'audio', 'voice', `${dirKey}-v1.mp3`, { relPath: voiceRel1, params: { lineId: 'l1' }, duration: 3, sha256: `v1-${runId}` })
        const voice2 = await mkAsset(runId, 'audio', 'voice', `${dirKey}-v2.mp3`, { relPath: voiceRel2, params: { lineId: 'l2' }, duration: 4, sha256: `v2-${runId}` })
        const shotsRel = relPathOf(projectId, 'storyboard', `${dirKey}-shots.json`)
        writeFileSync(
          absPathOf(shotsRel),
          Buffer.from(
            JSON.stringify({
              shots: [
                { id: 's1', duration: 5, lines: ['l1'] },
                { id: 's2', duration: 5, lines: ['l2'] },
              ],
            }),
          ),
          'utf8',
        )
        const shotsId = await mkAsset(runId, 'text', 'storyboard', `${dirKey}-shots.json`, { relPath: shotsRel, params: {}, sha256: `shots-${runId}` })
        const finalRel = relPathOf(projectId, 'final_video', `${dirKey}-final.mp4`)
        const baseParams: Record<string, unknown> = {
          fps: 25,
          resolution: '1080x1920',
          duration: 9,
          intro: { duration: 0 },
          outro: { duration: 0 },
          watermark: false,
          inputs: { images: [img1, img2], motion_clips: null, shots_source: shotsId },
        }
        const bgmRel = opts.bgmTarget === null ? srcA.relPath : ((await db.select().from(assets).where(eq(assets.id, opts.bgmTarget)).limit(1))[0]?.relPath ?? null)
        if (opts.missingBgmId !== undefined) {
          baseParams.bgm = { asset_id: opts.missingBgmId, volume: 0.5, fade: 1 }
        } else if (opts.bgmTarget !== null) {
          baseParams.bgm = { asset_id: opts.bgmTarget, volume: 0.5, fade: 1 }
        }
        const finalParams = opts.withSnapshot
          ? {
              ...baseParams,
              timeline: {
                v: 1,
                fps: 25,
                width: 1080,
                height: 1920,
                totalSec: 9,
                introSec: 0,
                outroSec: 0,
                segments: [
                  { shotId: 's1', assetId: img1, relPath: imgRel1, kind: 'image', durSec: 5, startSec: 0, lineIds: ['l1'], silenceSec: 0 },
                  { shotId: 's2', assetId: img2, relPath: imgRel2, kind: 'image', durSec: 4, startSec: 5, lineIds: ['l2'], silenceSec: 0 },
                ],
                lines: [],
                sfx: [],
                bgm: opts.bgmTarget !== null && bgmRel ? { assetId: opts.bgmTarget, relPath: bgmRel, volume: 0.5, fadeSec: 1 } : null,
                transition: null,
                subtitle: null,
                watermark: false,
              },
            }
          : baseParams
        const finalId = await mkAsset(runId, 'video', 'final_video', `${dirKey}-final.mp4`, { relPath: finalRel, params: finalParams, sha256: `timeline-final-${runId}`, duration: 9 })
        await db.insert(pipelineSteps).values({ runId, seq: 1, stepKey: 'compose', actionKey: 'ffmpeg_merge', status: 'succeeded', output: JSON.stringify({ asset_ids: [img1, img2, voice1, voice2, shotsId, finalId] }), attempts: 1, createdAt: ts(), updatedAt: ts() })
        return { runId, bgmTarget: opts.bgmTarget }
      }

      const gridRunBound = await mkRun()
      const gridBinding = await bindBgmFromAsset(gridRunBound, srcB.id)
      const gridCells: Array<{ label: string; withSnapshot: boolean; target: number; kind: 'binding' | 'source' }> = [
        { label: '有快照 × 绑定行', withSnapshot: true, target: gridBinding.id, kind: 'binding' },
        { label: '有快照 × 源行', withSnapshot: true, target: srcB.id, kind: 'source' },
        { label: '无快照 × 绑定行', withSnapshot: false, target: gridBinding.id, kind: 'binding' },
        { label: '无快照 × 源行', withSnapshot: false, target: srcB.id, kind: 'source' },
      ]
      for (const cell of gridCells) {
        const fx = await mkTimelineFixture({ withSnapshot: cell.withSnapshot, bgmTarget: cell.target })
        const res = await resolveEditTimeline(fx.runId)
        const expectedSource = cell.withSnapshot ? 'stored' : 'recomputed'
        const expectedPath = cell.kind === 'binding' ? gridBinding.relPath : srcB.relPath
        check(res.source === expectedSource, `${cell.label}：时间轴来源为 ${expectedSource}`)
        check(!!res.timeline.bgm && res.timeline.bgm.assetId === cell.target, `${cell.label}：BGM 进入时间轴且 assetId=${cell.target}`)
        check(!!res.timeline.bgm && res.timeline.bgm.relPath === expectedPath, `${cell.label}：BGM 文件路径可用（${expectedPath}）`)
      }

      const gridRunNoRel = await mkRun()
      const noRelBinding = await mkAsset(gridRunNoRel, 'audio', 'bgm', 'binding-noreln.mp3', { relPath: null, params: { source_asset_id: srcB.id }, sha256: srcB.sha256 })
      const fxNoRel = await mkTimelineFixture({ withSnapshot: false, bgmTarget: noRelBinding })
      const resNoRel = await resolveEditTimeline(fxNoRel.runId)
      check(resNoRel.source === 'recomputed' && !!resNoRel.timeline.bgm && resNoRel.timeline.bgm.assetId === noRelBinding && resNoRel.timeline.bgm.relPath === srcB.relPath, '无快照：绑定行缺 relPath 时经 source_asset_id 回退源资产行路径，BGM 不丢')

      const missingBgmId = 99_999_999
      const fxMissing = await mkTimelineFixture({ withSnapshot: false, bgmTarget: null, missingBgmId })
      const warnings: string[] = []
      const origWarn = console.warn
      console.warn = (...args: unknown[]): void => {
        warnings.push(args.map((x) => String(x)).join(' '))
      }
      let resMissing: Awaited<ReturnType<typeof resolveEditTimeline>>
      try {
        resMissing = await resolveEditTimeline(fxMissing.runId)
      } finally {
        console.warn = origWarn
      }
      const warnText = warnings.join('\n')
      check(resMissing.source === 'recomputed' && resMissing.timeline.bgm === null, '无快照且 BGM 资产取不到：时间轴降级为无 BGM（不静默写入错误路径）')
      check(warnText.includes('存量成片时间轴重算') && warnText.includes('BGM') && warnText.includes('降级') && warnText.includes(String(missingBgmId)), `取不到时响亮 warn 可观测（含降级原因与 assetId，实际日志条数 ${warnings.length}）`)

      await db.update(pipelineRuns).set({ status: 'completed', updatedAt: ts() }).where(eq(pipelineRuns.projectId, projectId))
    },
  },
})
