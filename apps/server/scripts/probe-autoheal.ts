/**
 * 无人值守失败自愈环探针（零付费、离线、真实 HTTP 端点）。
 *
 * 覆盖行为：
 *   - 项目开关默认关闭时，失败 run 与既有行为一致（零重投、零新调用、零审计）；
 *   - 开关开启且供应商明确未受理 → 恰好一次原地重投，成功则继续到 completed；
 *   - 重投后仍失败 → 停止并留下可读原因，不投第三次；
 *   - 跳过留痕把窗口推到溢出后 → 仍读到窗口外的重投证据，不再投第二次；
 *   - 再入执行器异常回滚（尾部派发登记换成停止留痕）→ 同样只裁展示类尾巴，不丢掉更早的重投证据；
 *   - 回滚链路走真实入口（再入执行器抛错）→ 停止留痕自身占用一次再入额度，同一 run 再次落败零第二次付费再入，
 *     且该停止痕不被读成未收口（运行转完成时不写 result/retry_succeeded）；
 *   - 受理状态不明（已取得外部 task_id）→ 零重投，只留跳过判定；
 *   - 网络侧失败（错误文本无供应商拒绝码）→ 受理不可确认，同样零重投；
 *   - 编排链分段失败 → 零重投、留 chain_segment 跳过痕，链推进仍由 workflow 服务接管（失败即暂停）；
 *   - 批次成员失败 → 零重投、留 batch_member 跳过痕，批次仍按既有 pump 收敛；
 *   - 启用跨集连续性的 run 失败 → 零重投、留 continuity_requires_approval 跳过痕，
 *     并把模板声明键与归一化/判定两侧实际读取的键名对账；
 *   - easy 会话链正在退场：历史失败 run 命中自愈只落 skip/easy_retired 留痕，不自动重投、不转接会话、不抛错；
 *   - 人工闸（waiting_input）永不被自动批准；
 *   - 资产 token 文法对齐：物化成 id 数组后，含资产输入的在线启动入口不再被 files 归一化拒绝。
 *
 * 全部模型调用由离线 fetch 桩承担；不读真实库、不写真实工作区。
 * 实现按职责分片：autoheal-harness.ts（隔离环境与夹具基建，唯一初始化点）、
 * autoheal-core.ts（短分节）、autoheal-branches.ts（长分节）；本入口只做装配。
 */
import { runSections } from './probe-lib'
import { checker, cleanup, ensureFixtureTemplates, ensureLlmConfig, ensureMediaConfigs, log } from './autoheal-harness'
import { probeBudgetGate, probeDisabled, probeHumanGate, probePublicationsSurface, probeRetryExhausted, probeRetryOnce, probeSubmissionAmbiguous, probeTimeoutNoRetry } from './autoheal-core'
import { probeAssetToken, probeBatchMember, probeChainSegment, probeContinuity, probeEasyBranch } from './autoheal-branches'
import { probeAgentLoopDelivery, probeAgentLoopEnter, probeAgentLoopReconcile, probeAgentLoopSkips, probeAgentLoopStatic, probeLedgerRevertQuota, probeLedgerWindow } from './autoheal-agent-loop'

await runSections({
  log,
  title: 'AUTOHEAL',
  checker,
  cleanup,
  sections: ['agent-loop-static', 'agent-loop-enter', 'agent-loop-skips', 'agent-loop-delivery', 'agent-loop-reconcile', 'agent-loop-ledger', 'agent-loop-revert-quota', 'disabled', 'retry-once', 'retry-exhausted', 'submission-ambiguous', 'timeout-no-retry', 'budget-gate', 'human-gate', 'chain-segment', 'batch-member', 'continuity', 'easy-branch', 'publications', 'asset-token'],
  registry: async () => {
    await ensureFixtureTemplates()
    await ensureLlmConfig()
    await ensureMediaConfigs()
  },
  runners: {
    disabled: probeDisabled,
    'retry-once': probeRetryOnce,
    'retry-exhausted': probeRetryExhausted,
    'submission-ambiguous': probeSubmissionAmbiguous,
    'timeout-no-retry': probeTimeoutNoRetry,
    'budget-gate': probeBudgetGate,
    'human-gate': probeHumanGate,
    'chain-segment': probeChainSegment,
    'batch-member': probeBatchMember,
    continuity: probeContinuity,
    'easy-branch': probeEasyBranch,
    publications: probePublicationsSurface,
    'asset-token': probeAssetToken,
    'agent-loop-static': probeAgentLoopStatic,
    'agent-loop-enter': probeAgentLoopEnter,
    'agent-loop-skips': probeAgentLoopSkips,
    'agent-loop-delivery': probeAgentLoopDelivery,
    'agent-loop-reconcile': probeAgentLoopReconcile,
    'agent-loop-ledger': probeLedgerWindow,
    'agent-loop-revert-quota': probeLedgerRevertQuota,
  },
})
