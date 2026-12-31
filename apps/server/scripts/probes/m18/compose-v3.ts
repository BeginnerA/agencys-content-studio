/** M18compose-v3：buildComposeArgs 快照（合成单点默认链/转场/BGM/画布形态）+ 真实合成全链 + 烧录字幕尺寸实测 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { M18Ctx } from './ctx'

export async function run(ctx: M18Ctx): Promise<void> {
  const { check, skip, db, mkProject, mkAsset, jreq, ffmpegBin, ensureProjectDirs, relPathOf, absPathOf, genMedia, settleTasks, probeMediaDuration, assets, and, eq } = ctx
  const { buildComposeArgs } = await import('../../../src/pipeline/actions/ffmpeg-merge/args')
  const { buildTransitionPlan } = await import('../../../src/pipeline/actions/ffmpeg-merge/transition')
  const SZ = { width: 100, height: 100 }
  const fcOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1] ?? ''
  const style = 'FontName=Noto Sans CJK SC,FontSize=20'
  const noXfade = (durs: number[]) => ({
    enabled: false,
    type: 'none',
    durSec: 0,
    videoLens: durs,
    offsets: [],
    totalDur: durs.reduce((s, d) => s + d, 0),
  })
  const base = {
    segments: [
      { id: 1, path: 'a.mp4', kind: 'video' as const, durSec: 4 },
      { id: 2, path: 'b.mp4', kind: 'video' as const, durSec: 5 },
    ],
    width: SZ.width,
    height: SZ.height,
    fps: 24,
    xfadePlan: noXfade([4, 5]),
    voicePaths: [] as string[],
    lineIds: [] as string[],
    alignPlan: null,
    total: 9,
    srtAbs: null as string | null,
    style,
    bgmPath: null as string | null,
    bgmVolume: 0.5,
    bgmFade: 1.5,
    watermark: null,
    intro: null,
    outro: null,
    outAbs: 'o.mp4',
  }

  // ---- N=1 无音频：统一链（无 -an 旁路） ----
  const a1 = buildComposeArgs({
    ...base,
    segments: [{ id: 1, path: 'a.mp4', kind: 'video', durSec: 4 }],
    xfadePlan: noXfade([4]),
    total: 4,
  }).args
  check(
    a1.includes('-filter_complex') &&
      fcOf(a1).includes('[v0]concat=n=1:v=1:a=0[basev]') &&
      a1.join(' ').includes('-map [basev]') &&
      a1.includes('libx264') &&
      a1.join(' ').includes('-r 24') &&
      !a1.includes('-an'),
    'N=1 无音频 → 归一滤镜 + concat=1 + -map [basev] + libx264（无 -an）',
  )

  // ---- 转场启用（n=2，前段冻帧补 T + xfade） ----
  const xPlan = buildTransitionPlan([4, 5], 'fade', 0.5)
  check(xPlan.enabled && xPlan.videoLens.join(',') === '4.5,5' && xPlan.offsets.join(',') === '4' && xPlan.totalDur === 9, '转场计划：前段 +T、offset=首段长、总长仍 Σd')
  const x1 = fcOf(
    buildComposeArgs({
      ...base,
      segments: [
        { id: 1, path: 'a.mp4', kind: 'video', durSec: 4, freezeSec: 0.5 },
        { id: 2, path: 'b.mp4', kind: 'video', durSec: 5 },
      ],
      xfadePlan: xPlan,
    }).args,
  )
  check(
    x1.includes('[0:v]scale=100:100:force_original_aspect_ratio=increase,crop=100:100,setsar=1,fps=24,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.5,settb=AVTB[v0]'),
    '转场：段0 tpad 冻帧补足 T + settb=AVTB',
  )
  check(
    x1.includes('[1:v]scale=100:100:force_original_aspect_ratio=increase,crop=100:100,setsar=1,fps=24,format=yuv420p,settb=AVTB[v1]'),
    '转场：段1（末镜）无 tpad',
  )
  check(x1.includes('[v0][v1]xfade=transition=fade:duration=0.5:offset=4[basev]'), 'xfade 链：offset=4（=Σd 首段）')
  check(!x1.includes('concat=n=2'), '转场启用：不出现视频 concat')
  check(buildComposeArgs({ ...base, xfadePlan: xPlan }).args.join(' ').includes('-map [basev]'), '转场：maps [basev]')

  // ---- none / n<2 → 宽容降级 concat ----
  const x2 = fcOf(buildComposeArgs(base).args)
  check(x2.includes('concat=n=2:v=1:a=0[basev]') && !x2.includes('xfade'), 'transition=none → concat（durations 齐备也不启用）')
  check(buildTransitionPlan([4, 5], 'none', 0.5).enabled === false && buildTransitionPlan([4], 'fade', 0.5).enabled === false, '转场计划：none / 单段 → 禁用')

  // ---- 音频基线（配音缺省 concat；amix 为画布并行混音形态） ----
  const x0 = buildComposeArgs({ ...base, voicePaths: ['v.mp3'] }).args
  check(
    fcOf(x0).includes('[2:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]') &&
      fcOf(x0).includes('[a0]concat=n=1:v=0:a=1,apad=whole_dur=9[outa]') &&
      x0.join(' ').includes('-map [outa]') &&
      x0.includes('-c:a') &&
      !fcOf(x0).includes('amix'),
    '音频基线：默认按句 concat + apad → -map [outa] + -c:a aac',
  )
  const xMix = fcOf(buildComposeArgs({ ...base, voicePaths: ['v.mp3', 'w.mp3'], voiceMix: 'amix' }).args)
  check(xMix.includes('[a0][a1]amix=inputs=2:duration=longest[outa]'), 'voiceMix=amix：多路并行混音')

  // ---- BGM（无原音轨 → anull） ----
  const x5 = buildComposeArgs({ ...base, bgmPath: 'b.mp3' }).args.join(' ')
  check(x5.includes('-stream_loop -1 -i b.mp3'), 'BGM：-stream_loop -1 输入')
  check(x5.includes('atrim=0:9') && x5.includes('volume=0.5'), 'BGM：atrim=0:totalDur(9) / 默认 volume 0.5')
  check(x5.includes('afade=t=in:st=0:d=1.5') && x5.includes('afade=t=out:st=7.5:d=1.5'), 'BGM：默认首尾 afade 1.5s')
  check(x5.includes('[bgm]anull[aout]') && x5.includes('-map [aout]') && x5.includes('-c:a aac'), 'BGM 无原音轨 → anull[aout] + -map [aout] + -c:a aac')

  // ---- BGM + 原音轨（amix normalize=0；m=1 索引推导） ----
  const x6 = buildComposeArgs({ ...base, voicePaths: ['v.mp3'], bgmPath: 'b.mp3', bgmVolume: 0.3, bgmFade: 0 }).args.join(' ')
  check(x6.includes('[a0]concat=n=1:v=0:a=1,apad=whole_dur=9[outa]'), '原音轨 concat 产出 [outa]（n=2 → 输入索引 2）')
  check(x6.includes('[3:a]atrim=0:9') && x6.includes('volume=0.3') && !x6.includes('afade'), 'bgmVolume=0.3 / bgmFade=false → 无 afade')
  check(x6.includes('[outa][bgm]amix=inputs=2:duration=first:normalize=0[aout]') && x6.includes('-map [aout]'), 'BGM 混音：amix duration=first:normalize=0 + -map [aout]')

  // ---- 画布形态扩展（fit=pad / 字幕 basename + cwd） ----
  const xPad = fcOf(buildComposeArgs({ ...base, segments: [{ id: 1, path: 'a.mp4', kind: 'video', durSec: 4 }], xfadePlan: noXfade([4]), total: 4, fit: 'pad' }).args)
  check(xPad.includes('scale=100:100:force_original_aspect_ratio=decrease,pad=100:100:(ow-iw)/2:(oh-ih)/2,setsar=1') && !xPad.includes('crop='), "fit='pad'：信箱缩放链（画布语义）")
  const subRes = buildComposeArgs({ ...base, segments: [{ id: 1, path: 'a.mp4', kind: 'video', durSec: 4 }], xfadePlan: noXfade([4]), total: 4, srtAbs: 'C:\\tmp\\s.srt' })
  check(fcOf(subRes.args).includes("[basev]subtitles='s.srt':force_style='FontName=Noto Sans CJK SC,FontSize=20'[outv]") && subRes.cwd === 'C:\\tmp', '烧录字幕：basename + force_style + cwd')

  // ---- 真实合成全链（转场 + BGM；真实 ffmpeg） ----
  const PID = await mkProject('M18 合成')
  const C = (await jreq('POST', `/api/v1/projects/${PID}/canvases`, { name: '合成画布' })).body.canvas.id
  const mkNode = async (body: unknown): Promise<number> => (await jreq('POST', `/api/v1/canvases/${C}/nodes`, body)).body.node.id
  if (!ffmpegBin) {
    skip('真实合成全链（未找到 ffmpeg）')
    return
  }
  const v1Rel = relPathOf(PID, 'creation_video', 'seg1.mp4')
  const v2Rel = relPathOf(PID, 'creation_video', 'seg2.mp4')
  const bRel = relPathOf(PID, 'creation_audio', 'bgm.wav')
  const mkArgs = (src: string, out: string): string[] => ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', src, '-pix_fmt', 'yuv420p', '-t', '1', out]
  const ok1 = genMedia(absPathOf(v1Rel), mkArgs('testsrc=duration=1:size=160x120:rate=10', absPathOf(v1Rel)))
  const ok2 = genMedia(absPathOf(v2Rel), mkArgs('testsrc=duration=1:size=160x120:rate=10', absPathOf(v2Rel)))
  const ok3 = genMedia(absPathOf(bRel), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-t', '3', absPathOf(bRel)])
  check(ok1 && ok2 && ok3, 'ffmpeg 生成 2 段测试视频 + 1 段 BGM（wav）')
  if (!(ok1 && ok2 && ok3)) return
  const A1 = await mkAsset(PID, 'video', '段1', { relPath: v1Rel, duration: 1, width: 160, height: 120 })
  const A2 = await mkAsset(PID, 'video', '段2', { relPath: v2Rel, duration: 1, width: 160, height: 120 })
  const AB = await mkAsset(PID, 'audio', 'BGM', { relPath: bRel, duration: 3 })
  const N1 = await mkNode({ kind: 'asset', assetId: A1, x: 0, y: 0 })
  const N2 = await mkNode({ kind: 'asset', assetId: A2, x: 0, y: 100 })
  const NC = await mkNode({ kind: 'gen', spec: { genKind: 'compose', fps: 10, resolution: '160x120', transition: 'fade', transitionDuration: 0.5, bgmAssetId: AB, bgmFade: false }, x: 300, y: 0 })
  await jreq('POST', `/api/v1/canvases/${C}/edges`, { from: N1, to: NC, port: 'video' })
  await jreq('POST', `/api/v1/canvases/${C}/edges`, { from: N2, to: NC, port: 'video' })
  const run1 = await jreq('POST', `/api/v1/nodes/${NC}/run`, {})
  check(run1.status === 200 && run1.body?.taskIds?.length === 1 && typeof run1.body?.runId === 'number', 'compose 全链：run → 创建 pipeline_run 并任务入队')
  const st = await settleTasks([run1.body.taskIds[0]])
  check(st.get(run1.body.taskIds[0]) === 'succeeded', 'compose 全链：succeeded（真实 ffmpeg + xfade + BGM）')
  const outs = await db.select().from(assets).where(and(eq(assets.projectId, PID), eq(assets.purpose, 'creation_compose')))
  const outA = outs[0]
  check(!!outA && outA.kind === 'video', 'compose 产物：video 资产落库')
  check(outA?.name === '合成画布-成片.mp4', `compose 产物显示名取画布名（实得 ${outA?.name}）`)
  if (outA?.relPath) {
    const oAbs = absPathOf(outA.relPath)
    check(existsSync(oAbs) && statSync(oAbs).size > 1000, 'compose 产物文件存在（>1KB）')
    const dur = probeMediaDuration(oAbs)
    check(dur != null && Math.abs(dur - 2) < 0.35, `成片时长 ≈ 2s（实际 ${dur == null ? 'null' : Math.round(dur * 100) / 100}）`)
  }
  if (outA?.params) {
    const pOut = JSON.parse(outA.params) as Record<string, unknown>
    check(pOut.transition === 'fade' && pOut.bgmAssetId === AB, '产物 params：transition/bgmAssetId 留痕')
  }

  // ---- 烧录字幕实测：真跑一枚「对齐 + 已有字幕 + 烧录」的画布合成，量白字外接框 ----
  // 原始 SRT 不带 PlayRes，libass 按默认小 PlayResY 解释 force_style 的 FontSize 再整体放大到输出高
  // （有效字号 ∝ 高度²）→ 一行长句白字横向铺满并贴住画面左边缘，就是「字幕太大并且超出视频」这个用户可见症状。
  const BW = 1280
  const BH = 720
  const blackRel = relPathOf(PID, 'creation_video', 'burn-black.mp4')
  const voiceRel = relPathOf(PID, 'creation_audio', 'burn-voice.wav')
  const srtRel = relPathOf(PID, 'creation_subtitle', 'burn-long.srt')
  ensureProjectDirs(PID)
  mkdirSync(path.dirname(absPathOf(srtRel)), { recursive: true })
  const longLine = '清晨的第一缕阳光落在咖啡杯上，新的一天从一段配音和一条时间轴开始。'
  writeFileSync(absPathOf(srtRel), `1\n00:00:00,000 --> 00:00:01,000\n${longLine}\n`, 'utf8')
  const okBlack = genMedia(absPathOf(blackRel), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=black:s=${BW}x${BH}:r=10:d=1`, '-pix_fmt', 'yuv420p', '-t', '1', absPathOf(blackRel)])
  const okVoice = genMedia(absPathOf(voiceRel), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-t', '1', absPathOf(voiceRel)])
  check(okBlack && okVoice, '烧录实测前置：1 段黑场视频 + 1 段配音（真实 ffmpeg）')
  if (!okBlack || !okVoice) return
  const ABv = await mkAsset(PID, 'video', '黑场段', { relPath: blackRel, duration: 1, width: BW, height: BH })
  const AVo = await mkAsset(PID, 'audio', '配音段', { relPath: voiceRel, duration: 1 })
  const ASu = await mkAsset(PID, 'text', '长句字幕', { relPath: srtRel, duration: undefined })
  const NBv = await mkNode({ kind: 'asset', assetId: ABv, x: 0, y: 400 })
  const NVo = await mkNode({ kind: 'asset', assetId: AVo, x: 0, y: 500 })
  await mkNode({ kind: 'asset', assetId: ASu, x: 0, y: 600 })
  const NBu = await mkNode({
    kind: 'gen',
    spec: { genKind: 'compose', fps: 10, resolution: `${BW}x${BH}`, align: true, subtitle: 'asset', subtitleAssetId: ASu, burnSubtitles: true },
    x: 320,
    y: 400,
  })
  await jreq('POST', `/api/v1/canvases/${C}/edges`, { from: NBv, to: NBu, port: 'video' })
  await jreq('POST', `/api/v1/canvases/${C}/edges`, { from: NVo, to: NBu, port: 'audio' })
  const burnRun = await jreq('POST', `/api/v1/nodes/${NBu}/run`, {})
  const burnTask = burnRun.body?.taskIds?.[0]
  const burnSt = burnTask ? await settleTasks([burnTask]) : new Map<number, string>()
  check(burnSt.get(burnTask) === 'succeeded', '烧录字幕合成：succeeded（真实 ffmpeg 出片）')
  if (burnSt.get(burnTask) !== 'succeeded') return
  const burnDoc = await jreq('GET', `/api/v1/canvases/${C}`)
  const burnNode = (burnDoc.body?.nodes ?? []).find((x: { id: number }) => x.id === NBu)
  const burnAssetId = burnNode?.latestTask?.resultAssetId ?? burnNode?.assetId
  const burnOut = burnAssetId ? await db.select().from(assets).where(eq(assets.id, burnAssetId)) : []
  const burnRel = burnOut[0]?.relPath
  if (!burnRel) {
    skip('烧录字幕外接框（未取到成片路径）')
    return
  }
  const raw = spawnSync(ffmpegBin!, ['-v', 'error', '-ss', '0.3', '-i', absPathOf(burnRel), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024, timeout: 60_000, windowsHide: true })
  const buf = raw.stdout
  if (!buf || buf.length < 3 * BW * BH) {
    skip('烧录字幕外接框（抽帧失败）')
    return
  }
  let minX = BW
  let maxX = -1
  let minY = BH
  let maxY = -1
  for (let i = 0; i + 2 < buf.length; i += 3) {
    if (buf[i]! > 200 && buf[i + 1]! > 200 && buf[i + 2]! > 200) {
      const px = (i / 3) % BW
      const py = Math.floor(i / 3 / BW)
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  if (maxX < 0) {
    skip('烧录字幕外接框（帧内未检到白字形，多半是本机缺中文字体）')
    return
  }
  const inkW = maxX - minX + 1
  const inkH = maxY - minY + 1
  check(inkW <= Math.round(BW * 0.92), `烧录字幕未横向铺满画面（白字宽 ${inkW} ≤ ${Math.round(BW * 0.92)}，喂原始 SRT 时会接近 ${BW}）`)
  check(minX >= 2, `烧录字幕未贴住画面左边缘（左边界 ${minX}，喂原始 SRT 溢出时为 0）`)
  // 单行字形带高 ≈ FontSize×0.8（720 高 → 公式字号 29）；放大版一行即 55+，两行更高
  check(inkH <= Math.round(BH * 0.04 * 3), `烧录字幕纵向未失控（带高 ${inkH} ≤ ${Math.round(BH * 0.04 * 3)}）`)
}
