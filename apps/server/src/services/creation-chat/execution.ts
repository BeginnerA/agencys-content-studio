import { engine } from '../../pipeline/engine'
import { CreationError } from './contract'
import { sessionRow } from './store'
import { confirmRoute, routeDecisionOf } from './route-execution'
import { mapStartKeyConflict } from './start-key'
import { setWorkflowStatus } from '../workflow'

// 确认产出的三个文本资产里只有已批准脚本归本 run 所有（按 runId 取批准稿的毕业链依赖它）；
// 台词/分镜 JSON 与方案引用的库内素材保持无归属，避免被按 runId 的版本清理、摘要或聚合范围误收。
export const RUN_OWNED_SOURCE_PURPOSES: ReadonlySet<string> = new Set(['script'])

/**
 * 确认即立项：点「开始制作」前项目一直为 draft 影子态，本函数在同一事务里
 * 把立项信息（名称/载体/模板/标签/简介）按「用户覆盖 > 草稿行现值 > 规则派生」写入并转 active。
 * 覆盖值不改 planHash（立项信息不是执行数据），因此改项目名称不会作废已确认的方案。
 */

/**
 * 确认入口分发：仅 route 会话（agentMode=1 且 decision 为 route 三形）走 confirmRoute（template/chain/synth，route-execution.ts）；
 * 历史 easy 会话（含 legacy 无 decision/历史 plan 行）批准链已下线，统一返回 410 easy_retired。
 */
export async function confirmCreation(id: number, raw: unknown): Promise<{ runId: number; workflowId?: number }> {
  try {
    const s = await sessionRow(id)
    if (routeDecisionOf(s)) return await confirmRoute(id, raw)
    throw new CreationError('easy_retired', '轻松创作批准链已下线，请改用自主循环，历史会话仅可查看产物', 410)
  } catch (err) {
    // 并发跨会话同键由唯一索引兜底：统一映射为 start_key_conflict，不落 503
    throw mapStartKeyConflict(err)
  }
}


export async function cancelCreation(id: number): Promise<void> {
  const s = await sessionRow(id)
  if (s.runId) await engine.cancelRun(s.runId)
  // 链式执行：取消关联编排链（阻断 advanceWorkflow 段间级联；已起 run 由上行 cancelRun 停止）
  if (s.workflowId) await setWorkflowStatus(s.workflowId, 'cancelled').catch(() => undefined)
}

export async function retryCreation(id: number, raw: unknown): Promise<{ runId: number; mode: 'same_run' }> {
  await sessionRow(id)
  throw new CreationError('easy_retired', '轻松创作批准链已下线，仅可查看历史产物', 410)
}
