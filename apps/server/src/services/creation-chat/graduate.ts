/**
 * 轻松创作「毕业通道」：原先把已确认方案升级为专业链 run。
 * 轻松创作批准链已下线，历史 easy 会话仅可查看与使用既有产物；毕业动作统一返回 410 easy_retired（保留契约 schema/结果类型供读取方兼容）。
 */
import { z } from 'zod'
import { CreationError } from './contract'
import { sessionRow } from './store'

export const graduateSchema = z
  .object({
    mode: z.enum(['episode', 'series']),
    /** 集号（仅单集升级）：缺省 1；连载立项忽略 */
    episodeNumber: z.number().int().min(1).max(9999).optional(),
  })
  .strict()

export interface GraduateResult {
  runId: number
  templateKey: string
  /** true = 命中既有未启动的专业 run，未重复创建 */
  reused: boolean
}

export async function graduateCreation(id: number, raw: unknown): Promise<GraduateResult> {
  void raw
  await sessionRow(id)
  throw new CreationError('easy_retired', '轻松创作批准链已下线，历史会话仅可查看产物', 410)
}
