/**
 * 贴片时间轴装配：读 overlay-json 文本资产 → 解析规整 → drawtext 片段。
 * 无输入 / 无 CJK 字体 / 零有效条目 → 返回空数组（合成链逐字节不变），并在运行日志留痕。
 * overlay-json 本身非法（JSON 坏）直接抛错：契约破坏不应静默产出无贴片的成片。
 */
import { buildOverlayFilters, parseOverlayPlan } from './overlay'
import { resolveCjkFont } from './title-card'
import { round3 } from './util'
import type { StepContext } from '../../context'

export async function prepareOverlayFilters(
  ctx: StepContext,
  opts: { totalSec: number; width: number; height: number; defaultSize: number },
): Promise<string[]> {
  const ids = ctx.assetIdsOf('overlays')
  if (ids.length === 0) return []
  const fontAbs = resolveCjkFont()
  if (!fontAbs) {
    ctx.log('贴片时间轴跳过：本机未找到可用 CJK 字体')
    return []
  }
  const raw = await ctx.readText(ids[0]!)
  const plan = parseOverlayPlan(raw, { totalSec: round3(opts.totalSec), defaultSize: opts.defaultSize })
  if (plan.overlays.length === 0) {
    ctx.log(`贴片时间轴无有效条目（无效丢弃 ${plan.dropped} 条），跳过烧录`)
    return []
  }
  ctx.log(`贴片时间轴 ${plan.overlays.length} 条（无效丢弃 ${plan.dropped} 条）`)
  return buildOverlayFilters(plan.overlays, { fontAbs, width: opts.width, height: opts.height })
}