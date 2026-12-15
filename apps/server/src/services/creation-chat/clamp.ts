/**
 * 轻松创作 ier A 后置钳制。
 *
 * 背景：LLM 生成 `CreationPlan` 时不知道当前 video 实例能力档位（`resolveVideoCaps`）；
 * 常在 `preflightPlan` 阶段抛 `duration_unsupported` / `aspect_unsupported` / `capabilities_unverified`，
 * 用户被迫「重新规划」。本特性引入 clamp：
 * - **有 caps（真源表命中）**：shot.duration 就近上取合法档位；plan.aspectRatio 不在集合内
 *   → 改为 `caps.aspectRatios[0]`（默认竖屏优先）；钳制后重算 plan.duration（保持
 *   `contract.ts` superRefine 的「镜头时长和 = 总时长」不变式）。
 * - **无 video 实例（hasVideo=false）**：`plan.mode='dynamic'` 强制降级 `'slideshow'`
 *   （多图配音），reason='视频能力未背书'。
 *
 * 红线：
 * - 只调数值/枚举，**不动 script / lines / shots 文本内容**（保留 LLM 创意）。
 * - **不静默降级**：每次钳制记入 `ClampReport.notes`，`planning.ts` 将 notes 追加到
 *   `assistant message` 尾部（「因当前视频模型能力上限：镜头 S3 时长 20→15 秒；...」）。
 * - **clamp 后仍走 preflightPlan**：若还有病态（如 `caps.aspectRatios=[]`），走原 throw 路径。
 */
import type { VideoModelCaps } from '../../adapters/video-capabilities'
import {
  creationPlanSchema,
  PLAN_DURATION_MIN,
  PLAN_DURATION_MAX,
  PLAN_SHOTS_MAX,
  PLAN_SHOT_DURATION_MAX,
  type CreationPlan,
} from './contract'
import { assertDialogueCapacity } from './dialogue'

/** 钳制后镜头时长和落在成片总时长契约区间之外时的不可满足描述（含用户可读原因）。 */
export interface ClampUnsatisfiable {
  /** no_usable_duration：模型没有任何满足契约单镜上界的档位；too_short：镜头和低于最短成片；too_long：超过最长成片；shot_limit：排满镜头上限仍低于最短成片 */
  kind: 'no_usable_duration' | 'too_short' | 'too_long' | 'shot_limit'
  /** 当前模型声明的单镜最长秒数 */
  maxShotSeconds: number
  /** 方案镜头数 */
  shotCount: number
  /** 按档位钳制后的镜头时长和 */
  sumSeconds: number
  minDuration: number
  maxDuration: number
  /** 达到最短成片所需的镜头数（shot_limit 时超过可用上限） */
  minShots: number
  /** 直接展示给用户的拒绝原因与后续动作 */
  message: string
}

function describeUnsatisfiable(
  sumSeconds: number,
  shotCount: number,
  maxShotSeconds: number,
  minShotSeconds: number,
): ClampUnsatisfiable {
  const base = {
    maxShotSeconds,
    shotCount,
    sumSeconds,
    minDuration: PLAN_DURATION_MIN,
    maxDuration: PLAN_DURATION_MAX,
  }
  if (sumSeconds > PLAN_DURATION_MAX) {
    const minSumSeconds = shotCount * minShotSeconds
    const reachableAtMin = minSumSeconds <= PLAN_DURATION_MAX
    const reachability = reachableAtMin
      ? `按当前镜头数把每镜缩到最短档 ${minShotSeconds} 秒可降到 ${minSumSeconds} 秒，仍可达标。`
      : `${shotCount} 个镜头即使都缩到最短档 ${minShotSeconds} 秒也有 ${minSumSeconds} 秒，仍超过上限。`
    const advice = reachableAtMin
      ? `请缩短单镜时长或减少镜头数量后重新规划。`
      : `请把镜头数量减到至多 ${minShotSeconds > 0 ? Math.floor(PLAN_DURATION_MAX / minShotSeconds) : 0} 个，或改用支持更短单镜档位的视频模型后重新规划。`
    return {
      ...base,
      kind: 'too_long',
      minShots: 0,
      message:
        `当前视频模型的单镜时长档位 ${minShotSeconds}–${maxShotSeconds} 秒，本次方案 ${shotCount} 个镜头合计 ${sumSeconds} 秒，` +
        `超过成片总时长上限 ${PLAN_DURATION_MAX} 秒。${reachability}${advice}` +
        `本次请求可能已计费。`,
    }
  }
  const minShots = Math.ceil(PLAN_DURATION_MIN / maxShotSeconds)
  const reachableSeconds = shotCount * maxShotSeconds
  if (minShots > PLAN_SHOTS_MAX) {
    return {
      ...base,
      kind: 'shot_limit',
      minShots,
      message:
        `当前视频模型的单镜最长 ${maxShotSeconds} 秒，即使排满方案上限 ${PLAN_SHOTS_MAX} 个镜头也只有 ` +
        `${maxShotSeconds * PLAN_SHOTS_MAX} 秒，达不到成片最短总时长 ${PLAN_DURATION_MIN} 秒。` +
        `请改用支持更长镜长的视频模型后重新规划。本次请求可能已计费。`,
    }
  }
  return {
    ...base,
    kind: 'too_short',
    minShots,
    message:
      `当前视频模型的单镜最长 ${maxShotSeconds} 秒，本次方案 ${shotCount} 个镜头即使都按最长档也只能凑到 ${reachableSeconds} 秒，` +
      `低于成片最短总时长 ${PLAN_DURATION_MIN} 秒。请增加镜头数量到至少 ${minShots} 个，` +
      `或改用支持更长镜长的视频模型后重新规划。本次请求可能已计费。`,
  }
}

export interface ClampReport {
  /** 每镜钳制明细（LLM 输出 → 钳后值）；未钳制的镜头不列 */
  shotDurations: Array<{ id: string; from: number; to: number }>
  /** 画幅钳制（LLM 输出 → 钳后值） */
  aspectRatio?: { from: string; to: string }
  /** 模式降级（dynamic → slideshow） */
  mode?: { from: string; to: string; reason: string }
  /** 供 assistant message 追加的人类可读短句 */
  notes: string[]
  /** 是否发生过任何钳制（false = plan 原样返回） */
  changed: boolean
  /** 钳制后无法同时满足模型档位与成片时长契约：调用方必须拒绝，不得把 plan 交给 schema 碰运气 */
  unsatisfiable?: ClampUnsatisfiable
}

/** 可供钳制与档位提示使用的合法档位：剔除契约单镜上界之外的档位（如模型档位写到了 20s） */
export function usableDurations(durations: number[]): number[] {
  return durations.filter((d) => d > 0 && d <= PLAN_SHOT_DURATION_MAX).sort((a, b) => a - b)
}

/** 就近上取合法档位；若都小于目标值 → 取最大档；空集合 → 原值 */
function snapToCapsDuration(target: number, durations: number[]): number {
  if (!durations.length) return target
  const sorted = [...durations].sort((a, b) => a - b)
  for (const d of sorted) if (d >= target) return d
  return sorted[sorted.length - 1]!
}

/**
 * 依视频能力真源表钳制方案。
 * @param plan LLM 原方案（不改动，本函数返回新对象）
 * @param caps 真源表命中的能力（null = 未登记模型，跳过数值钳制）
 * @param hasVideo 是否配置了 video 实例（false = 强制 slideshow）
 */
export function clampPlanToCaps(
  plan: CreationPlan,
  caps: VideoModelCaps | null,
  hasVideo: boolean,
): { plan: CreationPlan; report: ClampReport } {
  const report: ClampReport = { shotDurations: [], notes: [], changed: false }
  let next: CreationPlan = {
    ...plan,
    shots: plan.shots.map((s) => ({ ...s })),
    lines: [...plan.lines],
  }

  // 可用档位为空时先于对话分支与总时长判定响亮拒绝：任何成片时长形态都不得把无档位方案当成功态。
  if (caps) {
    const usable = usableDurations(caps.durations)
    if (!usable.length) {
      const declared = caps.durations.length
        ? `声明的单镜时长档位为 ${caps.durations.map((d) => `${d} 秒`).join('、')}`
        : '未声明任何单镜时长档位'
      report.unsatisfiable = {
        kind: 'no_usable_duration',
        maxShotSeconds: caps.durations.length ? Math.max(...caps.durations) : 0,
        shotCount: next.shots.length,
        sumSeconds: next.shots.reduce((acc, s) => acc + s.duration, 0),
        minDuration: PLAN_DURATION_MIN,
        maxDuration: PLAN_DURATION_MAX,
        minShots: 0,
        message:
          `当前视频模型${declared}，没有任何可用档位落在契约单镜时长上界 ${PLAN_SHOT_DURATION_MAX} 秒以内。` +
          `请改用支持单镜时长不超过 ${PLAN_SHOT_DURATION_MAX} 秒档位的视频模型，或调整该模型的单镜档位配置后重新规划。` +
          `本次请求可能已计费。`,
      }
      return { plan, report }
    }
  }

  if (plan.performance === 'dialogue') {
    if (!hasVideo || !caps) {
      report.notes.push(
        '人物对白需求已保留，当前视频能力未就绪，请检查配置；不会改为旁白或图文',
      )
      return { plan, report }
    }
    const durations = usableDurations(caps.durations)
    for (const shot of next.shots) {
      const duration = durations.find((d) => d >= shot.duration)
      if (!duration) {
        report.notes.push(
          `人物对白镜头 ${shot.id} 超出支持镜长，请调整方案；不能缩短或截断对白`,
        )
        return { plan, report }
      }
      shot.duration = duration
    }
    next.duration = next.shots.reduce((sum, s) => sum + s.duration, 0)
    try {
      creationPlanSchema.parse(next)
      assertDialogueCapacity(next)
    } catch {
      report.notes.push(
        '人物对白镜长调整后总时长或台词容量不合法，请修改方案后重新确认',
      )
      return { plan, report }
    }
    report.shotDurations = next.shots
      .filter((s, i) => s.duration !== plan.shots[i]!.duration)
      .map((s, i) => ({
        id: s.id,
        from: plan.shots.find((p) => p.id === s.id)!.duration,
        to: s.duration,
      }))
    report.changed = report.shotDurations.length > 0
    if (report.changed)
      report.notes.push(
        `人物对白镜长向上调整，总时长 ${plan.duration}→${next.duration}s`,
      )
    return { plan: next, report }
  }

  // ① 无 video 实例 → 强制降级 slideshow（有 caps 也不改，因为 hasVideo=false 意味着无 video endpoint）
  if (!hasVideo && next.mode === 'dynamic') {
    report.mode = {
      from: 'dynamic',
      to: 'slideshow',
      reason: '视频能力未背书（无可用 video 实例）',
    }
    report.notes.push('模式 dynamic→slideshow（未配置视频实例）')
    report.changed = true
    next = { ...next, mode: 'slideshow' }
  }

  // ② 有 caps 时按档位钳制（未登记模型跳过，交 preflight fail-closed）
  if (caps) {
    const sortedDurations = usableDurations(caps.durations)
    // 镜头时长
    for (const shot of next.shots) {
      if (!sortedDurations.includes(shot.duration)) {
        const snapped = snapToCapsDuration(shot.duration, sortedDurations)
        if (snapped !== shot.duration) {
          report.shotDurations.push({
            id: shot.id,
            from: shot.duration,
            to: snapped,
          })
          shot.duration = snapped
          report.changed = true
        }
      }
    }
    if (report.shotDurations.length > 0) {
      const detail = report.shotDurations
        .map((s) => `${s.id} ${s.from}→${s.to}s`)
        .join('；')
      report.notes.push(`镜头时长钳制：${detail}`)
    }
    // 总时长重算（superRefine 要求镜头时长和 = duration）；空可用档位已在进入钳制前拒绝
    const maxShotSeconds = sortedDurations[sortedDurations.length - 1]!
    const minShotSeconds = sortedDurations[0]!
    let sum = next.shots.reduce((acc, s) => acc + s.duration, 0)
    if (sum > PLAN_DURATION_MAX) {
      report.unsatisfiable = describeUnsatisfiable(
        sum,
        next.shots.length,
        maxShotSeconds,
        minShotSeconds,
      )
      return { plan, report }
    }
    if (sum < PLAN_DURATION_MIN) {
      // 可达性先于拒绝：镜头数 × 模型最长单镜仍够最短成片时，按档位把镜头时长往上补到区间内，
      // 而不是把「按档位 snap 后的当前和」误当成模型上限去拒绝一份本可满足的方案。
      if (next.shots.length * maxShotSeconds < PLAN_DURATION_MIN) {
        report.unsatisfiable = describeUnsatisfiable(
          sum,
          next.shots.length,
          maxShotSeconds,
          minShotSeconds,
        )
        return { plan, report }
      }
      const filled: string[] = []
      for (const shot of next.shots) {
        const deficit = PLAN_DURATION_MIN - sum
        if (deficit <= 0) break
        const higher = sortedDurations.filter((d) => d > shot.duration)
        if (!higher.length) continue
        // 优先取恰好补完缺口的最小档；补不满才升到模型最长档
        const target =
          higher.find((d) => d - shot.duration >= deficit) ??
          higher[higher.length - 1]!
        const from = shot.duration
        report.shotDurations.push({ id: shot.id, from, to: target })
        filled.push(`${shot.id} ${from}→${target}s`)
        shot.duration = target
        sum += target - from
      }
      if (filled.length) {
        report.notes.push(
          `镜头时长补齐到成片最短 ${PLAN_DURATION_MIN} 秒：${filled.join('；')}`,
        )
        report.changed = true
      }
    }
    if (sum !== next.duration) {
      report.notes.push(`成片时长 ${next.duration}→${sum}s（重算镜头和）`)
      next = { ...next, duration: sum }
      report.changed = true
    }
    // 画幅
    if (
      next.aspectRatio &&
      !caps.aspectRatios.includes(next.aspectRatio as '9:16' | '16:9' | '1:1')
    ) {
      const fallback = caps.aspectRatios[0]
      if (fallback) {
        report.aspectRatio = { from: next.aspectRatio, to: fallback }
        report.notes.push(
          `画幅 ${next.aspectRatio}→${fallback}（当前模型仅支持 ${caps.aspectRatios.join('/')}）`,
        )
        next = { ...next, aspectRatio: fallback }
        report.changed = true
      }
    }
  }

  return { plan: next, report }
}
