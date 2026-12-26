/**
 * 创作画布执行通道（接 pipeline_run 基座）：
 * - prepareCanvasNodeRun：readiness 预检（含 checkBudget 预算硬闸）→ 节点忙碌检查 → 变体参数与
 *   **执行快照 exec_snapshot={spec,edges,plan}** 组装；执行期一律以快照为准（排队期间改配置/改连线不影响本次真实计费输入）；
 *   存量行无快照 → 回落实时读取；
 * - createCanvasRun：一次执行 = 一个 pipeline_run（模板 key `canvas-exec` 不落 YAML，template_snapshot 冻结当前
 *   {nodes,edges,spec} 子图；节点 = 步骤，stepKey = canvas_node_<id>，actionKey 按 genKind 映射；
 *   画布边 = 步骤依赖；变体 1-4 由同一步骤下多条 gen_tasks 承载），任务行带 runId/stepId 归属；
 * - startCanvasNodeRun（单节点）：preflight → createCanvasRun → { taskId, taskIds, runId }（taskId = 首条，兼容）；
 * - 步骤执行动作：按 stepId 跑本步骤全部变体任务（任一成功即 succeeded，全失败即 failed），由引擎调度；
 * - 执行镜像 ai_image / ai_video 的 runOneTask 生命周期：attempts 递增、processing→succeeded/failed、
 *   落盘 saveGeneratedMedia + scheduleImageCheck + recordUsage、失败自动重试 1 次（1.5s 间隔）；
 * - 五执行径：编辑/图片/视频（既有）+ audio（services/tts 声线四级链 + synthSpeech → purpose=creation_audio
 *   + recordUsage(tts/char)）+ compose（buildComposeArgs 纯函数 + resolveFfmpeg spawn → purpose=creation_compose）
 *   + llm（ 指令 + 文本素材 + 参考图多模态 → chatCompleteDetailed → writeTextAsset(purpose=creation_llm) + recordLlmUsage）；
 * - prompt 端口语义：执行 prompt = plan.promptText（text 节点内容）> spec.prompt 兜底；
 * - 取消：POST /tasks/:id/cancel 改任务行状态，步骤执行动作见全取消即失败；画布一键停止经引擎取消关联 run；
 * - 并发：进程内信号量 ≤CANVAS_MAX_CONCURRENCY；崩溃恢复：新任务由引擎恢复，历史无 run 归属行由 recoverCanvasTasks 处理。
 */

export { appendStyleSnippet, buildEditParams, buildNodeTaskParams, extendTaskParams, parseResolution } from './params'
export type { ComposeSize } from './params'
export { extractNodeFrame, frameTimeOf } from './frame'
export { FRAME_SEEK_BACKOFFS, buildFrameExtractArgs, extractVideoFrame } from '../../video-frame'
export type { FrameMode } from './frame'
export { preflightNode, previewCanvasRun } from './preflight'
export type { NodePreflight, PreviewCanvasResult, PreviewNodeItem, PreviewUnitLine } from './preflight'
export {
  CANVAS_EXEC_TEMPLATE_KEY,
  CANVAS_ACTION_BY_GEN_KIND,
  canvasActionKeyOf,
  canvasStepKey,
  createCanvasRun,
} from './canvas-run'
export type { CanvasRunEntry, CanvasRunStarted } from './canvas-run'
export {
  CANVAS_MAX_CONCURRENCY,
  cancelCanvasTasks,
  prepareCanvasNodeRun,
  recoverCanvasTasks,
  resumeCanvasTask,
  startCanvasNodeRun,
} from './queue'
