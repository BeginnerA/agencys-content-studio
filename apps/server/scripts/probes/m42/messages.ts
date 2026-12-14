/** messages 分册：对话流留言的写入面与历史查询过滤 */
import { type M42Ctx } from './lib'

export async function runMessages(ctx: M42Ctx): Promise<void> {
  const { check, makeReadySession, seedEndpoints } = ctx
      const { db, initDb } = await import('../../../src/db')
      const { creationMessages } = await import('../../../src/db/schema')
      const { app } = await import('../../../src/app')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      await initDb()
      await seedEndpoints()
      // 无 run 的会话才会进规划通路（有 run 时发消息只「记为下一版建议」不调 LLM）
      const s = await makeReadySession('slideshow')
      const notes: Array<[string, string]> = [
        ['gate', '你已点击继续制作：审阅通过后开始后续步骤。'],
        ['rework', '已开始局部返修：第 2 镜（画面提示词）。预估费用 ¥0.10'],
        ['recompose', '已按你选定的镜头版本重新合成成片（本地合成，不调用付费生成模型）。'],
      ]
      for (const [kind, content] of notes) await db.insert(creationMessages).values({ sessionId: s.sessionId, role: 'system', content, requestKey: `m42msg-${kind}`, payload: JSON.stringify({ kind, runId: 1 }), createdAt: Date.now() })
      const detail = await creationDetail(s.sessionId)
      check(notes.every(([, content]) => detail.messages.some((m) => m.role === 'system' && m.content === content)), '三类决策消息都在对话流可见（用户可回溯发生了什么）')
      let captured = ''
      const blocker = globalThis.fetch
      globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input).startsWith('http://localhost:0/offline')) throw new Error('探针禁止外部网络')
        if (String(input).includes('/chat/completions')) captured = String(init?.body ?? '')
        return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: 'clarify', message: '请补充时长', questions: ['要多长？'] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } })
      }
      try {
        const res = await app.request(`/api/v1/creation-sessions/${s.sessionId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '再加一句关于咖啡豆的旁白', requestKey: 'm42msg-send' }) })
        check(res.status === 200 && captured.includes('咖啡豆'), '规划请求仍带用户真实对话上下文')
        check(!!captured && !notes.some(([, content]) => captured.includes(content)), '决策/返修/重合成消息不污染后续规划（system 角色被历史查询排除）')
      } finally {
        globalThis.fetch = blocker
      }
}
