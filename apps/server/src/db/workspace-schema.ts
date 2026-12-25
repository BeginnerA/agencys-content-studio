import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 对话工作区运行时的三张表：轮次（creation_turns）、事件流（creation_turn_events）、版本（creation_versions）。
 * 独立成文件避免主 schema 超行数红线；由 schema.ts 再导出，与其它分表同一模式。
 */

// ---------- 对话工作区运行时：轮次 / 事件流 / 版本 ----------

/** 对话工作区的一轮：一条用户消息触发的 Agent 运行单元，可挂起等待用户回答或改动批准。 */
export const creationTurns = sqliteTable('creation_turns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id').notNull(),
  requestKey: text('request_key').notNull(),
  userContent: text('user_content').notNull(),
  /** JSON 数组：本轮随消息提交的参考资产编号 */
  attachments: text('attachments').notNull().default('[]'),
  /** queued|running|waiting_user|completed|failed|cancelled */
  status: text('status').notNull().default('queued'),
  /** 挂起类型：ask（向用户提问）| approval（改动预览待批准） */
  pendingKind: text('pending_kind'),
  pendingPayload: text('pending_payload'),
  /** 循环状态快照：{ messages, rounds, steps, knownAssetIds, runId, presented }（挂起续跑与诊断用） */
  loopState: text('loop_state'),
  runId: integer('run_id'),
  summary: text('summary'),
  error: text('error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  startedAt: integer('started_at'),
  completedAt: integer('completed_at'),
}, (t) => [
  uniqueIndex('idx_creation_turns_request').on(t.sessionId, t.requestKey),
  index('idx_creation_turns_session').on(t.sessionId),
  index('idx_creation_turns_status').on(t.status),
])

export type CreationTurn = typeof creationTurns.$inferSelect

/** 工作区事件流：会话级序号单调递增，是实时推送与刷新回放的唯一真源。 */
export const creationTurnEvents = sqliteTable('creation_turn_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id').notNull(),
  turnId: integer('turn_id').notNull(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  payload: text('payload').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
}, (t) => [
  uniqueIndex('idx_creation_turn_events_seq').on(t.sessionId, t.seq),
  index('idx_creation_turn_events_turn').on(t.turnId),
])

export type CreationTurnEvent = typeof creationTurnEvents.$inferSelect

/** 成片版本：每次交付/修改产出的可回看快照（run、资产集、主产物、镜头清单、变更说明）。 */
export const creationVersions = sqliteTable('creation_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: integer('session_id').notNull(),
  projectId: integer('project_id').notNull(),
  versionNo: integer('version_no').notNull(),
  runId: integer('run_id'),
  parentVersionId: integer('parent_version_id'),
  title: text('title'),
  summary: text('summary'),
  changeNote: text('change_note'),
  /** JSON：{ primary_asset_id, assets:[{id,kind,name,purpose}], shots:[...], run_id, summary, change_note } */
  manifest: text('manifest').notNull().default('{}'),
  assetIds: text('asset_ids').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
}, (t) => [
  uniqueIndex('idx_creation_versions_no').on(t.sessionId, t.versionNo),
  index('idx_creation_versions_session').on(t.sessionId),
])

export type CreationVersion = typeof creationVersions.$inferSelect
