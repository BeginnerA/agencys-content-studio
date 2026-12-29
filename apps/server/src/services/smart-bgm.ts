/**
 * 智能 BGM：混剪合成期「未手绑 BGM」时的自动补乐。
 * - auto：候选 = 项目内未删音频资产 ∪ 曲库目录（见 resolveBgmLibraryDir；只读扫描，选中才复制入项目）；
 *   授权到期是候选准入项而非排序项：填了到期日且已过的曲目一律剔出候选（过期商用是法务风险），
 *   未填与填了认不出的值（如「长期」）仍按原样可用；重合成走已绑定行的复用链，不经候选、不受影响；
 *   选曲规则收敛在 montage.pickBgm 纯函数（时长 ≥ 片长优先分档 → 档内情绪 cosine 降序 → 最近片长 → updated_at desc）；
 *   情绪来自 bgm-mood.aggregateRunMood（台词 emotionHint 聚合优先，无台词枚举命中时取显式 bgm_prompt 描述；bge-small-zh 向量），
 *   无情绪/无模型 → 退化纯时长（零 diff）。
 * - music_gen：ai-provider-kit music 端点按 prompt 生成一首（付费，用量记录）；
 *   端点未配置/生成失败/超时 → 返回 null 由调用方降级 auto 库内（绝不断链）。
 * - 绑定语义：与工作台共用槽位绑定内核（compose-config.bindBgmSlotFromAsset）——先软删本 run 旧绑定行，
 *   再以候选源音频资产新建 purpose='bgm' + runId 的绑定行（params.source_asset_id 指回源资产）；
 *   源资产行保持原 purpose/runId/deletedAt，不被改写或软删；本 run 至多 1 条有效绑定 →
 *   后续重合成经 loadBgmAsset 直接复用，不重复选曲/付费。
 * 零 diff 红线：仅模板显式映射 params.bgm_mode ∈ {auto, music_gen} 且用户未手绑时被调用——
 *   存量模板不声明 bgm_mode（桥不映射）→ 本模块不执行，BGM 路径逐字节 = 现行为。
 *   不限混剪态：短剧链（mengbao-episode v13）同样经 bgm_mode 显式 opt-in 接入智能选曲。
 */
import { existsSync, copyFileSync, statSync } from 'node:fs'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { assets, type Asset } from '../db/schema'
import { absPathOf, mimeOfExt, registerAsset, relPathOf } from './storage'
import { probeMediaDuration, resolveFfprobe } from './ffmpeg'
import { bindBgmSlotFromAsset, loadBgmAsset } from './compose-config'
import { pickBgm, scanBgmLibrary, type BgmCandidate } from '../pipeline/actions/ffmpeg-merge/montage'
import type { StepContext } from '../pipeline/context'
import { generateMusicAsset } from './music-gen'
import { embed, embeddingStatus, resolveModelName } from './embedding'
import { buildTrackMoodText, hasLicense, readBgmMeta, licenseExpiryOf, BGM_LICENSE_WARN_DAYS, type BgmMeta } from './bgm-library'
import { resolveBgmLibraryDir } from './bgm-library-admin'
import { aggregateRunMood, type RunMood } from './bgm-mood'
import { parseJsonColumn } from './json-column'

export interface SmartBgmResult { asset: Asset; autoSelected: true; source: 'library' | 'project' | 'generated' }

/** 情绪向量落位：有 mood 文本且本地 embedding 就绪才编码；否则 null（退化纯时长候选，不断链） */
async function computeMoodEmbedding(meta: BgmMeta | null): Promise<{ vec: number[] | null; model: string | null }> {
  const moodText = buildTrackMoodText(meta)
  if (!moodText) return { vec: null, model: null }
  try {
    const st = await embeddingStatus()
    if (!st.ready) return { vec: null, model: null }
    const vec = await embed(moodText)
    return { vec, model: `${await resolveModelName()}@${vec.length}` }
  } catch {
    return { vec: null, model: null }
  }
}

/** 侧车元数据 → 入库 tags / params（不含 duration/relPath 等由调用方补） */
function bgmTagsAndParams(meta: BgmMeta | null, name: string, sidecarHash: string, emb: { vec: number[] | null; model: string | null }): { tags: string[]; params: Record<string, unknown> } {
  const tags = ['bgm_library', ...new Set([...(meta?.mood ?? []), ...(meta?.style ?? [])])]
  const params: Record<string, unknown> = {
    source_file: name,
    bgm_sidecar_hash: sidecarHash || null,
    mood: meta?.mood ?? null,
    raw_moods: meta?.raw_moods ?? [],
    style: meta?.style ?? null,
    stems: meta?.stems ?? null,
    bpm: meta?.bpm ?? null,
    desc: meta?.desc ?? null,
    license: meta?.license ?? null,
    has_license: hasLicense(meta),
  }
  if (emb.vec) {
    params.moodEmbedding = emb.vec
    params.moodEmbeddingModel = emb.model
  }
  return { tags, params }
}

/** 曲库候选可解码时长（候选准入与预检统计的唯一口径）：
 *  - 已登记正时长：直接采信，不再重复探测；
 *  - 否则现场探测：读到正时长返回之，读不到返回 null（不可解码，须剔出候选——交给 ffmpeg 会在合成期打崩整步）；
 *  - ffprobe 本身不可用（三态判不了）返回 undefined：调用方按旧宽容路径保留。 */
function candidateDuration(abs: string, knownDuration?: number | null): number | null | undefined {
  if (typeof knownDuration === 'number' && knownDuration > 0) return knownDuration
  if (!resolveFfprobe()) return undefined
  return probeMediaDuration(abs)
}

/** 曲库目录文件复制入项目（source 音频行 + 时长回填 + 侧车情绪标签/向量落 params；重名幂等：同 relPath 已存在直接复用，侧车变化则刷新） */
async function importLibraryTrack(projectId: number, abs: string, name: string): Promise<Asset | null> {
  const { meta, sidecarHash } = readBgmMeta(abs, name)
  const existing = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.name, name), eq(assets.purpose, 'source'), isNull(assets.deletedAt)))
  if (existing[0]) {
    // 幂等刷新：侧车内容变化（哈希不同）→ 重算情绪向量并回写 tags/params；无变化原样复用
    const prev = parseJsonColumn<Record<string, unknown>>(existing[0].params, {})
    if (sidecarHash && prev['bgm_sidecar_hash'] !== sidecarHash) {
      const emb = await computeMoodEmbedding(meta)
      const { tags, params } = bgmTagsAndParams(meta, name, sidecarHash, emb)
      const now = Date.now()
      await db.update(assets).set({ tags: JSON.stringify(tags), params: JSON.stringify(params), updatedAt: now }).where(eq(assets.id, existing[0]!.id))
      return (await db.select().from(assets).where(eq(assets.id, existing[0]!.id)))[0]!
    }
    return existing[0]
  }
  try {
    const duration = candidateDuration(abs)
    if (duration === null) return null // 读不出正时长 → 不可解码文件：不复制、不建资产行，免得进候选后把合成打崩
    const ext = name.split('.').pop()!
    // 库内复制件与用户上传同为 source 音频（同落 source/），不为选曲另开目录
    const rel = relPathOf(projectId, 'source', `bgm-lib-${name}`)
    copyFileSync(abs, absPathOf(rel))
    const emb = await computeMoodEmbedding(meta)
    const { tags, params } = bgmTagsAndParams(meta, name, sidecarHash, emb)
    return await registerAsset(projectId, {
      name, kind: 'audio', purpose: 'source', relPath: rel, ext, mime: mimeOfExt(`.${ext}`),
      fileSize: statSync(absPathOf(rel)).size,
      duration: duration ?? undefined,
      tags, params,
    })
  } catch {
    return null // 单文件复制失败不炸链（其余候选继续）
  }
}



/** 已被其它 run 的有效 BGM 绑定行占用的源资产 id 集合（按绑定行 params.source_asset_id 反查；本 run 绑定不计入） */
async function occupiedBgmSourceIds(projectId: number, currentRunId?: number): Promise<Set<number>> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.purpose, 'bgm'), isNull(assets.deletedAt)))
  const ids = new Set<number>()
  for (const row of rows) {
    if (currentRunId !== undefined && row.runId === currentRunId) continue
    const sid = parseJsonColumn<Record<string, unknown>>(row.params, {})['source_asset_id']
    if (typeof sid === 'number' && Number.isSafeInteger(sid) && sid > 0) ids.add(sid)
  }
  return ids
}

/** 资产 params.moodEmbedding → 情绪向量（非法/缺失 → null，该候选退化为纯时长） */
function moodVecOfAsset(a: Asset): number[] | null {
  const v = parseJsonColumn<Record<string, unknown>>(a.params, {})['moodEmbedding']
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number') ? (v as number[]) : null
}

/** 候选来源描述：选曲先对来源无关的候选排序；库内曲目选中后才物化（复制入项目 + 建资产行），不把整库搬进项目。
 *  expiresDays 随候选带出（到期日距今天数，判不了为 null）：仅供选中后那行日志提示临期，不参与排序。 */
type BgmCandidateRef =
  | { origin: 'project'; asset: Asset; candidate: BgmCandidate; expiresDays: number | null }
  | { origin: 'library'; name: string; abs: string; candidate: BgmCandidate; expiresDays: number | null }

interface BgmCandidateSet { refs: BgmCandidateRef[]; unlicensed: number; expired: number }

/** 项目行的授权到期日：曲库复制件入库时把侧车 license 整块落进 params，用户上传行没这个键（视为未声明） */
function projectLicenseExpires(a: Asset): string | null {
  const lic = parseJsonColumn<Record<string, unknown>>(a.params, {})['license']
  if (!lic || typeof lic !== 'object') return null
  const v = (lic as Record<string, unknown>)['expires']
  return typeof v === 'string' ? v : null
}

/** 曲库侧候选的情绪向量：仅选曲需要（run 情绪向量存在）且 embedding 就绪时现编；缺文本/失败 → null（退化纯时长） */
async function libraryTrackMoodVec(meta: BgmMeta | null, embReady: boolean): Promise<number[] | null> {
  if (!embReady) return null
  const text = buildTrackMoodText(meta)
  if (!text) return null
  try {
    return await embed(text)
  } catch {
    return null
  }
}

/**
 * 曲库候选集合唯一装配口径（选曲与预检共用；只读，不复制、不落库）：
 * - 项目内未删、文件在盘、可解码、未被他 run 占用、授权未过期的音频资产；
 * - 曲库目录内可解码、授权未过期、且项目里尚无同名行的曲目（同名即同一身份：项目行含被占用/损坏的，库文件也不重复成候选）。
 * 库候选带负数虚拟 id（项目资产 id 恒正）；withMoodVectors=true 时现编曲库候选情绪向量（选曲路径），预检统计传 false。
 * 到期判定按同一次装配取的时刻定格，免得一轮候选跨零点算出两套结论；被剔出的过期数随集合带出（预检与日志要说清为什么变少）。
 */
async function listBgmCandidates(projectId: number, runId: number | undefined, opts: { withMoodVectors: boolean }): Promise<BgmCandidateSet> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'audio'), isNull(assets.deletedAt)))
  const occupied = await occupiedBgmSourceIds(projectId, runId)
  const now = Date.now()
  const refs: BgmCandidateRef[] = []
  let unlicensed = 0
  let expired = 0
  for (const a of rows) {
    if (a.purpose === 'bgm' || occupied.has(a.id) || !(a.runId === null || a.runId === runId) || !a.relPath) continue
    const abs = absPathOf(a.relPath)
    if (!existsSync(abs)) continue
    const dur = candidateDuration(abs, a.duration)
    if (dur === null) continue // 不可解码成员不进候选（交 ffmpeg 会在合成期打崩整步）
    const exp = licenseExpiryOf(projectLicenseExpires(a), now)
    if (exp.expired) {
      expired += 1
      continue // 授权窗口已关：不进候选，也不计入授权缺失（它是压根不能用，不是看不出来源）
    }
    refs.push({
      origin: 'project',
      asset: a,
      expiresDays: exp.days,
      candidate: { id: a.id, path: abs, durationSec: dur ?? null, updatedAt: a.updatedAt ?? a.createdAt ?? 0, moodVec: moodVecOfAsset(a) },
    })
    if (parseJsonColumn<Record<string, unknown>>(a.params, {})['has_license'] === false) unlicensed += 1
  }
  const projectNames = new Set(rows.filter((a) => a.purpose !== 'bgm').map((a) => a.name))
  let embReady = false
  if (opts.withMoodVectors) {
    try {
      embReady = (await embeddingStatus()).ready
    } catch {
      embReady = false
    }
  }
  let virtualId = 0
  for (const f of scanBgmLibrary(await resolveBgmLibraryDir())) {
    if (projectNames.has(f.name)) continue
    const dur = candidateDuration(f.abs)
    if (dur === null) continue
    const { meta } = readBgmMeta(f.abs, f.name)
    const exp = licenseExpiryOf(meta?.license?.expires, now)
    if (exp.expired) {
      expired += 1
      continue
    }
    if (!hasLicense(meta)) unlicensed += 1
    let updatedAt = 0
    try {
      updatedAt = statSync(f.abs).mtimeMs
    } catch {
      /* 扫描与 stat 之间被删：按 0 参与排序 */
    }
    refs.push({
      origin: 'library',
      name: f.name,
      abs: f.abs,
      expiresDays: exp.days,
      candidate: { id: -(++virtualId), path: f.abs, durationSec: dur ?? null, updatedAt, moodVec: await libraryTrackMoodVec(meta, embReady) },
    })
  }
  return { refs, unlicensed, expired }
}

/**
 * 曲库候选只读统计（预检用）：与 resolveAutoBgm 同一装配口径（listBgmCandidates）——
 * 项目内可解码音频资产 + 曲库目录可解码且项目尚无同名行的曲目。绝不落盘、不复制入库、不计费。
 * unlicensed 按 has_license 判据统计，仅用于确认卡授权透明度提示，不阻断（入库授权本就不是系统能代用户保证的事）。
 * expired 是已被到期闸剔出候选的曲数：候选数为 0 时预检要说清是库空还是全过期，别让用户对着满库看「曲库为空」。
 */
export async function countBgmCandidates(projectId: number, runId?: number): Promise<{ total: number; unlicensed: number; expired: number }> {
  const { refs, unlicensed, expired } = await listBgmCandidates(projectId, runId, { withMoodVectors: false })
  return { total: refs.length, unlicensed, expired }
}

/** 库内自动选曲（G4a）：0 候选/均未命中 → null（调用方 log 后按无 BGM 继续，不抛错）。
 *  先只读装配候选并排序，选中后才物化被选中的那一支（库内曲目复制入项目 + 建资产行），不再整库前置复制。
 *  mood 预聚合情绪（缺则内部计算）：情绪向量参与 pickBgm 档内排序，无情绪/无模型时退化纯时长（零 diff）。 */
export async function resolveAutoBgm(ctx: StepContext, totalSec: number, mood?: RunMood | null): Promise<SmartBgmResult | null> {
  const projectId = ctx.run.projectId
  const runMood = mood ?? await aggregateRunMood(ctx)
  const { refs, expired } = await listBgmCandidates(projectId, ctx.run.id, { withMoodVectors: runMood.vec !== null })
  const picked = pickBgm(refs.map((r) => r.candidate), totalSec, { moodVec: runMood.vec })
  if (!picked) {
    // 全库只剩过期曲目时，「候选 0 条」会被读成库是空的——把剔出原因写在同一行
    ctx.log(
      expired > 0 && refs.length === 0
        ? `智能 BGM（auto）：${expired} 条曲目授权已到期，剔出候选后无可用乐曲，按无 BGM 继续`
        : `智能 BGM（auto）：无可用候选乐曲（候选 ${refs.length} 条${expired > 0 ? `，另有 ${expired} 条已到期剔出` : ''}），按无 BGM 继续`,
    )
    return null
  }
  const ref = refs.find((r) => r.candidate.id === picked.id)!
  let row: Asset
  if (ref.origin === 'project') {
    row = ref.asset
  } else {
    const imported = await importLibraryTrack(projectId, ref.abs, ref.name)
    if (!imported) {
      ctx.log(`智能 BGM（auto）：选中曲目「${ref.name}」入库失败，按无 BGM 继续`)
      return null
    }
    row = imported
  }
  const bound = await bindBgmSlotFromAsset(ctx.run, row)
  // 临期不阻断（还在授权期内），但把剩几天写进选曲日志：换曲的窗口就在这条线上，别到成片上线后才发现
  const soon = ref.expiresDays !== null && ref.expiresDays <= BGM_LICENSE_WARN_DAYS ? `，授权剩 ${ref.expiresDays} 天` : ''
  ctx.log(`智能 BGM（auto）：选中 asset#${bound.id}（${bound.name}，${picked.durationSec ?? '?'}s / 片长 ${totalSec}s${runMood.text ? `，情绪「${runMood.text}」` : ''}${soon}）已绑定本 run`)
  let inLibrary = false
  try {
    inLibrary = (JSON.parse(row.tags ?? '[]') as unknown[]).includes('bgm_library')
  } catch { /* 脏 tags 宽容非库内 */ }
  return { asset: bound, autoSelected: true, source: inLibrary ? 'library' : 'project' }
}

/** 智能 BGM 总入口：music_gen 先试生成（付费可见），失败/未配置 → 降级库内 auto。
 *  生乐实例沿用当前默认（端点快照不再被执行期钉住，确认链退场后无已批准实例可传）。 */
export async function resolveSmartBgm(ctx: StepContext, mode: 'auto' | 'music_gen', totalSec: number, prompt: string, mood?: RunMood | null): Promise<SmartBgmResult | null> {
  if (mode === 'music_gen') {
    const asset = await generateMusicAsset(ctx, prompt)
    if (asset) {
      const bound = await bindBgmSlotFromAsset(ctx.run, asset)
      ctx.log(`AI 生成 BGM 完成：asset#${bound.id}（${bound.duration ?? '?'}s）已绑定本 run`)
      return { asset: bound, autoSelected: true, source: 'generated' }
    }
    ctx.log('AI 生成 BGM 未成行（端点未配置/失败/超时），已降级库内自动选曲')
  }
  return resolveAutoBgm(ctx, totalSec, mood)
}

/**
 * 合成期 BGM 总解析（自 ffmpeg-merge/index.ts 拆出：≤800 行红线，行为零变更）：
 * run 级直查已绑定的 BGM 资产；未手绑且模板显式映射 bgm_mode ∈ {auto, music_gen} → 智能补乐
 * （库内自动选曲 / AI 生乐，生乐失败降级库内），选中绑定后回落既有 bgmPath 链。
 * 混剪（photo-montage v2）与短剧（mengbao-episode v13）同源能力。
 * 存量模板不映射 bgm_mode → 智能块不执行，BGM 路径逐字节 = 现行为。
 */
export async function resolveMergeBgm(opts: {
  ctx: StepContext
  params: Record<string, unknown>
  total: number
}): Promise<{ asset: Asset | null; path: string | null; autoSelected: boolean }> {
  const { ctx, params } = opts
  let asset: Asset | null = await loadBgmAsset(ctx.run.id)
  let autoSelected = false
  let path: string | null = null
  if (asset) {
    if (asset.relPath && existsSync(absPathOf(asset.relPath))) path = absPathOf(asset.relPath)
    else ctx.log(`BGM 资产 #${asset.id} 文件缺失，已跳过混音`)
  }
  // 智能 BGM：未手绑且模板显式映射 bgm_mode 时自动补乐（auto 库内选曲 / music_gen 先 AI 生成再降级）
  const bgmModeRaw = typeof params['bgm_mode'] === 'string' ? String(params['bgm_mode']).trim() : ''
  if (!asset && (bgmModeRaw === 'auto' || bgmModeRaw === 'music_gen')) {
    // 情绪源：台词 emotionHint 聚合优先；无台词枚举命中时退到显式 bgm_prompt 描述
    // （留空不注入默认文案——否则无输入相册都会被强行打情绪，破坏现状逐字节零 diff）
    const rawPrompt = typeof params['bgm_prompt'] === 'string' ? params['bgm_prompt'].trim() : ''
    const runMood = await aggregateRunMood(ctx, rawPrompt)
    const promptText = rawPrompt || (runMood.text ? `适合「${runMood.text}」的器乐背景音乐，无人声为主` : '温暖抒情的背景音乐，器乐为主，适合相册视频')
    const smart = await resolveSmartBgm(ctx, bgmModeRaw as 'auto' | 'music_gen', opts.total, promptText, runMood)
    if (smart) {
      asset = smart.asset
      path = smart.asset.relPath ? absPathOf(smart.asset.relPath) : null
      autoSelected = true
    }
  }
  return { asset, path, autoSelected }
}
