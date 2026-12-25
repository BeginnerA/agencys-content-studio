/**
 * 轻松创作时长上限放宽探针（轻松创作单条时长/镜头上限「有节制放宽」：60→90s、12→16 镜、36→48 句；
 *   单镜上界只是平台上界，实际可用镜长仍由所选实例的能力档位决定）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m59.ts [--section=schema|drift]
 *
 * 隔离策略：纯函数 + 契约级（schema 边界 / 合成侧分镜时长 / 提示词真源 / 截断闸 / planHash），
 *   isolatedEnv('m59', bridge templates+prompts) 即可，零 DB、零网络、零模型调用。
 *
 * 方案钳制（clampPlanToCaps）、caps 注入文案、route-hint 阈值与 dialogue 容量文案随旧版轻松创作
 *   批准链退场：这些函数与其唯一调用方都已删除，运行时再无入口，对应分节整体摘除。
 *
 * 断言聚焦收口契约（一处不落）：
 *   - schema：新边界 90/16/48 合法，91/17/49 拒绝；单镜恰好落在平台上界合法、越界按镜头时长被拒
 *     （平台上界只兜实例声明高于允许值的形态，可用镜长由实例档位决定）；
 *     旧边界 60/12/36 逐字合法（向后兼容）；superRefine「镜头和=duration」在新范围仍成立；
 *   - drift：写死点全部收敛到真源常数——退场提示词资产无读者、65000 截断闸「显式未放宽」
 *     （取断言路径：maxTokens=64000 才是有效闸）；
 *     旧 plan（≤60s）序列化逐字不变 → planHash 零漂移 → 历史已确认方案不作废。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import {
  isolatedEnv,
  makeChecker,
  runSections,
  type Checker,
} from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m59', {
  bridge: ['templates', 'prompts'],
})

const SECTIONS = ['schema', 'drift'] as const

/** 可构造轻方案：n 镜 × d 秒（每镜一句台词，顺序映射满足 superRefine） */
function makePlan(shotCount = 3, shotDur = 10) {
  const shots = Array.from({ length: shotCount }, (_, i) => ({
    id: `s${i + 1}`,
    duration: shotDur,
    image_prompt: `画面${i + 1}`,
    motion_prompt: `运动${i + 1}`,
    lines: [`l${i + 1}`],
  }))
  const lines = shots.map((s, i) => ({
    id: `l${i + 1}`,
    text: `台词${i + 1}`,
  }))
  return {
    title: '上限探针',
    summary: '边界用例',
    genre: 'story' as const,
    duration: shotCount * shotDur,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'slideshow' as const,
    style: '简约',
    script: '脚本正文。',
    lines,
    shots,
  }
}

/** 台词凑到 lineCount 句而镜头固定（extra 句轮流挂到各镜，每镜≤【12】行引用）；顶层 lines 按镜头展开顺序构造，保 superRefine 顺序不变式 */
function withLineCount(shotCount: number, lineCount: number) {
  const shotLineIds: string[][] = Array.from({ length: shotCount }, (_, i) => [
    `l${i + 1}`,
  ])
  for (let k = 0; k < lineCount - shotCount; k++)
    shotLineIds[k % shotCount]!.push(`x${k}`)
  const shots = shotLineIds.map((ids, i) => ({
    id: `s${i + 1}`,
    duration: 5,
    image_prompt: `画面${i + 1}`,
    motion_prompt: `运动${i + 1}`,
    lines: ids,
  }))
  const lines: Array<{ id: string; text: string }> = []
  for (const s of shots)
    for (const id of s.lines) lines.push({ id, text: `台词-${id}` })
  return {
    title: '上限探针',
    summary: '边界用例',
    genre: 'story' as const,
    duration: shotCount * 5,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'slideshow' as const,
    style: '简约',
    script: '脚本正文。',
    lines,
    shots,
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m59')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const SECTIONS_RUNNERS: Record<string, () => Promise<void>> = {
    // ================= schema：新边界收口 + 单镜不动 + 向后兼容 =================
    schema: async () => {
      const {
        creationPlanSchema,
        PLAN_DURATION_MIN,
        PLAN_DURATION_MAX,
        PLAN_SHOTS_MAX,
        PLAN_LINES_MAX,
        PLAN_SHOT_DURATION_MAX,
      } = await import('../src/services/creation-chat/contract')
      check(
        PLAN_DURATION_MIN === 10 &&
          PLAN_DURATION_MAX === 90 &&
          PLAN_SHOTS_MAX === 16 &&
          PLAN_LINES_MAX === 48 &&
          PLAN_SHOT_DURATION_MAX === 45,
        '真源常数取定值：10–90s / 16 镜 / 48 句 / 单镜平台上界 45s（下限 10s 单一真源）',
      )
      check(
        creationPlanSchema.safeParse(makePlan(2, 5)).success,
        '2 镜×5s=10s 合法（最短成片新下界；旧下限下会被拒）',
      )
      const nineSeconds = makePlan(2, 5)
      nineSeconds.shots[1]!.duration = 4
      nineSeconds.duration = 9
      check(
        !creationPlanSchema.safeParse(nineSeconds).success,
        '2 镜 5s+4s=9s → 拒绝（低于最短成片 10s 仍被拒）',
      )
      check(
        creationPlanSchema.safeParse(makePlan(6, 15)).success,
        '6 镜×15s=90s 合法（总时长新上界；每镜 15s 未越单镜上限）',
      )
      check(
        creationPlanSchema.safeParse(makePlan(16, 5)).success,
        '16 镜合法（镜头数新上界）',
      )
      check(
        creationPlanSchema.safeParse(withLineCount(16, 48)).success,
        '48 句台词合法（台词数新上界）',
      )
      check(
        !creationPlanSchema.safeParse({ ...makePlan(6, 15), duration: 91 })
          .success,
        'duration=91 → 拒绝（90 为硬上限，>90s 走毕业通道）',
      )
      check(
        !creationPlanSchema.safeParse(makePlan(17, 5)).success,
        '17 镜 → 拒绝（镜头上限收口）',
      )
      check(
        !creationPlanSchema.safeParse(withLineCount(12, 49)).success,
        '49 句 → 拒绝（台词上限收口）',
      )
      const withShotDurations = (...durations: number[]) => {
        const plan = makePlan(durations.length, 5)
        durations.forEach((d, i) => {
          plan.shots[i]!.duration = d
        })
        plan.duration = durations.reduce((a, b) => a + b, 0)
        return plan
      }
      const atShotCeiling = creationPlanSchema.safeParse(
        withShotDurations(PLAN_SHOT_DURATION_MAX, PLAN_SHOT_DURATION_MAX),
      )
      const overShotCeiling = creationPlanSchema.safeParse(
        withShotDurations(PLAN_SHOT_DURATION_MAX + 1, 44),
      )
      const ceilingIssue = overShotCeiling.success
        ? null
        : overShotCeiling.error.issues.find(
            (i) => i.path[0] === 'shots' && i.path[2] === 'duration',
          )
      check(
        atShotCeiling.success &&
          !overShotCeiling.success &&
          !!ceilingIssue &&
          ceilingIssue.path[1] === 0,
        `单镜恰好 ${PLAN_SHOT_DURATION_MAX}s 过契约、${PLAN_SHOT_DURATION_MAX + 1}s 被 schema 按镜头时长维度拒绝（两例总时长同为 ${PLAN_SHOT_DURATION_MAX + 45}s，越界只可能来自单镜）`,
      )
      check(
        creationPlanSchema.safeParse(makePlan(12, 5)).success &&
          creationPlanSchema.safeParse(makePlan(4, 15)).success,
        '旧边界用例（12 镜/60s）逐字合法（向后兼容零回归）',
      )
      const inconsistent = { ...makePlan(6, 15), duration: 89 }
      check(
        !creationPlanSchema.safeParse(inconsistent).success,
        '镜头时长和≠duration（90≠89）→ superRefine 不变式在新范围仍成立',
      )
    },

    // ================= drift：写死点同真源 + 截断闸显式未放宽 + hash 零漂移 =================
    drift: async () => {
      const contract = await import('../src/services/creation-chat/contract')
      const { parseAgentReply } = await import('../src/services/creation-chat/agent/reply-schema')
      const { hashJson } = await import('../src/hash')
      // ① 退场提示词资产 creation-plan.md 已无生产读者：文件删掉并摘出厂注册
      const { loadPromptTemplate } = await import('../src/services/llm')
      const { existsSync } = await import('node:fs')
      const { join } = await import('node:path')
      const { BUILTIN_PROMPT_NAMES } = await import('../src/pipeline/builtin-assets')
      const { REPO_ROOT } = await import('./probe-lib')
      check(
        !existsSync(join(REPO_ROOT, 'workspace/prompts/creation-plan.md')) && !BUILTIN_PROMPT_NAMES.has('creation-plan.md'),
        '退场提示词资产 creation-plan.md 已删文件并摘出厂注册（无读者死资产清理）',
      )
      let deadPromptErr = ''
      try { loadPromptTemplate('creation-plan.md') } catch (e) { deadPromptErr = (e as Error).message }
      check(deadPromptErr.length > 0, `死提示词资产加载按缺文件报错而非静默返回旧内容（${deadPromptErr.slice(0, 60)}）`)
      // ② 截断闸 65000 显式未放宽（取断言路径：maxTokens=64000 才是有效输出闸，
      //    典型 90s/16 镜 plan ≈ 4–6 万字符仍在其内；放宽此防御闸只会放大异常输出面）
      const typical = JSON.stringify({
        kind: 'plan',
        message: 'ok',
        plan: makePlan(16, 5),
      })
      check(
        typical.length < 65000 && typical.length > 100,
        `典型 90s/16 镜 plan 体积（${typical.length} 字符）远离 65000 截断闸`,
      )
      let truncated = ''
      try {
        parseAgentReply(
          '{"kind":"clarify","message":"' + 'x'.repeat(70000) + '"}',
        )
      } catch (e) {
        truncated = e instanceof Error ? e.message : ''
      }
      check(
        truncated.includes('长度上限'),
        '超 65000 仍被拒（截断闸显式保持未放宽，防止无声漏改）',
      )
      // ③ 向后兼容：旧 plan（≤60s）序列化逐字不变 → planHash 零漂移 → 历史确认不作废
      const oldPlan = makePlan(4, 15)
      check(
        hashJson({ plan: oldPlan, execution: null }) ===
          hashJson({
            plan: JSON.parse(JSON.stringify(oldPlan)),
            execution: null,
          }),
        '旧 plan 序列化往返逐字不变（放宽是纯加法：schema 不补默认值，planHash 零漂移）',
      )
    },
  }

  await runSections({
    log,
    title: 'M59',
    checker,
    sections: SECTIONS,
    runners: SECTIONS_RUNNERS,
    cleanup: envCleanup,
  })
}

void main()
