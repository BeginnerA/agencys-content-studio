/**
 * 舞台现状快照：给 Agent 工具（get_stage_state）与系统消息共用的结构化事实。
 * 直接基于舞台文档（doc）与项目模型台账，字段名与工具参数同名，模型读到的键可直接回填。
 */
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets } from '../../db/schema'
import { parseJsonColumn } from '../json-column'
import { getStage } from '../stage3d'
import { readStage3dLibraryStatus } from '../stage3d/library'
import type { Stage3dDoc } from '../stage3d/doc'

export interface Stage3dModelView {
  id: number
  name: string
  format: 'glb' | 'fbx'
  purpose: string | null
  heightM: number | null
}

export interface Stage3dAgentSnapshot {
  stage: { id: number; projectId: number; name: string }
  doc: Stage3dDoc
  library: { ready: boolean; reason: string | null; counts: Record<string, number> }
  models: Stage3dModelView[]
}

export function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 项目内已上传模型与导入角色（assets kind=model）：快照与 list_project_models 共用一份读法 */
export async function listStage3dProjectModels(projectId: number, limit = 40): Promise<Stage3dModelView[]> {
  const rows = await db
    .select({ id: assets.id, name: assets.name, purpose: assets.purpose, params: assets.params })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'model'), isNull(assets.deletedAt)))
    .orderBy(desc(assets.id))
    .limit(limit)
  return rows.map((r) => {
    const params = parseJsonColumn<Record<string, unknown>>(r.params, {})
    const height = Number(params['heightM'])
    const isFbx = r.purpose === 'stage3d_character' || params['modelKind'] === 'fbx'
    return {
      id: r.id,
      name: r.name,
      format: isFbx ? 'fbx' : 'glb',
      purpose: r.purpose,
      heightM: isFbx && Number.isFinite(height) && height > 0 ? height : null,
    }
  })
}

export async function buildStage3dAgentSnapshot(stageId: number): Promise<Stage3dAgentSnapshot | null> {
  const stage = await getStage(stageId)
  if (!stage) return null
  const readiness = readStage3dLibraryStatus()
  const models = await listStage3dProjectModels(stage.projectId)
  return {
    stage: { id: stage.id, projectId: stage.projectId, name: stage.name },
    doc: stage.doc,
    library: { ready: readiness.ready, reason: readiness.reason, counts: readiness.counts },
    models,
  }
}
