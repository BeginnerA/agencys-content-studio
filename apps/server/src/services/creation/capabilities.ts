/** 创作画布链是显式冻结子集：节点执行不创建 pipelineRun，也不承诺 run 基座的续跑/门禁/阶段 QC 能力。
 *  新增画布能力前必须同时更新本矩阵与架构闸；不允许静默把尚未收归的能力宣传成与 run 链一致。 */
export const CANVAS_CHAIN_CAPABILITIES = {
  frozenSubset: true,
  supported: [
    'node_execution',
    'variants_1_to_4',
    'gen_tasks_usage_and_events',
    'canvas_task_exec_snapshot',
    'llm_audio_compose_nodes',
  ],
  omitted: [
    'pipeline_run_aggregation',
    'run_resume_in_place',
    'pipeline_gate',
    'quality_gate_stage',
    'workflow_chain',
  ],
} as const