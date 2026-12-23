/**
 * 智能 BGM 槽位绑定探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-bgm-slot.ts [--section=live]
 *
 * 隔离策略：isolatedEnv('bgm-slot') 一次性临时目录（独立 studio.db + workspace），必须先于任何 src 动态 import。
 * 断言面：
 * - 自动选曲绑定后源候选资产行保持原 purpose/runId/deletedAt，本 run 有效 bgm 绑定行恰好 1 条且 params.source_asset_id 回指源资产；
 * - 二次换曲只软删旧绑定行，无任何非绑定行 deletedAt 由空转非空，旧绑定行仍可按 params.source_asset_id 溯源；
 * - music_gen 档走离线 fetch 桩（禁真实付费）：生乐产物在换曲后仍可读、仍计入用量台账、不被软删；
 * - 模板未声明 bgm_mode 时智能补乐路径不执行，assets 写入面零变化（夹具具备可用候选，防恒空守卫）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const listTsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listTsFiles(full)
    return entry.isFile() && entry.name.endsWith('.ts') ? [full] : []
  })

const balancedBlock = (text: string, open: number, openCh: string, closeCh: string): { body: string; end: number } | null => {
  if (text[open] !== openCh) return null
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === openCh) depth++
    else if (text[i] === closeCh) {
      depth--
      if (depth === 0) return { body: text.slice(open, i + 1), end: i }
    }
  }
  return null
}

const { cleanup, tmp } = isolatedEnv('bgm-slot')
process.env.MONTAGE_BGM_DIR = join(tmp, 'empty-bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })
process.env.PROBE_BGM_SLOT_MUSIC_KEY = 'probe-offline-music-key'

const SECTIONS = ['live'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-bgm-slot')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'BGM-SLOT',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成（零真实执行）')
  },
  runners: {
    live: async () => {
      const { db } = await import('../src/db')
      const { projects, pipelineRuns, assets, apiConfigs, usageRecords, canvases, canvasNodes } = await import('../src/db/schema')
      const { and, eq, isNull } = await import('drizzle-orm')
      const { ensureProjectDirs, registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
      const { resolveAutoBgm, resolveMergeBgm } = await import('../src/services/smart-bgm')

      const paramsOf = (a: { params: string | null }): Record<string, unknown> => {
        try {
          return JSON.parse(a.params ?? '{}') as Record<string, unknown>
        } catch {
          return {}
        }
      }
      const readAsset = async (id: number) => (await db.select().from(assets).where(eq(assets.id, id)))[0]!
      const activeBgm = async (runId: number) =>
        await db
          .select()
          .from(assets)
          .where(and(eq(assets.runId, runId), eq(assets.purpose, 'bgm'), isNull(assets.deletedAt)))
      const projectAssets = async (pid: number) => await db.select().from(assets).where(eq(assets.projectId, pid))
      const seedProjectRun = async (name: string) => {
        const now = Date.now()
        const [proj] = await db.insert(projects).values({ name, genre: 'other', templateKey: 'photo-montage', status: 'active', settings: '{}', tags: '[]', createdAt: now, updatedAt: now }).returning()
        const pid = proj!.id
        ensureProjectDirs(pid)
        const [run] = await db
          .insert(pipelineRuns)
          .values({ chainKind: 'route', projectId: pid, templateKey: 'photo-montage', templateSnapshot: '{}', status: 'running', input: '{}', createdAt: now, updatedAt: now } as never)
          .returning()
        const runId = run!.id
        const ctx = { run: { id: runId, projectId: pid }, step: { id: 1, key: 'merge' }, log: () => {}, params: {} } as never
        return { pid, runId, ctx }
      }
      const mkAudio = async (pid: number, name: string, duration: number) => {
        const rel = relPathOf(pid, 'audio', name)
        writeFileSync(absPathOf(rel), Buffer.from([0x49, 0x44, 0x33, 0x00]))
        return await registerAsset(pid, { name, kind: 'audio', purpose: 'source', relPath: rel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 4, duration, tags: [], params: {} })
      }

      // ================= 静态针：绑定行新建落点唯一 + smart-bgm 不直接写绑定归属列 =================
      const srcRoot = join(REPO_ROOT, 'apps', 'server', 'src')
      const composeFile = join(srcRoot, 'services', 'compose-config.ts').replace(/\\/g, '/')
      const bgmSites: Array<{ file: string; start: number }> = []
      let composeHelper: { start: number; end: number; body: string } | null = null
      let smartCode = ''
      for (const file of listTsFiles(srcRoot)) {
        const { code, strings } = lexSource(readFileSync(file, 'utf8'))
        const normalized = file.replace(/\\/g, '/')
        if (normalized === composeFile) {
          const fnIdx = code.search(/function\s+bindBgmSlotFromAsset\b/)
          if (fnIdx >= 0) {
            const paramsOpen = code.indexOf('(', fnIdx)
            const params = balancedBlock(code, paramsOpen, '(', ')')
            if (params) {
              const bodyOpen = code.indexOf('{', params.end + 1)
              const body = balancedBlock(code, bodyOpen, '{', '}')
              if (body) composeHelper = { start: bodyOpen, end: body.end, body: body.body }
            }
          }
        }
        if (normalized.endsWith('/apps/server/src/services/smart-bgm.ts')) smartCode = code
        for (const token of strings) {
          if (token.content !== 'bgm') continue
          if (!/purpose\s*:\s*$/.test(code.slice(Math.max(0, token.start - 80), token.start))) continue
          if (/^\s*\|/.test(code.slice(token.start + token.content.length + 2))) continue
          bgmSites.push({ file: normalized, start: token.start })
        }
      }
      const insideHelper = (site: { file: string; start: number }): boolean => site.file === composeFile && !!composeHelper && site.start > composeHelper.start && site.start < composeHelper.end
      check(bgmSites.length === 1 && insideHelper(bgmSites[0]!), `静态针：产品码新建 purpose='bgm' 资产行落点唯一且位于 compose-config.bindBgmSlotFromAsset（实际 ${bgmSites.map((s) => `${s.file.split('/src/').pop()}@${s.start}`).join(', ') || '无'}）`)
      check(!!composeHelper && /source_asset_id\s*:/.test(composeHelper.body), '静态针：绑定内核默认 params 写入 source_asset_id 回指源资产')
      const forbiddenWrites: string[] = []
      for (const pattern of [/update\s*\(\s*assets\s*\)\s*\.\s*set\s*\(/g, /insert\s*\(\s*assets\s*\)\s*\.\s*values\s*\(/g]) {
        let match: RegExpExecArray | null
        while ((match = pattern.exec(smartCode)) !== null) {
          const argStart = match.index + match[0].length
          const braceOpen = smartCode.indexOf('{', argStart)
          const block = braceOpen >= 0 ? balancedBlock(smartCode, braceOpen, '{', '}') : null
          if (!block) {
            forbiddenWrites.push('非对象字面量写入')
            continue
          }
          for (const key of block.body.matchAll(/(?:^|[,{\s])(deletedAt|purpose|runId)\s*:/g)) forbiddenWrites.push(key[1]!)
        }
      }
      check(forbiddenWrites.length === 0, `静态针：smart-bgm 不直接写 assets 的 deletedAt/purpose/runId（实际命中 ${forbiddenWrites.join(', ') || '无'}）`)

      // ================= 自动选曲：源资产不被改写，二次换曲只软删旧绑定行 =================
      const auto = await seedProjectRun('bgm-slot-auto')
      const trackA = await mkAudio(auto.pid, 'track-a.mp3', 20)
      const trackB = await mkAudio(auto.pid, 'track-b.mp3', 30)

      const first = await resolveMergeBgm({ ctx: auto.ctx, strict: false, params: { bgm_mode: 'auto' }, total: 20, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
      const firstBinding = first.asset
      check(first.autoSelected === true && !!firstBinding && firstBinding.id !== trackA.id, '自动选曲经 bgm_mode 生效并新建独立绑定行（不是就地复用源资产行）')
      const sourceAAfterBind = await readAsset(trackA.id)
      check(sourceAAfterBind.deletedAt === null && sourceAAfterBind.purpose === 'source' && sourceAAfterBind.runId === null, '绑定后源候选资产行 deleted_at 仍为空且 purpose/run_id 未被改写')
      const firstBoundParams = paramsOf(firstBinding!)
      check(firstBinding?.purpose === 'bgm' && firstBinding?.runId === auto.runId && firstBinding?.relPath === trackA.relPath, '绑定行属性：purpose=bgm + runId=本 run + relPath 复用源资产')
      check(firstBoundParams['source'] === 'asset' && firstBoundParams['source_asset_id'] === trackA.id, '绑定行 params.source_asset_id 指回源候选资产')
      const activeAfterFirst = await activeBgm(auto.runId)
      check(activeAfterFirst.length === 1 && activeAfterFirst[0]!.id === firstBinding!.id, '自动选曲绑定后本 run 有效 bgm 行恰好 1 条')
      void first.path

      const beforeSwitch = await projectAssets(auto.pid)
      const deletedBefore = new Map(beforeSwitch.map((a) => [a.id, a.deletedAt]))
      const second = await resolveAutoBgm(auto.ctx, 30, { text: null, vec: null })
      const secondBinding = second?.asset
      const secondParams = secondBinding ? paramsOf(secondBinding) : {}
      check(!!second && second.autoSelected === true && !!secondBinding && secondBinding.id !== trackB.id && secondParams['source_asset_id'] === trackB.id, '二次重合成换曲绑定到新候选（绑定行 params.source_asset_id 指回新源资产）')
      const afterSwitch = await projectAssets(auto.pid)
      const transitioned = afterSwitch.filter((a) => deletedBefore.get(a.id) === null && a.deletedAt !== null)
      check(transitioned.length === 1 && transitioned[0]!.id === firstBinding!.id, '二次换曲只软删前一条绑定行（无其他行由未删转软删）')
      const nonBindingTransitioned = transitioned.filter((a) => !(a.purpose === 'bgm' && a.runId === auto.runId))
      check(nonBindingTransitioned.length === 0, '换曲过程中没有任何非绑定行 deletedAt 由空转非空')
      const sourceAAfterSwitch = await readAsset(trackA.id)
      const sourceBAfterSwitch = await readAsset(trackB.id)
      check(sourceAAfterSwitch.deletedAt === null && sourceAAfterSwitch.purpose === 'source' && sourceAAfterSwitch.runId === null, '换曲后旧源候选资产行保持未删与原始归属')
      check(sourceBAfterSwitch.deletedAt === null && sourceBAfterSwitch.purpose === 'source' && sourceBAfterSwitch.runId === null, '换曲后新源候选资产行保持未删与原始归属')
      const oldBinding = await readAsset(firstBinding!.id)
      check(oldBinding.deletedAt !== null && paramsOf(oldBinding)['source_asset_id'] === trackA.id, '旧绑定行软删后仍可按 params.source_asset_id 溯源到原候选资产')
      const activeAfterSecond = await activeBgm(auto.runId)
      check(activeAfterSecond.length === 1 && activeAfterSecond[0]!.id === secondBinding!.id, '二次换曲后本 run 有效 bgm 行仍恰好 1 条')

      // ================= music_gen 离线桩：换曲后生乐产物仍可读且台账保留 =================
      const gen = await seedProjectRun('bgm-slot-gen')
      const libraryTrack = await mkAudio(gen.pid, 'library-long.mp3', 30)
      const t = Date.now()
      await db.insert(apiConfigs).values({
        name: 'probe-bgm-slot-music',
        providerKey: 'aliyun_bailian_music',
        serviceType: 'music',
        baseUrl: 'http://localhost:0/offline',
        model: 'fun-music-v1',
        apiKeyRef: 'env:PROBE_BGM_SLOT_MUSIC_KEY',
        isActive: 1,
        isDefault: 1,
        priority: 0,
        extra: '{}',
        pricing: JSON.stringify({ second: 0.1 }),
        createdAt: t,
        updatedAt: t,
      } as never)

      const fetchBak = globalThis.fetch
      const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0x01, 0x02])
      const musicCalls: string[] = []
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === 'http://localhost:0/offline/api/v1/services/audio/music/generation') {
          musicCalls.push(url)
          void init
          return new Response(JSON.stringify({ output: { audio: { url: 'http://localhost:0/offline/music/gen.mp3' }, finish_reason: 'stop' }, usage: { duration: 12 }, request_id: 'r-probe-bgm-slot' }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url === 'http://localhost:0/offline/music/gen.mp3') return new Response(mp3, { status: 200 })
        throw new Error(`离线生乐桩只放行本地端点：${url}`)
      }) as typeof fetch
      try {
        const genPick = await resolveMergeBgm({ ctx: gen.ctx, strict: false, params: { bgm_mode: 'music_gen', bgm_prompt: '轻快的纯音乐' }, total: 10, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
        const genBinding = genPick.asset
        const genSourceId = genBinding ? Number(paramsOf(genBinding)['source_asset_id'] ?? 0) : 0
        const genSource = genSourceId > 0 ? await readAsset(genSourceId) : null
        check(musicCalls.length === 1 && genPick.autoSelected === true && !!genBinding && !!genSource, 'music_gen 档经离线桩生成并建立绑定行（零真实付费）')
        check(!!genBinding && genBinding.id !== genSourceId && genSourceId > 0, '生乐绑定行是独立行（不就地改写生乐产物行）')
        check(!!genSource && genSource.purpose === 'source' && genSource.runId === null && genSource.deletedAt === null, '生乐产物行保持 purpose=source / run_id 空 / deleted_at 空')
        check(!!genSource?.relPath && existsSync(absPathOf(genSource.relPath)) && readFileSync(absPathOf(genSource.relPath)).byteLength > 0, '生乐产物文件落盘且可读')
        const usageRows = await db.select().from(usageRecords).where(eq(usageRecords.runId, gen.runId))
        check(usageRows.length === 1 && usageRows[0]!.kind === 'music' && usageRows[0]!.assetId === genSourceId && usageRows[0]!.quantity === 12, '生乐用量台账登记到源产物资产且按出乐时长计账')

        const genSwitch = await resolveAutoBgm(gen.ctx, 20, { text: null, vec: null })
        const genSwitchBinding = genSwitch?.asset
        const genSwitchParams = genSwitchBinding ? paramsOf(genSwitchBinding) : {}
        check(!!genSwitch && genSwitch.autoSelected === true && genSwitchParams['source_asset_id'] === libraryTrack.id, '生乐后换曲可绑定到其他库内候选')
        const genSourceAfter = await readAsset(genSourceId)
        check(genSourceAfter.deletedAt === null && genSourceAfter.purpose === 'source' && genSourceAfter.runId === null, '换曲后生乐产物行未被软删、归属未被改写')
        check(!!genSourceAfter.relPath && existsSync(absPathOf(genSourceAfter.relPath)) && readFileSync(absPathOf(genSourceAfter.relPath)).byteLength > 0, '换曲后生乐产物文件仍可读')
        const usageAfter = await db.select().from(usageRecords).where(eq(usageRecords.runId, gen.runId))
        check(usageAfter.length === 1 && usageAfter[0]!.assetId === genSourceId && usageAfter[0]!.kind === 'music', '换曲后生乐用量台账仍保留同一条记录')
        const genOldBinding = await readAsset(genBinding!.id)
        check(genOldBinding.deletedAt !== null && paramsOf(genOldBinding)['source_asset_id'] === genSourceId, '生乐换曲仅软删旧绑定行且仍可溯源到生乐产物')
        const genActive = await activeBgm(gen.runId)
        check(genActive.length === 1 && genActive[0]!.id === genSwitchBinding!.id, '生乐换曲后有效 bgm 绑定行仍恰好 1 条')
      } finally {
        globalThis.fetch = fetchBak
      }

      // ================= 零 diff 负例：未声明 bgm_mode 时写入面零变化 =================
      const neg = await seedProjectRun('bgm-slot-negative')
      const negTrack = await mkAudio(neg.pid, 'neg-track.mp3', 20)
      const negBefore = await projectAssets(neg.pid)
      check(negBefore.length === 1 && !!negTrack.relPath && existsSync(absPathOf(negTrack.relPath)), '负例夹具：项目内有可用音频候选（守卫非恒空）')
      const fetchBeforeNeg = globalThis.fetch
      globalThis.fetch = (async () => {
        throw new Error('未声明 bgm_mode 时不应触发外网或生乐调用')
      }) as typeof fetch
      let negPick
      try {
        negPick = await resolveMergeBgm({ ctx: neg.ctx, strict: false, params: {}, total: 20, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
      } finally {
        globalThis.fetch = fetchBeforeNeg
      }
      const negAfter = await projectAssets(neg.pid)
      check(negPick.asset === null && negPick.path === null && negPick.autoSelected === false, '未声明 bgm_mode：智能补乐不执行、不返回自动选曲结果')
      check(JSON.stringify(negAfter) === JSON.stringify(negBefore), '未声明 bgm_mode：assets 写入面零新增/零改写')
      check((await activeBgm(neg.runId)).length === 0, '未声明 bgm_mode：未创建任何 bgm 绑定行')

      // ================= 跨 run 不抢：已被其他 run 绑定的源曲从候选中排除 =================
      const share = await seedProjectRun('bgm-slot-cross-run')
      const freeTrack = await mkAudio(share.pid, 'cross-free.mp3', 20)
      await new Promise((r) => setTimeout(r, 5))
      const takenTrack = await mkAudio(share.pid, 'cross-taken.mp3', 20)
      const run2Now = Date.now()
      const [run2Row] = await db
        .insert(pipelineRuns)
        .values({ chainKind: 'route', projectId: share.pid, templateKey: 'photo-montage', templateSnapshot: '{}', status: 'running', input: '{}', createdAt: run2Now, updatedAt: run2Now } as never)
        .returning()
      const run2Ctx = { run: { id: run2Row!.id, projectId: share.pid }, step: { id: 1, key: 'merge' }, log: () => {}, params: {} } as never
      const run1Pick = await resolveAutoBgm(share.ctx, 20, { text: null, vec: null })
      const run2Pick = await resolveAutoBgm(run2Ctx, 20, { text: null, vec: null })
      const run1Params = run1Pick ? paramsOf(run1Pick.asset) : {}
      const run2Params = run2Pick ? paramsOf(run2Pick.asset) : {}
      check(run1Pick?.autoSelected === true && run1Params['source_asset_id'] === takenTrack.id && run2Pick?.autoSelected === true && run2Params['source_asset_id'] === freeTrack.id && run2Params['source_asset_id'] !== takenTrack.id, `跨 run 不抢：已绑 run1 的源曲从 run2 候选排除，run2 选中未占用候选（实际 ${JSON.stringify({ run1: run1Params['source_asset_id'], run2: run2Params['source_asset_id'] })}）`)
      const run1Active = await activeBgm(share.runId)
      const run2Active = await activeBgm(run2Row!.id)
      const takenAfter = await readAsset(takenTrack.id)
      const freeAfter = await readAsset(freeTrack.id)
      check(run1Active.length === 1 && paramsOf(run1Active[0]!)['source_asset_id'] === takenTrack.id && run2Active.length === 1 && run2Active[0]!.id !== run1Active[0]!.id && paramsOf(run2Active[0]!)['source_asset_id'] === freeTrack.id && takenAfter.deletedAt === null && takenAfter.purpose === 'source' && takenAfter.runId === null && freeAfter.deletedAt === null && freeAfter.purpose === 'source' && freeAfter.runId === null, '跨 run 不抢：run1 绑定保持有效且源曲未被改写，run2 为未占用源曲建独立绑定行')

      // ================= 链式绑定：绑定行不可再当源资产绑定（拒绝单点在绑定内核） =================
      const { WorkbenchError } = await import('../src/services/shot')
      const chain = await seedProjectRun('bgm-slot-chain')
      await db.update(pipelineRuns).set({ status: 'completed', chainKind: 'route', updatedAt: Date.now() }).where(eq(pipelineRuns.id, chain.runId))
      const chainTrack = await mkAudio(chain.pid, 'chain-source.mp3', 20)
      const { bindBgmFromAsset, isBgmBindingRow } = await import('../src/services/compose-config')
      const chainBound = await bindBgmFromAsset(chain.runId, chainTrack.id)
      const chainParamsBefore = paramsOf(chainBound)
      const assetsBeforeChain = await projectAssets(chain.pid)
      let chainErr: unknown = null
      try {
        await bindBgmFromAsset(chain.runId, chainBound.id)
      } catch (e) {
        chainErr = e
      }
      const chainErrCode = chainErr instanceof WorkbenchError ? chainErr.code : 'other'
      const chainErrMsg = chainErr instanceof Error ? chainErr.message : ''
      const assetsAfterChain = await projectAssets(chain.pid)
      const chainActive = await activeBgm(chain.runId)
      const chainBoundAfter = await readAsset(chainBound.id)
      check(chainErrCode === 'bad_asset' && chainErrMsg.includes('绑定行') && chainErrMsg.includes('原始音频') && assetsAfterChain.length === assetsBeforeChain.length && chainActive.length === 1 && chainActive[0]!.id === chainBound.id && chainBoundAfter.purpose === 'bgm' && chainBoundAfter.deletedAt === null && chainBoundAfter.runId === chain.runId && JSON.stringify(paramsOf(chainBoundAfter)) === JSON.stringify(chainParamsBefore), `链式绑定：把本 run 有效绑定行当源再绑被明确拒绝且无新建行、无软删、原绑定行不变（实际 code=${chainErrCode} msg=${chainErrMsg}）`)

      const allAssets = await db.select().from(assets)
      const allById = new Map(allAssets.map((a) => [a.id, a]))
      const bgmRows = allAssets.filter((a) => a.purpose === 'bgm')
      const invalidLinks = bgmRows.filter((a) => {
        const sid = paramsOf(a)['source_asset_id']
        const src = typeof sid === 'number' && Number.isSafeInteger(sid) && sid > 0 ? allById.get(sid) : undefined
        return !src || src.purpose === 'bgm'
      })
      check(bgmRows.length >= 4 && invalidLinks.length === 0, `不变量：所有 BGM 绑定行的 params.source_asset_id 均指向 purpose !== 'bgm' 的来源资产行（绑定行 ${bgmRows.length} 条，不合法 ${invalidLinks.map((a) => `#${a.id}`).join(',') || '无'}）`)

      const entryBodies: string[] = []
      const readFnBody = (code: string, fnName: string): string | null => {
        const idx = code.search(new RegExp('function\\s+' + fnName + '\\b'))
        if (idx < 0) return null
        const pOpen = code.indexOf('(', idx)
        const args = balancedBlock(code, pOpen, '(', ')')
        if (!args) return null
        const bodyOpen = code.indexOf('{', args.end + 1)
        const body = balancedBlock(code, bodyOpen, '{', '}')
        return body ? body.body : null
      }
      const composeCode = lexSource(readFileSync(composeFile, 'utf8')).code
      for (const fn of ['bindBgmFromAsset', 'bindBgmFromUpload']) {
        const body = readFnBody(composeCode, fn)
        if (body) entryBodies.push(`${fn}:${body}`)
      }
      const smartPath = join(srcRoot, 'services', 'smart-bgm.ts').replace(/\\/g, '/')
      const smartLex = lexSource(readFileSync(smartPath, 'utf8')).code
      for (const fn of ['resolveAutoBgm', 'resolveSmartBgm', 'resolveMergeBgm']) {
        const body = readFnBody(smartLex, fn)
        if (body) entryBodies.push(`${fn}:${body}`)
      }
      const duplicated = entryBodies.filter((x) => /isBgmBindingRow|bgmBindingRowMessage|purpose\s*===?\s*['"]bgm['"]/.test(x.split(':').slice(1).join(':')))
      const kernelHasReject = !!composeHelper && /isBgmBindingRow\(source\)\s*\)\s*throw/.test(composeHelper.body)
      const kernelRejectIdx = composeHelper ? composeHelper.body.indexOf('isBgmBindingRow(source)') : -1
      const kernelSoftDeleteIdx = composeHelper ? composeHelper.body.indexOf('softDeleteBgmRows(run.id)') : -1
      check(kernelHasReject && kernelRejectIdx >= 0 && kernelSoftDeleteIdx > kernelRejectIdx && entryBodies.length >= 5 && duplicated.length === 0, `静态针：链式绑定拒绝判定只存在于 compose-config.bindBgmSlotFromAsset 内核一处（位于软删旧行之前），入口函数体无重复判定（入口体 ${entryBodies.length} 个，重复命中 ${duplicated.map((x) => x.split(':')[0]).join(',') || '无'}）`)
      const identityBody = readFnBody(composeCode, 'isBgmBindingRow') ?? ''
      const sidParserBody = readFnBody(composeCode, 'sourceAssetIdOfParams') ?? ''
      check(identityBody.includes('sourceAssetIdOfParams(') && !identityBody.includes('JSON.parse') && /purpose\s*===\s*['"]bgm['"]/.test(identityBody) && !!sidParserBody, `静态针：isBgmBindingRow 复合同文件 sourceAssetIdOfParams 回指判定（不另写 JSON 解析，不接受仅 purpose=bgm；实际函数体 ${identityBody ? '存在' : '缺失'}）`)
      void isBgmBindingRow

      // ================= 画布预检：BGM 素材指向绑定行同样拒绝 =================
      const { preflightNode } = await import('../src/services/creation/gen/preflight')
      const nowCanvas = Date.now()
      const [canvasRow] = await db.insert(canvases).values({ projectId: chain.pid, name: 'bgm-slot-canvas', viewport: '{"x":0,"y":0,"zoom":1}', createdAt: nowCanvas, updatedAt: nowCanvas }).returning()
      const mkComposeNode = async (bgmAssetId: number): Promise<number> => {
        const [row] = await db
          .insert(canvasNodes)
          .values({ canvasId: canvasRow!.id, kind: 'gen', title: '合成', spec: JSON.stringify({ genKind: 'compose', prompt: '', bgmAssetId }), createdAt: nowCanvas, updatedAt: nowCanvas })
          .returning()
        return row!.id
      }
      const preBound = await preflightNode(await mkComposeNode(chainBound.id))
      const preSource = await preflightNode(await mkComposeNode(chainTrack.id))
      check(
        preBound.problems.some((p) => p.includes('绑定行') && p.includes('原始音频')),
        `画布预检：spec.bgmAssetId 指向绑定行被拒绝（实际 ${preBound.problems.join('；') || '无问题'}）`,
      )
      check(!preSource.problems.some((p) => p.includes('绑定行')), `画布预检：spec.bgmAssetId 指向原始音频资产不触发绑定行拒绝（实际 ${preSource.problems.join('；') || '无问题'}）`)

      // ================= 身份收窄：无回指 purpose=bgm 历史行按普通音频可选可绑 =================
      const { bindBgmFromAsset: bindLegacy, isBgmBindingRow: isBindingRow, resolveBgmSourceRef, loadBgmAsset, removeBgm, bgmBindingRowMessage } = await import('../src/services/compose-config')
      const legacyNullRel = relPathOf(chain.pid, 'audio', 'legacy-user-bgm.mp3')
      writeFileSync(absPathOf(legacyNullRel), Buffer.from([0x49, 0x44, 0x33, 0x00]))
      const legacyNullInserted = await registerAsset(chain.pid, { name: 'legacy-user-bgm.mp3', kind: 'audio', purpose: 'bgm', relPath: legacyNullRel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 4, duration: 20, tags: [], params: {} })
      await db.update(assets).set({ params: null }).where(eq(assets.id, legacyNullInserted.id))
      const legacyNull = await readAsset(legacyNullInserted.id)
      const legacyEmpty = await mkAudio(chain.pid, 'legacy-empty-bgm.mp3', 20)
      await db.update(assets).set({ purpose: 'bgm' }).where(eq(assets.id, legacyEmpty.id))
      const legacyEmptyRow = await readAsset(legacyEmpty.id)
      check(isBindingRow(legacyNull) === false && isBindingRow(legacyEmptyRow) === false && isBindingRow(chainBound) === true, `身份收窄：purpose=bgm 但无合法 source_asset_id 的历史录音不是绑定行，带回指的绑定行仍是绑定行（实际 legacyNull=${isBindingRow(legacyNull)} legacyEmpty=${isBindingRow(legacyEmptyRow)} bound=${isBindingRow(chainBound)}）`)
      const legacyRef = await resolveBgmSourceRef(legacyNull)
      check(legacyRef.id === legacyNull.id && legacyRef.row?.id === legacyNull.id, `身份归一化：无回指 purpose=bgm 历史行返回自身（不再走链，实际 id=${legacyRef.id}）`)
      const legacyPre = await preflightNode(await mkComposeNode(legacyNull.id))
      check(!legacyPre.problems.some((p) => p.includes('绑定行') || p === bgmBindingRowMessage(legacyNull)), `画布预检：无回指 purpose=bgm 历史行不被错误绑定行文案拒绝（实际 ${legacyPre.problems.join('；') || '无问题'}）`)
      const legacyRunNow = Date.now()
      const [legacyRunRow] = await db
        .insert(pipelineRuns)
        .values({ projectId: chain.pid, templateKey: 'photo-montage', templateSnapshot: '{}', status: 'completed', chainKind: 'route', input: '{}', createdAt: legacyRunNow, updatedAt: legacyRunNow } as never)
        .returning()
      let legacyBind: Awaited<ReturnType<typeof bindLegacy>> | null = null
      let legacyBindErr: unknown = null
      try {
        legacyBind = await bindLegacy(legacyRunRow!.id, legacyNull.id)
      } catch (e) {
        legacyBindErr = e
      }
      check(!!legacyBind && legacyBind.id !== legacyNull.id && legacyBind.runId === legacyRunRow!.id && paramsOf(legacyBind)['source_asset_id'] === legacyNull.id, `绑定入口：无回指 purpose=bgm 历史行可被选为源建立新绑定行（实际 err=${legacyBindErr instanceof Error ? legacyBindErr.message : '无'}）`)
      const factRunNow = Date.now()
      const [factRunRow] = await db
        .insert(pipelineRuns)
        .values({ projectId: chain.pid, templateKey: 'photo-montage', templateSnapshot: '{}', status: 'completed', chainKind: 'route', input: '{}', createdAt: factRunNow, updatedAt: factRunNow } as never)
        .returning()
      const factRel = relPathOf(chain.pid, 'audio', 'legacy-fact.mp3')
      writeFileSync(absPathOf(factRel), Buffer.from([0x49, 0x44, 0x33, 0x00]))
      const factRow = await registerAsset(chain.pid, { name: 'legacy-fact.mp3', kind: 'audio', purpose: 'bgm', relPath: factRel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 4, duration: 20, tags: [], params: {}, runId: factRunRow!.id })
      const factLoaded = await loadBgmAsset(factRunRow!.id)
      check(factLoaded?.id === factRow.id && !isBindingRow(factRow), '绑定事实口径未收窄：loadBgmAsset 仍按 runId+purpose=bgm+未删 认定本 run 已有乐（即使该行无回指）')
      await removeBgm(factRunRow!.id)
      const factAfter = await readAsset(factRow.id)
      check((await loadBgmAsset(factRunRow!.id)) === null && factAfter.deletedAt !== null, '绑定事实口径未收窄：removeBgm/softDeleteBgmRows 仍软删该 run 全部有效 purpose=bgm 行（无回指行同样被软删）')
    },
  },
})
