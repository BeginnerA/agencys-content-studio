/**
 * 探针（自主 Agent 循环：工具面 / 方案形状契约对账与可抄拒绝回执 / 观察回灌 / 三类硬终止 / 端到端与手工路径逐位对照）——手动执行：
 *   cd apps/server && node --import tsx scripts/probe-agent-loop.ts [--section=e2e|feedback|tooling|plan|capability|budget|loop|manual]
 *
 * 隔离策略：isolatedEnv('agent-loop', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src import；模板目录只读拷贝进隔离区。零网络零付费：fetch 只放行离线端点桩，
 * 外层模型回复由脚本按消息历史驱动，内层生文/生图/配音与 ffmpeg 合成分别由响应桩与本地 lavfi 夹具承担。
 *
 * 本文件只是薄入口：现场与离线桩在 probes/agent-loop/harness.ts，各区段断言按节分文件；
 * 入口静态导入首条必须是 bootstrap，它把隔离副作用钉在任何 src 载入之前。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cleanup, SECTIONS } from './probes/agent-loop/bootstrap'
import { makeChecker, runSections } from './probe-lib'

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-agent-loop')
const checker = makeChecker(log)

await runSections({
  log,
  title: 'agent-loop',
  checker,
  sections: SECTIONS,
  runners: {
    e2e: async () => (await import('./probes/agent-loop/e2e')).runE2e(checker),
    feedback: async () => (await import('./probes/agent-loop/feedback')).runFeedback(checker),
    tooling: async () => (await import('./probes/agent-loop/tooling')).runTooling(checker),
    plan: async () => (await import('./probes/agent-loop/plan')).runPlan(checker),
    capability: async () => (await import('./probes/agent-loop/capability')).runCapability(checker),
    budget: async () => (await import('./probes/agent-loop/budget')).runBudget(checker),
    loop: async () => (await import('./probes/agent-loop/loop')).runLoop(checker),
    manual: async () => (await import('./probes/agent-loop/manual')).runManual(checker),
    'default-first': async () => (await import('./probes/agent-loop/default-first')).runDefaultFirst(checker),
  },
  cleanup,
})
