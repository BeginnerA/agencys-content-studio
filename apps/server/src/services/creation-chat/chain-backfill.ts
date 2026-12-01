import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, pipelineRuns, type PipelineRun } from '../../db/schema'
import { hashJson } from '../../hash'
import { recipeSchema, type CreationRecipe } from './recipe'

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

/** 存量 NULL 只接受完整批准 recipe；会话存在时对账归属与批准内容，会话删除时只信任冻结模板摘要，其余冻结为 route。 */
export async function backfillLegacyRunChains(): Promise<void> {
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
        const [linked] = await db.select({ id: creationSessions.id }).from(creationSessions)
          .where(eq(creationSessions.runId, run.id)).limit(1)
        if (linked) continue
      }
    } else {
      const sessions = await db.select().from(creationSessions).where(and(
        eq(creationSessions.runId, run.id),
        eq(creationSessions.projectId, run.projectId),
      ))
      recipe = sessions.map((session) => ({
        session,
        recipe: approvedRecipe(session.approvedPlan),
      })).find((candidate) => candidate.recipe?.sessionId === candidate.session.id)?.recipe ?? null
      if (!recipe) continue
    }
    if (!frozenTemplateMatches(run, recipe)) continue
    await db.update(pipelineRuns).set({ chainKind: 'easy' }).where(eq(pipelineRuns.id, run.id))
  }
  await db.update(pipelineRuns).set({ chainKind: 'route' }).where(isNull(pipelineRuns.chainKind))
}
