/**
 * 角色一致性工程探针入口。
 *
 * 覆盖面：
 *   1. 挑选 — 分层参考的挑选（隐式基线、状态命中优先、回退、上限）
 *   2. 上限 — 各供应商的参考数量与负向提示词能力注册表
 *   3. 服务 — 建在真实数据库之上的分层参考服务（增 / 改 / 删 / 回填 / 预览）
 *   4. 一致性 — 在真实链路上逐角色评估，评分传输用桩替换
 *   5. 端点 — 每条分层参考与一致性路由的 REST 契约（真实应用挂载），外加删除级联
 *   6. Ref-caps 引擎 — 真实 aiImage 入队：模型上限收紧落入 params 快照（所选 ⊆ 所发、上限收紧原因、回退轨迹）
 *   7. Gate rerun — 门禁重跑对持久结论行、人工豁免字段、状态推导与跨阶段产出归属的影响：
 *      重跑只刷新本轮测量行，不得带走跨重跑结论与人工裁定，也不得让按检查键落到别阶段的
 *      核验发现两处都不计入门禁或随重跑累积重复行
 *
 * 约束：不调用真实付费模型、不联网、使用完全隔离的 SQLite + 种子数据。
 */
import { blockedAttempts, cleanup } from './probes/m74/bootstrap'
import { makeChecker, runSections } from './probe-lib'

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-character-consistency')
const checker = makeChecker(log)

/**
 * 每节收尾复检外发纪律：默认 fetch 守卫一旦被调用即计数，计数不为零说明某条链路绕过了替身。
 * 逐节复检（而非只在评分节末尾查一次）才能证明其余各节的读写面同样没有真实网络出口。
 */
const guardNetwork = (name: string, run: () => Promise<void>) => async () => {
  await run()
  checker.check(blockedAttempts() === 0, `分节「${name}」收尾零未拦截外发（累计 ${blockedAttempts()} 次）`)
}

await runSections({
  log,
  title: 'Character-Consistency',
  checker,
  cleanup,
  sections: ['selection', 'caps', 'ref-caps-e2e', 'service', 'consistency', 'endpoints', 'gate-rerun'],
  runners: {
    selection: guardNetwork('selection', async () => (await import('./probes/m74/selection')).runSelection(checker)),
    caps: guardNetwork('caps', async () => (await import('./probes/m74/caps')).runCaps(checker)),
    'ref-caps-e2e': guardNetwork('ref-caps-e2e', async () => (await import('./probes/m74/ref-caps-e2e')).runRefCaps(checker)),
    service: guardNetwork('service', async () => (await import('./probes/m74/service')).runService(checker)),
    consistency: guardNetwork('consistency', async () => (await import('./probes/m74/consistency')).runConsistency(checker)),
    endpoints: guardNetwork('endpoints', async () => (await import('./probes/m74/endpoints')).runEndpoints(checker)),
    'gate-rerun': guardNetwork('gate-rerun', async () => (await import('./probes/m74/gate-rerun')).runGateRerun(checker)),
  },
})

log.info('character-consistency assertion totals', { passed: checker.passed, failed: checker.failed })
