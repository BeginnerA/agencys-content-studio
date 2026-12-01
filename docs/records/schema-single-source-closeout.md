# Schema 单一真源增量收口落地记（2026-12-01）

## 路线与备份

用户裁定采用“增量收口”：保留 0000–0008，新增 0009 补真实缺口；对已被旧启动兜底补过列的存量库做一次性账本认领；随后删除 `ensureSchemaColumns`。

- 真实库文件备份：`data/backup-schema5-20261201-125602/`
  - `studio.db`、`studio.db-wal`、`studio.db-shm`
  - `studio.consistent.db`：`VACUUM INTO` 一致性快照
  - `sha256.txt`
- 备份前关键行数：projects 7 / assets 91 / pipeline_runs 7 / pipeline_steps 51 / settings 4 / creation_sessions 5 / creation_messages 39。
- 账本认领后复核：上述行数全部不变，ledger 13→16。

## 发现的真实漂移

1. 仅跑 0000–0008 的全新库缺 6 列：
   - `pipeline_runs.chain_kind`
   - `creation_sessions.agent_mode`
   - `creation_sessions.decision`
   - `creation_sessions.decision_hash`
   - `creation_sessions.workflow_id`
   - `creation_messages.agent_role`
2. 现有真实库的 0008 未记账，`quality_scores.evaluability` 实为旧兜底补出；直接重放 0008 会 `duplicate column name: evaluability`。
3. 手写 0009 初版把 `creation_sessions.agent_mode` 写成 `text`，新库把整数存成 `"1.0"`，route 会话被误判为 easy 确认，m70/m75/m65-chain 等确认接口返回 422。已改为 `integer` 并纳入列类型 parity 门禁。

## 落地内容

- `drizzle/0009_schema_closure.sql`：只补上述 6 个真实缺口列。
- `drizzle/meta/0009_snapshot.json` + `_journal.json`：0009 全量快照与 `0009_schema_closure` 标签。
- `scripts/adopt-legacy-migrations.ts` / `db:adopt`：仅当目标列已完整存在且账本缺该迁移哈希时认领 0008/0009；列只存在一部分则拒绝。
- `scripts/check-schema-parity.ts` / `check:schema`：临时新库仅跑迁移，逐表逐列比较 `schema.ts`，覆盖列名、notNull、主键、默认值与列类型；主键按 SQLite 语义归一化。
- `ci:check` 在 typecheck 后加入 `check:schema`，以后 schema.ts 与迁移漂移会直接判红。
- `src/db/index.ts`：删除 `ensureSchemaColumns` 与 migrate 失败吞错；启动只执行迁移，失败直接阻断。
- `src/db/ensure-character-consistency.ts`：删除，相关表/列已由迁移覆盖。

## 验证

| 项 | 结果 |
| --- | --- |
| 全新库迁移形状对账 | `schema parity ok`，41 表逐列一致 |
| 真实库形状对账 | `schema parity ok` |
| 真实库行数 | 备份/认领/迁移前后完全一致 |
| 全新库 `initDb` | `INITDB_OK mode=fresh` |
| 升级副本 `initDb` | `INITDB_OK mode=upgrade` |
| 真实库副本启动 | `INITDB_OK mode=upgrade` |
| 真实库 migrate | `migrate_ok`；无待执行迁移 |
| `pnpm -r typecheck` | server / web 均通过 |
| `pnpm check:comments` | 902 个文件通过 |
| web format / 模板校验 | 通过 |
| 全量探针 | 86 探针 / 7180 断言全绿，退出 0 |

## 账本现状与残余说明

- 真实账本保留了历史基线哈希（旧 0000）与旧 0009 哈希；drizzle 对基线按 journal 时间戳判定已应用，对 0009 已写入当前哈希。两者均不产生待执行迁移。
- 全量探针首次失败是 `agent_mode` 列类型漂移导致；修正 0009 与 parity 类型门禁后，m41/m64/m65-chain/m70/m75 定向复跑与最终全量均退出 0。

## 回滚

1. 停服并还原 `data/backup-schema5-20261201-125602/` 的 db/wal/shm。
2. 回退代码、0009 与 meta/journal 改动。
3. 账本认领只新增了 0008/0009 对应行，还原备份即回到原账本。