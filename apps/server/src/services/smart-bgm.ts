/**
 * 智能 BGM：混剪合成期「未手绑 BGM」时的自动补乐。
 * - auto：候选 = 项目内未删音频资产（含库复制行）∪ MONTAGE_BGM_DIR 曲库目录（首用复制入项目）；
 *   选曲规则收敛在 montage.pickBgm 纯函数（时长 ≥ 片长优先分档 → 档内情绪 cosine 降序 → 最近片长 → updated_at desc）；
 *   情绪来自 bgm-mood.aggregateRunMood（台词 emotionHint 聚合 + bge-small-zh 向量），无情绪/无模型 → 退化纯时长（零 diff）。
 * - music_gen：ai-provider-kit music 端点按 prompt 生成一首（付费，用量记录）；
 *   端点未配置/生成失败/超时 → 返回 null 由调用方降级 auto 库内（绝不断链）。
 * - 绑定语义：与工作台共用槽位绑定内核（compose-config.bindBgmSlotFromAsset）——先软删本 run 旧绑定行，
 *   再以候选源音频资产新建 purpose='bgm' + runId 的绑定行（params.source_asset_id 指回源资产）；
 *   源资产行保持原 purpose/runId/deletedAt，不被改写或软删；本 run 至多 1 条有效绑定 →
 *   后续重合成经 loadBgmAsset 直接复用，不重复选曲/付费。
 * 零 diff 红线：仅模板显式映射 params.bgm_mode ∈ {auto, music_gen}、非严格且用户未手绑时被调用——
 *   存量模板不声明 bgm_mode（桥不映射）→ 本模块不执行，BGM 路径逐字节 = 现行为。
 *   不限混剪态：短剧链（mengbao-episode v13）同样经 bgm_mode 显式 opt-in 接入智能选曲。
 */
import { existsSync, copyFileSync, statSync } from 'node:fs'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { assets, type Asset } from '../db/schema'
import { absPathOf, registerAsset, relPathOf } from './storage'
import { probeMediaDuration } from './ffmpeg'
import { bindBgmSlotFromAsset, loadBgmAsset, loadAssetById } from './compose-config'
import { pickBgm, scanBgmLibrary, type BgmCandidate } from '../pipeline/actions/ffmpeg-merge/montage'
import type { StepContext } from '../pipeline/context'
import { generateMusicAsset } from './music-gen'
import { embed, embeddingStatus, resolveModelName } from './embedding'
import { buildTrackMoodText, hasLicense, readBgmMeta, type BgmMeta } from './bgm-library'
import { aggregateRunMood, type RunMood } from './bgm-mood'
import type { EndpointSnapshot } from './creation-chat/recipe'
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
    const ext = name.split('.').pop()!
    const rel = relPathOf(projectId, 'audio', `bgm-lib-${name}`)
    copyFileSync(abs, absPathOf(rel))
    const emb = await computeMoodEmbedding(meta)
    const { tags, params } = bgmTagsAndParams(meta, name, sidecarHash, emb)
    return await registerAsset(projectId, {
      name, kind: 'audio', purpose: 'source', relPath: rel, ext, mime: 'audio/mpeg',
      fileSize: statSync(absPathOf(rel)).size,
      duration: probeMediaDuration(absPathOf(rel)) ?? undefined,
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

/**
 * 曲库候选只读统计（预检用）：口径与 resolveAutoBgm 候选同源——项目内未删且文件在盘的音频资产
 * （未绑 run 或绑本 run）+ MONTAGE_BGM_DIR 目录文件数。与选曲不同的是绝不落盘、不复制入库、不计费：
 * 预检是只读面，不能为了「统计」把曲库搬进项目。unlicensed 按 has_license 判据统计，仅用于确认卡
 * 授权透明度提示，不阻断（入库授权本就不是系统能代用户保证的事）。
 */
export async function countBgmCandidates(projectId: number, runId?: number): Promise<{ total: number; unlicensed: number }> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'audio'), isNull(assets.deletedAt)))
  const occupied = await occupiedBgmSourceIds(projectId, runId)
  const usable = rows.filter((a) => a.purpose !== 'bgm' && !occupied.has(a.id) && (a.runId === null || a.runId === runId) && a.relPath && existsSync(absPathOf(a.relPath)))
  let unlicensed = usable.filter((a) => parseJsonColumn<Record<string, unknown>>(a.params, {})['has_license'] === false).length
  const libFiles = scanBgmLibrary(process.env.MONTAGE_BGM_DIR)
  for (const f of libFiles) {
    const { meta } = readBgmMeta(f.abs, f.name)
    if (!hasLicense(meta)) unlicensed += 1
  }
  return { total: usable.length + libFiles.length, unlicensed }
}

/** 库内自动选曲（G4a）：0 候选/均未命中 → null（调用方 log 后按无 BGM 继续，不抛错）。
 *  mood 预聚合情绪（缺则内部计算）：情绪向量参与 pickBgm 档内排序，无情绪/无模型时退化纯时长（零 diff）。 */
export async function resolveAutoBgm(ctx: StepContext, totalSec: number, mood?: RunMood | null): Promise<SmartBgmResult | null> {
  const projectId = ctx.run.projectId
  // 候选 1：项目内音频资产（未删；未绑 run 或已绑本 run 皆可视作可用乐库——已被其他 run 绑定的源曲不抢）
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'audio'), isNull(assets.deletedAt)))
  const occupied = await occupiedBgmSourceIds(projectId, ctx.run.id)
  const usable = rows.filter((a) => a.purpose !== 'bgm' && !occupied.has(a.id) && (a.runId === null || a.runId === ctx.run.id) && a.relPath && existsSync(absPathOf(a.relPath)))
  // 候选 2：MONTAGE_BGM_DIR 曲库（逐文件首用复制入项目，成为候选 1 的一员）
  const libFiles = scanBgmLibrary(process.env.MONTAGE_BGM_DIR)
  for (const f of libFiles) {
    const imported = await importLibraryTrack(projectId, f.abs, f.name)
    if (imported && imported.purpose !== 'bgm' && !occupied.has(imported.id) && imported.relPath && existsSync(absPathOf(imported.relPath)) && !usable.some((u) => u.id === imported.id)) usable.push(imported)
  }
  const runMood = mood ?? await aggregateRunMood(ctx)
  const cands: BgmCandidate[] = usable.map((a) => ({
    id: a.id,
    path: absPathOf(a.relPath!),
    durationSec: typeof a.duration === 'number' && a.duration > 0 ? a.duration : probeMediaDuration(absPathOf(a.relPath!)),
    updatedAt: a.updatedAt ?? a.createdAt ?? 0,
    moodVec: moodVecOfAsset(a),
  }))
  const picked = pickBgm(cands, totalSec, { moodVec: runMood.vec })
  if (!picked) {
    ctx.log(`智能 BGM（auto）：无可用候选乐曲（项目音频 ${cands.length} 条），按无 BGM 继续`)
    return null
  }
  const row = usable.find((a) => a.id === picked.id)!
  const bound = await bindBgmSlotFromAsset(ctx.run, row)
  ctx.log(`智能 BGM（auto）：选中 asset#${bound.id}（${bound.name}，${picked.durationSec ?? '?'}s / 片长 ${totalSec}s${runMood.text ? `，情绪「${runMood.text}」` : ''}）已绑定本 run`)
  let inLibrary = false
  try {
    inLibrary = (JSON.parse(row.tags ?? '[]') as unknown[]).includes('bgm_library')
  } catch { /* 脏 tags 宽容非库内 */ }
  return { asset: bound, autoSelected: true, source: inLibrary ? 'library' : 'project' }
}

/** 智能 BGM 总入口：music_gen 先试生成（付费可见），失败/未配置 → 降级库内 auto。
 *  pin = 严格链已批准的生乐端点快照（确认卡问过的实例与单价）；非严格链不传，沿用当前默认实例。 */
export async function resolveSmartBgm(ctx: StepContext, mode: 'auto' | 'music_gen', totalSec: number, prompt: string, mood?: RunMood | null, pin?: EndpointSnapshot | null): Promise<SmartBgmResult | null> {
  if (mode === 'music_gen') {
    const asset = await generateMusicAsset(ctx, prompt, pin)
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
 * 严格（轻松创作批准链）= 按冻结的配乐档四步解析：批准 bgm 参考 > 本 run 已绑定（重合成/续跑复用，
 *   不重复选曲/付费）> 按档补乐（库内自动选曲 / 按已批准端点生乐，生乐失败降级库内）> 都不成立则无 BGM；
 *   档位为 off 或存量方案（music 键缺失）不补乐，BGM 路径逐字节 = 现行为。
 * 非严格 = run 级直查手绑；未手绑且 bgm_mode ∈ {auto, music_gen}（模板显式映射）→ 智能补乐，
 *   选中绑定后回落既有 bgmPath 链。混剪（photo-montage v2）与短剧（mengbao-episode v13）同源能力。
 * 存量模板不映射 bgm_mode → 智能块不执行，BGM 路径逐字节 = 现行为。
 */
export async function resolveMergeBgm(opts: {
  ctx: StepContext
  strict: boolean
  params: Record<string, unknown>
  total: number
  strictBgmAssetId: number | null
  /** 冻结的配乐档（严格链来自 recipe.plan.music）；null = 存量方案，逐字现状 */
  musicMode: 'library' | 'generated' | 'off' | null
  /** 生乐已批准端点快照（严格链来自 recipe.endpoints.music）；库内档与存量方案为 null */
  musicPin: EndpointSnapshot | null
  /** 方案风格（生乐提示词用；库内档与存量方案为空串） */
  musicStyle: string
}): Promise<{ asset: Asset | null; path: string | null; autoSelected: boolean }> {
  const { ctx, params } = opts
  let asset: Asset | null
  let autoSelected = false
  if (opts.strict) {
    // 优先级：批准 bgm 参考 > 本 run 已绑定（重合成/续跑不重复选曲、不重复付费）> 按冻结档补乐。
    asset = opts.strictBgmAssetId !== null ? await loadAssetById(opts.strictBgmAssetId) : await loadBgmAsset(ctx.run.id)
    if (!asset && opts.musicMode && opts.musicMode !== 'off') {
      const runMood = await aggregateRunMood(ctx)
      if (opts.musicMode === 'library') {
        const smart = await resolveAutoBgm(ctx, opts.total, runMood)
        if (smart) { asset = smart.asset; autoSelected = true }
      } else {
        // 生乐失败沿用既有降级（resolveSmartBgm 内部 log「已降级库内自动选曲」），绝不硬断链
        const moodPart = runMood.text ? `适合「${runMood.text}」` : '温暖抒情'
        const promptText = `${opts.musicStyle ? `${opts.musicStyle}，` : ''}${moodPart}的器乐背景音乐，无人声为主，约 ${Math.round(opts.total)} 秒`
        const smart = await resolveSmartBgm(ctx, 'music_gen', opts.total, promptText, runMood, opts.musicPin)
        if (smart) { asset = smart.asset; autoSelected = true }
      }
    }
  } else {
    asset = await loadBgmAsset(ctx.run.id)
  }
  let path: string | null = null
  if (asset) {
    if (asset.relPath && existsSync(absPathOf(asset.relPath))) path = absPathOf(asset.relPath)
    else ctx.log(`BGM 资产 #${asset.id} 文件缺失，已跳过混音`)
  }
  // 智能 BGM：非严格、未手绑且模板显式映射 bgm_mode 时自动补乐（auto 库内选曲 / music_gen 先 AI 生成再降级）
  const bgmModeRaw = typeof params['bgm_mode'] === 'string' ? String(params['bgm_mode']).trim() : ''
  if (!opts.strict && !asset && (bgmModeRaw === 'auto' || bgmModeRaw === 'music_gen')) {
    // 情绪聚合一次性计算，既供 auto 档内选曲，也作为 music_gen 缺省描述来源（避免重复编码）
    const runMood = await aggregateRunMood(ctx)
    const rawPrompt = typeof params['bgm_prompt'] === 'string' ? params['bgm_prompt'].trim() : ''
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
