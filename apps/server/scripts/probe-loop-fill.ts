/**
 * 循环补齐探针（该镜配音总长超过 clip 实测时，画面循环铺满到台词结束）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-loop-fill.ts [--section=pure|live]
 *
 * 三面判据：
 *   ① 决策（pure）：planLoopFill 只在「配音总长 > clip 实测 + 容差」的镜上改写时长，其余镜原样；
 *   ② 发射（pure）：buildComposeArgs 对补齐镜在其自身输入上加 -stream_loop -1 并把链 trim 到目标时长，
 *      非补齐镜保持既有参数（无 -stream_loop、非严格模式无 trim）——零 diff 红线；
 *   ③ 实跑（live）：lavfi 造 1 秒测试片，按补齐参数合成 3 秒成片——断言落盘成功且时长 ≈ 3 秒。
 *      去掉循环时 trim 无法把 1 秒输入拉长，成片只剩 1 秒，这条断言就是它的红线。
 *      缺 ffmpeg/ffprobe 记 SKIP，不冒充通过。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import type { Segment } from '../src/pipeline/actions/ffmpeg-merge/segments'

const { cleanup } = isolatedEnv('loopfill')

const SECTIONS = ['pure', 'live'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-loop-fill')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 合成输入底座：单镜、无音轨、无字幕，只验证画面段（args 形态与真实链路同构） */
const BASE = {
  width: 96,
  height: 96,
  fps: 10,
  xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [3], offsets: [], totalDur: 3 },
  voicePaths: [],
  lineIds: [],
  alignPlan: null,
  srtAbs: null,
  style: '',
  bgmPath: null,
  bgmVolume: 1,
  bgmFade: 0,
  watermark: null,
  intro: null,
  outro: null,
  compliance: null,
  metadataJson: null,
}

await runSections({
  log,
  title: 'LOOP-FILL',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    pure: async () => {
      const { planLoopFill, markLoopFilledSegments } = await import('../src/pipeline/actions/ffmpeg-merge/loop-fill')

      // —— 决策面：只在配音更长时补齐 ——
      const over = planLoopFill({
        audioDriven: new Map([['S1', 18]]),
        clipDurByShotId: new Map([['S1', 15]]),
      })
      check(over.durByShotId.get('S1') === 18 && over.filled.has('S1'), '配音 18s / clip 15s → 段长改为 18s 并标记补齐')
      const under = planLoopFill({
        audioDriven: new Map([['S1', 14]]),
        clipDurByShotId: new Map([['S1', 15]]),
      })
      check(under.durByShotId.get('S1') === 15 && !under.filled.has('S1'), '配音短于 clip → 原样（不拉伸）')
      const withinEps = planLoopFill({
        audioDriven: new Map([['S1', 15.02]]),
        clipDurByShotId: new Map([['S1', 15]]),
      })
      check(withinEps.durByShotId.get('S1') === 15 && !withinEps.filled.has('S1'), '差值在容差内（0.02 ≤ 0.05）→ 不补齐')
      const noClip = planLoopFill({
        audioDriven: new Map([['S9', 18]]),
        clipDurByShotId: new Map(),
      })
      check(noClip.durByShotId.size === 0 && noClip.filled.size === 0, '无 clip 实测的镜 → 不补齐（无从判断）')
      const untouched = planLoopFill({
        audioDriven: new Map(),
        clipDurByShotId: new Map([['S1', 15]]),
      })
      check(untouched.durByShotId.get('S1') === 15 && untouched.filled.size === 0, '无配音归属的镜 → 原样')

      // —— 标记面：只把补齐打到有资产映射的段上 ——
      const segs: Segment[] = [
        { id: 1, path: 'a.mp4', kind: 'video', durSec: 18 },
        { id: 2, path: 'b.mp4', kind: 'video', durSec: 15 },
        { id: 3, path: 'c.mp4', kind: 'video', durSec: 15 },
      ]
      const marked = markLoopFilledSegments(segs, new Map([[1, 'S1'], [2, 'S2']]), new Set(['S1', 'S9']))
      check(marked === 1 && segs[0]!.loopFill === true && segs[1]!.loopFill === undefined, '只标记映射到补齐镜的段（无对应段的补齐镜不计）')

      // —— 发射面：补齐镜的输入与滤镜链 ——
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const filled = buildComposeArgs({
        ...BASE,
        segments: [{ id: 1, path: 'clip.mp4', kind: 'video', durSec: 18, loopFill: true }],
        total: 18,
        outAbs: 'out.mp4',
      })
      check(filled.args.join(' ').includes('-stream_loop -1 -i clip.mp4'), '补齐镜输入带 -stream_loop -1（只作用于该输入）')
      check(filled.args.some((a) => a.startsWith('[0:v]trim=duration=18,')), '补齐镜滤镜链 trim 到配音时长的目标值')

      const plain = buildComposeArgs({
        ...BASE,
        segments: [{ id: 1, path: 'clip.mp4', kind: 'video', durSec: 15 }],
        total: 15,
        outAbs: 'out.mp4',
      })
      check(!plain.args.join(' ').includes('-stream_loop'), '非补齐镜不引入无限循环')
      check(plain.args.some((a) => a.startsWith('[0:v]scale=')), '非补齐且非严格 → 链保持无 trim（既有行为零 diff）')
    },
    live: async () => {
      const { resolveFfmpeg, probeMediaDuration } = await import('../src/services/ffmpeg')
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        checker.skip('本机 ffmpeg 不可用（内置二进制与 PATH 均未命中）')
        return
      }
      const dir = mkdtempSync(join(tmpdir(), 'acs-loopfill-live-'))
      try {
        const src = join(dir, 'src.mp4')
        const gen = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=96x96:rate=10:duration=1', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', src])
        const genOk = gen.status === 0 && existsSync(src)
        check(genOk, '夹具：lavfi 生成 1 秒测试片')
        if (!genOk) return

        const out = join(dir, 'out.mp4')
        const built = buildComposeArgs({
          ...BASE,
          segments: [{ id: 1, path: src, kind: 'video', durSec: 3, loopFill: true }],
          total: 3,
          outAbs: out,
        })
        const run = spawnSync(ffmpeg, built.args, { cwd: built.cwd })
        const encoded = run.status === 0 && existsSync(out)
        check(encoded, '按补齐参数合成成功（ffmpeg 退出码 0 且成片落盘）')
        if (!encoded) return

        const dur = probeMediaDuration(out)
        if (dur === null) {
          checker.skip('ffprobe 不可用，成片时长未测')
          return
        }
        check(Math.abs(dur - 3) <= 0.2, `成片时长 ≈ 3 秒（1 秒片循环铺满；实测 ${dur.toFixed(2)}s）`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  },
})