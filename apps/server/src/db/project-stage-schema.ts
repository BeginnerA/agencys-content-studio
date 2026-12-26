import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 项目阶段域的表：实体/资产所属集（episode_links）。
 * 独立成文件避免主 schema 超行数红线；由 schema.ts 再导出，与其它分表同一模式。
 */

/** 实体 / 资产所属集（出现集数唯一真源；一条 = 该目标出现在这一集） */
export const episodeLinks = sqliteTable(
  'episode_links',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id').notNull(),
    episodeId: integer('episode_id').notNull(),
    targetKind: text('target_kind').notNull(), // entity（characters.id）| asset（assets.id）
    targetId: integer('target_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('idx_episode_links_target').on(t.targetKind, t.targetId, t.episodeId), index('idx_episode_links_project_episode').on(t.projectId, t.episodeId)],
)

export type EpisodeLink = typeof episodeLinks.$inferSelect
