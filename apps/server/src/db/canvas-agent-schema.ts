import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 画布创作 Agent 运行时的两张表：轮次（canvas_agent_turns）与事件流（canvas_agent_events）。
 * 对话以画布为作用域（canvas_id）：一块画布一条连续对话，不另设会话表；
 * 事件按画布级 seq 单调递增，是 SSE 实时推送与刷新回放的唯一真源。
 */

export const canvasAgentTurns = sqliteTable('canvas_agent_turns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  canvasId: integer('canvas_id').notNull(),
  requestKey: text('request_key').notNull(),
  userContent: text('user_content').notNull(),
  /** queued|running|awaiting_confirmation|completed|failed|cancelled */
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
  uniqueIndex('idx_canvas_agent_turns_request').on(t.canvasId, t.requestKey),
  index('idx_canvas_agent_turns_canvas').on(t.canvasId),
  index('idx_canvas_agent_turns_status').on(t.status),
])

export type CanvasAgentTurn = typeof canvasAgentTurns.$inferSelect

export const canvasAgentEvents = sqliteTable('canvas_agent_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  canvasId: integer('canvas_id').notNull(),
  turnId: integer('turn_id').notNull(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  payload: text('payload').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
}, (t) => [
  uniqueIndex('idx_canvas_agent_events_seq').on(t.canvasId, t.seq),
  index('idx_canvas_agent_events_turn').on(t.turnId),
])

export type CanvasAgentEvent = typeof canvasAgentEvents.$inferSelect
