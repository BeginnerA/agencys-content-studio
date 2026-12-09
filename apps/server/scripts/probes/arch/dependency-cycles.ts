/**
 * 循环依赖基线——probes/arch/dependency.ts 的棘轮断言读取本文件。
 *
 * 每一项是一组互相 import 的源文件（相对 apps/server/src，字典序），即建图实测到的一个强连通分量。
 * 基线是上限而不是许可：新增环判红；环被消解后条目允许暂时残留（不判红），但收紧时要把本文件一起改小，
 * 下面三个常量同步下调，否则基线自证断言会指出常量与条目不一致。
 * 自环（同一文件 import 自身）实测为 0 个；将来若出现，按单文件条目追加。
 *
 * 取数命令：cd apps/server && npx tsx scripts/probe-arch.ts --section=base-dependency
 * 取数时的建图规模：347 个源文件 / 0 条未解析相对依赖 / 0 个读取失败文件。
 */
export const CYCLE_BASELINE_SRC_FILES = 347
export const CYCLE_BASELINE_GROUPS = 7
export const CYCLE_BASELINE_MEMBERS = 38

/** 实测环组（每组成员字典序排列） */
export const CYCLE_BASELINE: readonly (readonly string[])[] = [
  // 成员 2：db/index.ts · db/seed.ts
  ['db/index.ts', 'db/seed.ts'],
  // 成员 2：db/quality-schema.ts · db/schema.ts
  ['db/quality-schema.ts', 'db/schema.ts'],
  // 成员 11：pipeline/actions/ai-text.ts · pipeline/actions/index.ts · pipeline/engine.ts · services/continuity/context.ts · services/continuity/invocation.ts · services/continuity/route-bridge.ts · services/continuity/run-binding.ts · services/continuity/targets.ts · services/continuity/workflow-bridge.ts · services/run-create.ts · services/workflow.ts
  ['pipeline/actions/ai-text.ts', 'pipeline/actions/index.ts', 'pipeline/engine.ts', 'services/continuity/context.ts', 'services/continuity/invocation.ts', 'services/continuity/route-bridge.ts', 'services/continuity/run-binding.ts', 'services/continuity/targets.ts', 'services/continuity/workflow-bridge.ts', 'services/run-create.ts', 'services/workflow.ts'],
  // 成员 16：routes/helpers.ts · services/canvas-spec.ts · services/character.ts · services/compose-config.ts · services/entity-references.ts · services/global-pool.ts · services/provenance.ts · services/rework/ledger.ts · services/shot/board.ts · services/shot/edits.ts · services/shot/import.ts · services/shot/index.ts · services/shot/reset.ts · services/shot/reuse-candidates.ts · services/shot/selection.ts · services/version-cleanup.ts
  ['routes/helpers.ts', 'services/canvas-spec.ts', 'services/character.ts', 'services/compose-config.ts', 'services/entity-references.ts', 'services/global-pool.ts', 'services/provenance.ts', 'services/rework/ledger.ts', 'services/shot/board.ts', 'services/shot/edits.ts', 'services/shot/import.ts', 'services/shot/index.ts', 'services/shot/reset.ts', 'services/shot/reuse-candidates.ts', 'services/shot/selection.ts', 'services/version-cleanup.ts'],
  // 成员 2：services/creation-chat/recipe.ts · services/strict-asr.ts
  ['services/creation-chat/recipe.ts', 'services/strict-asr.ts'],
  // 成员 2：services/creation/snapshot-diff.ts · services/creation/snapshots.ts
  ['services/creation/snapshot-diff.ts', 'services/creation/snapshots.ts'],
  // 成员 3：services/gate-eval.ts · services/stage-check-adapters.ts · services/stage-check.ts
  ['services/gate-eval.ts', 'services/stage-check-adapters.ts', 'services/stage-check.ts'],
]
