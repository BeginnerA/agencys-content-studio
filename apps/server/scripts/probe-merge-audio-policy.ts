/**
 * 合成音频策略探针 —— 手动执行：npx tsx scripts/probe-merge-audio-policy.ts
 *
 * 覆盖五组判据：
 * - golden：改前抓取的 13 个音频形态场景出货面指纹（args/cwd/totalAll/derived）。live_audio 未开启时
 *   旁白/对白/混剪/静音各形态必须逐字节零漂移——金样红了说明改动顺手改了出货面，不是改金样；
 * - mix：旁白链并入分镜原生音轨的图形状（逐镜取材、图片镜与循环补齐镜走静音槽不映射 [i:a]、固定音量压低、
 *   与配音 amix 后上映射），并含两条缺流感知负例（实测无 a 流的镜降为静音槽、全镜无流时整轨落空不抛）
 *   与画面锚定负例（开启态视频裁到声明镜长、关闭态不裁），避免断言恒真；
 * - route：合成配置写入入口对 live_audio 的枚举校验——非法值 400 响亮拒绝并回显可用档位，不静默回落 off；
 * - declare：使用者在合成设置里声明的档位是否真接到出货面——前端档位镜像（枚举集合 / 默认档 / 中文文案表）与服务端
 *   compose-config 逐字段双向对账，两侧各注入一枚内存幽灵档位当方向针（漏改的一侧必须被指向另一侧文件，还原后回到零差集，
 *   全程不落盘）；再按产品路径把界面 payload 真打进 PUT 端点，读回 run.input 走合成动作的解析路径拼出货命令，
 *   并钉住「显式默认档 / 未声明 / 清除声明」三条路径的出货命令与金样逐字节同形（补声明面不改出货默认）；
 * - ffmpeg：本机有二进制时用 lavfi 生成的极小素材真跑 off 与 mix 两条命令，验证新图可执行、时长对齐、
 *   现场轨确实进入成片；另含 -an 无音轨素材的真机对照与「声明镜长 ≠ 素材实长」的音画等长漂移对照；
 *   缺二进制显式 SKIP。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createProbeScratchDir, isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('mergeaudio')

const SECTIONS = ['golden', 'mix', 'route', 'declare', 'ffmpeg'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-merge-audio-policy')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 场景表归一化指纹（键序无关）：金样抓取与探针必须跑在同一份输入面上，否则「零漂移」验的不是同一件事 */
const TABLE_INPUT_SHA = '43ca6187ad6fd8c399fddcfaa918e5a53cacd92b9dc3296a55e7ae3b88480323'

/** 改前（无 live_audio 键）出货面指纹，逐场景钉住 */
const GOLDEN_ARGS_SHA: Record<string, string> = {
  narration: '9d9365ec85193b66',
  narration_bgm: '78f520d450d59dd4',
  narration_bgm_sfx: '0efa4755d749e379',
  narration_align: '5ea6beb3f2fdc273',
  dialogue_native: 'f2c933cb6056ed1a',
  montage_clip: '172e09ed8fc4db7b',
  montage_clip_voice: '721a1faaa131d869',
  montage_no_clip: 'd3bd53f037b04fc3',
  silent_images: 'e83a509d96cc9680',
  loop_fill: 'b17970ee8385ee79',
  brand_stack: 'e01edfd687a65187',
  montage_clip_xfade: 'f9d3454b08dc536d',
  multi_aspect: 'a5829ec407536126',
}

/**
 * 合成音频策略探针的场景表（改前/改后共用同一份输入面）。
 * 本文件是仓库外的一次性测量件；探针内联同一份表并以指纹断言两侧一致。
 */
const SCENARIOS: Record<string, Record<string, unknown>> = {
  // 旁白主轨：逐句 concat → [outa]
  narration: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: ['v1.mp3', 'v2.mp3'],
    lineIds: ['l1', 'l2'],
    alignPlan: null,
    total: 9,
    srtAbs: 'sub.ass',
    style: 'Default:Fontsize=14',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 1,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 旁白 + BGM：主轨定长（amix duration=first）
  narration_bgm: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: ['v1.mp3', 'v2.mp3'],
    lineIds: ['l1', 'l2'],
    alignPlan: null,
    total: 9,
    srtAbs: 'sub.ass',
    style: 'Default:Fontsize=14',
    bgmPath: 'bgm.mp3',
    bgmVolume: 0.25,
    bgmFade: 1.5,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 旁白 + BGM + 音效：主混先出 [amain]，SFX 终混产 [aout]
  narration_bgm_sfx: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 9,
    srtAbs: null,
    style: '',
    bgmPath: 'bgm.mp3',
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    sfx: [{ path: 'sfx1.mp3', startSec: 1.2 }],
    sfxVolume: 0.8,
    outAbs: 'out.mp4',
  },
  // 对齐轨：逐镜 [句…, 镜尾静音] concat（anullsrc 静音槽形状）
  narration_align: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: ['v1.mp3', 'v2.mp3'],
    lineIds: ['l1', 'l2'],
    alignPlan: {
      aligned: true,
      segments: [
        { shotId: 'S1', durSec: 4, lineIds: ['l1'], silenceSec: 1.5 },
        { shotId: 'S2', durSec: 5, lineIds: ['l2'], silenceSec: 0 },
      ],
      lines: [],
      totalDur: 9,
      mode: 'motion',
    },
    total: 9,
    srtAbs: 'sub.ass',
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 对白链逐镜原声：nativeAudio 占 [outa]，视频 concat v=1:a=1
  dialogue_native: {
    strictDelivery: true,
    nativeAudio: [
      { videoStart: 0, audioStart: 0.32 },
      { videoStart: 4, audioStart: 3.7 },
    ],
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: [],
    lineIds: [],
    alignPlan: null,
    total: 9,
    srtAbs: 'sub.ass',
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 混剪现场轨（无配音）：[clipa] 即主轨
  montage_clip: {
    segments: [
      { id: 1, path: 'n1.mp4', kind: 'video', durSec: 3 },
      { id: 2, path: 'n2.mp4', kind: 'video', durSec: 3 },
    ],
    width: 720,
    height: 1280,
    fps: 24,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [3, 3], offsets: [], totalDur: 6 },
    voicePaths: [],
    lineIds: [],
    alignPlan: null,
    total: 6,
    srtAbs: null,
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    montage: true,
    clipAudio: true,
    outAbs: 'out.mp4',
  },
  // 混剪现场轨 + 配音：[clipa][outa] amix → [outa2]
  montage_clip_voice: {
    segments: [
      { id: 1, path: 'n1.mp4', kind: 'video', durSec: 3 },
      { id: 2, path: 'n2.mp4', kind: 'video', durSec: 3 },
    ],
    width: 720,
    height: 1280,
    fps: 24,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [3, 3], offsets: [], totalDur: 6 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 6,
    srtAbs: null,
    style: '',
    bgmPath: 'bgm.mp3',
    bgmVolume: 0.2,
    bgmFade: 1,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    montage: true,
    clipAudio: true,
    outAbs: 'out.mp4',
  },
  // 混剪态但不取现场轨：音频链与 legacy 一致
  montage_no_clip: {
    segments: [
      { id: 1, path: 'n1.mp4', kind: 'video', durSec: 3 },
      { id: 2, path: 'n2.mp4', kind: 'video', durSec: 3 },
    ],
    width: 720,
    height: 1280,
    fps: 24,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [3, 3], offsets: [], totalDur: 6 },
    voicePaths: [],
    lineIds: [],
    alignPlan: null,
    total: 6,
    srtAbs: null,
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    montage: true,
    clipAudio: false,
    outAbs: 'out.mp4',
  },
  // 全照片静音：无主轨 → 不发射 -map 音频
  silent_images: {
    segments: [
      { id: 1, path: 'p1.jpg', kind: 'image', durSec: 2 },
      { id: 2, path: 'p2.jpg', kind: 'image', durSec: 2 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [2, 2], offsets: [], totalDur: 4 },
    voicePaths: [],
    lineIds: [],
    alignPlan: null,
    total: 4,
    srtAbs: null,
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 循环补齐镜：输入 -stream_loop -1，链上 trim
  loop_fill: {
    segments: [{ id: 1, path: 'clip.mp4', kind: 'video', durSec: 18, loopFill: true }],
    width: 96,
    height: 96,
    fps: 10,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [18], offsets: [], totalDur: 18 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 18,
    srtAbs: null,
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    outAbs: 'out.mp4',
  },
  // 品牌叠加栈：水印 + 片头 + 片尾 + 合规角标 + 隐式元数据
  brand_stack: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'p1.jpg', kind: 'image', durSec: 2 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 2], offsets: [], totalDur: 6 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 6,
    srtAbs: 'sub.ass',
    style: 'Default:Fontsize=14',
    bgmPath: 'bgm.mp3',
    bgmVolume: 0.3,
    bgmFade: 1,
    watermark: { path: 'wm.png', position: 'br', opacity: 0.7, width_pct: 0.18, margin_px: 24 },
    intro: { path: 'intro.mp4', durSec: 1.2 },
    outro: { path: 'outro.mp4', durSec: 0.8 },
    compliance: { text: 'AI 生成', position: 'tl', margin_px: 20, fontAbs: 'C:/fonts/font.ttf' },
    metadataJson: '{"aigc":true}',
    outAbs: 'out.mp4',
  },
  // 转场链 + 现场轨并存（混剪态 xfade）
  montage_clip_xfade: {
    segments: [
      { id: 1, path: 'n1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'n2.mp4', kind: 'video', durSec: 4 },
      { id: 3, path: 'n3.mp4', kind: 'video', durSec: 4 },
    ],
    width: 720,
    height: 1280,
    fps: 24,
    xfadePlan: { enabled: true, type: 'fade', durSec: 0.5, videoLens: [4.5, 4.5, 4], offsets: [4, 8], totalDur: 12 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 12,
    srtAbs: null,
    style: '',
    bgmPath: null,
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    montage: true,
    clipAudio: true,
    outAbs: 'out.mp4',
  },
  // 多画幅原生渲染：音频按路 asplit
  multi_aspect: {
    segments: [
      { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
      { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
    ],
    width: 720,
    height: 1280,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
    voicePaths: ['v1.mp3'],
    lineIds: ['l1'],
    alignPlan: null,
    total: 9,
    srtAbs: 'sub.ass',
    subtitlePaths: ['sub.ass', 'sub-1x1.ass'],
    style: '',
    bgmPath: 'bgm.mp3',
    bgmVolume: 0.3,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    compliance: null,
    metadataJson: null,
    multiAspect: { strategy: 'pad', targets: [{ aspect: '1:1', outAbs: 'out-1x1.mp4' }], subtitleCfg: null },
    outAbs: 'out.mp4',
  },
}

const sha = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex')
/** 递归按对象键排序后再取指纹：让钉值只吃「输入面内容」，不吃字面量书写顺序 */
const normKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(normKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, normKeys(x)]),
        )
      : v
const tableSha = (v: unknown): string => sha(normKeys(v))
const argsSha = (r: { args: string[]; cwd: string | undefined; totalAll: number; derived: unknown }): string => sha({ args: r.args, cwd: r.cwd ?? null, totalAll: r.totalAll, derived: r.derived }).slice(0, 16)
const fcOf = (r: { args: string[] }): string => r.args[r.args.indexOf('-filter_complex') + 1]!

await runSections({
  log,
  title: 'MERGE-AUDIO-POLICY',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    // ================= 未开启现场轨时出货面零漂移 =================
    golden: async () => {
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      check(tableSha(SCENARIOS) === TABLE_INPUT_SHA, '场景表与金样抓取时是同一份输入面（归一化指纹一致）')
      check(Object.keys(SCENARIOS).length === 13 && Object.keys(GOLDEN_ARGS_SHA).length === 13, '金样覆盖 13 个音频形态场景（枚数闭合）')
      let ok = 0
      for (const [name, input] of Object.entries(SCENARIOS)) {
        const built = buildComposeArgs(input as never)
        const same = argsSha(built) === GOLDEN_ARGS_SHA[name]
        if (same) ok++
        else log.error(`  差异场景 ${name} 实际 args=${built.args.join(' ')}`)
        check(same, `${name} 未开启现场轨 → 合成命令与改前金样逐字节一致`)
      }
      check(ok === 13, `全部 ${Object.keys(SCENARIOS).length} 个场景零漂移（实际 ${ok}）`)
      // 反证：指纹对图变化必须敏感（关掉策略开关后现场轨必须消失）
      const off = buildComposeArgs(SCENARIOS.narration as never)
      const mix = buildComposeArgs({ ...SCENARIOS.narration, liveAudio: 'mix' } as never)
      check(argsSha(off) === GOLDEN_ARGS_SHA.narration && argsSha(mix) !== GOLDEN_ARGS_SHA.narration, '金样指纹对现场轨并入敏感（不是恒真哈希）')
      check(fcOf(off) !== fcOf(mix) && !fcOf(off).includes('[live'), '关闭态图内不含现场轨链，开启态才含（开关可判别）')
    },

    // ================= 旁白链并入分镜原生音轨的图形状 =================
    mix: async () => {
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const { LIVE_AUDIO_DUCK_VOLUME, resolveMergeAudioPolicy } = await import('../src/pipeline/actions/ffmpeg-merge/audio-policy')
      const built = (over: Record<string, unknown>) => buildComposeArgs({ ...SCENARIOS.narration, ...over } as never)
      const narrationMix = built({ liveAudio: 'mix' })
      const fc = fcOf(narrationMix)
      check(narrationMix.audio.mode === 'live_narration' && narrationMix.audio.hasMainAudio, '旁白 + 现场轨 → 策略判为混音主轨且存在主轨')
      check(narrationMix.audio.live?.shape === 'per_shot_ducked' && narrationMix.audio.live.volume === LIVE_AUDIO_DUCK_VOLUME, '旁白链现场轨取逐镜压低形态（固定系数）')
      check(fc.includes(`[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=4,atrim=duration=4[live0]`), '逐镜原声裁到自身镜长（不拉伸、不越镜）')
      check(fc.includes(`[live0][live1]concat=n=2:v=0:a=1,volume=${LIVE_AUDIO_DUCK_VOLUME},apad=whole_dur=9[clipa]`), '现场轨按镜序 concat 后整体压低')
      check(fc.includes('[clipa][outa]amix=inputs=2:duration=longest:normalize=0,atrim=0:9[outa2]'), '现场轨与配音 amix(normalize=0) 叠加，不改配音响度')
      check(narrationMix.args.includes('-map') && fc.includes('[outa2]') && narrationMix.audio.mainLabel === 'outa2' && narrationMix.audio.outputAudioLabel === 'outa2', '混音轨上映射（主轨标签与终标签同源）')
      check(narrationMix.audio.bgm === null && narrationMix.audio.sfxMainLabel === 'outa2', '无 BGM 时不叠 BGM；音效终混取混音轨定长')

      // 图片镜与循环补齐镜负例：绝不映射 [i:a]，缺位用等长静音槽补上（否则后续镜原声提前，音画错位）
      const gapMix = buildComposeArgs({ ...SCENARIOS.brand_stack, liveAudio: 'mix' } as never)
      const gapFc = fcOf(gapMix)
      check(gapFc.includes('[0:a]') && !/\[1:a\]/.test(gapFc), '图片镜不映射原声，同图内视频镜仍映射（负例有判别力）')
      check(gapFc.includes('anullsrc=r=44100:cl=stereo:d=2,aformat=sample_fmts=fltp:channel_layouts=stereo[livez0]'), '图片镜缺位补等长静音槽')
      check(gapFc.includes('[live0][livez0]concat=n=2:v=0:a=1'), '静音槽与取材槽同序拼接（现场轨时间轴与画面一致）')
      const loopMix = buildComposeArgs({ ...SCENARIOS.loop_fill, liveAudio: 'mix' } as never)
      check(!fcOf(loopMix).includes('[0:a]') && loopMix.audio.live === null && fcOf(loopMix) === fcOf(buildComposeArgs(SCENARIOS.loop_fill as never)), '循环补齐镜不取原声（原声短于画面会音画脱节），退回原形态')
      const imageOnly = buildComposeArgs({ ...SCENARIOS.silent_images, liveAudio: 'mix' } as never)
      check(imageOnly.audio.live === null && imageOnly.audio.mode === 'silent' && imageOnly.audio.outputAudioLabel === null, '全照片场景开启现场轨 → 无轨可取不报错也不凭空造音轨')

      // 缺流感知负例（策略入料直测，不依赖本机二进制）：实测无 a 流的镜降为静音槽，槽长仍按声明镜长
      const policyOf = (segHasAudio?: Array<boolean | null>) =>
        resolveMergeAudioPolicy({
          segments: [
            { id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 },
            { id: 2, path: 'c2.mp4', kind: 'video', durSec: 5 },
          ] as never,
          nativeAudio: null,
          voiceCount: 1,
          hasAlignPlan: false,
          xfadeEnabled: false,
          hasIntro: false,
          hasOutro: false,
          strictDelivery: false,
          montage: false,
          clipAudioRequested: false,
          liveAudio: 'mix',
          segHasAudio,
          hasBgm: false,
          sfxCount: 0,
        })
      const slotShape = (p: ReturnType<typeof resolveMergeAudioPolicy>): string => p.live?.slots.map((s) => `${s.source}:${s.durSec}`).join(',') ?? 'no-track'
      check(slotShape(policyOf([false, true])) === 'silence:4,stream:5', '实测缺 a 流的镜降为静音槽、同批有声镜仍取材（槽长不退化为 0）')
      check(slotShape(policyOf([true, false])) === 'stream:4,silence:5', '缺流判定按镜位与入料同序（错位即整条现场轨前移）')
      check(slotShape(policyOf([null, null])) === 'stream:4,stream:5' && slotShape(policyOf(undefined)) === 'stream:4,stream:5', '探测不可用（null）与未探测（整段缺省）都按有流宽容，交给链上兜底')
      let allMissingErr = ''
      let allMissingShape = ''
      try {
        const allMissing = policyOf([false, false])
        allMissingShape = slotShape(allMissing)
        check(allMissing.mode === 'narration' && allMissing.mainLabel === 'outa' && allMissing.outputAudioLabel === 'outa', '全镜缺流后配音轨仍独立成立（不是把整条合成判成无音频）')
      } catch (e) {
        allMissingErr = e instanceof Error ? e.message : String(e)
      }
      check(allMissingErr === '' && allMissingShape === 'no-track', `全镜缺 a 流 → 现场轨整轨落空走既有未取分支且不抛错（实际 ${allMissingErr || allMissingShape}）`)

      // 对白链已以逐镜原声为主轨：现场轨开关不得再造第二条原声轨
      const dialogueMix = buildComposeArgs({ ...SCENARIOS.dialogue_native, liveAudio: 'mix' } as never)
      check(dialogueMix.audio.mode === 'dialogue_native' && dialogueMix.audio.live === null && fcOf(dialogueMix) === fcOf(buildComposeArgs(SCENARIOS.dialogue_native as never)), '对白链不受现场轨开关影响（原声已占主轨）')

      // 混剪态：归一段自带音轨，沿用既有全镜 concat 形态，不重复压低
      const montageMix = buildComposeArgs({ ...SCENARIOS.montage_no_clip, liveAudio: 'mix' } as never)
      check(montageMix.audio.live?.shape === 'montage_all' && montageMix.audio.live.volume === null, '混剪态现场轨走全镜 concat 形态（不加音量系数）')
      check(fcOf(montageMix).includes('[0:a][1:a]concat=n=2:v=0:a=1,apad=whole_dur=6[clipa]'), '混剪态现场轨链与既有形态逐字节一致')
      const montageKeep = buildComposeArgs(SCENARIOS.montage_clip as never)
      check(montageKeep.audio.mode === 'live_only' && montageKeep.audio.mainLabel === 'clipa' && montageKeep.audio.liveMixesWithMain === false, '混剪仅现场轨（无配音）→ 现场轨直接占主轨')
      const montageVoice = buildComposeArgs(SCENARIOS.montage_clip_voice as never)
      check(montageVoice.audio.mode === 'live_narration' && montageVoice.audio.bgm?.mix === 'over_main' && montageVoice.audio.bgm.outLabel === 'aout' && montageVoice.audio.outputAudioLabel === 'aout', '现场轨 + 配音 + BGM → BGM 压在主轨之上并以主轨定长')
      const silent = buildComposeArgs(SCENARIOS.silent_images as never)
      check(silent.audio.mode === 'silent' && silent.audio.mainLabel === null && silent.audio.hasMainAudio === false, '无配音无原声 → 判为静音形态')
      const bgmOnly = buildComposeArgs({ ...SCENARIOS.silent_images, bgmPath: 'bgm.mp3' } as never)
      check(bgmOnly.audio.bgm?.mix === 'standalone' && bgmOnly.audio.outputAudioLabel === 'aout', '仅 BGM 无主轨 → BGM 自成终轨')
      const sfxOnly = buildComposeArgs({ ...SCENARIOS.silent_images, bgmPath: 'bgm.mp3', sfx: [{ path: 's1.mp3', startSec: 1 }], sfxVolume: 1 } as never)
      check(sfxOnly.audio.bgm?.mix === 'sfx_only' && sfxOnly.audio.sfxMainLabel === 'bgm', '无主轨有 BGM 与音效 → 音效终混取 BGM 定长')

      // 反证：策略开关关掉后上述现场轨断言必须变红（针非恒真）
      const offNarration = fcOf(built({ liveAudio: 'off' }))
      check(!offNarration.includes('[live0]') && !offNarration.includes('[clipa]') && !offNarration.includes('[outa2]'), '显式 off 时现场轨链整条消失（关掉开关则上方开启态断言必红）')

      // 画面与音频同锚声明镜长：实长比声明长的素材不再把后续镜的原声整体推前
      check(fc.includes('[0:v]trim=duration=4,setpts=PTS-STARTPTS,scale=') && fc.includes('[1:v]trim=duration=5,setpts=PTS-STARTPTS,scale='), '开启态视频链也裁到声明镜长（与现场轨槽位共用同一时间锚）')
      check(!offNarration.includes('[0:v]trim=duration') && !offNarration.includes('[1:v]trim=duration'), '关闭态视频链不因该判据多出裁剪（不裁即零漂移，出货面逐字节不变）')
      check(gapFc.includes('[0:v]trim=duration=4,') && gapFc.includes('[1:v]scale=') && !gapFc.includes('[1:v]trim='), '只裁视频镜；照片镜输入侧 -t 已定长不重复裁')
      const xfadeNarr = fcOf(buildComposeArgs({ ...SCENARIOS.narration, xfadePlan: { enabled: true, type: 'fade', durSec: 0.5, videoLens: [4.5, 5.5], offsets: [4], totalDur: 9 }, liveAudio: 'mix' } as never))
      check(xfadeNarr.includes('[0:v]scale=') && !xfadeNarr.includes('[0:v]trim=duration=4,'), '转场链按 videoLens 喂更长入料，声明镜长裁剪不得插手（否则叠化窗口被裁短）')
      const badNative = () => buildComposeArgs({ ...SCENARIOS.narration, nativeAudio: [{ videoStart: 0, audioStart: 0 }], strictDelivery: true } as never)
      let msg = ''
      try {
        badNative()
      } catch (e) {
        msg = e instanceof Error ? e.message : String(e)
      }
      check(msg === '原生对白合成输入不合法，不能混入旁白、转场或片头尾', '对白链的输入合法性随策略一并收口（混入旁白即中止，不静默改道）')

      // 策略与配置枚举同源：可用档位只有 off/mix，且二者行为可判别
      const { LIVE_AUDIO_MODES } = await import('../src/services/compose-config')
      const modesOn = LIVE_AUDIO_MODES.filter((m) => resolveMergeAudioPolicy({ segments: [{ id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 } as never], nativeAudio: null, voiceCount: 1, hasAlignPlan: false, xfadeEnabled: false, hasIntro: false, hasOutro: false, strictDelivery: false, montage: false, clipAudioRequested: false, liveAudio: m, hasBgm: false, sfxCount: 0 }).live !== null)
      check(modesOn.length === 1 && modesOn[0] === 'mix', '枚举里只有 mix 会真的产出现场轨（无第三档静默生效）')
    },

    // ================= 写入入口的枚举校验（真实路由） =================
    route: async () => {
      const { db, initDb } = await import('../src/db')
      const schema = await import('../src/db/schema')
      const { app } = await import('../src/app')
      await initDb()
      const now = Date.now()
      const [proj] = await db.insert(schema.projects).values({ name: 'merge-audio-policy', genre: 'other', status: 'active', settings: '{}', tags: '[]', createdAt: now, updatedAt: now }).returning()
      const [run] = await db
        .insert(schema.pipelineRuns)
        .values({ projectId: proj!.id, templateKey: 'narration-video', chainKind: 'route', templateSnapshot: '{}', status: 'completed', currentStepKey: null, input: JSON.stringify({}), startedAt: now, completedAt: now, createdAt: now, updatedAt: now })
        .returning()
      const put = async (body: unknown) => {
        const res = await app.request(`/api/v1/runs/${run!.id}/compose/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        return { status: res.status, text: await res.text() }
      }
      const bad = await put({ live_audio: 'replace' })
      check(bad.status === 400, `非法 live_audio 返回 400（实际 ${bad.status}）`)
      check(bad.text.includes('live_audio') && bad.text.includes('off') && bad.text.includes('mix'), '拒绝原因回显键名与可用档位（不是裸 500/静默）')
      check(!bad.text.includes('replace'), '非法值不落库（响应里不出现被拒的档位名）')
      const num = await put({ live_audio: 1 })
      check(num.status === 400, '非字符串 live_audio 同样 400')
      const upper = await put({ live_audio: 'MIX' })
      check(upper.status === 400, '大小写不匹配的档位拒绝（不做静默归一）')
      const on = await put({ live_audio: 'mix' })
      check(on.status === 200 && on.text.includes('"live_audio":"mix"'), '合法档位写入并回显')
      const off = await put({ live_audio: 'off' })
      check(off.status === 200 && off.text.includes('"live_audio":"off"'), 'off 是合法显式档位（关闭要写明，与未设置同效）')
      const cleared = await put({ live_audio: null })
      check(cleared.status === 200 && !cleared.text.includes('live_audio'), '整键清除回落缺省关闭')
      const { LIVE_AUDIO_MODES } = await import('../src/services/compose-config')
      check(LIVE_AUDIO_MODES.join('|') === 'off|mix', '对外档位只有 off|mix（整段替换形态未实现，不留死参数）')
    },

    // ===== 界面声明面（跨包镜像对账 + 声明到达出货命令）：断言体住在 probes/merge-audio/live-audio-declare.ts =====
    declare: async () => (await import('./probes/merge-audio/live-audio-declare')).runLiveAudioDeclare(checker, { SCENARIOS, GOLDEN_ARGS_SHA, argsSha, fcOf }),

    // ================= 真机 ffmpeg 冒烟（缺二进制显式跳过） =================
    ffmpeg: async () => {
      const { resolveFfmpeg, resolveFfprobe } = await import('../src/services/ffmpeg')
      const ffmpeg = resolveFfmpeg()
      const ffprobe = resolveFfprobe()
      if (!ffmpeg || !ffprobe) {
        checker.skip('本机无 ffmpeg/ffprobe → 跳过现场轨合成冒烟')
        return
      }
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge/args')
      const scratch = createProbeScratchDir('merge-audio')
      try {
        const run = (args: string[]) => spawnSync(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args], { encoding: 'utf8', windowsHide: true, timeout: 180_000 })
        const render = (file: string, v: string, a: string | null, extra: string[]) => run(['-f', 'lavfi', '-i', v, ...(a ? ['-f', 'lavfi', '-i', a, '-c:a', 'aac'] : []), ...extra, file])
        const media = {
          c1: join(scratch.dir, 'c1.mp4'),
          c2: join(scratch.dir, 'c2.mp4'),
          c3: join(scratch.dir, 'c3.mp4'),
          p1: join(scratch.dir, 'p1.jpg'),
          v1: join(scratch.dir, 'v1.mp3'),
          v2: join(scratch.dir, 'v2.mp3'),
        }
        const gen = [
          ['视频镜一', render(media.c1, 'testsrc=size=96x96:rate=10:duration=4', 'sine=frequency=440:duration=4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-shortest'])],
          ['视频镜二', render(media.c2, 'testsrc=size=96x96:rate=10:duration=5', 'sine=frequency=660:duration=5', ['-c:v', 'libx264', '-preset', 'ultrafast', '-shortest'])],
          ['无 a 流视频镜', render(media.c3, 'testsrc=size=96x96:rate=10:duration=4', null, ['-an', '-c:v', 'libx264', '-preset', 'ultrafast'])],
          ['照片镜', render(media.p1, 'color=c=navy:size=96x96:duration=0.1', null, ['-frames:v', '1'])],
          ['配音一', render(media.v1, 'sine=frequency=880:duration=2', null, ['-c:a', 'libmp3lame'])],
          ['配音二', render(media.v2, 'sine=frequency=990:duration=2', null, ['-c:a', 'libmp3lame'])],
        ] as const
        const genFailed = gen.filter(([, r]) => r.status !== 0).map(([name]) => name)
        if (genFailed.length) {
          checker.skip(`lavfi 素材生成失败（${genFailed.join('、')}）→ 跳过合成冒烟`)
          return
        }
        const segs = [
          { id: 1, path: media.c1, kind: 'video', durSec: 4 },
          { id: 2, path: media.c2, kind: 'video', durSec: 5 },
        ]
        const base = { ...SCENARIOS.narration, segments: segs, voicePaths: [media.v1, media.v2], srtAbs: null, style: '' }
        const meanVolume = (file: string): number => {
          const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
          return Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(r.stderr)?.[1] ?? '-Infinity')
        }
        const durationOf = (file: string): number => {
          const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8', windowsHide: true })
          return Number(r.stdout.trim())
        }
        const codecKinds = (file: string): string => {
          const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8', windowsHide: true })
          return r.stdout.trim().replace(/\s/g, '')
        }
        const streamDurs = (file: string): Record<string, number> => {
          const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type:stream=duration', '-of', 'csv=p=0', file], { encoding: 'utf8', windowsHide: true })
          const out: Record<string, number> = {}
          for (const line of r.stdout.split('\n')) {
            const [type, dur] = line.trim().split(',')
            if (type && dur) out[type] = Number(dur)
          }
          return out
        }
        const offOut = join(scratch.dir, 'off.mp4')
        const offRes = run(buildComposeArgs({ ...base, outAbs: offOut } as never).args)
        const mixOut = join(scratch.dir, 'mix.mp4')
        const mixBuilt = buildComposeArgs({ ...base, liveAudio: 'mix', outAbs: mixOut } as never)
        const mixRes = run(mixBuilt.args)
        check(offRes.status === 0, `关闭态真机合成成功（stderr ${offRes.stderr.slice(0, 200)}）`)
        check(mixRes.status === 0, `开启态真机合成成功——现场轨图可被 ffmpeg 接受（stderr ${mixRes.stderr.slice(0, 200)}）`)
        check(Math.abs(durationOf(offOut) - 9) < 0.2 && Math.abs(durationOf(mixOut) - 9) < 0.2, '两态成片均为 9 秒（现场轨不拉长时长）')
        check(codecKinds(mixOut).includes('audio'), '开启态成片含音轨')
        check(meanVolume(mixOut) > meanVolume(offOut), '现场轨确实进入成片（响度高于关闭态，而非只改了图）')
        const gapOut = join(scratch.dir, 'gap.mp4')
        const gapRes = run(buildComposeArgs({ ...base, segments: [...segs, { id: 3, path: media.p1, kind: 'image', durSec: 2 }], total: 11, xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5, 2], offsets: [], totalDur: 11 }, liveAudio: 'mix', outAbs: gapOut } as never).args)
        check(gapRes.status === 0 && Math.abs(durationOf(gapOut) - 11) < 0.2, `图片镜混入后仍合成成功且时长 11 秒（stderr ${gapRes.stderr.slice(0, 200)}）`)
        const imgOnlyOut = join(scratch.dir, 'imgonly.mp4')
        const imgOnlyRes = run(buildComposeArgs({ ...base, segments: [{ id: 1, path: media.p1, kind: 'image', durSec: 2 }], voicePaths: [], lineIds: [], total: 2, xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [2], offsets: [], totalDur: 2 }, liveAudio: 'mix', outAbs: imgOnlyOut } as never).args)
        check(imgOnlyRes.status === 0 && !codecKinds(imgOnlyOut).includes('audio'), '全照片 + 开启现场轨 → 不报错也不产出静音假音轨')

        // 真机 -an 对照：无 a 流的镜过去直接发 [0:a]，ffmpeg 在 graph 初始化即报 Stream specifier ':a' matches no streams 且不落盘
        const noaudioOut = join(scratch.dir, 'noaudio.mp4')
        const noaudioBuilt = buildComposeArgs({
          ...base,
          segments: [
            { id: 1, path: media.c3, kind: 'video', durSec: 4 },
            { id: 2, path: media.c1, kind: 'video', durSec: 4 },
          ],
          total: 8,
          xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 4], offsets: [], totalDur: 8 },
          liveAudio: 'mix',
          outAbs: noaudioOut,
        } as never)
        const noaudioFc = fcOf(noaudioBuilt)
        check(!noaudioFc.includes('[0:a]') && noaudioFc.includes('[1:a]'), '真机探测到无 a 流的镜不映射原声，同批有声镜照常取材')
        const noaudioRes = run(noaudioBuilt.args)
        check(noaudioRes.status === 0 && Math.abs(durationOf(noaudioOut) - 8) < 0.2, `混入无 a 流镜不再整链失败，成片按声明镜长闭合（stderr ${noaudioRes.stderr.slice(0, 200)}）`)
        const allNoaudioOut = join(scratch.dir, 'all-noaudio.mp4')
        const allNoaudioBuilt = buildComposeArgs({
          ...base,
          segments: [{ id: 1, path: media.c3, kind: 'video', durSec: 4 }],
          voicePaths: [media.v1],
          lineIds: ['l1'],
          total: 4,
          xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4], offsets: [], totalDur: 4 },
          liveAudio: 'mix',
          outAbs: allNoaudioOut,
        } as never)
        check(allNoaudioBuilt.audio.live === null && !fcOf(allNoaudioBuilt).includes('[live') && run(allNoaudioBuilt.args).status === 0, '全镜无 a 流 → 现场轨落空走既有未取分支，配音轨照常合成')

        // 声明镜长 ≠ 素材实长（供应商会静默归一时长）：画面与音频必须同锚声明值，否则原声整体推前
        const driftOut = join(scratch.dir, 'drift.mp4')
        const driftBuilt = buildComposeArgs({
          ...base,
          segments: [
            { id: 1, path: media.c1, kind: 'video', durSec: 3 },
            { id: 2, path: media.c2, kind: 'video', durSec: 3 },
          ],
          total: 6,
          xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [3, 3], offsets: [], totalDur: 6 },
          liveAudio: 'mix',
          outAbs: driftOut,
        } as never)
        const driftRes = run(driftBuilt.args)
        const driftDurs = streamDurs(driftOut)
        check(driftRes.status === 0 && Number.isFinite(driftDurs.video) && Number.isFinite(driftDurs.audio), `实长 4/5 秒而声明 3 秒的素材合成成功且双流时长可读（video ${driftDurs.video} / audio ${driftDurs.audio}）`)
        check(Math.abs(driftDurs.video! - driftDurs.audio!) < 0.06 && Math.abs(driftDurs.video! - 6) < 0.15, `漂移素材下视频流与音频流等长且收口到声明总长（video ${driftDurs.video} vs audio ${driftDurs.audio}）`)
      } finally {
        scratch.release()
      }
    },
  },
})
