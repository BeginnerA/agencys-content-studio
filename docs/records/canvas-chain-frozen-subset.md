# 画布链冻结子集落地记（2026-12-01）

## 决策

用户裁定采用“冻结子集 + 能力矩阵闸”，不把画布节点执行改造成 `pipelineRun`：

- 画布继续走 `canvasNodes → genTasks → 直接执行`，保留现有产品语义。
- 明确声明画布不承诺 run 链的聚合、续跑、门禁、阶段 QC 与编排链能力。
- 两个同名合成参数入口拆成唯一命名，并用架构闸阻止未来静默接入 run 基座。

## 能力矩阵

`src/services/creation/capabilities.ts`：

- supported：节点执行、1–4 变体、genTasks 用量/事件、canvas_task 执行快照、LLM/音频/合成节点。
- omitted：`pipeline_run_aggregation`、`run_resume_in_place`、`pipeline_gate`、`quality_gate_stage`、`workflow_chain`。

能力矩阵不是装饰：`probe-arch` 的 `canvas-chain-boundary` 强制逐项登记，新增画布能力必须同时更新矩阵与闸。

## 入口归一

- 基座 `pipeline/actions/ffmpeg-merge/args.ts` 保留 `buildComposeArgs`，只服务 pipeline。
- 画布 `services/creation/gen/compose-args.ts` 改名 `buildCanvasComposeArgs`；画布执行器、公共面与 m17/m18/m22 探针同步切换。
- 画布执行器允许复用基座纯能力（如 `pipeline/actions/tts`），但不得出现 `pipelineRuns`、`run-create`、`run-resume`、`pipeline/engine`。

## 架构闸

`probe-arch.ts` 新增 `canvas-chain-boundary`，检查：

1. 画布链显式 `frozenSubset=true`。
2. omitted 能力逐项登记。
3. 画布执行器词法扫描后不得接入 run 基座标识。
4. 画布合成入口唯一命名 `buildCanvasComposeArgs`，基座 `buildComposeArgs` 保留。
5. 画布公共面不再导出同名 `buildComposeArgs`。

## 变异证据

- 把画布入口临时改回 `buildComposeArgs`：闸退出 1，点名“必须唯一命名”；恢复后退出 0。
- 在画布执行器临时 import `pipelineRuns`：闸退出 1，点名“不得静默接入 run 基座能力”；恢复后退出 0。
- 两次恢复后 `pnpm typecheck` 与 `canvas-chain-boundary` 全绿。

## 验证

| 项 | 结果 |
| --- | --- |
| `pnpm -r typecheck` | server / web 通过 |
| `pnpm check:comments` | 903 文件通过 |
| web format | 通过 |
| m17 / m18 / m22 | 全绿 |
| `canvas-chain-boundary` | 全部 PASS |
| 全量探针 | 86 探针 / 7190 断言全绿，1112.7s，退出 0 |

全量对账：相对上一轮 7180 增加 10 条，全部来自 `arch` 53→63 的画布边界断言；m17/m18/m22 计数不降。

## 边界与后续

画布链仍不提供 run 聚合能力。若未来要把画布节点收归 `pipelineRun`，必须另立专项：重做执行器、前端状态映射、续跑/门禁/QC 语义，并同步更新本矩阵与架构闸。