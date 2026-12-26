/** M22align：音字对齐计划 + 合成链 + SRT 纯函数 */
import type { M22Ctx } from './ctx'

export async function run(ctx: M22Ctx): Promise<void> {
  const { check, planAlignedSegments, escapeSubtitlePath, buildComposeArgs, buildSegmentSrt, parseSrtCues, retimeSrtCues } = ctx
  const p1 = planAlignedSegments([3, 5], [4, 4])
  check(p1 != null && p1.segDurs.join(',') === '4,5', '段级配对：段长 = max(视频, 音频)')
  check(planAlignedSegments([3], [4, 4]) === null, '段数不等 → null（降级）')
  check(planAlignedSegments([3, null], [4, 4]) === null, '视频时长未知 → null')
  check(planAlignedSegments([3, 5], [4, Number.NaN]) === null, '音频时长 NaN → null')
  check(planAlignedSegments([0, 2], [1, 1]) === null, '非正时长 → null')
  check(planAlignedSegments([], []) === null, '空段 → null')
  const p2 = planAlignedSegments([2.5, 1], [2.5004, 1])
  check(p2 != null && p2.segDurs[0] === 2.5, '段长保留 3 位小数（2.5004 → 2.5）')

  check(escapeSubtitlePath('C:\\tmp\\sub.srt') === 'C\\:/tmp/sub.srt', '烧录路径转义：反斜杠转正斜杠 + 盘符冒号转义')
  check(escapeSubtitlePath('/tmp/a.srt') === '/tmp/a.srt', 'POSIX 路径零改动')
  check(escapeSubtitlePath("a'b.srt") === "a'\\''b.srt", '含单引号路径：引号拆分转义（filename 值包裹后安全）')

  const fcOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1] ?? ''
  const style = 'FontName=Noto Sans CJK SC,FontSize=40'
  const noXfade = (durs: number[]) => ({
    enabled: false,
    type: 'none',
    durSec: 0,
    videoLens: durs,
    offsets: [],
    totalDur: Math.round(durs.reduce((s, d) => s + d, 0) * 1000) / 1000,
  })
  const base = {
    segments: [
      { id: 1, path: 'v1.mp4', kind: 'video' as const, durSec: 3 },
      { id: 2, path: 'v2.mp4', kind: 'video' as const, durSec: 5 },
    ],
    width: 1080,
    height: 1920,
    fps: 25,
    xfadePlan: noXfade([3, 5]),
    voicePaths: ['a1.mp3', 'a2.mp3'],
    lineIds: [] as string[],
    alignPlan: null,
    total: 8,
    srtAbs: null as string | null,
    style,
    bgmPath: null as string | null,
    bgmVolume: 0.5,
    bgmFade: 1.5,
    watermark: null,
    intro: null,
    outro: null,
    outAbs: 'out.mp4',
  }
  const alignPlan = {
    aligned: true,
    segments: [
      { shotId: 'segment_0', durSec: 4, lineIds: ['voice_0'], silenceSec: 0 },
      { shotId: 'segment_1', durSec: 5, lineIds: ['voice_1'], silenceSec: 1 },
    ],
    lines: [
      { lineId: 'voice_0', speechStart: 0, timelineStart: 0 },
      { lineId: 'voice_1', speechStart: 4, timelineStart: 4 },
    ],
    totalDur: 9,
  }
  const alignSegments = [
    { id: 0, path: 'v1.mp4', kind: 'video' as const, durSec: 4, freezeSec: 1 },
    { id: 1, path: 'v2.mp4', kind: 'video' as const, durSec: 5 },
  ]
  const fcA = fcOf(
    buildComposeArgs({
      ...base,
      segments: alignSegments,
      xfadePlan: noXfade([4, 5]),
      lineIds: ['voice_0', 'voice_1'],
      alignPlan,
      total: 9,
    }).args,
  )
  check(fcA.includes('tpad=stop_mode=clone:stop_duration=1'), '对齐视频链：短段冻帧补足（段0：4−3=1s）')
  check(
    fcA.includes('[2:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]') &&
      fcA.includes('[3:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]'),
    '对齐音频链：逐句重采样进入对齐轨',
  )
  check(
    fcA.includes('anullsrc=r=44100:cl=stereo:d=1,aformat=sample_fmts=fltp:channel_layouts=stereo[s0]') &&
      fcA.includes('[a0][a1][s0]concat=n=3:v=0:a=1,apad=whole_dur=9[outa]'),
    '对齐音频链：按段插静音并顺序拼接（apad 到总长）',
  )

  const fcB = fcOf(
    buildComposeArgs({
      ...base,
      segments: alignSegments,
      xfadePlan: noXfade([4, 5]),
      lineIds: ['voice_0', 'voice_1'],
      alignPlan,
      bgmPath: 'bgm.mp3',
      total: 9,
    }).args,
  )
  check(
    fcB.includes('[outa][bgm]amix=inputs=2:duration=first:normalize=0[aout]') && fcB.includes('[4:a]atrim=0:9'),
    'BGM 兼容：段级对齐轨与 BGM 叠放（duration=first 以对齐轨定长）',
  )

  const fcX = fcOf(
    buildComposeArgs({
      ...base,
      segments: alignSegments,
      xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [4, 5], offsets: [], totalDur: 9 },
      lineIds: ['voice_0', 'voice_1'],
      alignPlan,
      total: 9,
    }).args,
  )
  check(!fcX.includes('xfade='), '对齐模式转入禁用转场计划 → 链上无 xfade')

  const noAudioBase = { ...base, voicePaths: [] as string[], total: 8 }
  const argsSubRes = buildComposeArgs({ ...noAudioBase, srtAbs: 'C:\\tmp\\s.srt' })
  const fcSub = fcOf(argsSubRes.args)
  check(
    fcSub.includes("[basev]subtitles='s.srt':force_style='FontName=Noto Sans CJK SC,FontSize=40'[outv]") &&
      argsSubRes.cwd === 'C:\\tmp',
    '烧录字幕（n≥2）：basename 引用 + force_style，cwd 指向字幕目录',
  )
  check(argsSubRes.args.includes('[outv]') && argsSubRes.args[argsSubRes.args.indexOf('[outv]') - 1] === '-map', '烧录字幕：-map [outv]')

  const singleRes = buildComposeArgs({
    ...noAudioBase,
    segments: [{ id: 1, path: 'v1.mp4', kind: 'video', durSec: 3 }],
    xfadePlan: noXfade([3]),
    total: 3,
    srtAbs: '/tmp/s.srt',
  })
  const fcSub1 = fcOf(singleRes.args)
  check(
    fcSub1.includes("[basev]subtitles='s.srt':force_style='FontName=Noto Sans CJK SC,FontSize=40'[outv]") &&
      singleRes.cwd === '/tmp',
    '烧录字幕（n=1）：同一链型（basename + cwd）',
  )

  const fcBase = fcOf(buildComposeArgs(base).args)
  check(
    fcBase.includes('[a0][a1]concat=n=2:v=0:a=1,apad=whole_dur=8[outa]') && !fcBase.includes('tpad=stop_mode=clone') && !fcBase.includes('anullsrc='),
    '缺省链：无 align/subtitle 时纯 concat 配音，无冻帧/静音槽',
  )
  const fcAmix = fcOf(buildComposeArgs({ ...base, voiceMix: 'amix' }).args)
  check(fcAmix.includes('[a0][a1]amix=inputs=2:duration=longest[outa]'), '画布非对齐合成：voiceMix=amix 并行混音')

  const xfadePlan = {
    enabled: true,
    type: 'fade',
    durSec: 0.5,
    videoLens: [3.5, 5],
    offsets: [3],
    totalDur: 8,
  }
  const fcXfade = fcOf(
    buildComposeArgs({
      ...base,
      segments: [
        { id: 0, path: 'v1.mp4', kind: 'video', durSec: 3, freezeSec: 0.5 },
        { id: 1, path: 'v2.mp4', kind: 'video', durSec: 5 },
      ],
      xfadePlan,
    }).args,
  )
  check(
    fcXfade.includes('tpad=stop_mode=clone:stop_duration=0.5') &&
      fcXfade.includes('xfade=transition=fade:duration=0.5:offset=3[basev]'),
    '转场：前段冻帧补 T + xfade 链（offset = 前段长）',
  )

  const srt1 = buildSegmentSrt([
    { startSec: 0, voiceDur: 3, segDur: 4, text: '第一句' },
    { startSec: 4, voiceDur: 5, segDur: 5, text: '第二句' },
  ])
  check(srt1 != null && srt1.startsWith('1\n00:00:00,000 --> 00:00:03,000\n第一句'), '段级 SRT：start=段起点，end=start+min(voiceDur,segDur)')
  check(srt1 != null && srt1.includes('00:00:04,000 --> 00:00:09,000') && srt1.endsWith('\n'), 'SRT：第二段 4→9s + 尾随换行')
  check(buildSegmentSrt([{ startSec: 0, voiceDur: 3, segDur: 4, text: '  ' }]) === null, '全空文本段 → null')

  const cues = parseSrtCues('1\n00:00:00,000 --> 00:00:04,000\n第一句\n\n2\n00:00:04,000 --> 00:00:12,000\n第二句\n')
  check(cues.length === 2 && cues[0]!.text === '第一句' && cues[1]!.startSec === 4, 'SRT 解析：cue 数/文本/时间正确')
  const retimed = retimeSrtCues(cues, [{ startSec: 0, segDur: 4 }, { startSec: 4, segDur: 5 }])
  check(retimed != null && retimed.includes('00:00:04,000 --> 00:00:09,000'), '重钉：cue2 时长 8s clamp 段长 5s → 4-9s')
  check(retimeSrtCues(cues, [{ startSec: 0, segDur: 4 }]) === null, 'cue 数与段数不符 → null（降级）')
}
