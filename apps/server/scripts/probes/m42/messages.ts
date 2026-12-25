/**
 * messages 分册：决策类留言的写入面与历史查询过滤（可见性 / 排序 / 归属）。
 *
 * 原「规划请求仍带用户真实对话上下文」与「决策消息不进后续规划上下文（system 角色被历史查询排除）」
 * 两条断言已随会话侧规划模块退场删除：它们钉的是旧版规划请求拼装历史消息时的角色过滤，而该请求
 * 组装入口已无任何运行时调用方——新的对话工作区按轮次表装配上下文，不读这份留言流。留言本身的读取
 * 面（详情接口回吐系统留言、按写入顺序、按会话归属）仍在位，故保留原判据，布置方式改为直接落库。
 */
import { type M42Ctx } from './lib'

export async function runMessages(ctx: M42Ctx): Promise<void> {
  const { check, makeReadySession, seedEndpoints } = ctx
  const { db, initDb } = await import('../../../src/db')
  const { creationMessages, creationSessions } = await import('../../../src/db/schema')
  const { creationDetail } = await import('../../../src/services/creation-chat/store')
  await initDb()
  await seedEndpoints()
  const s = await makeReadySession('slideshow')
  const notes: Array<[string, string]> = [
    ['gate', '你已点击继续制作：审阅通过后开始后续步骤。'],
    ['rework', '已开始局部返修：第 2 镜（画面提示词）。预估费用 ¥0.10'],
    ['recompose', '已按你选定的镜头版本重新合成成片（本地合成，不调用付费生成模型）。'],
  ]
  for (const [kind, content] of notes) await db.insert(creationMessages).values({ sessionId: s.sessionId, role: 'system', content, requestKey: `m42msg-${kind}`, payload: JSON.stringify({ kind, runId: 1 }), createdAt: Date.now() })
  const detail = await creationDetail(s.sessionId)
  check(notes.every(([, content]) => detail.messages.some((m) => m.role === 'system' && m.content === content)), '三类决策消息都在对话流可见（用户可回溯发生了什么）')

  const positions = notes.map(([, content]) => detail.messages.findIndex((m) => m.role === 'system' && m.content === content))
  check(positions.every((p) => p >= 0) && positions.every((p, i) => i === 0 || p > positions[i - 1]!), '决策消息按写入先后排在对话流里（审阅→返修→重合成的因果顺序不被打乱）')

  // 同项目另一条会话：归属过滤必须由 sessionId 决定，而不是项目
  const t = Date.now()
  const [sibling] = await db.insert(creationSessions).values({ projectId: s.projectId, requestKey: `m42msg-sibling-${t}`, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t }).returning()
  const siblingDetail = await creationDetail(sibling!.id)
  check(siblingDetail.messages.every((m) => !notes.some(([, content]) => m.content === content)), '决策消息只归属写入它的那条会话（同项目兄弟会话读不到）')
}
