/**
 * 多阶段质量核验探针入口。
 *
 * 覆盖面：
 *   1. 适配器 — QC 报告 / 交付认证 / 评分到 QualityIssueInput 的转换
 *   2. 门禁评估 — 豁免 / 撤销豁免 / 重新评估的生命周期
 *   3. 阶段核验服务 — runStage / runAllStages 的编排
 *   4. 存储 — 表结构、索引、约束与数据完整性
 *   5. 端点 — 全部 5 条 quality-gates 路由的 REST 契约
 *   6. 面板 — 门禁面板的取数时序（阶段可见但没门禁行时不发详情请求）与状态可见性
 *
 * 约束：不调用真实模型、不联网、使用完全隔离的 SQLite + 种子数据。
 */
import { cleanup } from './probes/m73/bootstrap'
import { makeChecker, runSections } from './probe-lib'

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m73')
const checker = makeChecker(log)

await runSections({
  log,
  title: 'M73',
  checker,
  cleanup,
  sections: ['adapters', 'gate-eval', 'service', 'storage', 'endpoints', 'panel'],
  runners: {
    adapters: async () => (await import('./probes/m73/adapters')).runAdapters(checker),
    'gate-eval': async () => (await import('./probes/m73/gate-eval')).runGateEval(checker),
    service: async () => (await import('./probes/m73/service')).runService(checker),
    storage: async () => (await import('./probes/m73/storage')).runStorage(checker),
    endpoints: async () => (await import('./probes/m73/endpoints')).runEndpoints(checker),
    panel: async () => (await import('./probes/m73/panel')).runPanel(checker),
  },
})

log.info('M73 assertion totals', { passed: checker.passed, failed: checker.failed })
