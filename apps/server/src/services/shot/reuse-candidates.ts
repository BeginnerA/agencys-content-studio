import type { PipelineRun, PipelineStep } from '../../db/schema'
import { loadEntityIndex } from '../character'
import { pickExistingRefs } from '../../pipeline/actions/reference-reuse'
import { parseOutputJson, type ShotSpec } from './helpers'

/**
 * 库内复用候选：与 ai_image 智能复用同一判定（实体首张参考图，auto 模式）。
 * 老 run 没有 output.reuse_by_shot 溯源、或改选后记录缺失时，工作台仍能列回并切回库内定妆照。
 */
export async function derivedReuseByShot(
  run: PipelineRun,
  step: PipelineStep,
  shots: ShotSpec[],
): Promise<Map<string, number>> {
  if (step.actionKey !== 'ai_image') return new Map()
  if (parseOutputJson(step.input)['ref_mode'] !== 'auto') return new Map()
  const [characters, scenes, props] = await Promise.all([
    loadEntityIndex(run.projectId, 'character'),
    loadEntityIndex(run.projectId, 'scene'),
    loadEntityIndex(run.projectId, 'prop'),
  ])
  return pickExistingRefs(
    shots.map((s) => ({
      id: s.id,
      characters: Array.isArray(s['characters']) ? (s['characters'] as string[]) : undefined,
      location: typeof s['location'] === 'string' ? (s['location'] as string) : undefined,
      props: Array.isArray(s['props']) ? (s['props'] as string[]) : undefined,
      category: typeof s['category'] === 'string' ? (s['category'] as string) : undefined,
    })),
    { characters, scenes, props },
  )
}
