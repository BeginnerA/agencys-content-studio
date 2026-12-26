/**
 * 画布合成侧保留的纯函数：音字对齐段计划与字幕路径转义（探针直测）。
 * 合成 argv 组装已收归 pipeline/actions/ffmpeg-merge/args.ts 的 buildComposeArgs 单点（画布与模板同一入口）。
 */

/**
 * 音字对齐段计划（纯函数，探针直测）：
 * video[i]↔audio[i] 边序配对，段时长 = max(视频, 音频)（保留 3 位小数）；
 * 段数不等 / 任一段缺失或非正 → null（调用方宽容降级为现状 concat/amix）。
 */
export function planAlignedSegments(videoDurs: Array<number | null>, audioDurs: Array<number | null>): { segDurs: number[] } | null {
  if (videoDurs.length === 0 || videoDurs.length !== audioDurs.length) return null
  const segDurs: number[] = []
  for (let i = 0; i < videoDurs.length; i += 1) {
    const v = videoDurs[i]
    const a = audioDurs[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null
    if (typeof a !== 'number' || !Number.isFinite(a) || a <= 0) return null
    segDurs.push(Math.round(Math.max(v, a) * 1000) / 1000)
  }
  return { segDurs }
}

/** subtitles 滤镜路径转义（值须以单引号包裹使用）：反斜杠→正斜杠；单引号→`'\''`（引号内拆分）；冒号→`\:`
 *  （option 层转义，Windows 盘符必备）。实测 ffmpeg 9.x：裸值遇空格/`#` 直接解析失败 → 组装处一律 `filename='…'`。 */
export function escapeSubtitlePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/'/g, "'\\''").replace(/:/g, '\\:')
}
