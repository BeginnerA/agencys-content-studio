import type { Checker } from '../../probe-lib'
import type { CreationPlan } from '../../../src/services/creation-chat/contract'

export async function probePlanning({ check }: Checker, plan: CreationPlan): Promise<void> {
  const { clampPlanToCaps } = await import('../../../src/services/creation-chat/clamp')
  const { resolveVideoCaps } = await import('@agencys/ai-provider-kit')
  const caps = resolveVideoCaps('volcengine_video', 'doubao-seedance-2-0-260128')!
  const none = clampPlanToCaps(plan, null, false)
  check(none.plan.performance === 'dialogue' && none.plan.mode === 'slideshow' && none.report.notes.some((s) => s.includes('dynamic→slideshow')), '人物对白专用钳制分支已退场：缺视频按通用规则降级并留痕')
  check(none.report.notes.every((s) => !s.includes('人物对白')), '通用钳制不再输出对白专用保留/降级说明')
  const short = clampPlanToCaps(plan, { ...caps, durations: [5] }, true)
  check(short.plan.shots.every((s) => s.duration === 5) && short.plan.duration === 20, '人物对白方案不再享受不压短豁免：按通用档位规则吸附并重算总长')
  const raised = clampPlanToCaps(plan, { ...caps, durations: [10] }, true)
  check(raised.plan.duration === 40 && raised.plan.shots.every((s) => s.duration === 10), '通用钳制同样允许向上调整镜长并重算合法总长')
  const overflowPlan = { ...plan, duration: 40, shots: [...plan.shots, { ...plan.shots[0]!, id: 's5' }] }
  const overflow = clampPlanToCaps(overflowPlan, { ...caps, durations: [15] }, true)
  check(overflow.plan.shots.every((s) => s.duration === 15) && overflow.plan.duration === 75, '通用上取后按真源总时长上限重算（75 秒未越界，不输出伪合法总时长）')
  const { compileDialogueShot, assertDialogueCapacity } = await import('../../../src/services/creation-chat/dialogue')
  const compiled = compileDialogueShot(plan, 's1')
  check(compiled.prompt.includes(plan.lines[0]!.text) && !compiled.prompt.includes(plan.lines[1]!.text), '每镜仅编译对应逐字台词')
  check(compiled.prompt.includes(plan.cast![0]!.voice) && compiled.prompt.includes(plan.cast![1]!.appearance), '完整注入说话声线与同框角色外貌')
  check(compiled.prompt.includes('不添加旁白') && compiled.prompt.includes('不生成画内字幕'), '原生音画约束明确禁止旁白和画内字幕')
  check(compileDialogueShot(plan, 's1').dialogueHash === compiled.dialogueHash, '对白指纹稳定，可供返修和缓存共用')
  let rejected = false
  try { assertDialogueCapacity({ ...plan, lines: plan.lines.map((l) => ({ ...l, text: '字'.repeat(100) })) }) } catch { rejected = true }
  check(rejected, '台词明显超出镜长容量时在生成前拒绝')
}
