/**
 * 贴片时间轴装配：读 overlay-json 文本资产 → 解析规整 → 交给合成参数构建。
 * 无输入 / 无 CJK 字体 / 零有效条目 → 返回 null（合成链逐字节不变），并在运行日志留痕。
 * overlay-json 本身非法（JSON 坏）直接抛错：契约破坏不应静默产出无贴片的成片。
 *
 * 计划本身与画幅无关：字号按各输出高度在 buildComposeArgs 里换算，主路与派生画幅共用同一份计划。
 */
import { parseOverlayPlan, type OverlaySpec } from './overlay'
import { resolveCjkFont } from './title-card'
import { round3 } from './util'
import type { StepContext } from '../../context'

export interface OverlayPlan {
  overlays: OverlaySpec[]
  fontAbs: string
}

export async function prepareOverlayPlan(
  ctx: StepContext,
  opts: { totalSec: number; defaultSize: number },
): Promise<OverlayPlan | null> {
  const ids = ctx.assetIdsOf('overlays')
  if (ids.length === 0) return null
  const fontAbs = resolveCjkFont()
  if (!fontAbs) {
    ctx.log('贴片时间轴跳过：本机未找到可用 CJK 字体')
    return null
  }
  const raw = await ctx.readText(ids[0]!)
  const plan = parseOverlayPlan(raw, { totalSec: round3(opts.totalSec), defaultSize: opts.defaultSize })
  if (plan.overlays.length === 0) {
    ctx.log(`贴片时间轴无有效条目（无效丢弃 ${plan.dropped} 条），跳过烧录`)
    return null
  }
  ctx.log(`贴片时间轴 ${plan.overlays.length} 条（无效丢弃 ${plan.dropped} 条）`)
  return { overlays: plan.overlays, fontAbs }
}