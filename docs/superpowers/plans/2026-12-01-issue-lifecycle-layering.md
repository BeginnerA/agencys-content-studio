# 问题生命周期分层实施计划

**Goal:** 让 `quality_issues` 同时承载“本轮门禁测量”与“跨重跑持久结论”，删除 `character_consistency_results` 旁路表。

**Route:** `lifecycle=measurement` 的行走现有门禁清空重建；`lifecycle=conclusion` 的行按稳定 `issue_key` upsert，不随门禁重跑删除；角色一致性结论迁入后者后再删旁路表。

## 载体边界

| 载体 | 所有权 | 生命周期 |
| --- | --- | --- |
| `quality_issues(lifecycle=measurement)` | 门禁 checker 派生问题 | 每阶段重跑清空重建；人工豁免在行上 |
| `quality_issues(lifecycle=conclusion,stage=conclusion)` | 跨重跑结论（当前为角色一致性） | 按 `(run_id, issue_key)` upsert；门禁重跑不动 |
| `review_findings` | 用户审片问题单 | 用户资产；复检不自动删除 |
| `rework_requests` | 用户发起的返修请求与预览 | 用户操作状态机 |
| `repair_runs` | 自动/半自动修复流程运行 | 流程状态机与成本台账 |

## Steps

- [x] `quality_issues` 增加 `lifecycle`、`issue_key` 与 `(run_id,issue_key)` 唯一索引。
- [x] 门禁 `runStage` 只删除 `lifecycle=measurement` 的本阶段行。
- [x] 角色一致性评价改为 upsert `quality_issues(lifecycle=conclusion,stage=conclusion)`，证据 JSON 保留分数、抽样、模型、说明与时间。
- [x] final 阶段 checker 从结论行重建本轮 measurement 问题；门禁阈值与取整边界不变。
- [x] 只读端点从结论行回显，问题计数只统计 measurement 行。
- [x] 删除/续跑/项目清理改按 `quality_issues` 归属清理，旁路表引用移除。
- [x] 0010 迁移：先加列与索引，再搬迁旧结果，最后删表。
- [x] 真实库备份后应用迁移；真实库 parity 与启动副本通过。
- [x] m74 探针改读生命周期模型并全绿。
- [x] 全量探针、正式记录与临时件清理。

## Rollback

还原 `data/backup-schema6-20261201-152504/` 的库文件，回退 0010 与代码。