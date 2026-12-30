/**
 * 对话工作区日期锚点探针（离线，零付费）：
 * - 纯函数面：日期串的格式、月日补零与周几映射（周中／周日／单数字月日）；
 * - 真实轮次面：按 requestKey 新建对话工作区会话，注入假模型通道发起一轮，
 *   取回本轮首条模型请求的 system 消息——日期串确实送到了模型面前：
 *   形态为「今天是 YYYY-MM-DD（周X）」且与本地今天一致，相对日期换算指引同在，
 *   且只注入一次、用户轮原文与其他系统段不受影响。
 *
 * 为什么要有这枚针：模型没有时钟，删掉这一行注入不会有任何报错，
 * 只会让它把「今天／明天／下周一」默默编成日期；所以判据绑在真实请求体上，
 * 而不是只看 context.ts 源码里有没有那行字。
 *
 * 手动执行：cd apps/server && npx tsx scripts/probe-workspace-clock.ts
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('workspace-clock', {
  bridge: ['templates', 'prompts'],
})

const TURN_CONTENT = '生成一条今天45秒的足球比赛预测口播'

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-workspace-clock')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const state: { sessionId: number; systemText: string; userText: string } = { sessionId: 0, systemText: '', userText: '' }

  const sections = ['unit', 'turn']
  const runners: Record<string, () => Promise<void>> = {
    async unit() {
      const { todayStamp } = await import('../src/services/date-stamp')
      check(todayStamp(new Date(2026, 11, 30, 12)) === '2026-12-30（周三）', '周中日期：2026-12-30 渲染为「2026-12-30（周三）」')
      check(todayStamp(new Date(2026, 0, 4, 12)) === '2026-01-04（周日）', '周日映射正确且月日补零：2026-01-04 渲染为「2026-01-04（周日）」')
      check(todayStamp(new Date(2026, 2, 5, 12)) === '2026-03-05（周四）', '单数字月日补零：2026-03-05 渲染为「2026-03-05（周四）」')
    },

    async turn() {
      const { initDb } = await import('../src/db')
      await initDb()
      const { bootstrapActions } = await import('../src/bootstrap-actions')
      bootstrapActions()
      const engine = await import('../src/services/creation-workspace/turn-engine')

      const prepared = await engine.prepareWorkspace({ content: TURN_CONTENT, requestKey: 'probe_wsc_prepare' })
      state.sessionId = prepared.sessionId

      const calls: Array<Array<Record<string, unknown>>> = []
      const chat = async (_endpoint: unknown, messages: Record<string, unknown>[]): Promise<any> => {
        calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
        return { content: '好的。', toolCalls: [], usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 }, finishReason: 'stop' }
      }
      const fakeEndpoint = async () => ({
        baseUrl: 'http://127.0.0.1:1',
        apiKey: 'probe-key',
        model: 'probe-model',
        providerKey: 'probe',
        vision: false,
      })
      const started = await engine.startTurn({ sessionId: prepared.sessionId, content: TURN_CONTENT, requestKey: 'probe_wsc_turn' }, { chat: chat as never, resolveEndpoint: fakeEndpoint as never })
      await started.done
      check(calls.length === 1, `本轮恰好一次模型请求（实得 ${calls.length}）`)
      const sent = calls[0] ?? []
      const systemText = String(sent.find((m) => m.role === 'system')?.content ?? '')
      const lastUser = sent[sent.length - 1] as { role?: string; content?: unknown } | undefined
      state.systemText = systemText
      state.userText = String(lastUser?.content ?? '')

      const now = new Date()
      const expectedDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const expectedWeekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]
      const m = /今天是 (\d{4}-\d{2}-\d{2})（(周[日一二三四五六])）/.exec(systemText)
      check(!!m, '模型请求的 system 消息带日期串「今天是 YYYY-MM-DD（周X）」')
      check(m?.[1] === expectedDate && m?.[2] === expectedWeekday, `日期串与本地今天一致（期望 ${expectedDate}（${expectedWeekday}），实得 ${m?.[1] ?? '无'}（${m?.[2] ?? '无'}））`)
      check(systemText.includes('【当前日期】') && (systemText.match(/【当前日期】/g) ?? []).length === 1, '日期段以【当前日期】起头且只注入一次')
      check(systemText.includes('相对日期') && systemText.includes('YYYY-MM-DD'), '相对日期换算指引随日期串一起注入（今天/昨天/明天/下周一 → YYYY-MM-DD）')
      check(systemText.includes('轻松创作助手') && systemText.includes('【当前工作区】'), '日期段不顶掉既有系统段（人设与工作区快照仍在）')
      check(state.userText === TURN_CONTENT, '用户轮原文不被日期段改写')
    },
  }

  await runSections({
    log,
    title: '对话工作区日期锚点',
    checker,
    sections,
    runners,
    cleanup: envCleanup,
  })
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
