/**
 * 合成交付守卫：字幕宣称真源与重复成片幂等复用。
 *
 * 字幕「已烧录」只认「真正要烧录（srtAbs 非空）且烧录文件严格解析出可烧 cue」这一处结论；
 * 合成日志、资产标签与 params.subtitle 全部读同一个布尔，绝不各自按路径非空推断。
 * 真正烧录时源字幕或有效字幕不可严格解析则直接拒绝合成；关烧录不产生烧录宣称，
 * 但只要存在源字幕就尽力读取并写有效字幕副本，留下与人工快速路径同形的溯源快照（失败不阻断合成）。
 *
 * 重复成片按「同 run + 同字节 sha256 + 同交付身份」幂等复用既有 asset（返回既有行 id），
 * 不再拒绝重跑；交付身份含烧录宣称、有效字幕快照 hash/版本、严格交付标记、封面与派生画幅配置，
 * 使显示字幕修订版、新开封面/画幅与普通重跑各有稳定身份。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../../db'
import { assets } from '../../../db/schema'
import { absPathOf } from '../../../services/storage'
import { parseSubtitleSrt } from '../../../services/rework/subtitle-text'
import { planEffectiveSubtitle, type SubtitleTimingSource } from './effective-subtitle'
import type { EditTimelineSubtitle } from './timeline-snapshot'

export interface SubtitleClaim {
  /** 字幕滤镜真的进了滤镜链且解析出可烧 cue 时才为 true */
  burned: boolean
  /** 有效字幕快照增量字段（未烧录或无字幕时为空对象） */
  snapExt: Partial<EditTimelineSubtitle>
}

export async function resolveSubtitleClaim(args: {
  srtRelPath: string | null
  srtAbs: string | null
  shiftedText: string | null
  sourceAssetId: number | null
  timingSource: SubtitleTimingSource
  origin: 'source' | 'manual'
  versionId: number | null
  readSource: () => Promise<string>
}): Promise<SubtitleClaim> {
  // 没有源字幕：无宣称也无快照
  if (!args.srtRelPath) return { burned: false, snapExt: {} }
  // 关烧录（srtAbs=null）：不进入严格字幕闸，但尽力留与人工快速路径同形的有效字幕溯源快照，异常不阻断合成
  if (!args.srtAbs) {
    try {
      const sourceText = await args.readSource()
      const sourceParsed = parseSubtitleSrt(sourceText)
      if (!sourceParsed.ok || sourceParsed.cues.length === 0) return { burned: false, snapExt: {} }
      const plan = planEffectiveSubtitle({
        sourceText,
        shiftedText: args.shiftedText,
        sourceRelPath: args.srtRelPath,
        sourceAssetId: args.sourceAssetId,
        timingSource: args.timingSource,
        origin: args.origin,
        versionId: args.versionId,
      })
      if (!plan || plan.ext.cues.length === 0) return { burned: false, snapExt: {} }
      if (plan.effectiveTextToWrite) {
        const effAbs = absPathOf(plan.ext.effectiveRelPath)
        if (!existsSync(effAbs)) writeFileSync(effAbs, plan.effectiveTextToWrite, 'utf8')
      }
      return { burned: false, snapExt: plan.ext }
    } catch {
      return { burned: false, snapExt: {} }
    }
  }
  let sourceText: string
  try {
    sourceText = await args.readSource()
  } catch (err) {
    throw new Error(`源字幕读取失败，已拒绝合成：${(err as Error).message}`)
  }
  const sourceParsed = parseSubtitleSrt(sourceText)
  if (!sourceParsed.ok) throw new Error(`源字幕不是严格可解析 SRT（${sourceParsed.error.message}），已拒绝合成`)
  if (sourceParsed.cues.length === 0) throw new Error('源字幕没有可烧录的 cue，已拒绝合成')
  let burnText: string
  try {
    burnText = readFileSync(args.srtAbs, 'utf8')
  } catch (err) {
    throw new Error(`烧录字幕文件读取失败，已拒绝合成：${(err as Error).message}`)
  }
  const burnParsed = parseSubtitleSrt(burnText)
  if (!burnParsed.ok) throw new Error(`烧录字幕不可严格解析（${burnParsed.error.message}），已拒绝合成`)
  if (burnParsed.cues.length === 0) throw new Error('烧录字幕没有可烧录的 cue，已拒绝合成')
  const plan = planEffectiveSubtitle({
    sourceText,
    shiftedText: args.shiftedText,
    sourceRelPath: args.srtRelPath,
    sourceAssetId: args.sourceAssetId,
    timingSource: args.timingSource,
    origin: args.origin,
    versionId: args.versionId,
  })
  if (!plan) throw new Error('有效字幕不可严格解析，已拒绝合成')
  if (plan.ext.cues.length === 0) throw new Error('有效字幕没有可烧录的 cue，已拒绝合成')
  if (plan.effectiveTextToWrite) {
    const effAbs = absPathOf(plan.ext.effectiveRelPath)
    if (!existsSync(effAbs)) writeFileSync(effAbs, plan.effectiveTextToWrite, 'utf8')
  }
  return { burned: true, snapExt: plan.ext }
}

/** 成片交付身份：同一字节内容下区分烧录宣称/有效字幕版本/严格交付等语义不同的资产 */
export interface FinalVideoIdentity {
  subtitle: number
  subtitleSha: string | null
  subtitleVersionId: number | null
  strict: boolean
  cover: boolean
  coverAt: number | null
  derivedAspects: string[]
}

const normalizeCoverAt = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null)
const normalizeAspects = (list: readonly string[] | undefined): string[] => [...new Set((list ?? []).filter((x): x is string => typeof x === 'string'))].sort()

/** 交付身份 → 稳定比较串（写入 params 的字段口径） */
export function finalVideoIdentity(i: FinalVideoIdentity): string {
  return JSON.stringify({
    subtitle: i.subtitle,
    subtitleSha: i.subtitleSha ?? null,
    subtitleVersionId: i.subtitleVersionId ?? null,
    strict: i.strict === true,
    cover: i.cover === true,
    coverAt: i.cover === true ? normalizeCoverAt(i.coverAt) : null,
    derivedAspects: normalizeAspects(i.derivedAspects),
  })
}

function finalVideoIdentityOfParams(raw: string | null | undefined): string {
  let p: Record<string, unknown> = {}
  try {
    p = JSON.parse(raw ?? '{}') as Record<string, unknown>
  } catch {
    p = {}
  }
  const tl = ((p.timeline as Record<string, unknown> | undefined)?.subtitle ?? null) as Record<string, unknown> | null
  const aspects = Array.isArray(p.derived_aspects) ? (p.derived_aspects as unknown[]).filter((x): x is string => typeof x === 'string') : []
  return finalVideoIdentity({
    subtitle: typeof p.subtitle === 'number' ? p.subtitle : 0,
    subtitleSha: typeof tl?.sha256 === 'string' ? tl.sha256 : null,
    subtitleVersionId: typeof tl?.versionId === 'number' ? tl.versionId : null,
    strict: p.strict_delivery === true,
    cover: p.cover === true,
    coverAt: typeof p.cover_at === 'number' ? p.cover_at : null,
    derivedAspects: aspects,
  })
}

/** 同 run 同字节且同交付身份的成片 → 返回既有 asset id（无则 null，幂等复用） */
export async function findReusableFinalVideo(
  runId: number,
  sha256: string,
  identity: string,
): Promise<{ id: number } | null> {
  // 存量成片 asset.sha256 可能为 NULL（历史未回填）：SQL 等值比较对 NULL 静默不命中，
  // 这些历史行不会参与复用、按新产物登记；读侧保持半开面，不回填。
  const rows = await db
    .select({ id: assets.id, params: assets.params })
    .from(assets)
    .where(and(
      eq(assets.runId, runId),
      eq(assets.purpose, 'final_video'),
      eq(assets.sha256, sha256),
      isNull(assets.deletedAt),
    ))
  const hit = rows.find((r) => finalVideoIdentityOfParams(r.params) === identity)
  return hit ? { id: hit.id } : null
}
