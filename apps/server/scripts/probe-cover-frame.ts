/**
 * 封面取帧探针（ffmpeg_merge 封面抽取点解析 + 片长钳制）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-cover-frame.ts
 *
 * 纯函数层：resolveCoverAt 决定从成片第几秒抽封面（参数优先、非法回退默认），
 * clampCoverAt 把抽取点钳进 [0, 片长-0.05]——越界会被 ffmpeg 抽出零帧，封面落资产时读文件失败，整步判错。
 * 该探针不触发 ffmpeg、不触网、不建库：只断言解析与钳制的取值。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('coverframe')

const SECTIONS = ['pure'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-cover-frame')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'COVER-FRAME',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    pure: async () => {
      const { resolveCoverAt, clampCoverAt } = await import('../src/pipeline/actions/ffmpeg-merge/cover')

      // —— 默认抽取点：片头 + 字卡 + 0.2s（与未接参数时的既有行为一致）——
      const dflt = resolveCoverAt({ coverAtParam: undefined, introSec: 1, cardSec: 1 })
      check(dflt.atSec === 2.2 && dflt.source === 'default', '无参数 → 片头+字卡+0.2 秒，标记 default')
      const rounded = resolveCoverAt({ coverAtParam: undefined, introSec: 0.3333, cardSec: 0 })
      check(rounded.atSec === 0.533, '默认值保留三位小数（0.3333+0.2 → 0.533）')

      // —— 参数生效：数字与数字串都接受（run 级输入桥可能传字符串）——
      const p2 = resolveCoverAt({ coverAtParam: 2, introSec: 1, cardSec: 1 })
      check(p2.atSec === 2 && p2.source === 'param', '参数 2 → 取成片第 2 秒')
      const ps = resolveCoverAt({ coverAtParam: '2.5', introSec: 1, cardSec: 1 })
      check(ps.atSec === 2.5 && ps.source === 'param', '数字串 2.5 → 按数字生效')
      const p0 = resolveCoverAt({ coverAtParam: 0, introSec: 1, cardSec: 1 })
      check(p0.atSec === 0 && p0.source === 'param', '参数 0 → 首帧，不回退默认')

      // —— 非法参数：回退默认并打 rejected（留痕供运行日志说明为什么没用参数）——
      const neg = resolveCoverAt({ coverAtParam: -1, introSec: 1, cardSec: 1 })
      check(neg.atSec === 2.2 && neg.source === 'default' && neg.rejected === true, '负数 → 回退默认并标记 rejected')
      const bad = resolveCoverAt({ coverAtParam: 'abc', introSec: 1, cardSec: 1 })
      check(bad.atSec === 2.2 && bad.rejected === true, '非数字串 → 回退默认并标记 rejected')
      const nan = resolveCoverAt({ coverAtParam: Number.NaN, introSec: 1, cardSec: 1 })
      check(nan.atSec === 2.2 && nan.rejected === true, 'NaN → 回退默认并标记 rejected')

      // —— 片长钳制：越界会抽零帧，必须钳进 [0, 片长-0.05] ——
      check(clampCoverAt(95, 90) === 89.95, '抽取点 95s / 片长 90s → 钳到 89.95s')
      check(clampCoverAt(2, 90) === 2, '片长内不动')
      check(clampCoverAt(0, 90) === 0, '零秒保持零秒（不产生负值）')
      check(clampCoverAt(5, 0) === 5 && clampCoverAt(5, Number.NaN) === 5, '片长未知 → 原样返回（交给后续抽取失败暴露）')
    },
  },
})