import { CreationError } from './contract'
import { sessionRow } from './store'

/**
 * 旧版批准链的重跑入口：会话创建与写入口已整体退场，这里先保「会话不存在回 404」，再统一抛 410 easy_retired。
 * 运行级闸门路由（routes/runs.ts）原样透出这一句，两处的「仅可查看历史产物」口径共用这一个抛出点。
 */
export async function retryCreation(id: number): Promise<never> {
  await sessionRow(id)
  throw new CreationError('easy_retired', '轻松创作批准链已下线，仅可查看历史产物', 410)
}
