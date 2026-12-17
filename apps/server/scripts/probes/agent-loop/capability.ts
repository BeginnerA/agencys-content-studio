import type { Checker } from '../../probe-lib'
import { db, assets, genTasks, pipelineSteps, eq, resetStub, outerRequests, nonChatRequests, seedEndpoints, mkProject, tool, postLoop, resetBudgets, stub } from './harness'

export async function runCapability(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const projectId = await mkProject('probe-agent-loop-capability')
  stub.outerHandler = () => ({
    tool_calls: [tool('generate_video', { provider: 'ghost_vendor', model: 'ghost-model', shots: [{ id: 's1', image_prompt: '海边日落' }] }, 'v1'), tool('generate_video', { provider: 'generic_video', model: 'ghost-video', shots: [{ id: 's1', image_prompt: '海边日落' }] }, 'v2'), tool('generate_video', { provider: 'siliconflow_video', model: 'qwen-image-max', shots: [{ id: 's1', image_prompt: '海边日落' }] }, 'v3'), tool('generate_image', { shots: [{ id: 's1', image_prompt: '海边日落' }], model: 'qwen-image-max' }, 'v4')],
  })
  const res = await postLoop({ projectId, goal: '用未在册的视频或退场型号生镜', maxSteps: 4 })
  const summary = res.json.summary as Record<string, unknown>
  const runId = Number((res.json.run as Record<string, unknown>).id)
  check(res.status === 201 && summary.termination === 'max_steps', '能力拒绝场景触达步数上限并终止')
  const events = summary.tool_events as Array<{ ok: boolean; tool: string; error?: { code: string; message: string } }>
  check(events.length === 4 && events.every((e) => e.ok === false), '四个未在册/退场调用全部响亮失败（无静默降级或 no-op）')
  const unregistered = events[0]!.error!
  check(unregistered.code === 'capability_not_registered', '未在册视频型号返回 capability_not_registered')
  check(unregistered.message.includes('未在册或未启用') && unregistered.message.includes('不能静默换型号或降级'), '拒绝文案说明不静默换型号或降级')
  check(unregistered.message.includes('siliconflow_video/Wan2.2-I2V-A14B') && unregistered.message.includes('generic_video/ghost-video') && unregistered.message.includes('可选键'), '拒绝文案列出可选视频键')
  const unverified = events[1]!.error!
  check(unverified.code === 'capabilities_unverified' && unverified.message.includes('待核实') && unverified.message.includes('可选键'), '无能力声明视频型号拒绝并列出可选键')
  const retiredVideo = events[2]!.error!
  check(retiredVideo.code === 'model_retired' && retiredVideo.message.includes('qwen-image-max') && retiredVideo.message.includes('可选键'), '退场型号命中录像级拒绝并列出可选键')
  const retiredImage = events[3]!.error!
  check(retiredImage.code === 'model_retired' && retiredImage.message.includes('qwen-image-max') && retiredImage.message.includes('下线'), '图像退场型号按 model-retirement 真源拒绝')
  check(outerRequests().length === 1 && nonChatRequests().length === 0, '能力拒绝发生在出网与媒体调用之前（零付费零外部请求）')
  const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))
  const assetRows = await db.select().from(assets).where(eq(assets.runId, runId))
  const taskRows = await db.select().from(genTasks).where(eq(genTasks.runId, runId))
  check(stepRows.length === 0 && assetRows.length === 0 && taskRows.length === 0, '被拒调用不落步骤、不产资产、不登记生成任务')
}
