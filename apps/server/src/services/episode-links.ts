/**
 * 实体 / 资产 ↔ 集 的关联读写（出现集数唯一真源）。
 * 写入原则：由编辑面显式维护，生成产物落库时不自动猜集归属。
 */
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { assets, characters, episodeLinks, episodes, type EpisodeLink } from '../db/schema'
import { WorkbenchError } from './shot'

export const EPISODE_LINK_KINDS = ['entity', 'asset'] as const
export type EpisodeLinkKind = (typeof EPISODE_LINK_KINDS)[number]

export function parseEpisodeLinkKind(raw: unknown): EpisodeLinkKind {
  if (typeof raw !== 'string' || !(EPISODE_LINK_KINDS as readonly string[]).includes(raw)) {
    throw new WorkbenchError('bad_kind', `target_kind 需为 ${EPISODE_LINK_KINDS.join('|')}`)
  }
  return raw as EpisodeLinkKind
}

function parsePositiveInt(raw: unknown, label: string): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new WorkbenchError('bad_id', `${label} 需为正整数`)
  return n
}

export interface EpisodeLinkInput {
  episodeId: unknown
  targetKind: unknown
  targetId: unknown
}

/** 建立关联：重复关联幂等返回既有行；集与目标的范围校验以集所属项目为准 */
export async function addEpisodeLink(input: EpisodeLinkInput): Promise<{ link: EpisodeLink; created: boolean }> {
  const episodeId = parsePositiveInt(input.episodeId, 'episode_id')
  const targetKind = parseEpisodeLinkKind(input.targetKind)
  const targetId = parsePositiveInt(input.targetId, 'target_id')
  const ep = (await db.select().from(episodes).where(eq(episodes.id, episodeId)).limit(1))[0]
  if (!ep) throw new WorkbenchError('not_found', `集 ${episodeId} 不存在`, 404)

  if (targetKind === 'entity') {
    const entity = (await db.select().from(characters).where(eq(characters.id, targetId)).limit(1))[0]
    if (!entity) throw new WorkbenchError('not_found', `实体 ${targetId} 不存在`, 404)
    if (entity.projectId !== null && entity.projectId !== ep.projectId) {
      throw new WorkbenchError('bad_target', `实体 ${targetId} 不属于项目 ${ep.projectId}`)
    }
  } else {
    const asset = (await db.select().from(assets).where(and(eq(assets.id, targetId), isNull(assets.deletedAt))).limit(1))[0]
    if (!asset) throw new WorkbenchError('not_found', `资产 ${targetId} 不存在`, 404)
    if (asset.projectId !== ep.projectId) {
      throw new WorkbenchError('bad_target', `资产 ${targetId} 不属于项目 ${ep.projectId}`)
    }
  }

  const existing = (
    await db
      .select()
      .from(episodeLinks)
      .where(
        and(
          eq(episodeLinks.targetKind, targetKind),
          eq(episodeLinks.targetId, targetId),
          eq(episodeLinks.episodeId, episodeId),
        ),
      )
      .limit(1)
  )[0]
  if (existing) return { link: existing, created: false }

  const link = (
    await db
      .insert(episodeLinks)
      .values({ projectId: ep.projectId, episodeId, targetKind, targetId, createdAt: Date.now() })
      .returning()
  )[0]!
  return { link, created: true }
}

/** 解除关联（精确三元组；不存在视作已解除，返回实际删除行数） */
export async function removeEpisodeLink(input: EpisodeLinkInput): Promise<number> {
  const episodeId = parsePositiveInt(input.episodeId, 'episode_id')
  const targetKind = parseEpisodeLinkKind(input.targetKind)
  const targetId = parsePositiveInt(input.targetId, 'target_id')
  const deleted = await db
    .delete(episodeLinks)
    .where(
      and(
        eq(episodeLinks.targetKind, targetKind),
        eq(episodeLinks.targetId, targetId),
        eq(episodeLinks.episodeId, episodeId),
      ),
    )
    .returning({ id: episodeLinks.id })
  return deleted.length
}
