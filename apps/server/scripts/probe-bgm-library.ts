/**
 * 正版曲库入库规范探针（bgm-library 侧车解析 + smart-bgm.importLibraryTrack 落 tags/params）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-bgm-library.ts [--section=pure|live]
 *
 * 隔离策略：isolatedEnv('bgmlib') 一次性临时目录（独立 studio.db + workspace），必须先于任何 src 动态 import。
 * live 节设 MONTAGE_BGM_DIR 为临时曲库目录（ffmpeg 生成的真实 mp3），经 resolveAutoBgm 触发入库，断言：
 * 选曲只物化被选中的一支（不再整库前置复制）、不可解码文件被候选准入拒绝且预检候选数同口径不计、
 * 侧车字段落 tags/params、缺侧车向后兼容、文件名正则兜底、授权溯源可见、幂等哈希，以及红线：
 * 授权已到期的曲目一律不进候选（选曲与预检同口径，剔出数单独带出、全库过期时日志点名到期），
 * 情绪向量落 params.moodEmbedding（模型就绪时）而 assets.embedding 列恒 null（防污染文本召回）。零网络（禁网桩）。
 * pure 节还静态扫服务端全部 .ts 的 relPathOf 调用点：第二参传归档目录名（audio/video/images…）时会被
 * purposeSubDir 当作未登记 purpose 静默落到 source/，落点与行归属不符且无人报错——带目录集与扫描面两道哨兵防零命中假绿。
 * pure 节的到期判定另有一枚跨应用一致性针：服务端选曲闸与维护页卡片各写一份（工作区无共享包），
 * 两侧必须对同一批取值给出同样的过期结论与剩余天数，阈值常量同值——改一侧不改另一侧即红。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createProbeScratchDir, isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('bgmlib')

const SECTIONS = ['pure', 'live'] as const

/** 服务端 .ts 源码清单（写入路径参数契约静态扫的扫描面） */
function serverSources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) serverSources(p, out)
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-bgm-library')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'BGM-LIBRARY',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成（零真实执行）')
  },
  runners: {
    // ================= pure：词表 + 侧车/文件名解析（零 fs/DB/模型） =================
    pure: async () => {
      const lib = await import('../src/services/bgm-library')
      const { BGM_MOODS, BGM_STYLES, BGM_STEMS, canonicalizeMood, parseBgmSidecarJson, metaFromFilename, bgmSidecarPath, buildTrackMoodText, hasLicense } = lib

      // —— 词表常量 ——
      check(BGM_MOODS.includes('紧张') && BGM_MOODS.length === 10, '情绪枚举齐全（含紧张，10 项）')
      check(BGM_STYLES.includes('钢琴') && (BGM_STEMS as readonly string[]).includes('instrumental'), '风格/分轨枚举含预期成员')

      // —— canonicalizeMood：枚举命中 / 同义词映射 / 未命中 null ——
      check(canonicalizeMood('紧张') === '紧张', '情绪词命中枚举原样返回')
      check(canonicalizeMood('急迫') === '紧张' && canonicalizeMood('tense') === '紧张', '同义词（中/英）归一到枚举')
      check(canonicalizeMood('从未收录词') === null && canonicalizeMood('') === null, '未命中/空 → null')

      // —— parseBgmSidecarJson：完整侧车 ——
      const full = parseBgmSidecarJson(JSON.stringify({ mood: '紧张,反转', style: ['电子'], stems: 'instrumental', bpm: 90, desc: '追逐戏', license: { source: '曲多多', order_id: 'o-1', scope: 'commercial', expires: '2030-01-01' } }))
      check(!!full && JSON.stringify(full.mood) === JSON.stringify(['紧张', '反转']) && JSON.stringify(full.style) === JSON.stringify(['电子']), '完整侧车：mood 多值归一 + style 数组')
      check(full!.stems === 'instrumental' && full!.bpm === 90 && full!.license?.source === '曲多多' && full!.license?.order_id === 'o-1', '完整侧车：stems/bpm/license 溯源落位')
      // 非枚举情绪保留在 raw_moods、被过滤出 mood
      const partial = parseBgmSidecarJson(JSON.stringify({ mood: '紧张,抽象蓝' }))
      check(partial!.mood.join(',') === '紧张' && partial!.raw_moods.includes('抽象蓝'), '非枚举情绪原样入 raw_moods、mood 仅收枚举')
      // 空壳/非法 → null
      check(parseBgmSidecarJson('{}') === null, '空壳侧车 → null（视作无）')
      check(parseBgmSidecarJson('not json') === null && parseBgmSidecarJson('') === null && parseBgmSidecarJson(null) === null, '非法/空侧车 → null（回退文件名兜底）')
      // 非法 stems → null 字段但整体仍有效（有 mood 信号）
      const badStem = parseBgmSidecarJson(JSON.stringify({ mood: '温情', stems: 'drums' }))
      check(badStem!.stems === null && badStem!.mood.join(',') === '温情', '非法 stems 归 null 不影响其余字段')

      // —— metaFromFilename：文件名内联提示兜底 ——
      const fn = metaFromFilename('bgm-01[mood=紧张,反转|style=电子].mp3')
      check(!!fn && JSON.stringify(fn.mood) === JSON.stringify(['紧张', '反转']) && fn.style.join(',') === '电子', '文件名 [mood=..|style=..] 正则兜底解析')
      check(metaFromFilename('no-here.mp3') === null && metaFromFilename('track[notes=x].mp3') === null, '无内联提示/无 mood|style 段 → null')

      // —— bgmSidecarPath ——
      check(bgmSidecarPath(join('a', 'b', 'track.mp3')) === join('a', 'b', 'track.bgm.json'), '侧车路径 = 同名同目录 *.bgm.json')

      // —— buildTrackMoodText（embedding 输入文本） ——
      const txt = buildTrackMoodText(full)
      check(!!txt && txt!.includes('紧张') && txt!.includes('电子') && txt!.includes('情绪'), 'moodText 汇情绪+风格+desc')
      check(buildTrackMoodText(null) === null, '无 meta → moodText null')
      check(buildTrackMoodText({ mood: [], raw_moods: [], style: [], raw_styles: [], stems: null, bpm: null, desc: '仅有描述', license: null }) === '仅有描述', '无情绪/风格但含 desc → desc 文本')

      // —— hasLicense ——
      check(hasLicense(full) === true && hasLicense(null) === false, 'license.source 存在与否决定授权溯源可见')
      check(hasLicense({ mood: [], raw_moods: [], style: [], raw_styles: [], stems: null, bpm: null, desc: null, license: { source: '', order_id: null, scope: null, expires: null } }) === false, 'license.source 空串视为无溯源')

      // —— 授权到期判定（选曲闸的唯一口径；固定时钟 2026-12-29 23:59 本地）——
      const { licenseExpiryOf, BGM_LICENSE_WARN_DAYS } = lib
      const CLK = new Date(2026, 11, 29, 23, 59, 0).getTime()
      const none = licenseExpiryOf(null, CLK)
      const blank = licenseExpiryOf('   ', CLK)
      check(none.expired === false && none.days === null && blank.days === null, '未填到期日 → 不过期、无可算天数（缺溯源只是看不见，不是不能用）')
      const far = licenseExpiryOf('2027-06-30', CLK)
      check(far.expired === false && far.days === 183, `远日到期按日历天算出剩余天数（实际 ${far.days}）`)
      const today = licenseExpiryOf('2026-12-29', CLK)
      check(today.expired === false && today.days === 0, '当天到期算临期不算过期（授权窗口按自然日收）')
      const past = licenseExpiryOf('2026-12-28', CLK)
      check(past.expired === true && past.days === -1, `昨天到期即已过期（实际 expired=${past.expired} days=${past.days}）`)
      const leap = licenseExpiryOf('2028-02-29', CLK)
      check(leap.expired === false && leap.days !== null && leap.days > 0, `闰日仍认得（days=${leap.days}）`)
      const freeText = licenseExpiryOf('长期', CLK)
      check(freeText.expired === false && freeText.days === null, '「长期」这类自由文本判不了 → 当未声明放行，不当过期')
      const bogus = licenseExpiryOf('2027-02-31', CLK)
      const badMonth = licenseExpiryOf('2026-13-01', CLK)
      check(bogus.expired === false && bogus.days === null && badMonth.days === null, '不存在的日期（2 月 31 日 / 13 月）判不了 → 不误剔（Date.UTC 会顺延，靠回读拦住）')
      const dayStart = new Date(2026, 11, 29, 0, 5, 0).getTime()
      check(licenseExpiryOf('2026-12-29', dayStart).days === 0, '同一天内不同时刻判定一致（按日历天不按毫秒差）')
      check(BGM_LICENSE_WARN_DAYS === 30, `临期阈值在册（${BGM_LICENSE_WARN_DAYS} 天）`)
      // 服务端选曲闸与维护页卡片是两份实现（无共享包），逐档对钉：两侧对同一批取值必须给出同一结论
      const webExpiry = await import('../../web/src/lib/bgm-expiry')
      check(webExpiry.BGM_EXPIRY_WARN_DAYS === BGM_LICENSE_WARN_DAYS, `临期阈值两侧同值（服务端 ${BGM_LICENSE_WARN_DAYS} / 卡片 ${webExpiry.BGM_EXPIRY_WARN_DAYS}）`)
      const agreeTable = ['2027-06-30', '2026-12-29', '2026-12-28', '2026-01-01', '长期', '2027-02-31', '', null] as const
      const disagree: string[] = []
      for (const raw of agreeTable) {
        const srv = licenseExpiryOf(raw, CLK)
        const card = webExpiry.bgmExpiryOf(raw, CLK)
        if (srv.expired !== (card?.tone === 'bad')) disagree.push(`${raw ?? 'null'} 过期判定不一致`)
        if (srv.days !== (card?.days ?? null)) disagree.push(`${raw ?? 'null'} 剩余天数不一致（${srv.days} vs ${card?.days ?? null}）`)
      }
      check(disagree.length === 0, `到期判定两侧逐档一致（9 个取值）：${disagree.join(' | ') || '无分歧'}`)

      // —— 写入路径参数契约：relPathOf 第二参是 purpose，传目录名会被静默归到 source/ ——
      const storageSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/storage.ts'), 'utf8')
      const subDirBody = storageSrc.match(/export function purposeSubDir[\s\S]*?\n\}/)?.[0] ?? ''
      const dirs = [...new Set([...subDirBody.matchAll(/return '([^']+)'/g)].map((m) => m[1]!))]
      check(dirs.length >= 5, `purposeSubDir 归档目录集已读到（${dirs.length} 个：${dirs.join('/') || '空'}）`)
      // 'source' 既是目录名也是合法 purpose 取值（用户上传即此值），其余目录名一律不得出现在参数位
      const dirNamesNotPurposes = new Set(dirs.filter((d) => d !== 'source'))
      const srcFiles = serverSources(join(REPO_ROOT, 'apps/server/src'))
      check(srcFiles.length > 300, `静态扫扫描面非空（服务端 ${srcFiles.length} 枚 .ts）`)
      const misplaced: string[] = []
      for (const f of srcFiles) {
        const lines = readFileSync(f, 'utf8').split(/\r?\n/)
        lines.forEach((ln, i) => {
          for (const m of ln.matchAll(/relPathOf\(\s*[^,)]+,\s*(['"])([^'"]+)\1/g)) {
            if (dirNamesNotPurposes.has(m[2]!)) misplaced.push(`${f.slice(REPO_ROOT.length + 1)}:${i + 1} 传了 ${m[2]}`)
          }
        })
      }
      check(misplaced.length === 0, `无调用点把目录名当 purpose 传给 relPathOf（否则文件静默落 source/）：${misplaced.join(' | ') || '零命中'}`)
    },

    // ================= live：importLibraryTrack 落库（经 resolveAutoBgm 触发，零网络） =================
    live: async () => {
      const { db } = await import('../src/db')
      const { projects, pipelineRuns, assets } = await import('../src/db/schema')
      const { eq, and, isNull } = await import('drizzle-orm')
      const { ensureProjectDirs, purposeSubDir } = await import('../src/services/storage')
      const { resolveAutoBgm, countBgmCandidates } = await import('../src/services/smart-bgm')
      const { resolveFfmpeg } = await import('../src/services/ffmpeg')
      const { readBgmMeta } = await import('../src/services/bgm-library')
      const { embeddingStatus } = await import('../src/services/embedding')

      // 禁网桩：入库/选曲链绝不经外网（embedding 未就绪时 computeMoodEmbedding 直接返回 null）
      const fetchBak = globalThis.fetch
      const libScratch = createProbeScratchDir('bgmlib-dir')
      globalThis.fetch = (async () => {
        throw new Error('BGM 入库链禁网（零付费红线）')
      }) as typeof fetch
      try {
        const ffmpeg = resolveFfmpeg()
        if (!ffmpeg) throw new Error('探针需要可用 ffmpeg 生成真实可解码测试曲')
        const writeTrack = (dir: string, fileName: string, sidecar?: string): string => {
          mkdirSync(dir, { recursive: true })
          const abs = join(dir, fileName)
          // 用真可解码音频（可读出正时长）做夹具：不可解码文件会被候选准入直接拒绝，测不到侧车/入库链
          const r = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-c:a', 'libmp3lame', '-b:a', '48k', abs], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
          if (r.status !== 0) throw new Error(`生成探针曲失败：${(r.stderr ?? '').slice(-200)}`)
          if (sidecar) writeFileSync(abs.replace(/\.mp3$/, '.bgm.json'), sidecar, 'utf8')
          return abs
        }
        const mkProject = async (name: string): Promise<number> => {
          const [p] = await db.insert(projects).values({ name, genre: 'other', templateKey: 'photo-montage', status: 'active', settings: '{}', tags: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning()
          ensureProjectDirs(p!.id)
          return p!.id
        }
        const mkCtx = async (pid: number): Promise<{ ctx: never; runId: number }> => {
          const [run] = await db
            .insert(pipelineRuns)
            .values({ chainKind: 'route', projectId: pid, templateKey: 'photo-montage', templateSnapshot: '{}', status: 'running', input: '{}', createdAt: Date.now(), updatedAt: Date.now() } as never)
            .returning()
          return { ctx: { run: { id: run!.id, projectId: pid }, log: () => {} } as never, runId: run!.id }
        }
        const audioRows = async (pid: number) =>
          db
            .select()
            .from(assets)
            .where(and(eq(assets.projectId, pid), eq(assets.kind, 'audio')))
        const findByName = async (pid: number, name: string) =>
          (
            await db
              .select()
              .from(assets)
              .where(and(eq(assets.projectId, pid), eq(assets.name, name)))
          )[0]

        // —— 多曲库：选曲只物化被选中的那一支（不再整库前置复制）；坏文件不计数不入库 ——
        const multiDir = join(libScratch.dir, 'multi')
        writeTrack(multiDir, 'tense.mp3', JSON.stringify({ mood: '紧张', style: ['管弦'], stems: 'instrumental', license: { source: '曲多多', order_id: 'o-9', scope: 'commercial' } }))
        writeTrack(multiDir, 'plain.mp3') // 无侧车无提示 → 纯时长候选（向后兼容）
        // 文件名内联提示兜底（无侧车文件）：Windows 文件名禁用 `|`，用无管道形式仍触发 metaFromFilename 的 mood= 解析
        writeTrack(multiDir, 'epic[mood=燃].mp3')
        // 不可解码的坏文件：候选准入必须拒绝（不复制/不建资产行/不计入预检候选数）
        writeFileSync(join(multiDir, 'broken.mp3'), Buffer.from([0x49, 0x44, 0x33, 0x00, 0x00]))
        process.env.MONTAGE_BGM_DIR = multiDir

        const pidMulti = await mkProject('bgmlib-multi')
        const { ctx: ctxMulti, runId: multiRunId } = await mkCtx(pidMulti)
        await resolveAutoBgm(ctxMulti, 20)
        const multiRows = await audioRows(pidMulti)
        check(multiRows.filter((a) => a.purpose === 'source').length === 1 && multiRows.length === 2, `选曲只物化被选中的一支（源曲 1 + 绑定行 1 = 2 条音频资产，实际 ${multiRows.length}）`)
        check(!(await findByName(pidMulti, 'broken.mp3')), '不可解码文件被候选准入拒绝：不复制、不建资产行')
        // 预检与选曲共用同一口径：坏文件不计；已被项目行代表的同名曲目不重复计数
        const pidCount = await mkProject('bgmlib-count')
        const cntFresh = await countBgmCandidates(pidCount)
        check(cntFresh.total === 3, `预检候选数与可解码曲库一致（3 首有效、坏文件不计，实际 ${cntFresh.total}）`)
        const cntAfter = await countBgmCandidates(pidMulti, multiRunId)
        check(cntAfter.total === 3, `同名库曲已被项目行代表时不重复计数（本 run 视角 1 项目行 + 2 库曲 = 3，实际 ${cntAfter.total}）`)

        // —— 授权到期闸（选曲与预检同一装配口径）：过期曲不进候选、不被物化，判不了的仍可用 ——
        const capture = async (pid: number) => {
          const c = await mkCtx(pid)
          const lines: string[] = []
          ;(c.ctx as unknown as { log: (m: string) => void }).log = (m: string) => {
            lines.push(String(m))
          }
          return { ctx: c.ctx, lines }
        }
        const dstr = (offsetDays: number): string => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10)
        const expiryDir = join(libScratch.dir, 'expiry')
        // 夹具顺序有讲究：先写可用那支、后写过期的那支——两支时长/情绪全同，排序末位按 updated_at desc，
        // 到期闸一撤，被选中的就会是后写的 gone.mp3（这条断言才有牙，不是靠夹具碰巧选错）
        writeTrack(expiryDir, 'kept.mp3', JSON.stringify({ mood: '紧张', license: { source: '曲多多', scope: 'commercial', expires: dstr(120) } }))
        writeTrack(expiryDir, 'gone.mp3', JSON.stringify({ mood: '紧张', license: { source: '曲多多', scope: 'commercial', expires: dstr(-3) } }))
        process.env.MONTAGE_BGM_DIR = expiryDir
        const pidExp = await mkProject('bgmlib-expiry')
        const cntExp = await countBgmCandidates(pidExp)
        check(cntExp.total === 1 && cntExp.expired === 1, `已到期那支被剔出候选并单独计数（候选 ${cntExp.total}、到期剔出 ${cntExp.expired}，期望 1/1）`)
        const { ctx: ctxExp, lines: expLines } = await capture(pidExp)
        const pickedExp = await resolveAutoBgm(ctxExp, 20)
        check(!!pickedExp && pickedExp.asset.name === 'kept.mp3', `两支同分时选中未过期那支（实际 ${pickedExp?.asset.name ?? '无'}）`)
        check(!(await findByName(pidExp, 'gone.mp3')), '已到期曲目未被物化入项目（不复制、不建资产行）')
        check(expLines.length > 0 && !expLines.some((m) => m.includes('gone.mp3')), '整条选曲日志都没提过过期那支（不入库也不留痕）')

        // 全库只剩过期曲：报「无可用候选」要说清是到期不是空库
        const allGoneDir = join(libScratch.dir, 'all-gone')
        writeTrack(allGoneDir, 'gone-only.mp3', JSON.stringify({ license: { source: '曲多多', expires: dstr(-1) } }))
        process.env.MONTAGE_BGM_DIR = allGoneDir
        const pidGone = await mkProject('bgmlib-all-gone')
        const { ctx: ctxGone, lines: goneLines } = await capture(pidGone)
        const goneRes = await resolveAutoBgm(ctxGone, 20)
        check(goneRes === null, '全库仅一支已到期 → 不选曲（按无 BGM 继续）')
        check(
          goneLines.some((m) => m.includes('到期') && m.includes('无可用乐曲')),
          `日志点名到期而非只报无候选：${goneLines.join(' / ') || '无日志'}`,
        )

        // 临期不阻断，但选中那行要带剩余天数（换曲窗口在这条线上）
        const soonDir = join(libScratch.dir, 'soon')
        writeTrack(soonDir, 'soon.mp3', JSON.stringify({ license: { source: '曲多多', expires: dstr(5) } }))
        process.env.MONTAGE_BGM_DIR = soonDir
        const pidSoon = await mkProject('bgmlib-soon')
        const { ctx: ctxSoon, lines: soonLines } = await capture(pidSoon)
        const soonRes = await resolveAutoBgm(ctxSoon, 20)
        check(!!soonRes && soonRes.asset.name === 'soon.mp3', '临期（还剩几天）仍在授权期内，照常可选')
        check(
          soonLines.some((m) => /授权剩 \d+ 天/.test(m)),
          `选中临期曲时日志带剩余天数：${soonLines.join(' / ') || '无日志'}`,
        )

        // 「长期」这类判不了的取值绝不误剔（误剔等于替用户删曲库，且全程无报错）
        const openDir = join(libScratch.dir, 'open-ended')
        writeTrack(openDir, 'open-ended.mp3', JSON.stringify({ license: { source: '自购', expires: '长期' } }))
        process.env.MONTAGE_BGM_DIR = openDir
        const pidOpen = await mkProject('bgmlib-open')
        const cntOpen = await countBgmCandidates(pidOpen)
        check(cntOpen.total === 1 && cntOpen.expired === 0, `到期日写成「长期」仍计入候选（候选 ${cntOpen.total}、剔出 ${cntOpen.expired}）`)

        // —— 单曲库逐形状：经 resolveAutoBgm 触发入库（只此一支，必被选中）——
        const libTense = join(libScratch.dir, 'one-tense')
        writeTrack(libTense, 'tense.mp3', JSON.stringify({ mood: '紧张', style: ['管弦'], stems: 'instrumental', license: { source: '曲多多', order_id: 'o-9', scope: 'commercial' } }))
        process.env.MONTAGE_BGM_DIR = libTense
        const pidTense = await mkProject('bgmlib-tense')
        const { ctx: ctxTense, runId: runTense } = await mkCtx(pidTense)
        await resolveAutoBgm(ctxTense, 20)
        const tense = await findByName(pidTense, 'tense.mp3')
        check(!!tense, '带侧车曲已入库（copyFileSync + registerAsset）')
        // 落点归档目录由行自身 purpose 推导：曲库复制件是 source 音频，与用户上传同处 source/，不为选曲另开目录
        const tenseDirSeg = (tense!.relPath ?? '').split(/[\\/]/).filter(Boolean)[1] ?? ''
        check(tenseDirSeg === purposeSubDir(tense!.purpose), `库内复制件落点目录 = 该行 purpose 的归档目录（${tenseDirSeg || '空'} ← ${tense!.purpose}）`)
        const tenseTags = JSON.parse(tense!.tags ?? '[]') as string[]
        check(tenseTags.includes('bgm_library') && tenseTags.includes('紧张') && tenseTags.includes('管弦'), 'tags：bgm_library + 情绪 + 风格')
        const tp = JSON.parse(tense!.params ?? '{}') as Record<string, any>
        check(JSON.stringify(tp.mood) === JSON.stringify(['紧张']) && tp.stems === 'instrumental' && tp.license?.source === '曲多多', 'params：mood/stems/license 溯源落位')
        check(tp.has_license === true && typeof tp.bgm_sidecar_hash === 'string' && tp.bgm_sidecar_hash.length === 16, 'params：has_license 可见 + 侧车哈希（幂等重算锚点）')
        // —— 绑定不变量：本 run 有效 bgm 行 ≤1 ——
        const bound = await db
          .select()
          .from(assets)
          .where(and(eq(assets.runId, runTense), eq(assets.purpose, 'bgm'), isNull(assets.deletedAt)))
        check(bound.length <= 1, `每 run 有效 bgm 行至多 1 条（实际 ${bound.length}）`)

        const libPlain = join(libScratch.dir, 'one-plain')
        writeTrack(libPlain, 'plain.mp3')
        process.env.MONTAGE_BGM_DIR = libPlain
        const pidPlain = await mkProject('bgmlib-plain')
        await resolveAutoBgm((await mkCtx(pidPlain)).ctx, 20)
        const plain = await findByName(pidPlain, 'plain.mp3')
        check(!!plain, '无侧车曲经选曲入库')
        const pp = JSON.parse(plain!.params ?? '{}') as Record<string, any>
        check(JSON.parse(plain!.tags ?? '[]').join(',') === 'bgm_library', '无侧车无提示：tags 仅 bgm_library（纯时长候选）')
        check(pp.mood === null && pp.has_license === false && pp.bgm_sidecar_hash === null, '无侧车：mood null / 无溯源 / 无哈希（逐字节兼容现网）')

        const libEpic = join(libScratch.dir, 'one-epic')
        writeTrack(libEpic, 'epic[mood=燃].mp3')
        process.env.MONTAGE_BGM_DIR = libEpic
        const pidEpic = await mkProject('bgmlib-epic')
        await resolveAutoBgm((await mkCtx(pidEpic)).ctx, 20)
        const epic = await findByName(pidEpic, 'epic[mood=燃].mp3')
        check(!!epic, '文件名内联提示曲经选曲入库')
        const ep = JSON.parse(epic!.params ?? '{}') as Record<string, any>
        check(JSON.stringify(ep.mood) === JSON.stringify(['燃']) && ep.bgm_sidecar_hash === null, '文件名内联提示兜底解析（无侧车哈希）')

        // —— 纯坏库：无可用候选 → null，不落任何资产行（调用方按无 BGM 继续）——
        const libBroken = join(libScratch.dir, 'one-broken')
        mkdirSync(libBroken, { recursive: true })
        writeFileSync(join(libBroken, 'broken.mp3'), Buffer.from([0x49, 0x44, 0x33, 0x00, 0x00]))
        process.env.MONTAGE_BGM_DIR = libBroken
        const pidBroken = await mkProject('bgmlib-broken')
        const pickedBroken = await resolveAutoBgm((await mkCtx(pidBroken)).ctx, 20)
        check(pickedBroken === null && (await audioRows(pidBroken)).length === 0, '纯坏库：无可用候选返回 null 且不落任何资产行（不把合成打崩）')

        // —— 红线：情绪向量落 params，不污染 assets.embedding 列 ——
        const embReady = (await embeddingStatus()).ready
        check(tense!.embedding === null && plain!.embedding === null && epic!.embedding === null, '红线：所有入库曲 assets.embedding 列恒 null（防污染文本召回）')
        if (embReady) {
          check(Array.isArray(tp.moodEmbedding) && tp.moodEmbedding.every((x: unknown) => typeof x === 'number') && typeof tp.moodEmbeddingModel === 'string', '模型就绪：情绪向量落 params.moodEmbedding + model@dims 标识')
        } else {
          check(tp.moodEmbedding === undefined, '模型未就绪：不写 moodEmbedding（退化纯时长候选，不断链）')
        }

        // —— readBgmMeta 幂等哈希：同内容同哈希，改侧车哈希变 ——
        const absTense = join(libTense, 'tense.mp3')
        const h1 = readBgmMeta(absTense, 'tense.mp3').sidecarHash
        const h1b = readBgmMeta(absTense, 'tense.mp3').sidecarHash
        writeFileSync(join(libTense, 'tense.bgm.json'), JSON.stringify({ mood: '悬疑' }), 'utf8')
        const h2 = readBgmMeta(absTense, 'tense.mp3').sidecarHash
        check(h1 === h1b && h1.length === 16, '幂等：同侧车内容 → 同哈希')
        check(h2 !== h1, '侧车变更 → 哈希变化（触发 embedding 重算）')
        check(readBgmMeta(join(libPlain, 'plain.mp3'), 'plain.mp3').sidecarHash === '', '无侧车文件 → 哈希空串')
      } finally {
        globalThis.fetch = fetchBak
        delete process.env.MONTAGE_BGM_DIR
        libScratch.release()
      }
    },
  },
})
