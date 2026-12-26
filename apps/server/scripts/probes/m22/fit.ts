/** M22fit：归一链二选一（画布缺省 pad、基座缺省 crop） */
import type { M22Ctx } from './ctx'

export async function run(ctx: M22Ctx): Promise<void> {
  const { check, buildComposeArgs } = ctx
  const fcOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1] ?? ''
  const style = 'FontName=Noto Sans CJK SC,FontSize=40'
  const v1 = { id: 1, path: 'v1.mp4', kind: 'video' as const, durSec: 2 }
  const v2 = { id: 2, path: 'v2.mp4', kind: 'video' as const, durSec: 2 }
  const base = {
    segments: [v1, v2],
    width: 1080,
    height: 1920,
    fps: 25,
    xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [2, 2], offsets: [], totalDur: 4 },
    voicePaths: [] as string[],
    lineIds: [] as string[],
    alignPlan: null,
    total: 4,
    srtAbs: null as string | null,
    style,
    bgmPath: null as string | null,
    bgmVolume: 0.5,
    bgmFade: 0,
    watermark: null,
    intro: null,
    outro: null,
    outAbs: 'o.mp4',
  }
  const fcDefault = fcOf(buildComposeArgs(base).args)
  check(
    fcDefault.includes('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1') && !fcDefault.includes('pad='),
    '基座缺省：crop 满幅链（scale increase + crop + setsar）',
  )
  check(fcOf(buildComposeArgs({ ...base, fit: 'crop' }).args) === fcDefault, "显式 fit='crop' 与基座缺省一致")
  const fcPad = fcOf(buildComposeArgs({ ...base, fit: 'pad' }).args)
  check(
    fcPad.includes('scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1') && !fcPad.includes('crop='),
    "画布 fit='pad'：信箱缩放链",
  )
  check(fcOf(buildComposeArgs({ ...base, fit: 'crop', fps: 30 }).args).includes('crop=1080:1920,setsar=1,fps=30,format=yuv420p'), 'crop 链 + fps/format 后缀')
}
