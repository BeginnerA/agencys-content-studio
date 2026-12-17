/**
 * 探针（确认开工来源归属与按 runId 取数读侧的边界契约）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-attribution-run-sources.ts
 *
 * 隔离策略：isolatedEnv('attribution-run-sources', { bridge: ['prompts', 'templates'] }) 一次性临时目录
 * （独立 studio.db + workspace），必须先于任何 src 动态 import；零网络零付费：
 * fetch 全部拒绝、engine.startRun 打桩，绝不触发任何模型或媒体请求。
 *
 * 行为契约：
 * - 确认开工产出的三份来源文本里，只有已批准脚本归本 run 所有（按 runId 取批准稿的毕业链依赖它）；
 * - 已批准台词/分镜与方案引用的库内共享素材保持 runId 为空；
 * - 按 runId 取数的版本清理破坏集只命中脚本，共享参考素材不在其中；若把参考素材一并盖戳，
 *   版本清理会按 (runId, stepId, shotId) 分组并软删同组旧参考图（实测反例）；
 * - 源码静态契约：归属范围集合只列 script，防止悄悄退化成整批盖戳。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isolatedEnv, makeChecker, quotedSource, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('attribution-run-sources', {
  bridge: ['prompts', 'templates'],
})
process.env.PROBE_ATTRIBUTION_KEY = 'probe-offline-secret-key-attribution'
process.env.MONTAGE_BGM_DIR = join(process.env.CSTUDIO_DATA!, '..', 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

const SECTIONS = ['attribution'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-attribution-run-sources')
const checker: Checker = makeChecker(log)
const check = checker.check

globalThis.fetch = (async (input: string | URL | Request) => {
  throw new Error(`探针禁止外部网络：${String(input)}`)
}) as typeof fetch

await runSections({
  log,
  title: 'ATTRIBUTION-RUN-SOURCES',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    const { engine } = await import('../src/pipeline/engine')
    engine.startRun = ((runId: number) => {
      void runId
      return 'started'
    }) as typeof engine.startRun
    engine.isRunning = (() => false) as typeof engine.isRunning
    check(true, '初始化隔离库与执行打桩完成（零真实执行）')
  },
  runners: {
    attribution: async () => {
      const { db } = await import('../src/db')
      const { apiConfigs, assets, creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
      const { and, eq, inArray } = await import('drizzle-orm')
      const { hashJson } = await import('../src/hash')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { preflightPlan } = await import('../src/services/creation-chat/preflight')
      const { confirmCreation } = await import('../src/services/creation-chat/execution')
      const { cleanupVersions } = await import('../src/services/version-cleanup')
      const { registerAsset, relPathOf, absPathOf, ensureProjectDirs, sha256Hex } = await import('../src/services/storage')

      const now = Date.now()
      const insertConfig = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: Record<string, unknown>; pricing?: string }): Promise<void> => {
        await db.insert(apiConfigs).values({
          name: v.name,
          providerKey: v.providerKey,
          serviceType: v.serviceType,
          apiKeyRef: 'env:PROBE_ATTRIBUTION_KEY',
          baseUrl: 'http://localhost:0/offline',
          model: v.model,
          extra: JSON.stringify(v.extra ?? {}),
          pricing: v.pricing ?? '{}',
          isActive: 1,
          isDefault: 1,
          priority: 0,
          createdAt: now,
          updatedAt: now,
        } as never)
      }
      await insertConfig({
        name: 'llm',
        providerKey: 'deepseek_llm',
        serviceType: 'llm',
        model: 'probe-llm',
        pricing: '{"tokens_in":2,"tokens_out":8}',
      })
      await insertConfig({
        name: 'audio',
        providerKey: 'openai_audio',
        serviceType: 'audio',
        model: 'probe-tts',
        extra: { voice: 'alloy' },
        pricing: '{"char":0.1}',
      })
      await insertConfig({
        name: 'image',
        providerKey: 'openai_image',
        serviceType: 'image',
        model: 'probe-img',
        pricing: '{"image":0.1}',
      })

      const [project] = await db
        .insert(projects)
        .values({
          name: '归属探针项目',
          brief: '归属契约',
          genre: 'other',
          templateKey: 'easy-video',
          status: 'draft',
          settings: JSON.stringify({ audio: { voice: 'alloy' } }),
          tags: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const pid = project!.id
      ensureProjectDirs(pid)

      const seedBinaryAsset = async (name: string, kind: 'image' | 'audio', purpose: string, mime: string, ext: string, bytes: Uint8Array, params: Record<string, unknown> = {}) => {
        const rel = relPathOf(pid, purpose, name)
        mkdirSync(dirname(absPathOf(rel)), { recursive: true })
        writeFileSync(absPathOf(rel), bytes)
        return await registerAsset(pid, {
          name,
          kind,
          purpose,
          relPath: rel,
          ext,
          mime,
          fileSize: bytes.byteLength,
          sha256: sha256Hex(bytes),
          params,
          tags: [],
        })
      }

      const img1Bytes = new TextEncoder().encode('probe-shared-image-older')
      const img2Bytes = new TextEncoder().encode('probe-shared-image-newer')
      const audioBytes = new TextEncoder().encode('ID3 probe-shared-audio')
      const img1 = await seedBinaryAsset('shared-old.png', 'image', 'reference_character', 'image/png', 'png', img1Bytes, { shotId: 's1' })
      const img2 = await seedBinaryAsset('shared-new.png', 'image', 'reference_character', 'image/png', 'png', img2Bytes, { shotId: 's1' })
      const bgmRef = await seedBinaryAsset('shared-bgm.mp3', 'audio', 'source', 'audio/mpeg', 'mp3', audioBytes)
      await db
        .update(assets)
        .set({ createdAt: now - 5_000 })
        .where(eq(assets.id, img1.id))
      await db
        .update(assets)
        .set({ createdAt: now - 1_000 })
        .where(eq(assets.id, img2.id))
      const sharedBefore = new Map<
        number,
        {
          relPath: string | null
          runId: number | null
          deletedAt: number | null
        }
      >()
      for (const id of [img1.id, img2.id, bgmRef.id]) {
        const [row] = await db.select().from(assets).where(eq(assets.id, id))
        sharedBefore.set(id, {
          relPath: row!.relPath,
          runId: row!.runId,
          deletedAt: row!.deletedAt,
        })
      }
      check(
        [img1, img2, bgmRef].every((a) => a.runId === null),
        '夹具：共享参考素材初始无 runId 归属',
      )

      const plan = creationPlanSchema.parse({
        title: '归属探针短片',
        summary: '两段说明归属边界',
        genre: 'science',
        duration: 30,
        aspectRatio: '9:16',
        language: 'zh-CN',
        mode: 'slideshow',
        style: '轻松科普',
        script: '第一段。\n第二段。',
        lines: [
          { id: 'l1', text: '第一段' },
          { id: 'l2', text: '第二段' },
        ],
        shots: [
          {
            id: 's1',
            duration: 15,
            image_prompt: '特写一',
            motion_prompt: '缓推',
            lines: ['l1'],
          },
          {
            id: 's2',
            duration: 15,
            image_prompt: '特写二',
            motion_prompt: '缓推',
            lines: ['l2'],
          },
        ],
        refs: [
          {
            assetId: img1.id,
            kind: 'image',
            role: 'style',
            hash: sha256Hex(img1Bytes),
            shotId: 's1',
          },
          {
            assetId: img2.id,
            kind: 'image',
            role: 'style',
            hash: sha256Hex(img2Bytes),
            shotId: 's1',
          },
          {
            assetId: bgmRef.id,
            kind: 'audio',
            role: 'bgm',
            hash: sha256Hex(audioBytes),
          },
        ],
        music: 'off',
      })
      const pf = await preflightPlan(pid, plan)
      check(pf.ready && !!pf.execution, `夹具：含两枚同镜共享参考图与一枚参考音频的方案预检通过（${pf.issues.map((i) => i.code).join(',') || '无问题'}）`)

      const [session] = await db
        .insert(creationSessions)
        .values({
          projectId: pid,
          requestKey: `attr${now}`,
          status: 'ready',
          plan: JSON.stringify(plan),
          planRevision: 1,
          planHash: hashJson({ plan, execution: pf.execution }),
          preflight: JSON.stringify(pf),
          runHistory: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const confirmed = await confirmCreation(session!.id, {
        planRevision: 1,
        planHash: hashJson({ plan, execution: pf.execution }),
        idempotencyKey: `attrconfirm${now}`,
        acceptUnpriced: true,
      })
      const runId = confirmed.runId

      const purposeRows = await db
        .select()
        .from(assets)
        .where(and(eq(assets.projectId, pid), inArray(assets.purpose, ['script', 'lines', 'storyboard'])))
      const scriptAsset = purposeRows.find((a) => a.purpose === 'script')
      const linesAsset = purposeRows.find((a) => a.purpose === 'lines')
      const boardAsset = purposeRows.find((a) => a.purpose === 'storyboard')
      check(!!scriptAsset && !!linesAsset && !!boardAsset, '确认开工产出脚本/台词/分镜三份来源文本资产')
      check(scriptAsset!.runId === runId, '确认来源归属：已批准脚本归本 run 所有（runId 指向新 run）')
      check(linesAsset!.runId === null && boardAsset!.runId === null, '确认来源归属：已批准台词/分镜保持无 runId（不被按 runId 的清理与聚合误收）')

      const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
      const input = JSON.parse(run!.input) as {
        script?: number[]
        lines?: number[]
        shots?: number[]
        recipe?: string
      }
      const recipe = JSON.parse(input.recipe ?? '{}') as {
        sources?: Array<{ id: number; hash: string }>
      }
      const sourceIds = recipe.sources?.map((s) => s.id) ?? []
      check(JSON.stringify(input.script) === JSON.stringify([scriptAsset!.id]) && JSON.stringify(input.lines) === JSON.stringify([linesAsset!.id]) && JSON.stringify(input.shots) === JSON.stringify([boardAsset!.id]) && JSON.stringify(sourceIds) === JSON.stringify([scriptAsset!.id, linesAsset!.id, boardAsset!.id]), 'run 输入与批准配方仍引用三份来源（归属收窄不改执行素材绑定）')

      for (const [id, before] of sharedBefore) {
        const [row] = await db.select().from(assets).where(eq(assets.id, id))
        check(row!.runId === null && row!.deletedAt === null && row!.relPath === before.relPath && !!row!.relPath && existsSync(absPathOf(row!.relPath!)), `共享参考素材 #${id}：确认后保持无归属、未软删、工作文件原样`)
      }

      const breakSetOf = async (): Promise<number[]> => {
        const rows = await db
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.projectId, pid), eq(assets.runId, runId)))
        return rows.map((r) => r.id).sort((a, b) => a - b)
      }
      const breakBefore = await breakSetOf()
      check(JSON.stringify(breakBefore) === JSON.stringify([scriptAsset!.id]), '破坏集（按 runId 取全部资产）确认后只有脚本一格，共享参考素材不在其中')
      const cleaned = await cleanupVersions({ projectId: pid, runId })
      const breakAfter = await breakSetOf()
      check(cleaned.groups === 0 && cleaned.cleaned === 0 && JSON.stringify(breakAfter) === JSON.stringify(breakBefore), '与版本清理联动：按本 run 清理不产生分组、不软删任何共享参考素材，破坏集前后一致')
      for (const [id, before] of sharedBefore) {
        const [row] = await db.select().from(assets).where(eq(assets.id, id))
        check(row!.deletedAt === null && row!.relPath === before.relPath, `版本清理后共享参考素材 #${id} 仍完整可用`)
      }

      // ========== 归属策略漂移的 HTTP 面真实状态码 + 三种续跑形状终态 ==========
      const { app } = await import('../src/app')
      const { RUN_OWNED_SOURCE_PURPOSES } = await import('../src/services/creation-chat/execution')
      const [driftSession] = await db
        .insert(creationSessions)
        .values({
          projectId: pid,
          requestKey: `drift${now}`,
          status: 'ready',
          plan: JSON.stringify(plan),
          planRevision: 1,
          planHash: hashJson({ plan, execution: pf.execution }),
          preflight: JSON.stringify(pf),
          runHistory: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const runsBeforeDrift = await db.select({ id: pipelineRuns.id }).from(pipelineRuns)
      const mutablePurposes = RUN_OWNED_SOURCE_PURPOSES as Set<string>
      let driftStatus = 0
      let driftCode = ''
      let driftMessage = ''
      mutablePurposes.add('lines')
      try {
        const driftRes = await app.request(`/api/v1/creation-sessions/${driftSession!.id}/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planRevision: 1,
            planHash: hashJson({ plan, execution: pf.execution }),
            idempotencyKey: `driftconfirm${now}`,
            acceptUnpriced: true,
          }),
        })
        driftStatus = driftRes.status
        const driftBody = (await driftRes.json()) as {
          error?: { code?: string; message?: string }
        }
        driftCode = String(driftBody.error?.code ?? '')
        driftMessage = String(driftBody.error?.message ?? '')
      } finally {
        mutablePurposes.delete('lines')
      }
      const [driftAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, driftSession!.id))
      const runsAfterDrift = await db.select({ id: pipelineRuns.id }).from(pipelineRuns)
      check(driftStatus === 409 && driftCode === 'source_ownership_invalid' && driftMessage.includes('来源归属') && driftMessage.includes('未生效'), `归属策略漂移（脚本归属集合多计一项）经 HTTP 确认被明确 4xx 拒绝且文案可读（实得 ${driftStatus}/${driftCode}/${driftMessage}）`)
      check(driftAfter!.status === 'ready' && driftAfter!.runId === null && runsAfterDrift.length === runsBeforeDrift.length, '归属策略漂移拒绝后事务回滚：会话仍为 ready、未绑定 run、未新增运行记录')

      const pretty = async (): Promise<{
        status: string
        runStatus: string
        scriptRunId: number | null
        runs: number
      }> => {
        const [srow] = await db.select().from(creationSessions).where(eq(creationSessions.id, session!.id))
        const [rrow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
        const [sasset] = await db.select().from(assets).where(eq(assets.id, scriptAsset!.id))
        const allRuns = await db.select({ id: pipelineRuns.id }).from(pipelineRuns)
        return {
          status: srow!.status,
          runStatus: rrow!.status,
          scriptRunId: sasset!.runId,
          runs: allRuns.length,
        }
      }

      // 形状一：断点续跑（专业端 resume 入口，轻松创作链委派同一真源），脚本行已带本 run 的 runId 不得撞归属 CAS。
      await db.update(pipelineRuns).set({ status: 'failed', error: 'probe failed' }).where(eq(pipelineRuns.id, runId))
      const resumeRes = await app.request(`/api/v1/runs/${runId}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept_unpriced: true }),
      })
      const resumeBody = (await resumeRes.json()) as {
        run?: { id: number }
        mode?: string
        error?: { code?: string }
      }
      const afterResume = await pretty()
      check(resumeRes.status === 202 && resumeBody.mode === 'same_run' && resumeBody.run?.id === runId && afterResume.status === 'started' && afterResume.runStatus === 'queued' && afterResume.scriptRunId === runId, `断点续跑终态：同 run 恢复为 queued、会话保持 started 绑定原 run、脚本归属原 run 未被 CAS 锁死（实得 ${resumeRes.status}/${afterResume.status}/${afterResume.runStatus}）`)

      // 形状二：就地继续（会话 retry 入口，取消后的原 run 在会话内恢复）。
      const cancelRes = await app.request(`/api/v1/creation-sessions/${session!.id}/cancel`, { method: 'POST' })
      const [afterCancel] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
      const retryRes = await app.request(`/api/v1/creation-sessions/${session!.id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId,
          planRevision: 1,
          planHash: hashJson({ plan, execution: pf.execution }),
          idempotencyKey: `inplace${now}`,
          acceptUnpriced: true,
          verifiedFailedTaskIds: [],
        }),
      })
      const retryBody = (await retryRes.json()) as {
        runId?: number
        mode?: string
        error?: { code?: string }
      }
      const afterRetry = await pretty()
      check(cancelRes.status === 200 && afterCancel!.status === 'cancelled' && retryRes.status === 202 && retryBody.mode === 'same_run' && retryBody.runId === runId && afterRetry.status === 'started' && afterRetry.runStatus === 'queued' && afterRetry.scriptRunId === runId, `就地继续终态：取消后原 run 在会话内恢复为 queued、会话与脚本归属仍指原 run（实得 ${cancelRes.status}/${retryRes.status}/${afterRetry.runStatus}）`)

      // 形状三：取消后重开同会话（再次确认命中既有 run 早退，不新建 run、不重撞归属 CAS）。
      const cancelRes2 = await app.request(`/api/v1/creation-sessions/${session!.id}/cancel`, { method: 'POST' })
      const beforeReopen = await pretty()
      const reopenRes = await app.request(`/api/v1/creation-sessions/${session!.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planRevision: 1,
          planHash: hashJson({ plan, execution: pf.execution }),
          idempotencyKey: `reopen${now}`,
          acceptUnpriced: true,
        }),
      })
      const reopenBody = (await reopenRes.json()) as {
        runId?: number
        error?: { code?: string }
      }
      const afterReopen = await pretty()
      check(cancelRes2.status === 200 && beforeReopen.runStatus === 'cancelled' && reopenRes.status === 202 && reopenBody.runId === runId && afterReopen.status === 'started' && afterReopen.runStatus === 'cancelled' && afterReopen.scriptRunId === runId && afterReopen.runs === beforeReopen.runs, `取消后重开同会话终态：返回既有 run 早退、不新建 run、脚本归属不变且不报归属冲突（实得 ${reopenRes.status}/${reopenBody.runId}）`)

      // 实测反例：若把方案引用的共享参考素材一并盖 runId（错误地扩大盖戳），同镜两张共享参考图会被版本清理分组并软删旧图。
      await db
        .update(assets)
        .set({ runId })
        .where(inArray(assets.id, [img1.id, img2.id, bgmRef.id]))
      const expandedBreakSet = await breakSetOf()
      check(expandedBreakSet.length === 4, '扩大盖戳反例夹具：共享参考素材全部进入本 run 破坏集（由 1 格扩为 4 格）')
      const cleanedAgain = await cleanupVersions({ projectId: pid, runId })
      const [img1After] = await db.select().from(assets).where(eq(assets.id, img1.id))
      const [img2After] = await db.select().from(assets).where(eq(assets.id, img2.id))
      check(cleanedAgain.groups === 1 && cleanedAgain.cleaned === 1 && cleanedAgain.cleanedIds.includes(img1.id) && img1After!.deletedAt !== null && img2After!.deletedAt === null, '扩大盖戳反例：同镜两张共享参考图被分为一组，旧图被版本清理软删（破坏性读侧多命中一格）')

      const source = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/execution.ts'), 'utf8')
      const scopeMatch = new RegExp(`RUN_OWNED_SOURCE_PURPOSES[^=]*=\\s*new Set\\(\\[([^\\]]*)\\]\\)`).exec(source)
      const listed = scopeMatch ? [...scopeMatch[1]!.matchAll(new RegExp(quotedSource(), 'g'))].map((m) => m[1]) : []
      check(listed.length === 1 && listed[0] === 'script', '静态契约：本 run 归属范围单点只列已批准脚本（防止悄悄退化为整批盖戳）')
    },
  },
})
