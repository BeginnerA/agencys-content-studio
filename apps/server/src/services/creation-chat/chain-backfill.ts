import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, pipelineRuns, type PipelineRun } from '../../db/schema'
import { hashJson } from '../../hash'
import { recipeSchema, type CreationRecipe } from './recipe'
import { RETIRED_EASY_TEMPLATE_KEYS } from './retired-easy-templates'

function approvedRecipe(raw: string | null): CreationRecipe | null {
  if (!raw) return null
  try {
    const parsed = recipeSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function inputRecipe(raw: string): CreationRecipe | null {
  try {
    const input: unknown = JSON.parse(raw)
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null
    const encoded = (input as Record<string, unknown>).recipe
    return typeof encoded === 'string' ? approvedRecipe(encoded) : null
  } catch {
    return null
  }
}

function frozenTemplateMatches(run: PipelineRun, recipe: CreationRecipe): boolean {
  if (!run.templateSnapshot) return false
  try {
    return hashJson(JSON.parse(run.templateSnapshot)) === recipe.templateHash
  } catch {
    return false
  }
}

/** 存量行的链身份按「错标的后果」分档，而不是按证据强弱统一处理：
 *  把轻松创作 run 错标成 route，等于让派发闸放行它继续真实付费；错标成 easy 的代价只是多拒一步
 *  （退场链的历史行只剩只读查看价值）。因此模板键属于已退场轻松创作名单的存量行一律判 easy，
 *  不看运行快照哈希、也不看会话对账——这两类判据都可能因数据修补而失败，失败即不可回退。
 *  收敛面同时覆盖已被误判成 route 的存量行：本回填只在启动时跑一次，刷完不再是 NULL，
 *  若不在此处一次性纠正，误判将永久留在闸外。 */
async function convergeRetiredEasyRuns(): Promise<void> {
  await db
    .update(pipelineRuns)
    .set({ chainKind: 'easy' })
    .where(and(inArray(pipelineRuns.templateKey, [...RETIRED_EASY_TEMPLATE_KEYS]), or(isNull(pipelineRuns.chainKind), ne(pipelineRuns.chainKind, 'easy'))))
}

/** 退场名单之外的存量 NULL 仍走证据链：只接受完整批准 recipe；会话存在时对账归属与批准内容，
 *  会话删除时只信任冻结模板摘要，其余冻结为 route。 */
export async function backfillLegacyRunChains(): Promise<void> {
  await convergeRetiredEasyRuns()
  const legacyRuns = await db.select().from(pipelineRuns).where(isNull(pipelineRuns.chainKind))
  for (const run of legacyRuns) {
    let recipe = inputRecipe(run.input)
    if (recipe) {
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, recipe.sessionId))
      if (session) {
        if (session.projectId !== run.projectId || session.runId !== run.id) continue
        const approved = approvedRecipe(session.approvedPlan)
        if (!approved || hashJson(approved) !== hashJson(recipe)) continue
      } else {
        const [linked] = await db.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.runId, run.id)).limit(1)
        if (linked) continue
      }
    } else {
      const sessions = await db
        .select()
        .from(creationSessions)
        .where(and(eq(creationSessions.runId, run.id), eq(creationSessions.projectId, run.projectId)))
      recipe =
        sessions
          .map((session) => ({
            session,
            recipe: approvedRecipe(session.approvedPlan),
          }))
          .find((candidate) => candidate.recipe?.sessionId === candidate.session.id)?.recipe ?? null
      if (!recipe) continue
    }
    if (!frozenTemplateMatches(run, recipe)) continue
    await db.update(pipelineRuns).set({ chainKind: 'easy' }).where(eq(pipelineRuns.id, run.id))
  }
  await db.update(pipelineRuns).set({ chainKind: 'route' }).where(isNull(pipelineRuns.chainKind))
}
