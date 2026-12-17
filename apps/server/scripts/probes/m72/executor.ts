/**
 * 修复执行服务测试
 *
 * 验证 executeRepair 状态机与拒绝语义：
 *   - 状态转换：approved → running → completed
 *   - 无法定位可重跑目标时明确拒绝，不累加尝试次数/费用，不改写修复后分数
 *   - 拒绝原因自解释（中文说明缺少可重跑目标或能力）
 *   - 异常处理：非 approved 状态抛出错误
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase } from './bootstrap'
import { test } from './helpers'

export async function runExecutor(checker: Checker) {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)
  const { db } = await import('../../../src/db')
  const { repairRuns, pipelineRuns } = await import('../../../src/db/schema')
  const { executeRepair } = await import('../../../src/services/repair-executor')
  const { eq } = await import('drizzle-orm')
  const { randomUUID } = await import('node:crypto')

  // 取种子 run 的 id
  const [seedRun] = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).limit(1)
  assert.ok(seedRun, 'seed run must exist')
  const sourceRunId = seedRun!.id

  const insertRepair = async (status: string): Promise<string> => {
    const repairId = randomUUID()
    const now = Date.now()
    await db.insert(repairRuns).values({
      id: repairId,
      sourceRunId,
      episodeIdx: 1,
      status,
      issues: '[]',
      impactScope: '{}',
      attemptCount: 0,
      totalCost: 0,
      scoreBefore: null,
      scoreAfter: null,
      stopReason: null,
      createdAt: now,
      updatedAt: now,
    })
    return repairId
  }

  await t('executeRepair 要求修复记录存在', async () => {
    await assert.rejects(
      () => executeRepair('non-existent-id'),
      /not found/,
      'should reject non-existent repair run',
    )
  })

  await t('executeRepair 要求状态为 approved', async () => {
    const repairId = await insertRepair('proposed')
    await assert.rejects(
      () => executeRepair(repairId),
      /expected 'approved'/,
      'should reject non-approved status',
    )
  })

  await t('状态机转换：approved → running → completed', async () => {
    const repairId = await insertRepair('approved')
    const result = await executeRepair(repairId)
    assert.equal(result.finalStatus, 'completed', 'finalStatus must be completed')
    const [row] = await db.select().from(repairRuns).where(eq(repairRuns.id, repairId)).limit(1)
    assert.equal(row!.status, 'completed', 'database status must be completed')
  })

  await t('无法定位可重跑目标时拒绝：尝试次数/费用/修复后分数均不改写', async () => {
    const repairId = await insertRepair('approved')
    const result = await executeRepair(repairId)
    assert.equal(result.finalStatus, 'completed', 'finalStatus must be completed')
    assert.equal(result.attemptCount, 0, 'rejected repair must not increment attemptCount')
    assert.equal(result.totalCost, 0, 'rejected repair must not add cost')
    assert.equal(result.scoreAfter, null, 'rejected repair must not write scoreAfter')
    const [row] = await db.select().from(repairRuns).where(eq(repairRuns.id, repairId)).limit(1)
    assert.equal(row!.attemptCount, 0, 'database attemptCount must stay 0')
    assert.equal(row!.totalCost, 0, 'database totalCost must stay 0')
    assert.equal(row!.scoreAfter, null, 'database scoreAfter must stay null')
  })

  await t('拒绝原因自解释：说明无法定向重跑与缺少的可重跑目标', async () => {
    const repairId = await insertRepair('approved')
    const result = await executeRepair(repairId)
    assert.ok(result.stopReason.length > 0, 'stopReason must be non-empty')
    assert.ok(/[\u4e00-\u9fa5]/.test(result.stopReason), 'stopReason must contain Chinese text')
    assert.ok(/无法定向重跑/.test(result.stopReason), 'stopReason must state targeted rerun unavailable')
    assert.ok(/缺少/.test(result.stopReason), 'stopReason must state what is missing')
    assert.ok(/\d+/.test(result.stopReason), 'stopReason must include unchanged counters')
    const [row] = await db.select().from(repairRuns).where(eq(repairRuns.id, repairId)).limit(1)
    assert.equal(row!.stopReason, result.stopReason, 'database stopReason must be readable')
  })

  await t('拒绝时保留修复前分数且不产生修复后分数', async () => {
    const repairId = await insertRepair('approved')
    const result = await executeRepair(repairId)
    assert.ok(typeof result.scoreBefore === 'number', 'scoreBefore must be a number')
    assert.ok(result.scoreBefore >= 0 && result.scoreBefore <= 100, 'scoreBefore must be in [0, 100]')
    assert.equal(result.scoreAfter, null, 'scoreAfter must remain null when no rerun happened')
  })
}
