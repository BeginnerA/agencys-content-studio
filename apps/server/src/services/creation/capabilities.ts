/** 创作画布执行接 pipeline_run 基座：一次执行创建一个 run（内置动态模板 canvas-exec），节点 = 步骤、
 *  画布边 = 步骤依赖，续跑 / 门禁 / 阶段 QC / 编排链全部复用 run 基座。新增画布能力前同步更新本矩阵与架构闸。 */
export const CANVAS_CHAIN_CAPABILITIES = {
  engine: 'pipeline_run',
  supported: [
    'node_execution',
    'variants_1_to_4',
    'gen_tasks_usage_and_events',
    'canvas_task_exec_snapshot',
    'llm_audio_compose_nodes',
    'pipeline_run_aggregation',
    'run_resume_in_place',
    'pipeline_gate',
    'quality_gate_stage',
    'workflow_chain',
  ],
} as const
