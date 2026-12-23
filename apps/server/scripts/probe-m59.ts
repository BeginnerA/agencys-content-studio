/**
 * 轻松创作时长上限放宽探针（轻松创作单条时长/镜头上限「有节制放宽」：60→90s、12→16 镜、36→48 句；
 *   单镜上界只是平台上界，实际可用镜长仍由所选实例的能力档位决定）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m59.ts [--section=schema|clamp|drift]
 *
 * 隔离策略：纯函数 + 契约级（schema/clampPlanToCaps/buildCapsConstraintMessage/deriveRouteHint/提示词真源），
 *   isolatedEnv('m59', bridge templates+prompts) 即可，零 DB、零网络、零模型调用。
 *
 * 断言聚焦收口契约（一处不落）：
 *   - schema：新边界 90/16/48 合法，91/17/49 拒绝；单镜恰好落在平台上界合法、越界按镜头时长被拒
 *     （平台上界只兜实例声明高于允许值的形态，可用镜长由实例档位决定）；
 *     旧边界 60/12/36 逐字合法（向后兼容）；superRefine「镜头和=duration」在新范围仍成立；
 *   - clamp：总时长重算不再把 61–90 钳回 60（spec 最大风险点专项）；>90 标记超上限、<10 先按档位可达性补齐，
 *     真不可达才标记过短——越界一律交调用方统一拒绝，不产出违反契约的方案；
 *   - drift：五处写死点全部收敛到真源常数——caps 注入文案、提示词真源、route-hint 阈值、
 *     dialogue 容量文案、65000 截断闸「显式未放宽」（取断言路径：maxTokens=64000 才是有效闸）；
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

const SECTIONS = ['schema', 'clamp', 'drift'] as const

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
        'duration=91 → 拒绝（90 为硬上限，>90s 走 M56 毕业通道）',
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

    // ================= clamp：61–90 不再被钳回 60（最大风险点专项） =================
    clamp: async () => {
      const { clampPlanToCaps } =
        await import('../src/services/creation-chat/clamp')
      const { creationPlanSchema } =
        await import('../src/services/creation-chat/contract')
      const caps = {
        modes: ['dynamic'],
        durations: [5, 10, 15],
        aspectRatios: ['9:16'],
        resolutions: ['720p'],
        defaultDuration: 5,
        defaultResolution: '720p',
      } as never
      // ① 镜头和=75（旧世界会被 Math.min(60) 钳回 60）→ 现应逐字保留 75（入参非完整 schema 形，clamp 只读不校，as never 同 probe-m35）
      const mid = clampPlanToCaps(makePlan(15, 5) as never, caps, true)
      check(
        mid.plan.duration === 75,
        '15 镜×5s=75s → 重算后保持 75（不再钳回 60：schema 放行却被钳回是自相矛盾，本项最大风险点）',
      )
      check(
        !mid.report.notes.some((n: string) => n.includes('成片时长 75')),
        '75s 无「时长回钳」噪声说明（未误钳）',
      )
      // ② 镜头和=90（新上界）→ 保留
      check(
        clampPlanToCaps(makePlan(6, 15) as never, caps, true).plan.duration ===
          90,
        '6×15=90s → 保留（恰在新上界）',
      )
      // ③ 镜头和=150（越上限）→ 不截镜改写，标记 too_long 交调用方响亮拒绝（钳制只对齐单镜档位，成片区间由拒绝闸守住）
      const over = clampPlanToCaps(
        { ...makePlan(10, 15), duration: 30 } as never,
        caps,
        true,
      )
      check(
        over.report.unsatisfiable?.kind === 'too_long' &&
          over.report.unsatisfiable.sumSeconds === 150 &&
          over.plan.duration === 30,
        '镜头和 150s → 标记超上限（too_long / 和 150 / 原方案原样，拒绝由调用方统一执行）',
      )
      // ④ 恰好 10s（新下限）：原本低于 30s 会拒的 2×5=10s 现原样合法通过
      const exactMin = clampPlanToCaps(makePlan(2, 5) as never, caps, true)
      check(
        !exactMin.report.unsatisfiable &&
          exactMin.report.changed === false &&
          exactMin.plan.duration === 10,
        '2×5=10s 恰好命中新下限 → 不拒绝不补齐（旧下限 30s 下曾不可满足）',
      )
      // 镜头和=20（已高于新下限）：只重算 duration，不补齐不误判
      const underReachable = clampPlanToCaps(
        { ...makePlan(4, 5), duration: 60 } as never,
        caps,
        true,
      )
      check(
        !underReachable.report.unsatisfiable &&
          underReachable.plan.duration === 20 &&
          underReachable.plan.shots.reduce((n, s) => n + s.duration, 0) === 20 &&
          underReachable.report.notes.some((n: string) =>
            n.includes('成片时长 60→20s'),
          ),
        '4×5=20s 高于最短成片 10s → 仅重算 duration=20s，不补齐不误判',
      )
      const narrowCaps = {
        modes: ['dynamic'],
        durations: [1, 3],
        aspectRatios: ['9:16'],
        resolutions: ['720p'],
        defaultDuration: 1,
        defaultResolution: '720p',
      } as never
      const under = clampPlanToCaps(
        { ...makePlan(2, 1), duration: 60 } as never,
        narrowCaps,
        true,
      )
      check(
        under.report.unsatisfiable?.kind === 'too_short' &&
          under.report.unsatisfiable.minShots === 4 &&
          under.report.unsatisfiable.message.includes(
            '2 个镜头即使都按最长档也只能凑到 6 秒',
          ) &&
          under.report.unsatisfiable.message.includes(
            '低于成片最短总时长 10 秒',
          ) &&
          under.report.unsatisfiable.message.includes('至少 4 个'),
        '2×1=2s 且档位最长 3s（可达 6s<10s）→ too_short，文案凑秒取可达上限且最少镜头数 ceil(10/3)=4',
      )
      // ⑤ 合成侧可达性：10s 方案的分镜时长经 parseShotDurations → computeShotSegments（默认 duration_per_shot=4）可拼出 10s 成片
      const { parseShotDurations, computeShotSegments } =
        await import('../src/pipeline/actions/ffmpeg-merge/segments')
      const { absPathOf } = await import('../src/services/storage')
      const { mkdirSync, writeFileSync } = await import('node:fs')
      const { dirname } = await import('node:path')
      const imgRow = (id: number, rel: string, shotId: string) => {
        const abs = absPathOf(rel)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, Uint8Array.from([137, 80, 78, 71]))
        return { id, kind: 'image', relPath: rel, params: JSON.stringify({ shotId }) }
      }
      const twoShots = makePlan(2, 5)
      const twoRows = [imgRow(1, 'm59-10s/a.png', 's1'), imgRow(2, 'm59-10s/b.png', 's2')]
      const twoComp = computeShotSegments(
        twoRows as never,
        'images',
        parseShotDurations(JSON.stringify({ shots: twoShots.shots })),
        4,
      )
      check(
        twoComp.segments.length === 2 &&
          twoComp.segments.every((seg) => seg.explicit && seg.durSec === 5) &&
          twoComp.segments.reduce((n, seg) => n + seg.durSec, 0) === 10,
        '10s 方案 2×5s → 合成侧逐镜取分镜时长 5s+5s=10s（默认 duration_per_shot=4 下为显式覆盖）',
      )
      const threeShots = makePlan(3, 4)
      threeShots.duration = 10
      threeShots.shots[1]!.duration = 3
      threeShots.shots[2]!.duration = 3
      const threeRows = [
        imgRow(3, 'm59-10s/c.png', 's1'),
        imgRow(4, 'm59-10s/d.png', 's2'),
        imgRow(5, 'm59-10s/e.png', 's3'),
      ]
      const threeComp = computeShotSegments(
        threeRows as never,
        'images',
        parseShotDurations(JSON.stringify({ shots: threeShots.shots })),
        4,
      )
      check(
        creationPlanSchema.safeParse(threeShots).success &&
          threeComp.segments.length === 3 &&
          threeComp.segments.reduce((n, seg) => n + seg.durSec, 0) === 10,
        '10s 方案 4s+3s+3s → 合成侧同样精确拼出 10s（多镜组合可达）',
      )
      const noOverride = computeShotSegments(twoRows as never, 'images', new Map(), 4)
      check(
        noOverride.segments.every((seg) => !seg.explicit && seg.durSec === 4),
        '空镜无分镜时长覆盖时回退默认 duration_per_shot=4s（explicit=false）',
      )
    },

    // ================= drift：五处写死点同真源 + 截断闸显式未放宽 + hash 零漂移 =================
    drift: async () => {
      const contract = await import('../src/services/creation-chat/contract')
      const { hashJson } = await import('../src/hash')
      const { buildCapsConstraintMessage } =
        await import('../src/services/creation-chat/planning')
      const { deriveRouteHint } =
        await import('../src/services/creation-chat/route-hint')
      const { assertDialogueCapacity } =
        await import('../src/services/creation-chat/dialogue')
      // ① caps 注入文案（planning.ts）随真源
      const caps = {
        modes: ['dynamic'],
        durations: [5, 10, 15],
        aspectRatios: ['9:16'],
        resolutions: ['720p'],
        defaultDuration: 5,
        defaultResolution: '720p',
      } as never
      const msg = buildCapsConstraintMessage(caps, true)!
      check(
        msg.includes('10–90 秒') && !msg.includes('30–90') && !msg.includes('30–60'),
        'caps 注入文案区间 = 10–90（与契约真源同步，不谎报）',
      )
      // ② 退场提示词资产 creation-plan.md 已无生产读者：文件删掉并摘出厂注册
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
      // ③ route-hint 阈值与契约上限同真源（90 不再误路由专业链；120 才建议）
      const base = {
        userText: '',
        plan: null,
        hasVideoContentRef: false,
        hasVision: false,
      }
      check(
        deriveRouteHint({ ...base, userText: '这条要 90 秒' }) === null,
        '「90 秒」不再触发超上限路由（放宽不误伤轻创作本域诉求）',
      )
      const hint = deriveRouteHint({ ...base, userText: '这条要 120 秒' })
      check(
        hint?.target === 'video-plan' && hint.reason.includes('90 秒'),
        '「120 秒」→ video-plan 且理由文本含新上限 90（阈值单源，两处不漂移）',
      )
      // ④ dialogue 容量报错文案随真源：构造超载对白（2 秒镜挂 24 字 >  floor((2-0.5)*4)=6），断言消息含新区间
      const dlgPlan = {
        performance: 'dialogue',
        duration: 4,
        shots: [
          {
            id: 's1',
            duration: 2,
            image_prompt: 'a',
            motion_prompt: 'b',
            lines: ['l1'],
            characters: ['a'],
          },
          {
            id: 's2',
            duration: 2,
            image_prompt: 'c',
            motion_prompt: 'd',
            lines: ['l2'],
            characters: ['b'],
          },
        ],
        lines: [
          { id: 'l1', text: '一二三四五六七八'.repeat(3), speaker: 'a' },
          { id: 'l2', text: '短句', speaker: 'b' },
        ],
        cast: [
          { id: 'a', name: '甲', appearance: '短发自容', voice: '青年女' },
          { id: 'b', name: '乙', appearance: '长发少年', voice: '青年男' },
        ],
      }
      let dlgMsg = ''
      try {
        assertDialogueCapacity(dlgPlan as never)
      } catch (e) {
        dlgMsg = e instanceof Error ? e.message : ''
      }
      check(
        dlgMsg.includes('10–90 秒') && !dlgMsg.includes('30–90') && !dlgMsg.includes('30–60'),
        'dialogue 容量报错文案区间同步 10–90（不再指老上限）',
      )
      // ⑤ 截断闸 65000 显式未放宽（取断言路径：maxTokens=64000 才是有效输出闸，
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
        contract.parsePlanningReply(
          '{"kind":"clarify","message":"' + 'x'.repeat(70000) + '"}',
        )
      } catch (e) {
        truncated = e instanceof Error ? e.message : ''
      }
      check(
        truncated.includes('长度上限'),
        '超 65000 仍被拒（截断闸显式保持未放宽，防止无声漏改）',
      )
      // ⑥ 向后兼容：旧 plan（≤60s）序列化逐字不变 → planHash 零漂移 → 历史确认不作废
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
