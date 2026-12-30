/**
 * 时间线「对话过程块」派生判据（由 probe-web-logic 的「时间线」分节调用，本身不是探针）。
 *
 * 要拦的改坏：轮次挂起期间用户补充的话，服务端已经把它记进本轮状态并落了一枚带标记的 user_message 事件，
 * 但前端把这句话显示出来的链路全在字面量上对齐——事件载荷里的标记键名、过程块的 kind、
 * 模板里的分支、样式表里的类名，任意一侧改名都不报错，只让用户回头看不到自己说过的话。
 * 另一侧同形风险：没带标记的 user_message 是轮次开场那句，已经在用户气泡里显示过，
 * 判据放宽成「所有 user_message 都出块」就会把同一句话渲染两遍。
 *
 * 加载手法沿用字典分节：探针把 node:vm 装载函数传进来；被加载模块只带一个 type-only import，
 * 编译后即被擦除，无需桩。跨文件对账走源码形态（lexSource 代码视图排除注释误配）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

interface Block {
  key: string
  kind: string
  text?: string
  tag?: string
}

interface HistoryModule {
  buildHistoryBlocks: (events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>, pendingCallId: string, waiting: boolean) => Block[]
}

const readSource = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8')

/** 混着开场句、补充句、续跑指令与一条无标记旧事件的过程回放夹具（编号即事件顺序，勿改） */
const MIXED_EVENTS = [
  { seq: 1, type: 'user_message', payload: { content: '做一条咖啡短视频', attachments: [] } },
  { seq: 2, type: 'narration', payload: { text: '我先看现有素材' } },
  { seq: 3, type: 'user_message', payload: { content: '片尾加上字幕', supplement: true } },
  { seq: 4, type: 'narration', payload: { text: '好，风格按轻松来' } },
  { seq: 5, type: 'user_message', payload: { content: '继续', resumed: true } },
  { seq: 6, type: 'user_message', payload: { content: '   ', supplement: true } },
]

export function makeTimelineSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = load<HistoryModule>('views/workspace/timeline-turn-history.ts')
    const blocks = mod.buildHistoryBlocks(MIXED_EVENTS, '', false)
    check(JSON.stringify(blocks.map((b) => b.kind)) === JSON.stringify(['narration', 'note', 'narration', 'note']), `只有带标记的补充话出块，开场句与空白句都不出块（实得 ${JSON.stringify(blocks.map((b) => b.kind))}）`)
    const notes = blocks.filter((b) => b.kind === 'note')
    check(notes.length === 2 && notes[0]?.text === '片尾加上字幕' && notes[0]?.tag === '等卡片时补充', `补充话按发送顺序进块并标出「等卡片时补充」（实得 ${JSON.stringify(notes.map((n) => `${n.tag}:${n.text}`))}）`)
    check(notes[1]?.tag === '你说了', `原地续跑时说的「继续」用另一句说法标注，不与补充话混成一种（实得「${notes[1]?.tag ?? '<无>'}」）`)
    // 挂起中的那枚卡片仍由交互模板渲染，历史块要跳过它，否则同一张卡片出现两次
    const pendingEvents = [
      { seq: 1, type: 'ask_user', payload: { callId: 'c1', question: '要几秒？' } },
      { seq: 2, type: 'gate_waiting', payload: { callId: 'c2', message: '成片待审阅' } },
    ]
    const skipped = mod.buildHistoryBlocks(pendingEvents, 'c1', true)
    check(skipped.length === 1 && skipped[0]?.kind === 'gate', `挂起中的提问卡不在过程里重复（实得 ${JSON.stringify(skipped.map((b) => b.kind))}）`)

    /* 跨文件名字契约：派生器产出的每个 kind 都要在视图里有分支接住，样式类名同理 */
    const builderCode = lexSource(readSource('apps/web/src/views/workspace/timeline-turn-history.ts')).code
    const union = builderCode.match(/kind:\s*((?:'[a-z']+\s*\|?\s*)+)/)?.[1] ?? ''
    const kinds = [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!).filter(Boolean)
    check(kinds.length >= 5, `过程块类型集合仍可从派生器源码读出（实得 ${JSON.stringify(kinds)}）`)
    const sfcCode = lexSource(readSource('apps/web/src/views/workspace/TimelineTurn.vue')).code
    const unhandled = kinds.filter((kind) => !sfcCode.includes(`b.kind === '${kind}'`))
    check(unhandled.length === 0, `每种过程块在轮次视图里都有渲染分支（缺分支：${unhandled.join(' / ') || '无'}）`)
    const dead = [...sfcCode.matchAll(/b\.kind === '([a-z]+)'/g)].map((m) => m[1]!).filter((kind) => !kinds.includes(kind))
    check(dead.length === 0, `视图里不存在派生器不会产出的块分支（悬空分支：${dead.join(' / ') || '无'}）`)
    const css = readSource('apps/web/src/views/workspace/timeline-turn.css')
    check(css.includes('.hist-note') && css.includes('.hn-tag'), '补充话块的样式类名在册（缺则块无底框与说法标签样式）')

    /* 标记键名是服务端写入、前端读取的跨包契约，任一侧改名都静默失效 */
    const workspaceDir = 'apps/server/src/services/creation-workspace'
    const engineSrc = readSource(`${workspaceDir}/turn-engine.ts`)
    const builderSrc = builderCode
    check(/supplement:\s*true/.test(engineSrc) && builderSrc.includes('payload.supplement === true'), '补充话标记的写入侧与读取侧用同一个键名 supplement')
    check(/resumed:\s*true/.test(engineSrc) && builderSrc.includes('payload.resumed === true'), '续跑留痕标记的写入侧与读取侧用同一个键名 resumed')
    const runnerSrc = readSource(`${workspaceDir}/runner.ts`)
    check(runnerSrc.includes('等他处理卡片期间又说了这些') && runnerSrc.includes('pendingNotes'), '补充话进链的提示语与状态字段都在循环内核在册（改名会让前端判据与后端行为对不上）')
  }
}
