import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions } from '../../db/schema'
import { CreationError, creationPlanSchema, musicBindSchema, type CreationPlan } from './contract'
import { hashJson } from '../../hash'
import { preflightPlan } from './preflight'
import { activeProject, creationDetail, creationWrite, sessionRow } from './store'

/**
 * 配乐档位写入口（确认卡三档单选的唯一写面）：重写 plan.music → 重跑预检 → 重算 planHash，
 * 哈希变则 planRevision+1（复用 refreshPreflight 的 bump 语义），旧确认键自然 stale_plan。
 * 配乐始终随方案进哈希：即使本次预检未通过也重写哈希（方案确实变了，旧确认必须作废，
 * 否则用户会拿旧键确认一份已改档的方案）；确认期复核会重跑预检并拒绝不 ready 的方案，不存在绕过。
 * 零 LLM、零计费；状态门与参考绑定同源（规划中 / 已起 run 一律 409）。
 */
export async function bindCreationMusic(id: number, raw: unknown) {
  const bind = musicBindSchema.parse(raw)
  return creationWrite(async () => {
    const s = await sessionRow(id)
    await activeProject(s.projectId)
    if (s.status === 'planning' || s.status === 'starting') throw new CreationError('busy', '上一条请求正在处理，请稍候', 409)
    if (s.runId) throw new CreationError('music_locked', '已开始制作，配乐方式随批准方案冻结；如需调整请重新创作', 409)
    if (!s.plan) throw new CreationError('no_plan', '方案生成后才能选择配乐方式，请先完成对话规划', 409)
    const plan: CreationPlan = creationPlanSchema.parse(JSON.parse(s.plan))
    if (plan.music === bind.music) return creationDetail(id)
    // 经契约重解析归一：planHash 用 JSON.stringify（键序敏感），而对象展开会把新键追加到尾部；
    // 确认期会按 schema 序重解析再算哈希，键序一漂移就会被误判「配置已变化」。解析输出即契约序。
    const newPlan: CreationPlan = creationPlanSchema.parse({ ...plan, music: bind.music })
    const pf = await preflightPlan(s.projectId, newPlan)
    const newHash = hashJson({ plan: newPlan, execution: pf.execution })
    await db.update(creationSessions).set({
      plan: JSON.stringify(newPlan), preflight: JSON.stringify(pf), planHash: newHash,
      planRevision: s.planRevision + (newHash !== s.planHash ? 1 : 0), updatedAt: Date.now(),
    }).where(eq(creationSessions.id, id))
    return creationDetail(id)
  })
}
