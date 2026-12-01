# 问题生命周期分层落地记（2026-12-01）

## 目标与路线

把 `quality_issues` 从“每轮清空重建”的单生命周期表，改为同时承载两类数据：

- `lifecycle=measurement`：本轮门禁测量，按 `(run, episode, stage)` 清空重建。
- `lifecycle=conclusion`：跨重跑持久结论，按 `(run_id, issue_key)` upsert，不随门禁重跑删除。

角色一致性结论从 `character_consistency_results` 迁入 conclusion 后，删除旁路表。

## 载体边界

| 载体 | 所有权 | 生命周期 |
| --- | --- | --- |
| `quality_issues(lifecycle=measurement)` | 门禁 checker 派生问题 | 每阶段重跑清空重建；人工豁免在行上 |
| `quality_issues(lifecycle=conclusion, stage=conclusion)` | 跨重跑结论（当前为角色一致性） | 按稳定 `issue_key` upsert；门禁重跑不动 |
| `review_findings` | 用户审片问题单 | 用户资产；复检不自动删除 |
| `rework_requests` | 用户发起的返修请求与预览 | 用户操作状态机 |
| `repair_runs` | 自动/半自动修复流程运行 | 流程状态机与成本台账 |

## 代码与迁移

- `db/quality-schema.ts`：`quality_issues` 增加 `lifecycle`、`issue_key` 与 `(run_id,issue_key)` 唯一索引；删除 `character_consistency_results`。
- `services/stage-check.ts`：`runStage` 只清 measurement 行；final 的角色一致性 checker 从 conclusion 行重建本轮问题，阈值与取整边界不变。
- `services/consistency-eval.ts`：评价结果 upsert 为 conclusion 行，证据 JSON 保存分数、抽样、参考数、模型、说明、实体名与时间。
- `routes/quality-gates.ts`：只读端点从 conclusion 回显，问题计数只统计 measurement。
- `run-resume.ts`、`entity-references.ts`：删除/续跑/项目清理改按 `quality_issues` 归属处理，移除旁路表引用。
- `drizzle/0010_issue_lifecycle.sql`：先加列与索引，再搬迁旧结果（`json_object` 证据、分数分级、稳定 issue_key），最后删表。
- m74 探针改读生命周期模型；m73 表形状断言更新为 19 列与新增索引。

## 数据安全与验证

- 迁移前备份：`data/backup-schema6-20261201-152504/`（db + 一致性快照 + SHA-256）。
- 真实库迁移前无一致性结果行；另在真实快照副本中插入一条 6.66 分结果验证搬迁：
  - 生成 `stage=conclusion`、`severity=warning`、`target_id=<实体>`、`issue_key=character.consistency:<实体>`。
  - 证据 JSON 完整保留实体名、分数、抽样、模型、说明与时间。
- 真实库迁移：旁路表已删除；`quality_issues` 9 行原测量数据保留；projects 7 / pipeline_runs 7 不变。
- 真实库 `check:schema`：`schema parity ok`（40 表，生命周期列与索引存在）。
- 迁移后真实库副本 `initDb`：`INITDB_OK mode=upgrade`。
- `db:generate`：无后续 schema diff。

## 验证结果

| 项 | 结果 |
| --- | --- |
| `pnpm -r typecheck` | server / web 通过 |
| `pnpm check:schema` | parity ok |
| `pnpm check:comments` | 902 文件通过 |
| web format / 模板校验 | 通过 |
| m73 | 68 断言全绿 |
| m74 | 149 断言全绿 |
| 全量探针 | 86 探针 / 7180 断言全绿，800.8s，退出 0 |

## 回滚

还原 `data/backup-schema6-20261201-152504/` 的库文件，回退 0010、schema 与代码。迁移只做列追加、结论搬迁与旁路表删除，回滚依赖备份恢复。