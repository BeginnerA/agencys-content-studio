import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 导演台 Agent 运行时的两张表：轮次（stage3d_agent_turns）与事件流（stage3d_agent_events）。
 * 对话以舞台为作用域（stage_id）：一个舞台一条连续对话，不另设会话表；
 * 事件按舞台级 seq 单调递增，是 SSE 实时推送与刷新回放的唯一真源。
 */

export const stage3dAgentTurns = sqliteTable('stage3d_agent_turns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  stageId: integer('stage_id').notNull(),
  requestKey: text('request_key').notNull(),
  userContent: text('user_content').notNull(),
  /** queued|running|completed|failed|cancelled */
  status: text('status').notNull().default('queued'),
  /** 循环状态快照：{ messages, rounds, steps }（诊断与断点续跑用） */
  loopState: text('loop_state'),
  summary: text('summary'),
  error: text('error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  startedAt: integer('started_at'),
  completedAt: integer('completed_at'),
}, (t) => [
  uniqueIndex('idx_stage3d_agent_turns_request').on(t.stageId, t.requestKey),
  index('idx_stage3d_agent_turns_stage').on(t.stageId),
  index('idx_stage3d_agent_turns_status').on(t.status),
])

export type Stage3dAgentTurn = typeof stage3dAgentTurns.$inferSelect

export const stage3dAgentEvents = sqliteTable('stage3d_agent_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  stageId: integer('stage_id').notNull(),
  turnId: integer('turn_id').notNull(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  payload: text('payload').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
}, (t) => [
  uniqueIndex('idx_stage3d_agent_events_seq').on(t.stageId, t.seq),
  index('idx_stage3d_agent_events_turn').on(t.turnId),
])

export type Stage3dAgentEvent = typeof stage3dAgentEvents.$inferSelect
