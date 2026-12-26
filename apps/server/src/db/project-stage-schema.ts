import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 项目阶段域的两张表：实体/资产所属集（episode_links）与多轨剪辑文档（edit_documents）。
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

/** 多轨剪辑文档：项目内的自由时间轴（fps/宽高为渲染与帧对齐基准，doc 为版本化 JSON） */
export const editDocuments = sqliteTable(
  'edit_documents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id').notNull(),
    episodeId: integer('episode_id'), // 可选：归属集
    runId: integer('run_id'), // 可选：来源 run
    name: text('name').notNull(),
    fps: integer('fps').notNull().default(25),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    doc: text('doc').notNull(), // JSON：version / tracks[]
    docRev: integer('doc_rev').notNull().default(0), // 乐观并发版本号
    renderStatus: text('render_status').notNull().default('idle'), // idle|rendering|ready|failed
    renderAssetId: integer('render_asset_id'),
    renderError: text('render_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_edit_documents_project').on(t.projectId), index('idx_edit_documents_project_episode').on(t.projectId, t.episodeId)],
)

export type EpisodeLink = typeof episodeLinks.$inferSelect
export type EditDocumentRow = typeof editDocuments.$inferSelect
