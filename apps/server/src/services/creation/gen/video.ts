import { eq } from 'drizzle-orm'
import { db } from '../../../db'
import { genTasks } from '../../../db/schema'
import type { Canvas, GenTask } from '../../../db/schema'
import type { GeneratedVideo, VideoAdapter, VideoGenRequest } from '../../../adapters/types'
import { ProviderHttpError, type VideoTaskQueryResult } from '@agencys/ai-provider-kit'
import { emitStudioEvent } from '../../events'
import { createLogger } from '../../../logger'
import { isRetryableProviderError } from '../../provider-error'

const log = createLogger('creation-gen')

const POLL_INTERVAL_MS = 5_000
const POLL_TIMEOUT_MS = 10 * 60 * 1000

export const nowMs = (): number => Date.now()
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 视频轮询中检测到取消：任务行已置 cancelled（取消端点写入），执行器直接退出 */
export class CanvasTaskCancelled extends Error {}

export function emitCanvasChanged(canvas: Canvas, nodeId?: number): void {
  emitStudioEvent({ type: 'canvas.changed', canvasId: canvas.id, projectId: canvas.projectId, nodeId })
}

export type CanvasVideoSource =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; data: string; mime: string }

/** 视频轮询：每轮检查取消；支持 fetchResult（鉴权下载通道）；非可重试 ProviderHttpError 立即抛出 */
export async function pollCanvasVideoTask(
  taskId: number,
  adapter: VideoAdapter,
  request: VideoGenRequest,
  thirdPartyId: string,
): Promise<CanvasVideoSource | null> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  const endpoint = { baseUrl: request.baseUrl, apiKey: request.apiKey }
  for (;;) {
    if (await taskCancelled(taskId)) throw new CanvasTaskCancelled()
    if (adapter.fetchResult) {
      let fetched: GeneratedVideo | null = null
      try {
        fetched = await adapter.fetchResult(thirdPartyId, endpoint)
      } catch (err) {
        if (err instanceof ProviderHttpError && !isRetryableProviderError(err)) throw err
        log.warn(`轮询查询异常（继续等待）: ${(err as Error).message}`)
      }
      if (fetched) {
        if (fetched.kind === 'url') return { kind: 'url', url: fetched.url }
        if (fetched.kind === 'base64') return { kind: 'base64', data: fetched.data, mime: fetched.mime }
      }
    } else {
      let res: VideoTaskQueryResult | null = null
      try {
        res = await adapter.query(thirdPartyId, endpoint)
      } catch (err) {
        if (err instanceof ProviderHttpError && !isRetryableProviderError(err)) throw err
        log.warn(`轮询查询异常（继续等待）: ${(err as Error).message}`)
      }
      if (res) {
        if (res.status === 'completed') return res.url ? { kind: 'url', url: res.url } : null
        if (res.status === 'failed') {
          const detail = [
            res.errorKind ? `errorKind=${res.errorKind}` : '',
            res.providerCode ? `providerCode=${res.providerCode}` : '',
          ].filter(Boolean).join('，')
          throw new Error(`${res.error ?? '第三方任务失败'}${detail ? `（${detail}）` : ''}`)
        }
      }
    }
    if (Date.now() > deadline) throw new Error(`视频任务轮询超时（>10 分钟，task_id=${thirdPartyId}）`)
    await sleep(POLL_INTERVAL_MS)
  }
}

// ---------- 状态工具与恢复 ----------

export async function reloadTask(taskId: number): Promise<GenTask | null> {
  const rows = await db.select().from(genTasks).where(eq(genTasks.id, taskId)).limit(1)
  return rows[0] ?? null
}

export async function taskCancelled(taskId: number): Promise<boolean> {
  const rows = await db.select({ status: genTasks.status }).from(genTasks).where(eq(genTasks.id, taskId)).limit(1)
  return rows[0]?.status === 'cancelled'
}
