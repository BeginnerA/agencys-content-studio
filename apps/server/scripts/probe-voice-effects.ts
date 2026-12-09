/**
 * 配音后处理探针（本地变速与句后留白）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-voice-effects.ts [--section=pure|live]
 *
 * 判据：
 *   ① 决策（pure）：planVoiceEffects 把 atempo 钳进 [0.5,2]（1 视为不处理，避免空转重编码）、
 *      句后留白钳进 [0,2000]ms，两者都缺省时 filter 为 null（调用方据此跳过 ffmpeg，零 diff）；
 *   ② 实跑（live）：正弦 1 秒音频经 atempo=1.25 → 时长 ≈0.8s；经 apad=pad_dur=0.15 → 时长 ≈1.15s。
 *      缺 ffmpeg/ffprobe/编码器记 SKIP，不冒充通过。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('voicefx')

const SECTIONS = ['pure', 'live'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-voice-effects')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'VOICE-FX',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    pure: async () => {
      const { planVoiceEffects } = await import('../src/pipeline/actions/voice-effects')

      const none = planVoiceEffects({})
      check(none.filter === null && none.atempo === null && none.pauseMs === 0, '无参数 → 不处理（filter null）')
      const a = planVoiceEffects({ atempoParam: 1.08 })
      check(a.filter === 'atempo=1.08' && a.atempo === 1.08, 'atempo 1.08 → 单条变速滤镜')
      const one = planVoiceEffects({ atempoParam: 1 })
      check(one.filter === null && one.atempo === null, 'atempo 1 → 视为不处理（不空转重编码）')
      const hi = planVoiceEffects({ atempoParam: 3 })
      check(hi.atempo === 2 && hi.filter === 'atempo=2', 'atempo 3 → 钳到上限 2')
      const lo = planVoiceEffects({ atempoParam: 0.2 })
      check(lo.atempo === 0.5 && lo.filter === 'atempo=0.5', 'atempo 0.2 → 钳到下限 0.5')
      const bad = planVoiceEffects({ atempoParam: 'abc' })
      check(bad.filter === null && bad.atempo === null, '非数字 atempo → 不处理')
      const p = planVoiceEffects({ pauseAfterMs: 150 })
      check(p.filter === 'apad=pad_dur=0.15' && p.pauseMs === 150, '句后留白 150ms → 补静音滤镜')
      const pMax = planVoiceEffects({ pauseAfterMs: 5000 })
      check(pMax.pauseMs === 2000 && pMax.filter === 'apad=pad_dur=2', '留白 5000ms → 钳到 2000ms')
      const both = planVoiceEffects({ atempoParam: 1.08, pauseAfterMs: 150 })
      check(both.filter === 'atempo=1.08,apad=pad_dur=0.15', '两者并存 → 先变速后补静音（顺序固定）')
      const zero = planVoiceEffects({ pauseAfterMs: 0 })
      check(zero.filter === null && zero.pauseMs === 0, '留白 0 → 不处理')
    },
    live: async () => {
      const { resolveFfmpeg, probeMediaDuration } = await import('../src/services/ffmpeg')
      const { runVoiceFilter } = await import('../src/pipeline/actions/voice-effects')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        checker.skip('本机 ffmpeg 不可用（内置二进制与 PATH 均未命中）')
        return
      }
      const dir = mkdtempSync(join(tmpdir(), 'acs-voicefx-live-'))
      try {
        const src = join(dir, 'src.wav')
        const gen = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', src])
        const genOk = gen.status === 0 && existsSync(src)
        check(genOk, '夹具：lavfi 生成 1 秒正弦音')
        if (!genOk) return

        const fast = join(dir, 'fast.mp3')
        const r1 = runVoiceFilter(ffmpeg, src, fast, 'atempo=1.25')
        check(r1.ok, 'atempo 滤镜执行成功（mp3 编码可用）')
        if (r1.ok) {
          const d1 = probeMediaDuration(fast)
          if (d1 === null) checker.skip('ffprobe 不可用，变速时长未测')
          else check(Math.abs(d1 - 0.8) <= 0.12, `变速后时长 ≈ 0.8 秒（实测 ${d1.toFixed(2)}s，保持音高不变调）`)
        }

        const padded = join(dir, 'padded.mp3')
        const r2 = runVoiceFilter(ffmpeg, src, padded, 'apad=pad_dur=0.15')
        check(r2.ok, '补静音滤镜执行成功')
        if (r2.ok) {
          const d2 = probeMediaDuration(padded)
          if (d2 === null) checker.skip('ffprobe 不可用，留白时长未测')
          else check(Math.abs(d2 - 1.15) <= 0.12, `补静音后时长 ≈ 1.15 秒（实测 ${d2.toFixed(2)}s）`)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  },
})