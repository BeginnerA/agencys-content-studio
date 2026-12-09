/**
 * 封面落资产：从成片指定秒抽一帧写 JPEG，登记为 thumbnail 资产并返回资产 id。
 * 抽取点由调用方解析并钳进片长（见 cover.ts）；这里只负责执行与登记。
 */
import { statSync } from 'node:fs'
import { absPathOf, registerAsset, relPathOf } from '../../../services/storage'
import { runFfmpeg } from './exec'
import type { StepContext } from '../../context'

export async function extractCoverAsset(
  ctx: StepContext,
  input: { ffmpeg: string; outAbs: string; ep: string; coverAt: number; videoAssetId: number },
): Promise<number> {
  const coverName = `ep${input.ep}-cover-${Date.now()}.jpg`
  const coverRel = relPathOf(ctx.run.projectId, 'thumbnail', coverName)
  const coverAbs = absPathOf(coverRel)
  await runFfmpeg(ctx, input.ffmpeg, ['-y', '-ss', String(input.coverAt), '-i', input.outAbs, '-frames:v', '1', '-q:v', '3', coverAbs])
  const coverAsset = await registerAsset(ctx.run.projectId, {
    runId: ctx.run.id,
    name: coverName,
    kind: 'image',
    purpose: 'thumbnail',
    relPath: coverRel,
    mime: 'image/jpeg',
    ext: 'jpg',
    fileSize: statSync(coverAbs).size,
    params: { sourceVideo: input.videoAssetId },
    tags: ['cover'],
    stepId: ctx.step.id,
  })
  ctx.log(`封面提取完成 asset#${coverAsset.id}`)
  return coverAsset.id
}