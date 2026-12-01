# 画布链冻结子集实施计划

**Goal:** 明确画布链是受控冻结子集，消除两个同名合成参数入口，并用架构闸阻止未来静默接入 run 基座能力。

**Route:** 用户裁定“冻结子集 + 能力矩阵闸”；本轮不把画布节点执行改造成 pipelineRun。

## Steps

- [x] 新增 `services/creation/capabilities.ts`：声明 supported 与 omitted 能力。
- [x] 画布合成入口唯一命名为 `buildCanvasComposeArgs`，基座保留 `buildComposeArgs`。
- [x] 更新画布执行器、公共面与 m17/m18/m22 探针。
- [x] `probe-arch` 新增 `canvas-chain-boundary`：矩阵非空、 omitted 能力登记、执行器不接入 run 基座、两个入口命名唯一。
- [x] 变异一：画布入口改回 `buildComposeArgs` → 闸退出 1；恢复后退出 0。
- [x] 变异二：执行器临时 import `pipelineRuns` → 闸退出 1；恢复后退出 0。
- [x] typecheck、comments、format、m17/m18/m22 定向通过。
- [x] 最终全量探针、正式记录与临时件清理。