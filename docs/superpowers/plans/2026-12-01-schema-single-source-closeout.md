# Schema 单一真源增量收口实施计划

> **For agentic workers:** 本计划按用户裁定“增量收口”执行；真实库已备份，任何 schema 变更均可回滚。

**Goal:** 以 `schema.ts` + `drizzle/` 迁移为唯一真源，补齐缺失迁移并删除启动期命令式兜底。

**Route:** 保留 0000–0008，新增 0009 关闭真实缺口；对已由旧兜底补过列的存量库做一次性账本认领；随后删除 `ensureSchemaColumns` 与同域兜底文件。

## Global Constraints

- 不重建/删除用户数据；不改既有迁移历史语义。
- 存量库只允许账本认领，不重复执行已由兜底完成的 DDL。
- 新库必须仅靠迁移得到与 `schema.ts` 一致的 41 表形状。
- 不自动 commit/push。

## Steps

- [x] 备份真实库：`data/backup-schema5-20261201-125602/`（db + wal + shm + 一致性快照）。
- [x] 隔离验证 0000–0008：发现缺 6 列（`pipeline_runs.chain_kind`、`creation_sessions` 4 列、`creation_messages.agent_role`），且 0008 在存量库因兜底先建列而重放失败。
- [x] 新增 `0009_schema_closure.sql`，仅补 6 个真实缺口列；`db:generate` 复核无后续 schema diff。
- [x] 新增 `scripts/adopt-legacy-migrations.ts`：仅在列已完整存在且账本缺失时认领 0008/0009；部分存在则拒绝。
- [x] 新增 `scripts/check-schema-parity.ts` 与 `check:schema`：临时新库仅跑迁移，逐表逐列对比 `schema.ts`；主键按不可空语义归一化。
- [x] 在升级副本验证：认领后 migrate 干净通过，parity ok。
- [x] 对真实库执行认领：账本 13→15；关键表行数不变；真实库 parity ok。
- [x] 删除 `ensureSchemaColumns`、`ensure-character-consistency.ts`，migrate 失败改为阻断启动；fresh/upgrade `initDb` 均通过。
- [x] 静态门禁：typecheck、check:schema、comments、format、templates 全绿。
- [x] 全量探针与正式记录、临时件清理。

## Rollback

还原 `data/backup-schema5-20261201-125602/` 的 db/wal/shm，并回退代码与 0009。账本认领只写入 0008/0009 两行，可用备份恢复。