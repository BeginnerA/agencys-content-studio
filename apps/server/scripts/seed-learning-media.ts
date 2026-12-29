/// <reference types="node" />
/**
 * 画布学习实例 seed · 真实素材层（网络下载 + 本地派生 + 本机中文朗读）。
 *
 * 这里产出的每一个字节都要能进 ffmpeg 合成链并出真东西：照片是实拍帧、镜头是能解码的
 * 实拍短片、音轨是真的中文朗读、BGM 是真音乐。占位渐变图 / 静音 WAV 那种「格式合法但
 * 内容空转」的素材不再生产——它们让合成链看起来齐备，实际出不了可看的成片。
 *
 * 全程零外部计费：素材来自公开授权站（Mixkit / Pexels 授权，均可商用、不要求署名），
 * 剪辑与派生用仓库内置 ffmpeg（`pnpm install` 已下载），配音用本机 Windows 中文语音（SAPI，离线合成）。
 *
 * 素材落在 `.superpowers/tmp-audit/learning-media/`（该目录不入库）：命中缓存即复用，
 * 缺失才现取；派生产物（裁切后的镜头、合成好的朗读）同样缓存，重跑 seed 不再重算。
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
/** 素材缓存根（仓库根 / .superpowers / tmp-audit / learning-media） */
export const MEDIA_ROOT = join(HERE, '..', '..', '..', '.superpowers', 'tmp-audit', 'learning-media')
const DIR_PHOTOS = join(MEDIA_ROOT, 'photos')
const DIR_RAW = join(MEDIA_ROOT, 'raw-videos')
const DIR_MUSIC = join(MEDIA_ROOT, 'music')
const DIR_CLIPS = join(MEDIA_ROOT, 'clips')
const DIR_VO = join(MEDIA_ROOT, 'vo')

// ---------- 内置 ffmpeg / ffprobe（与服务端同一份内置二进制，env 覆盖优先） ----------

let ffmpegBin: string | null | undefined
let ffprobeBin: string | null | undefined

function staticBin(pkg: string, pick: (mod: unknown) => string): string {
  const req = createRequire(import.meta.url)
  const envKey = pkg === 'ffmpeg-static' ? 'CSTUDIO_FFMPEG_PATH' : 'CSTUDIO_FFPROBE_PATH'
  const fromEnv = process.env[envKey] ?? ''
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const resolved = pick(req(pkg))
  return resolved && existsSync(resolved) ? resolved : ''
}

function ffmpeg(): string {
  if (ffmpegBin === undefined) ffmpegBin = staticBin('ffmpeg-static', (m) => String(m ?? ''))
  if (!ffmpegBin) throw new Error('未找到内置 ffmpeg（仓库根执行 pnpm install 重新下载二进制，或设 CSTUDIO_FFMPEG_PATH）')
  return ffmpegBin
}

function ffprobe(): string {
  if (ffprobeBin === undefined) ffprobeBin = staticBin('ffprobe-static', (m) => String((m as { path?: string }).path ?? ''))
  if (!ffprobeBin) throw new Error('未找到内置 ffprobe（仓库根执行 pnpm install 重新下载二进制，或设 CSTUDIO_FFPROBE_PATH）')
  return ffprobeBin
}

// ---------- 元数据探测 ----------

export interface MediaMeta {
  width: number | null
  height: number | null
  durationSec: number | null
}

/** ffprobe 实测宽高与时长（失败项回 null，不阻断：合成侧本身有时长未知的宽容降级） */
export function probe(file: string): MediaMeta {
  // 尺寸与时长分两次取：音频文件没有视频流，一次查询会把「宽高缺失」误读成「时长缺失」
  const size = spawnSync(ffprobe(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', file], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
  const [w, h] = String(size.stdout ?? '').trim().split('x').map(Number)
  const fmt = spawnSync(ffprobe(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
  const dur = Number(String(fmt.stdout ?? '').trim())
  return {
    width: Number.isFinite(w) && w! > 0 ? Math.floor(w!) : null,
    height: Number.isFinite(h) && h! > 0 ? Math.floor(h!) : null,
    durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 100) / 100 : null,
  }
}

// ---------- 下载（Node https：本机 curl 对公网 HTTPS 普遍假阴性，不走它） ----------

function download(url: string, dest: string, redirects = 0): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      const loc = res.headers.location
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && loc && redirects < 5) {
        res.resume()
        download(new URL(loc, url).toString(), dest, redirects + 1).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`下载 ${url} → HTTP ${res.statusCode}`))
        return
      }
      const chunks: Buffer[] = []
      res.on('data', (b: Buffer) => chunks.push(b))
      res.on('end', () => {
        const buf = Buffer.concat(chunks)
        if (buf.byteLength < 1024) {
          reject(new Error(`下载 ${url} 内容过小（${buf.byteLength} 字节），判为无效`))
          return
        }
        mkdirSync(dirname(dest), { recursive: true })
        const tmp = `${dest}.part`
        writeFileSync(tmp, buf)
        renameSync(tmp, dest)
        resolve()
      })
      res.on('error', reject)
    })
    req.setTimeout(180_000, () => req.destroy(new Error(`下载 ${url} 超时`)))
    req.on('error', reject)
  })
}

/** 取回单个远端文件（缓存命中即读盘），返回字节与实测元数据 */
async function fetchCached(url: string, dest: string, label: string): Promise<Buffer> {
  if (existsSync(dest) && statSync(dest).size > 1024) return readFileSync(dest)
  process.stdout.write(`[media] 下载 ${label} ← ${url}\n`)
  await download(url, dest)
  if (!existsSync(dest)) throw new Error(`${label} 下载后本地文件缺失`)
  return readFileSync(dest)
}

// ---------- 素材源表（公开授权站；直链实测可用后才登记，不写推测地址） ----------

export interface ClipSource {
  /** 原片直链（Mixkit 免费视频，Mixkit License 商用免署名） */
  url: string
  title: string
  /** 授权溯源，写进资产标签，UI 里可核对来源 */
  credit: string
  /** 源片是否竖屏（决定裁切时优先保留的构图） */
  portrait: boolean
}

/**
 * 合成链用到的实拍镜头：键名即教学语义，`url` 为空表示该语义的直链还没实测登记（取用即报错）。
 * 只登记「画面内容对得上镜头位名字」的源片——对不上就留空，让该镜头位退回复用实拍照片派生运镜，
 * 也不用近似素材凑数（观众从成片里能看出画面和台词说的是不是同一件事）。
 * 一条源片可派生竖/横两种画幅与多个时长，所以这些键足够铺满 9 张画布的 27 个镜头位。
 */
export const CLIP_SOURCES: Record<string, ClipSource> = {
  // 吧台冲煮（横屏源片，竖屏位取中段裁切）
  counter: { url: 'https://assets.mixkit.co/videos/3583/3583-720.mp4', title: 'Barista serving coffee in a glass', credit: 'Mixkit 免版税视频 · mixkit.co 素材 3583', portrait: false },
  // 拉花特写（源片 34s，足够派生 3~5s 的多个镜头位）
  latte: { url: 'https://assets.mixkit.co/videos/810/810-720.mp4', title: 'Latte art', credit: 'Mixkit 免版税视频 · mixkit.co 素材 810', portrait: false },
  // 咖啡馆里端杯喝咖啡的女生
  sip: { url: 'https://assets.mixkit.co/videos/41220/41220-720.mp4', title: 'Young woman drinking a cup of coffee in a cafe', credit: 'Mixkit 免版税视频 · mixkit.co 素材 41220', portrait: false },
  // 推门进店（源片拍的是商场店铺入口，用于「推门」类镜头位）
  door: { url: 'https://assets.mixkit.co/videos/23845/23845-720.mp4', title: 'Women entering the clothing store in the mall', credit: 'Mixkit 免版税视频 · mixkit.co 素材 23845', portrait: false },
  // 暮色街头行走（竖屏源片）
  street: { url: 'https://assets.mixkit.co/videos/40741/40741-720.mp4', title: 'Sunset in the distance walking through the city', credit: 'Mixkit 免版税视频 · mixkit.co 素材 40741', portrait: true },
  // 店内阅读＋喝咖啡（竖屏源片，用作窗边/店内闲坐的退路）
  window: { url: 'https://assets.mixkit.co/videos/43267/43267-720.mp4', title: 'Close up of a woman reading and drinking coffee', credit: 'Mixkit 免版税视频 · mixkit.co 素材 43267', portrait: true },
  // 两位女生在咖啡馆同桌聊天（竖屏源片）
  table: { url: 'https://assets.mixkit.co/videos/41236/41236-720.mp4', title: 'Two cheerful women during a girlfriends date in a cafe', credit: 'Mixkit 免版税视频 · mixkit.co 素材 41236', portrait: true },
  // 夜间大道散景灯光（竖屏源片，做空镜／夜色定场）
  night: { url: 'https://assets.mixkit.co/videos/44694/44694-720.mp4', title: 'Vertical video of bokeh defocused lights of an avenue at night', credit: 'Mixkit 免版税视频 · mixkit.co 素材 44694', portrait: true },
  // 纸杯蛋糕撒糖针特写（竖屏源片，只用于成品特写，不用于「烤糊」情节位）
  cake: { url: 'https://assets.mixkit.co/videos/3241/3241-720.mp4', title: 'Cupcake with heart sprinkles', credit: 'Mixkit 免版税视频 · mixkit.co 素材 3241', portrait: true },
  // 举杯碰杯（竖屏源片）
  toast: { url: 'https://assets.mixkit.co/videos/22738/22738-720.mp4', title: 'Couple clinking their glasses in a toast', credit: 'Mixkit 免版税视频 · mixkit.co 素材 22738', portrait: true },
  // 趴在笔记本上写字（竖屏源片，用于纸条／配方本／深夜练习等书写镜头位）
  writing: { url: 'https://assets.mixkit.co/videos/4953/4953-720.mp4', title: 'Girl in glasses writing with pencil on a notepad', credit: 'Mixkit 免版税视频 · mixkit.co 素材 4953', portrait: true },
  // 生日庆祝拥抱（竖屏源片，第 2 集《生日快乐》收尾）
  birthday: { url: 'https://assets.mixkit.co/videos/40348/40348-720.mp4', title: 'Mother and her daughter celebrating her birthday', credit: 'Mixkit 免版税视频 · mixkit.co 素材 40348', portrait: true },
  // 以下语义没有内容对得上的实拍源片，留空即退回照片派生运镜
  pour: { url: '', title: '', credit: '', portrait: false },
  beans: { url: '', title: '', credit: '', portrait: false },
  hands: { url: '', title: '', credit: '', portrait: false },
}

/**
 * 取料「首选 + 退路」：语义最贴的键优先，缺失时顺位退到同类实拍镜头；
 * 退路全部落空即抛错，把缺口摊在 seed 日志里——绝不静默造直链。
 */
export function hasClip(key: string): boolean {
  return (CLIP_SOURCES[key]?.url ?? '') !== ''
}

export function pickClip(...keys: string[]): string {
  const hit = keys.find(hasClip)
  if (!hit) throw new Error(`镜头素材键全部未登记：${keys.join(' / ')}（请补 CLIP_SOURCES 的实测直链）`)
  return hit
}

/** 远端原片在本机的缓存路径（派生裁切之前） */
function clipSource(key: string): { src: ClipSource; raw: string } {
  const src = CLIP_SOURCES[key]
  if (!src || !src.url) throw new Error(`镜头素材键 ${key} 缺实测直链（CLIP_SOURCES.${key}.url 为空）`)
  return { src, raw: join(DIR_RAW, `${key}.mp4`) }
}

/** 镜头裁切目标尺寸：竖屏 720x1280 / 横屏 1280x720（偶数边长，yuv420p 要求） */
export const CLIP_TARGET = { portrait: { w: 720, h: 1280 }, landscape: { w: 1280, h: 720 } } as const

export interface ClipHandle {
  buf: Buffer
  meta: MediaMeta
  /** 授权溯源（写进资产标签，UI 里可核对来源） */
  credit: string
}

/** 原片 → 目标画幅的无声短片（cover 裁切 + 限长 + 重编码），产物缓存于 clips/ */
function deriveClip(srcAbs: string, outAbs: string, shape: keyof typeof CLIP_TARGET, seconds: number, label: string): void {
  if (existsSync(outAbs) && statSync(outAbs).size > 4096) return
  mkdirSync(dirname(outAbs), { recursive: true })
  const { w, h } = CLIP_TARGET[shape]
  // cover 裁切（先放大铺满再居中裁）＋ 重编码：不同画幅的源片统一到一个成片尺寸，
  // 否则合成第一段尺寸会随素材漂移，同一画布重跑出的成片规格不稳定
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
  const r = spawnSync(ffmpeg(), ['-y', '-v', 'error', '-ss', '0.5', '-t', String(seconds), '-i', srcAbs, '-vf', vf, '-r', '30', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outAbs], { timeout: 180_000, windowsHide: true })
  if (r.status !== 0 || !existsSync(outAbs)) throw new Error(`${label} 裁切失败：${String(r.stderr).slice(-300) || `exit=${r.status}`}`)
}

/**
 * 取一段实拍镜头（已按目标画幅 cover 裁切、去音轨、限长）：合成链的 video 输入。
 * 源片比目标短时不补齐——ffmpeg 输出实际时长，调用方按实测时长排字幕。
 */
export async function clip(key: string, shape: keyof typeof CLIP_TARGET, seconds = 5): Promise<ClipHandle> {
  const { src, raw } = clipSource(key)
  await fetchCached(src.url, raw, `镜头 ${key}（${src.title}）`)
  const out = join(DIR_CLIPS, `${key}-${shape}-${seconds}s.mp4`)
  deriveClip(raw, out, shape, seconds, `镜头 ${key}`)
  return { buf: readFileSync(out), meta: probe(out), credit: src.credit }
}

// ---------- 镜头位：有实拍动态素材就用，没有就由实拍照片派生真实运镜 ----------

export interface ShotSpec {
  /** 镜头位名字（进资产名与字幕段落，UI 里要认得出） */
  label: string
  /** 期望时长（秒） */
  seconds: number
  shape: keyof typeof CLIP_TARGET
  /** 首选实拍镜头键（按贴切度排序；全部未登记则改用照片派生） */
  clipKeys?: string[]
  /** 派生底图（PHOTO_SOURCES 键） */
  photo: string
  /** 运镜方向：推近（默认）/ 拉远——同一张底图靠方向区分不同镜头位 */
  move?: 'in' | 'out'
}

/**
 * 实拍照片 → 带真实运镜的无声短片。先把底图 cover 铺满到目标画幅的 2 倍，再让缩放从 1.0 走到 1.3：
 * 留出的余量保证推到最紧时画面仍被原图填满，不会露出黑边。
 */
function deriveMotion(sourcePng: string, outAbs: string, shape: keyof typeof CLIP_TARGET, seconds: number, move: 'in' | 'out', label: string): void {
  if (existsSync(outAbs) && statSync(outAbs).size > 4096) return
  mkdirSync(dirname(outAbs), { recursive: true })
  const { w, h } = CLIP_TARGET[shape]
  const frames = Math.max(2, Math.round(seconds * 30))
  const step = (0.3 / frames).toFixed(6)
  const z = move === 'out' ? `max(if(lte(on,1),1.30,zoom-${step}),1.0)` : `min(zoom+${step},1.30)`
  const vf = `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2},zoompan=z='${z}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=30,format=yuv420p`
  const r = spawnSync(ffmpeg(), ['-y', '-v', 'error', '-i', sourcePng, '-filter_complex', vf, '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart', outAbs], { timeout: 180_000, windowsHide: true })
  if (r.status !== 0 || !existsSync(outAbs)) throw new Error(`${label} 运镜派生失败：${String(r.stderr).slice(-300) || `exit=${r.status}`}`)
}

/**
 * 取一个镜头位（合成链的 video 输入）。两条来源都出得来真文件：
 * 实拍动态素材走网络原片裁切；照片派生走本机 ffmpeg——零外部计费，且画面内容与角色/场景定妆照同源。
 */
export async function shot(spec: ShotSpec): Promise<MediaHandle> {
  const liveKey = (spec.clipKeys ?? []).find(hasClip)
  if (liveKey) {
    const c = await clip(liveKey, spec.shape, spec.seconds)
    return { ...c, title: spec.label }
  }
  const p = await photo(spec.photo)
  const move = spec.move ?? 'in'
  const out = join(DIR_CLIPS, `move-${spec.photo}-${spec.shape}-${spec.seconds}s-${move}.mp4`)
  deriveMotion(join(DIR_PHOTOS, `${spec.photo}.jpg`), out, spec.shape, spec.seconds, move, `镜头 ${spec.label}`)
  return { buf: readFileSync(out), meta: probe(out), credit: `${p.credit} · 本机 ffmpeg 运镜`, title: spec.label }
}

// ---------- 照片 / 音乐源表（直链实测可用后才登记，不写推测地址） ----------

export interface PhotoSource {
  /** 实拍照片直链（Pexels License / Unsplash 免署名商用）；空串 = 尚未实测登记，取用即报错 */
  url: string
  label: string
  credit: string
}

/**
 * 教学画布用到的实拍照片：键名即画面语义。定妆照（woman/man/youth）供角色实体，
 * 场景与道具图供参考图、首尾帧与编辑底图。
 * 直链均为实测 200 且能解码的 CDN 地址（已下载文件的实测尺寸见 photos 目录下的 manifest）；
 * 托管站未暴露作者名，故溯源只登记许可与站点，不编造署名。
 */
export const PHOTO_SOURCES: Record<string, PhotoSource> = {
  cafe: { url: 'https://images.unsplash.com/photo-1665505296547-dfec5d706ac8?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '清晨咖啡馆内景', credit: 'Unsplash License · images.unsplash.com' },
  counter: { url: 'https://images.unsplash.com/photo-1640881277900-67565e99cad3?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '吧台拉花（竖构图）', credit: 'Unsplash License · images.unsplash.com' },
  dusk: { url: 'https://images.pexels.com/photos/11696760/pexels-photo-11696760.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '黄昏城市天际', credit: 'Pexels License · images.pexels.com' },
  night: { url: 'https://images.unsplash.com/photo-1738370947075-246e19aad4de?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '雪夜老街灯火', credit: 'Unsplash License · images.unsplash.com' },
  camera: { url: 'https://images.pexels.com/photos/34064708/pexels-photo-34064708.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '复古胶片相机（近方构图）', credit: 'Pexels License · images.pexels.com' },
  cup: { url: 'https://images.unsplash.com/photo-1503481766315-7a586b20f66d?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '咖啡杯拉花特写', credit: 'Unsplash License · images.unsplash.com' },
  woman: { url: 'https://images.pexels.com/photos/34687246/pexels-photo-34687246.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '女主角 · 小杨', credit: 'Pexels License · images.pexels.com' },
  man: { url: 'https://images.pexels.com/photos/32471560/pexels-photo-32471560.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '常客朋友 · 阿乐', credit: 'Pexels License · images.pexels.com' },
  youth: { url: 'https://images.pexels.com/photos/30109579/pexels-photo-30109579.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '学徒 · 小宇', credit: 'Pexels License · images.pexels.com' },
  dessert: { url: 'https://images.pexels.com/photos/8199266/pexels-photo-8199266.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '草莓蛋糕', credit: 'Pexels License · images.pexels.com' },
  notes: { url: 'https://images.pexels.com/photos/34079281/pexels-photo-34079281.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '手写笔记本', credit: 'Pexels License · images.pexels.com' },
  friends: { url: 'https://images.pexels.com/photos/5709530/pexels-photo-5709530.jpeg?auto=compress&cs=tinysrgb&fm=jpg&fit=crop&w=1600&q=80', label: '店里聊天的朋友', credit: 'Pexels License · images.pexels.com' },
}

export function hasPhoto(key: string): boolean {
  return (PHOTO_SOURCES[key]?.url ?? '') !== ''
}

export function pickPhoto(...keys: string[]): string {
  const hit = keys.find(hasPhoto)
  if (!hit) throw new Error(`照片素材键全部未登记：${keys.join(' / ')}（请补 PHOTO_SOURCES 的实测直链）`)
  return hit
}

export interface MediaHandle {
  buf: Buffer
  meta: MediaMeta
  /** 授权溯源（写进资产标签，UI 里可核对来源） */
  credit: string
  /** 素材本身的标题（资产名沿用，便于回溯到源站条目） */
  title: string
}

/** 实拍照片（缓存于 photos/<key>.jpg）：首帧/参考图/编辑底图都吃这个 */
export async function photo(key: string): Promise<MediaHandle> {
  const src = PHOTO_SOURCES[key]
  if (!src || !src.url) throw new Error(`照片素材键 ${key} 缺实测直链（PHOTO_SOURCES.${key}.url 为空）`)
  const dest = join(DIR_PHOTOS, `${key}.jpg`)
  await fetchCached(src.url, dest, `照片 ${key}（${src.label}）`)
  return { buf: readFileSync(dest), meta: probe(dest), credit: src.credit, title: src.label }
}

/** 背景音乐：Mixkit 免费音乐（Mixkit License，商用免署名）；直链取自素材页试听地址 */
export const MUSIC_SOURCES: Record<string, { url: string; title: string; artist: string; credit: string }> = {
  warm: { url: 'https://assets.mixkit.co/music/808/808.mp3', title: "I'm Hungry!", artist: 'Michael Ramir C.', credit: 'Mixkit Music #808' },
  calm: { url: 'https://assets.mixkit.co/music/543/543.mp3', title: 'A New Life', artist: 'Eugenio Mininni', credit: 'Mixkit Music #543' },
  comic: { url: 'https://assets.mixkit.co/music/2/2.mp3', title: 'Comical', artist: 'Ahjay Stelino', credit: 'Mixkit Music #2' },
}

/** 真背景音乐（缓存于 music/<key>.mp3）：BGM 轨要听得出音乐——静音占位会让「BGM 进合成」的教学结论失真 */
export async function music(key: string): Promise<MediaHandle> {
  const src = MUSIC_SOURCES[key]
  if (!src) throw new Error(`音乐素材键 ${key} 未登记（请补 MUSIC_SOURCES 的实测直链）`)
  const dest = join(DIR_MUSIC, `${key}.mp3`)
  await fetchCached(src.url, dest, `音乐 ${key}（${src.title}）`)
  return { buf: readFileSync(dest), meta: probe(dest), credit: src.credit, title: src.title }
}

// ---------- 本机中文朗读（SAPI5，离线零计费） ----------

let zhVoice: string | null | undefined
let zhVoiceError = ''

/** 本机中文语音名（无中文语音 → 抛错，不退回静音占位：静音会让「配音进合成」这条链的教学结论失真） */
function chineseVoice(): string {
  if (zhVoice !== undefined) {
    if (!zhVoice) throw new Error(zhVoiceError)
    return zhVoice
  }
  const script = "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture -like 'zh*' } | ForEach-Object { $_.VoiceInfo.Name }"
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  const first = String(r.stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] ?? ''
  zhVoice = first || null
  zhVoiceError = first ? '' : '本机没有中文语音（SAPI zh-* 语音为空）：Windows「设置 → 时间和语言 → 语音」添加中文语音后重试'
  if (!zhVoice) throw new Error(zhVoiceError)
  return zhVoice
}

function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

/** 文本 → 真中文朗读 WAV（22.05kHz 单声道），缓存于 vo/<slug>.wav；rate 是朗读语速（本机合成引擎 Rate 取值 -10~10） */
export function voice(slug: string, text: string, rate = 0): { buf: Buffer; meta: MediaMeta } {
  const out = join(DIR_VO, `${slug}.wav`)
  if (!existsSync(out) || statSync(out).size < 2048) {
    const name = chineseVoice()
    mkdirSync(DIR_VO, { recursive: true })
    const txt = join(DIR_VO, `${slug}.txt`)
    writeFileSync(txt, text, 'utf8')
    // 朗读文本经文件传入，不进命令行：中文走 PowerShell 参数会被本机代码页改写
    const script = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SelectVoice(${psQuote(name)}); $s.Rate = ${rate}; $s.SetOutputToWaveFile(${psQuote(out)}); $s.Speak([System.IO.File]::ReadAllText(${psQuote(txt)}, [System.Text.Encoding]::UTF8)); $s.Dispose()`
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout: 120_000, windowsHide: true })
    if (r.status !== 0 || !existsSync(out)) throw new Error(`朗读 ${slug} 合成失败：${String(r.stderr).slice(-240) || `exit=${r.status}`}`)
  }
  return { buf: readFileSync(out), meta: probe(out) }
}

// ---------- 字幕与蒙版 ----------

/** 按段时长排 SRT：段数与合成节点 video 输入数一致，否则服务端会判「cue 数与段数不符」降级不出字幕 */
export function srt(cues: Array<{ text: string; sec: number }>): string {
  let cursor = 0
  const stamp = (sec: number): string => {
    const total = Math.max(0, Math.round(sec * 1000))
    const h = Math.floor(total / 3_600_000)
    const m = Math.floor((total % 3_600_000) / 60_000)
    const s = Math.floor((total % 60_000) / 1000)
    const ms = total % 1000
    const p = (n: number, w = 2) => String(n).padStart(w, '0')
    return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`
  }
  return cues
    .map((c, i) => {
      const start = cursor
      const end = Math.round((cursor + Math.max(0.8, c.sec)) * 1000) / 1000
      cursor = end
      return `${i + 1}\n${stamp(start)} --> ${stamp(end)}\n${c.text}\n`
    })
    .join('\n')
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

/**
 * 局部重绘蒙版（黑底 + 中央白色区域）：蒙版本身就是「用户涂抹出来的区域」，
 * 不存在实拍来源，所以仍由脚本构造；尺寸跟随所编辑的底图，保证编辑器里蒙版与画面对齐。
 */
export function makeMaskPng(w: number, h: number): Buffer {
  const raw = Buffer.alloc(h * (1 + w * 3))
  let o = 0
  for (let y = 0; y < h; y++) {
    raw[o++] = 0 // filter: none
    for (let x = 0; x < w; x++) {
      const cx = x / w - 0.5
      const cy = y / h - 0.5
      const v = Math.abs(cx) < 0.3 && Math.abs(cy) < 0.34 ? 255 : 0
      raw[o++] = v
      raw[o++] = v
      raw[o++] = v
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
