/**
 * ffmpeg 视频抽帧原语（通用能力，与任何产品领域无关）：
 * argv 构造、寻址降级梯度、单次执行（tmp+rename 原子写；超时 30s 强杀）与降级重试入口。
 * 降级语义由 FRAME_SEEK_BACKOFFS + FrameExtractError.retryable + runFrameExtractOnce 共同构成，
 * 三者必须同模块维护，拆开迁移会改变降级行为。
 * 画布节点抽帧（源资产解析、建 asset 节点）住在 services/creation/gen/frame.ts；
 * 基座视频解析 action 与画布执行通道都直接复用本模块。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { resolveFfmpeg } from './ffmpeg'
import { createLogger } from '../logger'

const log = createLogger('video-frame')

/** 抽帧 argv（全尺寸单帧 jpg；-ss 前置快速定位）； 可选缩宽（视频解析帧控请求体，-2 保比例偶数宽；缺省不注入 = 现行为逐字不变） */
export function buildFrameExtractArgs(src: string, out: string, timeSec: number, scaleWidth?: number): string[] {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(timeSec), '-i', src, '-frames:v', '1', '-q:v', '2']
  if (typeof scaleWidth === 'number' && scaleWidth > 0) args.push('-vf', `scale=${Math.round(scaleWidth)}:-2`)
  args.push(out)
  return args
}

/** 抽帧寻址降级梯度（秒）：请求时刻超出末帧 PTS（低帧率视频 dur−ε 越界）→ 逐级回退取最近可用帧 */
export const FRAME_SEEK_BACKOFFS = [0, 0.1, 0.3, 0.7, 1.5]

/** 内部：抽帧错误（retryable=false 时不做寻址降级：超时/进程启动失败/原子写失败） */
class FrameExtractError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'FrameExtractError'
  }
}

/** 单次抽帧（tmp+rename 原子写；超时 30s 强杀）； scaleWidth 透传缩宽 */
async function runFrameExtractOnce(ffmpeg: string, srcAbs: string, outAbs: string, timeSec: number, attempt: number, scaleWidth?: number): Promise<void> {
  const tmp = `${outAbs}.${process.pid}.${Date.now()}.${attempt}.tmp.jpg`
  const args = buildFrameExtractArgs(srcAbs, tmp, timeSec, scaleWidth)
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let tail = ''
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      rmSync(tmp, { force: true })
      reject(new FrameExtractError('抽帧超时（>30s）', false))
    }, 30_000)
    const child = spawn(ffmpeg, args, { windowsHide: true })
    child.stderr?.on('data', (buf: Buffer) => {
      tail = (tail + buf.toString('utf8')).slice(-1000)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rmSync(tmp, { force: true })
      reject(new FrameExtractError(`抽帧进程启动失败：${err.message}`, false))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        // exit=0 且无产物 = ffmpeg 静默空输出（seek 超出可用帧；6.x 二进制行为，9.x 为非零退出）
        // → 归入「无帧可取」参与寻址降级（与 FRAME_SEEK_BACKOFFS 语义对齐）
        if (!existsSync(tmp)) {
          reject(new FrameExtractError(`抽帧无输出（exit=0，无帧可取）：${tail.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ') || '(无输出)'}`, true))
          return
        }
        try {
          renameSync(tmp, outAbs)
          resolve()
        } catch (err) {
          rmSync(tmp, { force: true })
          reject(new FrameExtractError((err as Error).message, false))
        }
      } else {
        rmSync(tmp, { force: true })
        reject(new FrameExtractError(`抽帧失败（exit=${code}）：${tail.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ') || '(无输出)'}`, true))
      }
    })
  })
}

/**
 * 抽帧执行：ffmpeg 单帧 → 目标（tmp+rename 原子写；超时 30s；失败抛错含 stderr 尾部）。
 * 寻址降级：请求时刻无帧可取（超出末帧 PTS）→ 按 FRAME_SEEK_BACKOFFS 回退重试
 * （ffmpeg 非零退出、或 exit=0 静默空输出〔 回归修复纳入〕均可降级）。
 */
export async function extractVideoFrame(srcAbs: string, outAbs: string, timeSec: number, scaleWidth?: number): Promise<void> {
  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) {
    throw new Error('未找到可用 ffmpeg：内置二进制与系统 PATH 均不可用；请先在仓库根 pnpm install（重新下载内置二进制），或在 .env 设 CSTUDIO_FFMPEG_PATH 指向 ffmpeg.exe')
  }
  mkdirSync(dirname(outAbs), { recursive: true })
  const targets = [...new Set(FRAME_SEEK_BACKOFFS.map((b) => Math.max(0, Math.round((timeSec - b) * 1000) / 1000)))]
  let lastErr: Error | null = null
  for (let i = 0; i < targets.length; i += 1) {
    try {
      await runFrameExtractOnce(ffmpeg, srcAbs, outAbs, targets[i]!, i, scaleWidth)
      if (i > 0) log.info(`抽帧寻址降级：请求 ${timeSec}s 无帧可取 → 实际取 ${targets[i]}s`)
      return
    } catch (err) {
      if (!(err instanceof FrameExtractError) || !err.retryable) throw err
      lastErr = err
    }
  }
  throw lastErr ?? new Error('抽帧失败')
}
