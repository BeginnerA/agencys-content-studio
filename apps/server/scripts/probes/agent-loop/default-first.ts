import type { Checker } from '../../probe-lib'
import { resolveEndpoint } from '../../../src/adapters/provider'
import { parseEndpointFingerprint } from '../../../src/services/endpoint-fingerprint'
import { db, apiConfigs, genTasks, pipelineSteps, eq, asc, seedEndpoints, mkProject, tool, postLoop, resetStub, resetBudgets, stub, lastResult, assetIdsOf, OFFLINE } from './harness'

const SHOT = { id: 's1', image_prompt: '窗边的一只猫' }

/** 默认实例优先：首次调用不得绕开 AI 配置的默认实例；默认实例失败后才允许换道，且换道后的请求落点就是被指定的实例 */
export async function runDefaultFirst(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  // 追加一个非默认图像实例：同 provider、不同型号与不同 baseUrl，从请求 URL 即可判定实际落点
  const t = Date.now()
  await db.insert(apiConfigs).values({
    name: 'image-alt',
    providerKey: 'openai_image',
    serviceType: 'image',
    apiKeyRef: 'env:PROBE_AGENT_LOOP_KEY',
    baseUrl: `${OFFLINE}/alt`,
    model: 'probe-img-alt',
    extra: '{}',
    pricing: '{"image":0.2}',
    isActive: 1,
    isDefault: 0,
    priority: 10,
    createdAt: t,
    updatedAt: t,
  })
  const imageRows = await db.select().from(apiConfigs).where(eq(apiConfigs.serviceType, 'image'))
  const defaultImageId = imageRows.find((r) => r.isDefault === 1)!.id
  const altImageId = imageRows.find((r) => r.model === 'probe-img-alt')!.id
  const imageUrls = (): string[] => stub.requests.filter((r) => r.url.endsWith('/images/generations')).map((r) => r.url)

  // 一：首次显式指定非默认型号被拒，改走默认实例成功
  resetStub()
  const p1 = await mkProject('probe-agent-loop-default-first-guard')
  let calls1 = 0
  stub.outerHandler = (messages) => {
    calls1 += 1
    if (calls1 === 1) return { tool_calls: [tool('generate_image', { shots: [SHOT], model: 'probe-img-alt', idempotency_key: 'df-guard' }, 'g1')] }
    if (calls1 === 2) return { tool_calls: [tool('generate_image', { shots: [SHOT], idempotency_key: 'df-default' }, 'g2')] }
    const id = assetIdsOf(lastResult(messages, 'generate_image'))[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '默认实例出图完成' } }) }
  }
  const res1 = await postLoop({ projectId: p1, goal: '先违规指定非默认型号，再按默认实例出图', maxSteps: 6 })
  check(res1.status === 201, '默认实例优先场景 HTTP 201')
  const run1 = Number((res1.json.run as Record<string, unknown>).id)
  const summary1 = res1.json.summary as Record<string, unknown>
  const events1 = summary1.tool_events as Array<{ ok: boolean; tool: string; error?: { code: string; message: string } }>
  const rejected = events1.find((e) => e.tool === 'generate_image' && e.ok === false)
  check(rejected?.error?.code === 'default_instance_first', '首次显式指定非默认图像型号返回 default_instance_first')
  check(String(rejected?.error?.message).includes('openai_image/probe-img') && String(rejected?.error?.message).includes('可选键'), '拒绝文案点名默认实例并列出可选键')
  check(events1.filter((e) => e.tool === 'generate_image' && e.ok === true).length === 1, '改走默认实例后出图成功')
  const stepRows1 = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run1))
  check(stepRows1.length === 1 && !String(stepRows1[0]!.input).includes('probe-img-alt'), '被拒调用不落步骤，步骤行只承载默认实例这一次')
  const genRows1 = await db.select().from(genTasks).where(eq(genTasks.runId, run1))
  const fp1 = genRows1[0] ? parseEndpointFingerprint(genRows1[0].params) : null
  check(genRows1.length === 1 && fp1?.configId === defaultImageId && fp1.providerKey === 'openai_image' && fp1.model === 'probe-img', '首次出图任务的生效端点指纹落在默认实例上')
  check(imageUrls().length === 1 && !imageUrls()[0]!.includes('/alt/'), '被拒调用零出网，默认实例出图仅 1 次请求')

  // 二：首次显式点名默认实例本身不触发闸
  resetStub()
  const p2 = await mkProject('probe-agent-loop-default-first-explicit')
  let calls2 = 0
  stub.outerHandler = (messages) => {
    calls2 += 1
    if (calls2 === 1) return { tool_calls: [tool('generate_image', { shots: [SHOT], provider: 'openai_image', model: 'probe-img', idempotency_key: 'df-explicit' }, 'g3')] }
    const id = assetIdsOf(lastResult(messages, 'generate_image'))[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '显式默认实例出图完成' } }) }
  }
  const res2 = await postLoop({ projectId: p2, goal: '显式指定默认实例出图', maxSteps: 4 })
  const summary2 = res2.json.summary as Record<string, unknown>
  const events2 = summary2.tool_events as Array<{ ok: boolean; tool: string }>
  check(res2.status === 201 && events2.every((e) => e.ok), '首次显式点名默认实例不触发默认实例优先闸')
  check(imageUrls().length === 1 && !imageUrls()[0]!.includes('/alt/'), '显式默认实例的请求落在默认实例')

  // 三：默认实例先失败一次后，换道到备用实例被放行且请求落点就是备用实例
  // 项目设置里预先钉着默认实例的 configId/configHash：换道若不覆盖这枚旧钉，请求仍会落到默认实例
  resetStub()
  stub.imageFailAll = true
  const defaultPin = await resolveEndpoint('image', 'openai_image', { configId: defaultImageId })
  const p3 = await mkProject('probe-agent-loop-default-first-switch', {
    audio: { voice: 'alloy' },
    image: { provider: 'openai_image', model: 'probe-img', configId: defaultImageId, configHash: defaultPin.configHash },
  })
  let calls3 = 0
  let firstFailed = false
  stub.outerHandler = (messages) => {
    calls3 += 1
    if (calls3 === 1) return { tool_calls: [tool('generate_image', { shots: [SHOT], idempotency_key: 'df-fail' }, 'g4')] }
    if (calls3 === 2) {
      firstFailed = lastResult(messages, 'generate_image')?.ok === false
      stub.imageFailAll = false
      return { tool_calls: [tool('generate_image', { shots: [SHOT], model: 'probe-img-alt', idempotency_key: 'df-switch' }, 'g5')] }
    }
    const id = assetIdsOf(lastResult(messages, 'generate_image'))[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '默认实例失败后换道成功' } }) }
  }
  const res3 = await postLoop({ projectId: p3, goal: '默认实例失败后换道到备用实例', maxSteps: 8 })
  const summary3 = res3.json.summary as Record<string, unknown>
  const events3 = summary3.tool_events as Array<{ ok: boolean; tool: string }>
  check(res3.status === 201 && firstFailed, '默认实例失败以工具失败回灌给模型')
  check(events3.filter((e) => e.tool === 'generate_image' && e.ok === true).length === 1, '默认实例失败后换道被放行并出图成功')
  check(
    imageUrls().some((u) => u.includes('/alt/images/generations')),
    '换道后的出图请求落到被指定的备用实例（实例钉生效）',
  )
  const run3 = Number((res3.json.run as Record<string, unknown>).id)
  const genRows3 = await db.select().from(genTasks).where(eq(genTasks.runId, run3)).orderBy(asc(genTasks.id))
  const fp3a = genRows3[0] ? parseEndpointFingerprint(genRows3[0].params) : null
  const fp3b = genRows3[1] ? parseEndpointFingerprint(genRows3[1].params) : null
  check(genRows3.length === 2 && genRows3[0]!.status === 'failed' && fp3a?.configId === defaultImageId && genRows3[1]!.status === 'succeeded' && genRows3[1]!.provider === 'openai_image' && genRows3[1]!.model === 'probe-img-alt' && fp3b?.configId === altImageId, '两次出图任务分别落在默认实例（失败）与备用实例（成功），换道任务的端点钉与型号落库')
}
