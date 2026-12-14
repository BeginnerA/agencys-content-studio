/**
 * 探针（轻松创作第二批：中途审阅暂停 / 候选版本选择 / 自然语言局部返修）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m42.ts [--section=review-template|review-chain|review-api|candidates|rework|messages]
 *
 * 隔离策略：isolatedEnv('m42') 一次性临时目录（独立 studio.db + workspace），必须在任何 src import 前调用。
 * 模板目录**只读拷贝**进隔离区（不 bridge，探针自建闸门模板不得写回仓库），prompts 走 junction 桥接。
 * 零网络、零付费：LLM/媒体 fetch 全部阻断；引擎执行链只在离线 literal 模板上真跑，
 * 涉及 easy-video* 真模板的分节一律先 stub engine.startRun（审阅决策仍走真 engine.approveGate/rejectGate）。
 *
 * 分册结构：夹具与共享助手在 probes/m42/lib.ts，六个断言分节各一文件。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('m42', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_M42_KEY = 'probe-offline-secret-key-42c7'

const SECTIONS = ['review-template', 'review-chain', 'review-api', 'candidates', 'rework', 'messages'] as const

const main = async (): Promise<void> => {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m42')
  const checker: Checker = makeChecker(log)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('探针禁止外部网络') }

  const { makeCtx } = await import('./probes/m42/lib')
  const ctx = makeCtx(checker, tmp)

  await runSections({
    log, title: 'M42', checker, sections: SECTIONS, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() },
    runners: {
      'review-template': async () => (await import('./probes/m42/review-template')).runReviewTemplate(ctx),
      'review-chain': async () => (await import('./probes/m42/review-chain')).runReviewChain(ctx),
      'review-api': async () => (await import('./probes/m42/review-api')).runReviewApi(ctx),
      candidates: async () => (await import('./probes/m42/candidates')).runCandidates(ctx),
      rework: async () => (await import('./probes/m42/rework')).runRework(ctx),
      messages: async () => (await import('./probes/m42/messages')).runMessages(ctx),
    },
  })
}

void main()
