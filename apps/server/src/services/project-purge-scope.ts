/**
 * 项目彻底删除的归属覆盖面真源。
 *
 * 需要这张表的原因：purge 的清理语句原先是路由里逐表手抄的清单，新增一张挂项目的产物表时很容易
 * 只写建表与读侧、忘了写删除面——项目行没了而产物行还在，库里留下指向不存在项目的幽灵行。已实测到的
 * 后果有两处：排产的定时扫描会每轮认领这些行、发现项目不在又回拨状态等下一轮（日志无限刷），
 * 编排链列表在不传项目过滤时仍会把已删项目的链读出来。
 *
 * 本模块同时持有「声明」与「执行」：purgeProjectOwnedRows 是唯一的项目产物清理入口，项目彻底删除
 * 路由与「删除未立项会话连带清影子项目」都调它。原先两条链各抄一份表名清单，结果影子项目那条
 * 少抄了 characters 等表，项目行没了实体行还在——声明与执行放在一起，漏表只可能发生在同一处。
 * 常驻删除级联探针按真实 schema 与声明双向对账：库里出现未登记的表、或某张带 project_id 的表被
 * 标成非项目归属，都会判红。
 */
import { and, eq, inArray } from 'drizzle-orm'
import {
  assets,
  batches,
  budgetAlerts,
  canvasEdges,
  canvasGroups,
  canvasNodes,
  canvasSnapshots,
  canvases,
  characters,
  contentContinuityRecords,
  contentVersions,
  creationMessages,
  creationSessions,
  creationTurnEvents,
  creationTurns,
  creationVersions,
  editDocuments,
  episodeLinks,
  episodes,
  execInputs,
  execSnapshots,
  genTasks,
  memories,
  pipelineRuns,
  pipelineSteps,
  projects,
  publications,
  reworkRequests,
  reviewFindings,
  schedules,
  series,
  stage3dScenes,
  usageRecords,
  workflows,
} from '../db/schema'
import { clearLayeringRowsForProject, clearQualityRowsForRuns } from './entity-references'
import { GLOBAL_ONLY_PROJECT_ID } from './budget'
import type { Executor } from './continuity/contract'
import { GLOBAL_POOL_ID } from './global-pool'

/**
 * 不是项目的 project_id 取值。悬空普查必须先扣除它们，否则会把设计内的保留槽读成缺陷。
 * 0 是全局参考图池的虚拟归属（池资产有意跨项目共享，文件落在项目目录 0 段下）；
 * -1 是未归因账目槽（用量行归属列非空且无外键，负数编号保证不会撞上真实项目）。
 */
export const NON_PROJECT_OWNER_IDS: ReadonlySet<number> = new Set([GLOBAL_POOL_ID, GLOBAL_ONLY_PROJECT_ID])

/**
 * - `project`：带 project_id，由 purgeProjectOwnedRows 按项目 id 直接清掉
 * - `project-helper`：带 project_id，由 purgeProjectOwnedRows 内的剧集 / 排产段清掉
 * - `child`：不带 project_id，由 purgeProjectOwnedRows 按父行 id 集合清掉
 * - `service`：不带 project_id，由共享清理函数（分层登记 / 质量四表）按归属清掉
 * - `scoped`：归属藏在多态列里（scope + scope_id），按项目取值清掉
 * - `self`：projects 行本身
 * - `platform`：平台级配置，不随项目消失
 */
export type PurgeOwnership = 'project' | 'project-helper' | 'child' | 'service' | 'scoped' | 'self' | 'platform'

/** 库内每张表相对「项目彻底删除」的归属方式（迁移账本表除外）。 */
export const PURGE_OWNERSHIP: Record<string, { mode: PurgeOwnership; note: string }> = {
  projects: { mode: 'self', note: '项目行本身，级联最后一步删除' },

  assets: { mode: 'project', note: '产物文件按项目目录整体移除，行按 project_id 删' },
  gen_tasks: { mode: 'project', note: '生成任务台账' },
  pipeline_runs: { mode: 'project', note: '运行记录；删前先摘引擎调度' },
  characters: { mode: 'project', note: '实体（角色/道具/场景）' },
  memories: { mode: 'project', note: '项目记忆条目' },
  batches: { mode: 'project', note: '批次调度记录' },
  publications: { mode: 'project', note: '发布台账' },
  usage_records: { mode: 'project', note: '账目行；未归因槽保留在项目行之外' },
  content_continuity_records: { mode: 'project', note: '连续性台账，持有文档资产/版本引用，须先于资产与版本行删' },
  content_versions: { mode: 'project', note: '内容版本快照' },
  exec_inputs: { mode: 'project', note: '执行输入留痕' },
  exec_snapshots: { mode: 'project', note: '执行快照留痕' },
  creation_sessions: { mode: 'project', note: '轻松创作会话' },
  creation_versions: { mode: 'project', note: '对话工作区版本快照' },
  canvases: { mode: 'project', note: '创作画布；节点/边/分组/快照按画布 id 集合随删' },
  series: { mode: 'project-helper', note: '剧集主表；漏删会在系列视图留下无主剧' },
  episodes: { mode: 'project-helper', note: '集表；按 project_id 删（集号唯一索引含项目段，不会串项目）' },
  workflows: { mode: 'project-helper', note: '自动编排链；链列表缺省不过滤项目，漏删即可读到已删项目的链' },
  schedules: { mode: 'project-helper', note: '排产计划；到期扫描会反复认领无主行并刷日志' },
  rework_requests: { mode: 'project-helper', note: '精确返修请求；随其宿主运行同批消失' },
  review_findings: { mode: 'project', note: '审片问题单' },
  stage3d_scenes: { mode: 'project', note: '3D 导演台舞台文档；渲染图本身走 assets 清理' },
  edit_documents: { mode: 'project', note: '多轨剪辑文档；渲染产物与交换包走 assets 清理' },
  episode_links: { mode: 'project', note: '实体 / 资产所属集；按 project_id 删，不留无主集链接行' },

  pipeline_steps: { mode: 'child', note: '按本项目全部 run 的 id 集合删' },
  canvas_nodes: { mode: 'child', note: '按本项目画布 id 集合删' },
  canvas_edges: { mode: 'child', note: '按本项目画布 id 集合删' },
  canvas_groups: { mode: 'child', note: '按本项目画布 id 集合删' },
  canvas_snapshots: { mode: 'child', note: '按本项目画布 id 集合删' },
  creation_messages: { mode: 'child', note: '按本项目会话 id 集合删' },
  creation_turns: { mode: 'child', note: '对话工作区轮次；按本项目会话 id 集合删' },
  creation_turn_events: { mode: 'child', note: '对话工作区事件流；按本项目会话 id 集合删' },
  quality_scores: { mode: 'service', note: 'clearQualityRowsForRuns 按 run 归属清' },
  quality_issues: { mode: 'service', note: 'clearQualityRowsForRuns 按 run 归属清' },
  quality_gates: { mode: 'service', note: 'clearQualityRowsForRuns 按 run 归属清' },
  repair_runs: { mode: 'service', note: 'clearQualityRowsForRuns 按 run 归属清' },
  entity_references: { mode: 'service', note: 'clearLayeringRowsForProject 清分层登记（外键无级联，须先于实体与资产删）' },
  budget_alerts: { mode: 'scoped', note: 'scope=project 且 scope_id=本项目时删除；global 槽不属于任何项目' },

  api_providers: { mode: 'platform', note: '供应商目录，跨项目共用' },
  api_configs: { mode: 'platform', note: '通道实例配置，跨项目共用' },
  vendor_credentials: { mode: 'platform', note: '密钥保管条目，跨项目共用' },
  settings: { mode: 'platform', note: '全局设置' },
  style_presets: { mode: 'platform', note: '风格预设库' },
  voice_clones: { mode: 'platform', note: '音色库，按名字跨项目引用' },
  role_configs: { mode: 'platform', note: 'Agent 角色配置' },
}

/**
 * 删除一个项目名下的全部产物行，回显逐表行数（`projects` 行本身也在内，作为最后一步）。
 *
 * 这是项目归属清理的唯一入口：调用方须在同一事务内调用，并且自己负责前置护栏——归属确认、
 * 在途运行拦截、连续性台账在途复查、引擎调度摘除都不在这里做。删除顺序按依赖排：
 * 无级联外键的引用行（分层登记、质量四表）先清，再按父行 id 集合清子表，项目行最后消失。
 */
/** 计数一条带 returning 的删除；主键可能是自增整数或 UUID 文本，按行取即可。 */
const cnt = async (rows: Promise<Array<{ id: unknown }>>): Promise<number> => (await rows).length

export async function purgeProjectOwnedRows(executor: Executor, projectId: number): Promise<Record<string, number>> {
  const runIds = (await executor.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, projectId))).map((r) => r.id)
  const canvasIds = (await executor.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, projectId))).map((r) => r.id)
  // 消息表只挂 session_id 不挂项目：按本项目会话的 id 集合删，空集合自然零命中。
  const sessionIds = executor.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.projectId, projectId))
  const byIds = async (rows: Promise<Array<{ id: unknown }>>, ids: number[]): Promise<number> => (ids.length ? (await rows).length : 0)
  // 分层登记与一致性结果两张表的外键无级联：删实体/资产/run 前不清引用行，整笔删除即被外键拒。
  // 父行整批同事务消失，扁平派生列失去宿主，无需回跑重算。
  await clearLayeringRowsForProject(executor, projectId)
  const quality = await clearQualityRowsForRuns(executor, runIds)
  const extras = await purgeProjectOwnedExtras(executor, projectId)
  return {
    creationTurnEvents: await cnt(executor.delete(creationTurnEvents).where(inArray(creationTurnEvents.sessionId, sessionIds)).returning({ id: creationTurnEvents.id })),
    creationTurns: await cnt(executor.delete(creationTurns).where(inArray(creationTurns.sessionId, sessionIds)).returning({ id: creationTurns.id })),
    creationVersions: await cnt(executor.delete(creationVersions).where(eq(creationVersions.projectId, projectId)).returning({ id: creationVersions.id })),
    creationMessages: await cnt(executor.delete(creationMessages).where(inArray(creationMessages.sessionId, sessionIds)).returning({ id: creationMessages.id })),
    creationSessions: await cnt(executor.delete(creationSessions).where(eq(creationSessions.projectId, projectId)).returning({ id: creationSessions.id })),
    // 登记先于资产/版本清理：台账行引用 documentAssetId / documentVersionId，先删资产会让清理保护失效。
    continuityRecords: await cnt(executor.delete(contentContinuityRecords).where(eq(contentContinuityRecords.projectId, projectId)).returning({ id: contentContinuityRecords.id })),
    steps: await byIds(executor.delete(pipelineSteps).where(inArray(pipelineSteps.runId, runIds)).returning({ id: pipelineSteps.id }), runIds),
    findings: await cnt(executor.delete(reviewFindings).where(eq(reviewFindings.projectId, projectId)).returning({ id: reviewFindings.id })),
    stage3dScenes: await cnt(executor.delete(stage3dScenes).where(eq(stage3dScenes.projectId, projectId)).returning({ id: stage3dScenes.id })),
    editDocuments: await cnt(executor.delete(editDocuments).where(eq(editDocuments.projectId, projectId)).returning({ id: editDocuments.id })),
    episodeLinks: await cnt(executor.delete(episodeLinks).where(eq(episodeLinks.projectId, projectId)).returning({ id: episodeLinks.id })),
    runs: await cnt(executor.delete(pipelineRuns).where(eq(pipelineRuns.projectId, projectId)).returning({ id: pipelineRuns.id })),
    qualityIssues: quality.issues,
    qualityScores: quality.scores,
    qualityGates: quality.gates,
    repairRuns: quality.repairs,
    tasks: await cnt(executor.delete(genTasks).where(eq(genTasks.projectId, projectId)).returning({ id: genTasks.id })),
    assets: await cnt(executor.delete(assets).where(eq(assets.projectId, projectId)).returning({ id: assets.id })),
    batches: await cnt(executor.delete(batches).where(eq(batches.projectId, projectId)).returning({ id: batches.id })),
    // 未归因账目槽（project_id 为负数）不属于任何项目，按项目 id 取值删不会牵连它。
    usage: await cnt(executor.delete(usageRecords).where(eq(usageRecords.projectId, projectId)).returning({ id: usageRecords.id })),
    publications: await cnt(executor.delete(publications).where(eq(publications.projectId, projectId)).returning({ id: publications.id })),
    memories: await cnt(executor.delete(memories).where(eq(memories.projectId, projectId)).returning({ id: memories.id })),
    characters: await cnt(executor.delete(characters).where(eq(characters.projectId, projectId)).returning({ id: characters.id })),
    canvasEdges: await byIds(executor.delete(canvasEdges).where(inArray(canvasEdges.canvasId, canvasIds)).returning({ id: canvasEdges.id }), canvasIds),
    // 画布本体在此直删而非走画布删除服务，故分组/快照/节点三张子表也得按画布 id 集合一并清掉。
    canvasGroups: await byIds(executor.delete(canvasGroups).where(inArray(canvasGroups.canvasId, canvasIds)).returning({ id: canvasGroups.id }), canvasIds),
    canvasSnapshots: await byIds(executor.delete(canvasSnapshots).where(inArray(canvasSnapshots.canvasId, canvasIds)).returning({ id: canvasSnapshots.id }), canvasIds),
    canvasNodes: await byIds(executor.delete(canvasNodes).where(inArray(canvasNodes.canvasId, canvasIds)).returning({ id: canvasNodes.id }), canvasIds),
    canvases: await cnt(executor.delete(canvases).where(eq(canvases.projectId, projectId)).returning({ id: canvases.id })),
    // 追溯三表无外键，按依赖序清：exec_inputs → exec_snapshots → content_versions。
    execInputs: await cnt(executor.delete(execInputs).where(eq(execInputs.projectId, projectId)).returning({ id: execInputs.id })),
    execSnapshots: await cnt(executor.delete(execSnapshots).where(eq(execSnapshots.projectId, projectId)).returning({ id: execSnapshots.id })),
    contentVersions: await cnt(executor.delete(contentVersions).where(eq(contentVersions.projectId, projectId)).returning({ id: contentVersions.id })),
    ...extras,
    projects: await cnt(executor.delete(projects).where(eq(projects.id, projectId)).returning({ id: projects.id })),
  }
}

/**
 * 剧集 / 集 / 编排链 / 排产计划 / 返修请求 / 项目级预算告警段。
 * 草稿期就能建排产计划与编排链，所以删除未立项会话连带清影子项目时同样要走到这些表；
 * 漏一处，排产到期扫描就会反复认领无主行并刷日志。
 */
async function purgeProjectOwnedExtras(
  executor: Executor,
  projectId: number,
): Promise<Record<string, number>> {
  return {
    // 集先于剧：两表同事务消失，先删子行让任何中途读取都看不到「有剧无集」的半套状态。
    episodes: await cnt(executor.delete(episodes).where(eq(episodes.projectId, projectId)).returning({ id: episodes.id })),
    series: await cnt(executor.delete(series).where(eq(series.projectId, projectId)).returning({ id: series.id })),
    workflows: await cnt(executor.delete(workflows).where(eq(workflows.projectId, projectId)).returning({ id: workflows.id })),
    schedules: await cnt(executor.delete(schedules).where(eq(schedules.projectId, projectId)).returning({ id: schedules.id })),
    reworkRequests: await cnt(executor.delete(reworkRequests).where(eq(reworkRequests.projectId, projectId)).returning({ id: reworkRequests.id })),
    budgetAlerts: await cnt(
      executor
        .delete(budgetAlerts)
        .where(and(eq(budgetAlerts.scope, 'project'), eq(budgetAlerts.scopeId, projectId)))
        .returning({ id: budgetAlerts.id }),
    ),
  }
}
