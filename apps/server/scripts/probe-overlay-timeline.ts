/**
 * 贴片时间轴探针（成片内限时文字层：解析 + drawtext 发射 + 实跑）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-overlay-timeline.ts [--section=pure|live]
 *
 * 判据：
 *   ① 解析（pure）：时间钳进 [0,片长]、非法条目丢弃并计数、位置缺省/非法回落到「中上」、条数上限；
 *   ② 发射（pure）：drawtext 带 enable='between(t,a,b)' 时间窗，位置→y 表达式，字号按输出高度换算，
 *      颜色 #RRGGBB → 0xRRGGBB，文本走既有 drawtext 转义；
 *   ③ 实跑（live）：黑底 2 秒片烧一层限时文字，窗口内帧与窗口外帧不同、窗口外前后两帧相同。
 *      缺 ffmpeg/ffprobe/CJK 字体记 SKIP，不冒充通过。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('overlaytl')

const SECTIONS = ['pure', 'derived', 'live'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-overlay-timeline')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 合成入参基线（pure 与 derived 两节共用，避免两份清单漂移） */
const composeBase = {
  width: 1080,
  height: 1920,
  fps: 25,
  xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [2], offsets: [], totalDur: 2 },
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
  outAbs: 'out.mp4',
}
const composeSegments = [{ id: 1, path: 'v.mp4', kind: 'video' as const, durSec: 2 }]

await runSections({
  log,
  title: 'OVERLAY-TL',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    pure: async () => {
      const { parseOverlayPlan, buildOverlayFilters } = await import('../src/pipeline/actions/ffmpeg-merge/overlay')
      const { escapeDrawtext } = await import('../src/pipeline/actions/ffmpeg-merge/title-card')

      // —— 解析面 ——
      const ok = parseOverlayPlan(
        JSON.stringify({ overlays: [{ start: 2, end: 88, text: '意甲 佛罗伦萨 vs 卡利亚里', position: 'top' }] }),
        { totalSec: 90, defaultSize: 50 },
      )
      const o = ok.overlays[0]!
      check(ok.overlays.length === 1 && ok.dropped === 0, '合法条目全部保留')
      check(o.start === 2 && o.end === 88 && o.position === 'top', '时间与位置按输入保留')
      check(o.size === 50 && o.outline === 4 && o.color === '#FFFFFF', '字号/描边/颜色取默认值')

      const clamp = parseOverlayPlan(JSON.stringify({ overlays: [{ start: -5, end: 999, text: 'A' }] }), { totalSec: 90, defaultSize: 50 })
      check(clamp.overlays[0]!.start === 0 && clamp.overlays[0]!.end === 90, '时间钳进 [0, 片长]')

      const drop = parseOverlayPlan(
        JSON.stringify({ overlays: [{ start: 5, end: 5, text: 'A' }, { start: 1, end: 2, text: '   ' }, { start: 1, end: 3, text: 'OK' }] }),
        { totalSec: 90, defaultSize: 50 },
      )
      check(drop.overlays.length === 1 && drop.dropped === 2, '零时长/空文本条目丢弃并计数')

      const bogusPos = parseOverlayPlan(JSON.stringify({ overlays: [{ start: 1, end: 2, text: 'A', position: 'bogus' }] }), { totalSec: 90, defaultSize: 50 })
      check(bogusPos.overlays[0]!.position === 'upper-center', '非法位置 → 回落中上')

      const many = parseOverlayPlan(
        JSON.stringify({ overlays: Array.from({ length: 30 }, (_, i) => ({ start: i, end: i + 0.5, text: `T${i}` })) }),
        { totalSec: 90, defaultSize: 50 },
      )
      check(many.overlays.length === 24 && many.dropped === 6, '条数上限 24，超出计数丢弃')

      let thrown = false
      try {
        parseOverlayPlan('not json', { totalSec: 90, defaultSize: 50 })
      } catch {
        thrown = true
      }
      check(thrown, '非法 JSON 直接抛错（契约破坏不静默放行）')

      // —— ai_text 输出契约（overlay-json）：坏稿在文本步就拦下，不等到合成 ——
      const { validateTextOutput } = await import('../src/pipeline/actions/text-output')
      const goodCount = validateTextOutput(
        JSON.stringify({ overlays: [{ start: 2, end: 88, text: 'A' }, { start: 22, end: 35, text: '2:1' }] }),
        'overlay-json',
      )
      check(goodCount === 2, 'overlay-json 契约校验返回条目数')
      let badThrown = false
      try {
        validateTextOutput(JSON.stringify({ overlays: [{ start: 2, end: 88 }] }), 'overlay-json')
      } catch {
        badThrown = true
      }
      check(badThrown, 'overlay-json 缺 text 的条目被契约校验拒绝')

      // —— 发射面 ——
      const specs = parseOverlayPlan(
        JSON.stringify({
          overlays: [
            { start: 2, end: 88, text: '意甲 佛罗伦萨 vs 卡利亚里', position: 'top', size: 50 },
            { start: 22, end: 35, text: '2:1', position: 'center', size: 400, color: '#E53935', outline_color: '#000000' },
          ],
        }),
        { totalSec: 90, defaultSize: 50 },
      )
      const filters = buildOverlayFilters(specs.overlays, { fontAbs: 'C:/fonts/a.ttf', width: 1080, height: 1920 })
      check(filters.length === 2, '一条贴片一个 drawtext')
      check(filters[0]!.includes("enable='between(t,2,88)'"), '时间窗写成 enable between（成片绝对秒）')
      check(filters[0]!.includes('y=h*0.06') && filters[0]!.includes('x=(w-text_w)/2'), '顶部条定位：上区居中')
      check(filters[1]!.includes('y=(h-text_h)/2'), '居中位置：垂直居中')
      check(filters[0]!.includes('fontsize=50'), '字号按 1920 设计高 1:1 生效')
      check(filters[1]!.includes('fontsize=400') && filters[1]!.includes('fontcolor=0xE53935'), '字号与颜色按条目覆盖')
      check(filters[0]!.includes(`text='${escapeDrawtext('意甲 佛罗伦萨 vs 卡利亚里')}'`), '文本走既有 drawtext 转义')

      const scaled = buildOverlayFilters(specs.overlays.slice(0, 1), { fontAbs: 'C:/fonts/a.ttf', width: 720, height: 1280 })
      check(scaled[0]!.includes('fontsize=33'), '1080 高输出时字号按比例换算（50×1280/1920≈33）')

      // —— 接线面：贴片片段进主路链；未接时不引入 drawtext（零 diff）——
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const tsSpec = parseOverlayPlan(
        JSON.stringify({ overlays: [{ start: 0, end: 1, text: 'A', position: 'top', size: 50 }] }),
        { totalSec: 2, defaultSize: 50 },
      )
      const plan = { overlays: tsSpec.overlays, fontAbs: 'C:/fonts/a.ttf' }
      const frag = buildOverlayFilters(plan.overlays, { fontAbs: plan.fontAbs, width: 1080, height: 1920 })[0]!
      const withOvl = buildComposeArgs({ ...composeBase, segments: composeSegments, total: 2, overlayPlan: plan })
      check(withOvl.args.join('|').includes(`[basev]${frag}[outv]`), '无字幕无水印时贴片接在拼接流之后输出')
      const noOvl = buildComposeArgs({ ...composeBase, segments: composeSegments, total: 2 })
      check(!noOvl.args.join('|').includes('drawtext'), '未接贴片 → 链里不出现 drawtext（零 diff）')
    },
    derived: async () => {
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const { parseOverlayPlan, buildOverlayFilters } = await import('../src/pipeline/actions/ffmpeg-merge/overlay')
      const specs = parseOverlayPlan(
        JSON.stringify({ overlays: [{ start: 1, end: 3, text: '同框', position: 'top', size: 50 }] }),
        { totalSec: 4, defaultSize: 50 },
      )
      const plan = { overlays: specs.overlays, fontAbs: 'C:/fonts/a.ttf' }
      const mainFrag = buildOverlayFilters(plan.overlays, { fontAbs: plan.fontAbs, width: 1080, height: 1920 })[0]!
      const dFrag = buildOverlayFilters(plan.overlays, { fontAbs: plan.fontAbs, width: 1080, height: 1080 })[0]!
      const withPlan = buildComposeArgs({
        ...composeBase,
        segments: composeSegments,
        total: 4,
        overlayPlan: plan,
        watermark: { path: 'wm.png', position: 'br', opacity: 0.8, width_pct: 0.2, margin_px: 24 },
        multiAspect: { strategy: 'crop', targets: [{ aspect: '1:1', outAbs: 'd1.mp4' }] },
      })
      const chain = withPlan.args.join('|')
      check(chain.includes(`[bm]${mainFrag}[ovlv]`), '多画幅下主路贴片照旧（拼接分流后第一路）')
      check(chain.includes(`[dv0]${dFrag}[dov0]`), '派生路贴片接在几何之后')
      check(chain.includes('[dov0][wm1]overlay='), '派生路贴片在水印之前（与主路叠加顺序一致）')
      check(dFrag.includes('fontsize=28') && mainFrag.includes('fontsize=50'), '字号按各自输出高度换算（派生 1080 高 → 28）')
      check(withPlan.args.join('|').includes('-map|[dwm0]'), '派生输出映射取自叠加链末端（水印之后）')
      const noWm = buildComposeArgs({
        ...composeBase,
        segments: composeSegments,
        total: 4,
        overlayPlan: plan,
        multiAspect: { strategy: 'crop', targets: [{ aspect: '1:1', outAbs: 'd1.mp4' }] },
      })
      check(noWm.args.join('|').includes('-map|[dov0]'), '无水印时派生输出直接映射贴片标签')
      const noPlan = buildComposeArgs({
        ...composeBase,
        segments: composeSegments,
        total: 4,
        multiAspect: { strategy: 'crop', targets: [{ aspect: '1:1', outAbs: 'd1.mp4' }] },
      })
      check(!noPlan.args.join('|').includes('drawtext'), '未接贴片 → 派生链也不出现 drawtext（零 diff）')
    },
    live: async () => {
      const { resolveFfmpeg, probeMediaDuration } = await import('../src/services/ffmpeg')
      const { parseOverlayPlan, buildOverlayFilters } = await import('../src/pipeline/actions/ffmpeg-merge/overlay')
      const { resolveCjkFont } = await import('../src/pipeline/actions/ffmpeg-merge/title-card')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        checker.skip('本机 ffmpeg 不可用（内置二进制与 PATH 均未命中）')
        return
      }
      const fontAbs = resolveCjkFont()
      if (!fontAbs) {
        checker.skip('本机无 CJK 字体，drawtext 无法渲染中文')
        return
      }
      const dir = mkdtempSync(join(tmpdir(), 'acs-overlaytl-live-'))
      try {
        const src = join(dir, 'src.mp4')
        const gen = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=96x96:r=10:d=2', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', src])
        check(gen.status === 0 && existsSync(src), '夹具：生成 2 秒黑底片')
        if (gen.status !== 0) return

        const specs = parseOverlayPlan(
          JSON.stringify({ overlays: [{ start: 0.8, end: 1.6, text: '测试', position: 'center', size: 400 }] }),
          { totalSec: 2, defaultSize: 400 },
        )
        const vf = buildOverlayFilters(specs.overlays, { fontAbs, width: 96, height: 96 }).join(',')
        const out = join(dir, 'out.mp4')
        const run = spawnSync(ffmpeg, ['-y', '-i', src, '-vf', vf, '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', out])
        const encoded = run.status === 0 && existsSync(out)
        check(encoded, '带时间窗文字的 filter 执行成功')
        if (!encoded) return

        const dur = probeMediaDuration(out)
        if (dur === null) {
          checker.skip('ffprobe 不可用，成片时长未测')
          return
        }
        check(Math.abs(dur - 2) <= 0.2, `成片时长保持 2 秒（实测 ${dur.toFixed(2)}s）`)

        const frame = (at: number): string | null => {
          const png = join(dir, `f${String(at).replace('.', '_')}.png`)
          const r = spawnSync(ffmpeg, ['-y', '-i', out, '-ss', String(at), '-frames:v', '1', png])
          return r.status === 0 && existsSync(png) ? createHash('md5').update(readFileSync(png)).digest('hex') : null
        }
        const before = frame(0.4)
        const inside = frame(1.2)
        const after = frame(1.9)
        check(!!before && !!inside && before !== inside, '窗口内帧与窗口前帧不同（文字真的被烧上去了）')
        check(!!before && before === after, '窗口外前后两帧相同（文字没有泄漏到窗外）')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  },
})