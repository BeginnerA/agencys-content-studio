/**
 * 实体名归一与创作链重跑关联探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-m75.ts [--section=entity-name|ref-reuse|chain-resume|reconcile|gate-reject]
 *
 * 锁定两个真实项目缺陷的根因与修复：
 *   ① 轻松创作链 run 在项目页「重跑」后丢失 workflow/自增段序/链种，且会话 runId 不跟随派生 run
 *      → 链不再推进、会话失联；重跑前须识别「受理状态不明」任务，避免重复计费。
 *   ② 分镜/角色名是裸名（「小小杨」），库里角色是带限定的名字（「小小杨（6个月）」）
 *      → 已有定妆照查不到而被重复生成，锚定注入也全部落空；状态变体（「小小杨·梦境」）必须复用
 *      同一实体的既有定妆照作参考生成，而不是零参考重画。
 *
 * 播种口径：项目/会话/角色/参考图/确认链均走真实端点与服务；运行失败与「受理状态不明」任务
 * 属执行历史输入（无独立服务形态），按既有引擎探针同款方式直建。engine.startRun 打桩，零外发零计费。
 */
import { blockedAttempts, cleanup } from './probes/m75/bootstrap'
import { makeChecker, runSections } from './probe-lib'

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m75')
const checker = makeChecker(log)

const guardNetwork = (name: string, run: () => Promise<void>) => async (): Promise<void> => {
  await run()
  checker.check(blockedAttempts() === 0, `分节「${name}」收尾零未拦截外发（累计 ${blockedAttempts()} 次）`)
}

const { runEntityName } = await import('./probes/m75/entity-name')
const { runRefReuse } = await import('./probes/m75/ref-reuse')
const { runChainResume } = await import('./probes/m75/chain-resume')
const { runReconcile } = await import('./probes/m75/reconcile')
const { runGateReject } = await import('./probes/m75/gate-reject')

await runSections({
  log,
  title: 'M75',
  checker,
  cleanup,
  sections: ['entity-name', 'ref-reuse', 'chain-resume', 'reconcile', 'gate-reject'],
  runners: {
    'entity-name': guardNetwork('entity-name', () => runEntityName(checker)),
    'ref-reuse': guardNetwork('ref-reuse', () => runRefReuse(checker)),
    'chain-resume': guardNetwork('chain-resume', () => runChainResume(checker)),
    reconcile: guardNetwork('reconcile', () => runReconcile(checker)),
    'gate-reject': guardNetwork('gate-reject', () => runGateReject(checker)),
  },
})
