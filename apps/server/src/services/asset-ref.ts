import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { assets, type Asset } from '../db/schema'
import { absPathOf, mimeOfExt, registerAsset, relPathOf } from './storage'
import { GLOBAL_POOL_ID } from './global-pool'
import { probeMediaSize, resolveFfmpeg } from './ffmpeg'

/** 单张参考图内联上限（超限跳过该图并记日志，不使任务失败） */
export const MAX_REF_IMAGE_BYTES = 8 * 1024 * 1024

/** 视觉理解用的图片内联宽度上限：等比缩到最长边 ≤1280 的 JPEG 再内联（与图片反推同一口径） */
export const VISION_IMAGE_WIDTH = 1280

/**
 * 图片资产内联前的归属/状态/类型闸（assetToDataUri 与 assetToVisionDataUri 共用同一份）。
 * [审计·跨项目隔离 chokepoint] projectId 必传：任何按 assetId 把图片转成可注入内容的调用，
 * 都先在这里强校验归属，防止参考图 / 首帧 / 尾帧 / 蒙版等按 id 注入拉取到其它项目的图片（数据越界）。
 * 唯一例外：全局素材池资产（projectId=GLOBAL_POOL_ID）对任意项目放行——池内均为有意跨项目共享的参考图；
 * 项目私有资产（projectId>0 且≠当前项目）依旧拒绝，隔离不放宽。
 */
async function imageAssetForInline(assetId: number, projectId: number): Promise<Asset> {
  const row = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1)
  const asset = row[0]
  if (!asset) throw new Error(`资产 ${assetId} 不存在`)
  if (asset.projectId !== projectId && asset.projectId !== GLOBAL_POOL_ID) {
    throw new Error(`资产 ${assetId} 不属于项目 ${projectId}（跨项目引用被拒）`)
  }
  if (asset.deletedAt != null) throw new Error(`资产 ${assetId} 已删除（回收站中），不可作为参考图`)
  if (asset.kind !== 'image') throw new Error(`资产 ${assetId} 非图片（kind=${asset.kind}）`)
  if (!asset.relPath) throw new Error(`资产 ${assetId} 无本地文件`)
  return asset
}

/**
 * 资产图片 → base64 data URI（供参考图 / 首帧注入，本地单机无公网图床故内联）。
 *
 * 调用方契约：**明确提供了图但本函数抛错 → 调用方跳过该图 + 记日志，不使任务失败**。
 * 缓存：同 run 内同图多镜复用（Map 由调用方持有，step 级；assetId 全局唯属一项目，按 id 缓存安全）。
 */
export async function assetToDataUri(assetId: number, projectId: number, cache?: Map<number, string>): Promise<string> {
  const cached = cache?.get(assetId)
  if (cached !== undefined) return cached

  const asset = await imageAssetForInline(assetId, projectId)

  const data = readFileSync(absPathOf(asset.relPath!))
  if (data.byteLength > MAX_REF_IMAGE_BYTES) {
    const mb = (data.byteLength / (1024 * 1024)).toFixed(1)
    throw new Error(`资产 ${assetId} 图片 ${mb}MB 超上限 8MB`)
  }

  // mime 链：资产行 mime（须 image/ 前缀）→ 扩展名推断（须 image/ 前缀）→ 兜底 image/png
  let mime = asset.mime && asset.mime.startsWith('image/') ? asset.mime : ''
  if (!mime) {
    const ext = '.' + (asset.ext || extname(asset.relPath!).slice(1))
    const byExt = mimeOfExt(ext)
    mime = byExt.startsWith('image/') ? byExt : 'image/png'
  }
  const uri = `data:${mime};base64,${data.toString('base64')}`
  cache?.set(assetId, uri)
  return uri
}

/**
 * 视觉理解用图片 data URI：原图等比缩到最长边 ≤VISION_IMAGE_WIDTH 的 JPEG 再内联，避免把整尺寸原图
 * （单张数 MB、base64 更长）塞进对话消息与持久化状态；ffmpeg 不可用或缩放失败回落原图内联（同归属闸与上限）。
 * cache 与 assetToDataUri 的缓存语义相同但不可混用（同一 map 里两形会串）。
 */
export async function assetToVisionDataUri(assetId: number, projectId: number, cache?: Map<number, string>): Promise<string> {
  const cached = cache?.get(assetId)
  if (cached !== undefined) return cached
  const asset = await imageAssetForInline(assetId, projectId)
  const ffmpeg = resolveFfmpeg()
  if (ffmpeg) {
    let tmpDir: string | null = null
    try {
      tmpDir = mkdtempSync(join(tmpdir(), 'acs-vision-'))
      const outPath = join(tmpDir, `vision-${assetId}.jpg`)
      const r = spawnSync(
        ffmpeg,
        [
          '-y', '-hide_banner', '-loglevel', 'error', '-i', absPathOf(asset.relPath!),
          '-vf', `scale=${VISION_IMAGE_WIDTH}:${VISION_IMAGE_WIDTH}:force_original_aspect_ratio=decrease`,
          '-frames:v', '1', '-q:v', '3', outPath,
        ],
        { timeout: 60_000, windowsHide: true },
      )
      if (!r.error && r.status === 0 && existsSync(outPath)) {
        const uri = `data:image/jpeg;base64,${readFileSync(outPath).toString('base64')}`
        cache?.set(assetId, uri)
        return uri
      }
    } catch {
      /* 缩放失败回落原图内联（下方 assetToDataUri 自带上限与归属闸） */
    } finally {
      if (tmpDir) {
        try {
          rmSync(tmpDir, { recursive: true, force: true })
        } catch {
          /* 临时目录清理失败不影响结果 */
        }
      }
    }
  }
  const uri = await assetToDataUri(assetId, projectId)
  cache?.set(assetId, uri)
  return uri
}

/** 画幅比对容差：交叉相乘后相对偏差小于此值即视为同画幅（避免浮点抖动误裁） */
export const ASPECT_TOL = 1e-3

/** 裁切保留率下限：单边保留比低于此值即视为「丢像素过多」——宁可回落原图也不裁掉大半画面 */
export const CROP_MIN_SIDE_RETENTION = 0.6
/** 面积保留率下限：与单边下限并列，二者任一不达即拒裁（防「一边勉强够、总面积仍腰斩」） */
export const CROP_MIN_AREA_RETENTION = 0.5

/** 画幅标签的单段形状：十进制正数，整数或小数都收（`9`、`10.5`）；不接受十六进制与前导符号 */
const ASPECT_PART = /^\d+(?:\.\d+)?$/

/**
 * 解析「宽:高」画幅标签为比值；不可解析（缺字段/非正数/段数不对/格式错）返回 null。
 * 只认冒号形：画幅标签域（模板 `aspect_ratio: "9:16"`）与像素尺寸域是两种形，
 * 后者（`1080x1920`）的解析与校验已收在 adapters/video-capabilities 的 parsePixelSize 一处，此处不另抄一份。
 */
export function parseAspect(value: string | null | undefined): number | null {
  if (!value) return null
  const parts = value.trim().split(':')
  if (parts.length !== 2) return null
  const [rawW, rawH] = parts as [string, string]
  if (!ASPECT_PART.test(rawW) || !ASPECT_PART.test(rawH)) return null
  const w = Number(rawW)
  const h = Number(rawH)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return w / h
}

/** 裁切子进程超时上限：与本仓 ffmpeg 探测同口径。超时即杀进程、走既有 catch 回落原图，不永久 pending */
export const CROP_TIMEOUT_MS = 15_000

/**
 * 内部：单次 ffmpeg 居中裁切（等待退出；exit≠0／超时／无产物都 reject）。复用内置二进制，零网络零成本。
 * timeoutMs 可注入（探针传极小值即可稳定复现超时分支）；缺省取 CROP_TIMEOUT_MS。
 */
export function runFfmpegCrop(srcAbs: string, outAbs: string, cropW: number, cropH: number, timeoutMs: number = CROP_TIMEOUT_MS): Promise<void> {
  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) return Promise.reject(new Error('未找到可用 ffmpeg'))
  mkdirSync(dirname(outAbs), { recursive: true })
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', srcAbs, '-vf', `crop=${cropW}:${cropH}`, '-frames:v', '1', outAbs], {
      windowsHide: true,
    })
    let tail = ''
    child.stderr?.on('data', (buf: Buffer) => {
      tail = (tail + buf.toString('utf8')).slice(-500)
    })
    // settled 保证「超时」与「正常退出」只有一方生效，另一方迟到不再重复 resolve/reject（避免竞态双结算）
    let settled = false
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return
          settled = true
          try {
            child.kill('SIGKILL')
          } catch {
            // 杀进程失败不改变判定：仍按超时 reject，交给上层 fallback
          }
          reject(new Error(`ffmpeg 裁切超时 ${timeoutMs}ms${tail ? `：${tail}` : ''}`))
        }, timeoutMs)
      : null
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn()
    }
    child.on('error', (err) => finish(() => reject(err)))
    child.on('close', (code) => {
      if (code === 0) finish(resolve)
      else finish(() => reject(new Error(`ffmpeg 裁切失败 exit=${code}：${tail || '(无输出)'}`)))
    })
  })
}

export interface FirstFrameNormalizeInput {
  assetId: number
  projectId: number
  /** 目标画幅声明「W:H」（如 9:16）；缺省或不可解析 → 不归一 */
  aspectRatio?: string | null
  uriCache?: Map<number, string>
  stepId?: number | null
  taskId?: number | null
  runId?: number | null
  /** 命中归一时写日志（记录派生资产与原/新画幅，供溯源） */
  log?: (msg: string) => void
}

export interface FirstFrameNormalizeResult {
  /** 送 i2v 的首帧 data URI（归一后为派生资产，否则原资产字节） */
  uri: string
  /** 实际下发 i2v 的资产 id */
  sentAssetId: number
  /** 是否新建了派生素材（true=裁切产物，false=原图不变） */
  normalized: boolean
  /** 派生素材 id（仅 normalized=true） */
  derivedAssetId?: number
  /** 原图宽高（ffprobe 测得，读不到为 null） */
  originalSize?: { width: number; height: number }
  /** 下发图宽高（归一后=派生尺寸，否则=原尺寸；读不到为 null） */
  sentSize?: { width: number; height: number }
}

/**
 * i2v 首帧画幅归一：当声明画幅与首帧实际画幅不一致时，居中裁切首帧到目标画幅，落成派生素材再返回其 data URI。
 *
 * 触发条件（缺一即逐字节回落原 assetToDataUri，不改现有成功路径）：
 * 声明了可解析 aspectRatio、资产有本地文件、ffprobe 读到宽高、且实测画幅 ≠ 声明画幅。
 * 供应商在有 first_frame 时按首帧几何出片、ratio 让位，故把首帧裁到目标画幅即可纠正输出画幅。
 *
 * 派生素材可追溯：新登记一条 image 资产（不覆盖原图），params 记原→派生关系与原/新宽高，
 * 原与派生两行都带实测 width/height；返回 uri 即派生资产的 base64（与原图不同字节）。
 * 任何裁切/测量失败都响亮记日志后回落原图，绝不让 i2v 因归一步骤失败而中断。
 */
export async function normalizeFirstFrameForI2v(input: FirstFrameNormalizeInput): Promise<FirstFrameNormalizeResult> {
  const { assetId, projectId } = input
  const fallback = async (): Promise<FirstFrameNormalizeResult> => ({ uri: await assetToDataUri(assetId, projectId, input.uriCache), sentAssetId: assetId, normalized: false })

  const target = parseAspect(input.aspectRatio)
  if (target === null) return fallback()

  const row = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1)
  const asset = row[0]
  // 与 assetToDataUri 同口径的归属/类型/落盘闸：跨项目引用响亮抛错（归一分支自读文件裁切，须先过隔离收口，不绕过）
  if (!asset) throw new Error(`资产 ${assetId} 不存在`)
  if (asset.projectId !== projectId && asset.projectId !== GLOBAL_POOL_ID) {
    throw new Error(`资产 ${assetId} 不属于项目 ${projectId}（跨项目引用被拒）`)
  }
  if (asset.deletedAt != null) throw new Error(`资产 ${assetId} 已删除（回收站中），不可作为参考图`)
  if (asset.kind !== 'image') throw new Error(`资产 ${assetId} 非图片（kind=${asset.kind}）`)
  if (!asset.relPath) throw new Error(`资产 ${assetId} 无本地文件`)
  const abs = absPathOf(asset.relPath)

  const size = probeMediaSize(abs)
  if (!size || size.width <= 0 || size.height <= 0) return fallback()
  if (isSameAspectRatio(size.width, size.height, target)) {
    // 画幅已一致：不新建派生、不就地改原图行（历史宽高为 NULL 的登记行按既有入库策略不回填，归一只用本次实测尺寸）
    return { uri: await assetToDataUri(assetId, projectId, input.uriCache), sentAssetId: assetId, normalized: false, originalSize: size, sentSize: size }
  }

  // 居中裁切到目标画幅：源比目标「宽」→ 保高压宽；源比目标「窄」→ 保宽裁高。裁后取偶、不超原尺寸。
  const W = size.width
  const H = size.height
  let cropW: number
  let cropH: number
  if (W / H > target) {
    cropH = H - (H % 2)
    cropW = Math.round(cropH * target)
    cropW -= cropW % 2
  } else {
    cropW = W - (W % 2)
    cropH = Math.round(cropW / target)
    cropH -= cropH % 2
  }
  if (cropW < 2 || cropH < 2 || cropW > W || cropH > H) return fallback()

  // 保留率下限：目标画幅与源画幅偏离过大时（如出图档位白名单缺该画幅、源图近似方形或反向画幅），
  // 居中裁切会丢掉了大半画面——此时响亮记日志并回落原图，宁可出片画幅不符也不毁掉构图。
  const sideRetention = Math.min(cropW / W, cropH / H)
  const areaRetention = (cropW * cropH) / (W * H)
  if (sideRetention < CROP_MIN_SIDE_RETENTION || areaRetention < CROP_MIN_AREA_RETENTION) {
    input.log?.(`首帧画幅归一跳过裁切：源 ${W}×${H} 裁到目标 ${input.aspectRatio} 需保留 ${cropW}×${cropH}，单边保留 ${(sideRetention * 100).toFixed(1)}%、面积保留 ${(areaRetention * 100).toFixed(1)}% 低于下限（根因：声明画幅不在出图档位白名单，仅靠裁切逼近会丢主体），回落原图不裁`)
    return fallback()
  }

  const fileName = `${randomUUID()}.png`
  try {
    const rel = relPathOf(projectId, 'video_first_frame', fileName)
    const derivedAbs = absPathOf(rel)
    await runFfmpegCrop(abs, derivedAbs, cropW, cropH)
    const newSize = probeMediaSize(derivedAbs) ?? { width: cropW, height: cropH }
    if (!isSameAspectRatio(newSize.width, newSize.height, target)) {
      input.log?.(`首帧裁切后画幅仍不达标（${newSize.width}x${newSize.height}），回落原图`)
      try {
        unlinkSync(derivedAbs)
      } catch {
        // 删除失败不阻断回落
      }
      return fallback()
    }
    const fileSize = statSync(derivedAbs).size
    // 派生 uri 与 assetToDataUri 同口径的内联上限：超限不登记、删掉刚裁出的临时派生文件后回落原图，
    // 避免留下一条无主资产行与一个再不会被读取的孤儿文件（原图仍按既有 8MB 闸走 assetToDataUri）
    if (fileSize > MAX_REF_IMAGE_BYTES) {
      input.log?.(`首帧派生图 ${(fileSize / (1024 * 1024)).toFixed(1)}MB 超内联上限，放弃派生并回落原图`)
      try {
        unlinkSync(derivedAbs)
      } catch {
        // 删除失败不阻断回落：派生文件留在磁盘无害，未登记即不会被任何读侧取用
      }
      return fallback()
    }
    const registered = await registerAsset(projectId, {
      name: fileName,
      kind: 'image',
      purpose: 'video_first_frame',
      relPath: rel,
      ext: 'png',
      mime: 'image/png',
      fileSize,
      width: newSize.width,
      height: newSize.height,
      stepId: input.stepId ?? undefined,
      taskId: input.taskId ?? undefined,
      runId: input.runId ?? null,
      params: {
        origin: 'first_frame_aspect_normalize',
        source: 'ffmpeg_crop',
        declaredAspect: input.aspectRatio,
        originalAssetId: assetId,
        originalWidth: size.width,
        originalHeight: size.height,
        normalizedWidth: newSize.width,
        normalizedHeight: newSize.height,
      },
      tags: ['first_frame_normalized'],
    })
    const data = readFileSync(derivedAbs)
    input.log?.(`首帧画幅归一：原 ${size.width}x${size.height} 偏离声明 ${input.aspectRatio} → 裁切为 ${newSize.width}x${newSize.height}（派生素材 #${registered.id}，原素材 #${assetId} 保留）`)
    return {
      uri: `data:image/png;base64,${data.toString('base64')}`,
      sentAssetId: registered.id,
      normalized: true,
      derivedAssetId: registered.id,
      originalSize: size,
      sentSize: newSize,
    }
  } catch (err) {
    input.log?.(`首帧画幅归一失败，回落原图（${(err as Error).message}）`)
    return fallback()
  }
}

/** 实测画幅是否等于目标比值（与 isSameAspect 同容差，比值直接比较）。导出供探针复用同一真源，避免第二份容差实现 */
export function isSameAspectRatio(w: number, h: number, target: number): boolean {
  if (!(w > 0 && h > 0 && Number.isFinite(target) && target > 0)) return false
  const diff = Math.abs(w / h - target)
  return diff <= ASPECT_TOL * Math.max(w / h, target)
}
