/**
 * 曲库维护通道（音乐库页的后端）：目录真源 + 曲目清单 / 侧车读写 / 导入 / 删除。
 *
 * 目录真源收在本模块的 resolveBgmLibraryDir 一处，取值优先级：
 *   settings 键 `bgm.library_dir`（页面就地配置、存盘即生效）→ 环境变量 MONTAGE_BGM_DIR（存量部署兜底）→ 未配置。
 *   选曲链只经这个函数拿目录，不再各自读环境变量，否则页面改了目录要重启才生效。
 *
 * 与选曲链的分工：那边只管「读目录、挑曲子」，这边只管「人怎么把曲子维护进去」——
 *   所以落盘动作一律锁在曲库目录内（文件名先过 sanitizeName 去掉路径分隔符），
 *   侧车只改写请求里出现的受管字段，人工维护的额外键原样保留。
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { settings } from '../db/schema'
import { WORKSPACE_DIR } from '../env'
import { resolveFfprobe } from './ffmpeg'
import { parseJsonColumn } from './json-column'
import { WorkbenchError } from './shot'
import { sanitizeName } from './storage'
import { BGM_MOODS, BGM_STEMS, BGM_STYLES, BGM_TRACK_EXTS, bgmSidecarPath, isBgmTrackName, readBgmMeta, tokenizeBgmTags, type BgmMeta, type BgmStem } from './bgm-library'

const execFileAsync = promisify(execFile)

/** 目录设置的 settings 键（页面写入、选曲链读取的唯一落点） */
export const BGM_DIR_SETTING_KEY = 'bgm.library_dir'
/** 未配置时给页面的建议落点（与模板、合规词库同级） */
export const SUGGESTED_BGM_DIR = join(WORKSPACE_DIR, 'bgm-library')

export type BgmDirSource = 'settings' | 'env' | 'none'

async function readDirSetting(): Promise<string | null> {
  try {
    const rows = await db.select().from(settings).where(eq(settings.key, BGM_DIR_SETTING_KEY)).limit(1)
    if (!rows[0]) return null
    const obj = parseJsonColumn<Record<string, unknown>>(rows[0].value, {})
    const dir = typeof obj['dir'] === 'string' ? obj['dir'].trim() : ''
    return dir || null
  } catch {
    return null // settings 行损坏 → 退回环境变量，不让维护页把选曲链一起带崩
  }
}

/** 曲库目录（未配置 → null；调用方按「空曲库」处理，不抛错） */
export async function resolveBgmLibraryDir(): Promise<string | null> {
  const fromSettings = await readDirSetting()
  if (fromSettings) return fromSettings
  const fromEnv = (process.env.MONTAGE_BGM_DIR ?? '').trim()
  return fromEnv || null
}

/** 目录真源落在哪一层（页面要标明「来自设置」还是「来自环境变量」，免得用户找不到改的地方） */
export async function inspectBgmLibraryDir(): Promise<{ dir: string | null; source: BgmDirSource }> {
  const fromSettings = await readDirSetting()
  if (fromSettings) return { dir: fromSettings, source: 'settings' }
  const fromEnv = (process.env.MONTAGE_BGM_DIR ?? '').trim()
  if (fromEnv) return { dir: fromEnv, source: 'env' }
  return { dir: null, source: 'none' }
}

async function writeDirSetting(dir: string): Promise<void> {
  const value = JSON.stringify({ dir })
  const t = Date.now()
  const existing = await db.select({ id: settings.id }).from(settings).where(eq(settings.key, BGM_DIR_SETTING_KEY)).limit(1)
  if (existing[0]) await db.update(settings).set({ value, updatedAt: t }).where(eq(settings.key, BGM_DIR_SETTING_KEY))
  else await db.insert(settings).values({ key: BGM_DIR_SETTING_KEY, value, updatedAt: t })
}

/**
 * 设定曲库目录。空值 = 清掉设置项、退回环境变量；非空必须是绝对路径。
 * 目录不存在则当场创建，并把 created 带回给页面——否则用户看到「0 支」会以为是设置失败。
 */
export async function setBgmLibraryDir(raw: string | null): Promise<{ dir: string | null; source: BgmDirSource; created: boolean }> {
  const input = (raw ?? '').trim()
  if (!input) {
    await writeDirSetting('')
    const fallback = (process.env.MONTAGE_BGM_DIR ?? '').trim()
    return { dir: fallback || null, source: fallback ? 'env' : 'none', created: false }
  }
  if (!isAbsolute(input)) throw new WorkbenchError('bad_dir', '曲库目录需填绝对路径，例如 D:\\music\\bgm')
  const abs = resolve(input)
  if (existsSync(abs)) {
    if (!statSync(abs).isDirectory()) throw new WorkbenchError('bad_dir', `「${abs}」已存在但不是目录`)
    await writeDirSetting(abs)
    return { dir: abs, source: 'settings', created: false }
  }
  try {
    mkdirSync(abs, { recursive: true })
  } catch (err) {
    throw new WorkbenchError('dir_unwritable', `创建目录失败：${err instanceof Error ? err.message : String(err)}`)
  }
  await writeDirSetting(abs)
  return { dir: abs, source: 'settings', created: true }
}

/** 时长探测记忆：键含 size+mtimeMs，文件被替换即自动失效，不需要过期时间 */
const durationMemo = new Map<string, number | null>()
const DURATION_MEMO_MAX = 512

/**
 * 异步 ffprobe 时长。选曲链用的 probeMediaDuration 是 spawnSync，整库几十支会把事件循环钉住
 * （服务端同一进程还在跑合成），所以维护页单独走 execFile。
 * 探不到返回 null——与「文件损坏」同形，由列表响应的 ffprobeAvailable 分辨，这里不编造时长。
 */
async function probeDurationAsync(abs: string, size: number, mtimeMs: number): Promise<number | null> {
  const ffprobe = resolveFfprobe()
  if (!ffprobe) return null
  const key = `${abs}|${size}|${mtimeMs}`
  if (durationMemo.has(key)) return durationMemo.get(key)!
  let sec: number | null = null
  try {
    const r = await execFileAsync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', abs], { timeout: 10_000, windowsHide: true })
    const n = Number(String(r.stdout ?? '').trim())
    sec = Number.isFinite(n) && n > 0 ? n : null
  } catch {
    sec = null
  }
  if (durationMemo.size >= DURATION_MEMO_MAX) durationMemo.delete(durationMemo.keys().next().value as string)
  durationMemo.set(key, sec)
  return sec
}

/** 有界并发（结果写回各元素自身，顺序与入参无关） */
async function runBounded<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = cursor++
        if (i >= items.length) return
        await fn(items[i]!)
      }
    }),
  )
}

export interface BgmLibraryTrack {
  name: string
  size: number
  modifiedAt: number
  hasSidecar: boolean
  /** 侧车存在但不是合法 JSON：选曲会静默回退文件名提示，页面要把它显形 */
  sidecarInvalid: boolean
  durationSec: number | null
  mood: string[]
  style: string[]
  stems: BgmStem | null
  bpm: number | null
  desc: string | null
  licenseSource: string | null
  /** 侧车的 license.order_id：写侧整块替换授权，读侧不吐出来页面就没法原样回传 */
  licenseOrderId: string | null
  licenseScope: string | null
  licenseExpires: string | null
  licensed: boolean
}

export interface BgmLibraryStats {
  total: number
  licensed: number
  unlicensed: number
  withMood: number
  withoutMood: number
  /** ffprobe 可用却探不出正时长的支数（损坏/非常规容器）；ffprobe 缺席时恒 0，不拿「探不了」冒充「坏了」 */
  undecodable: number
  totalDurationSec: number
}

export interface BgmLibraryList {
  dir: string | null
  dirSource: BgmDirSource
  suggestedDir: string
  exists: boolean
  ffprobeAvailable: boolean
  /** 词表随清单一起下发：维护页的可选情绪/风格/分轨/扩展名必须等于选曲侧认的那一套，前端不另抄一份 */
  vocab: { moods: readonly string[]; styles: readonly string[]; stems: readonly string[]; exts: readonly string[] }
  tracks: BgmLibraryTrack[]
  stats: BgmLibraryStats
}

const EMPTY_STATS: BgmLibraryStats = { total: 0, licensed: 0, unlicensed: 0, withMood: 0, withoutMood: 0, undecodable: 0, totalDurationSec: 0 }
const VOCAB = { moods: BGM_MOODS, styles: BGM_STYLES, stems: BGM_STEMS, exts: BGM_TRACK_EXTS }

/** 列目录 + 逐支读侧车 + 有界并发补时长（维护页唯一读面，只读不落盘） */
export async function listBgmLibrary(): Promise<BgmLibraryList> {
  const { dir, source } = await inspectBgmLibraryDir()
  const base = { dir, dirSource: source, suggestedDir: SUGGESTED_BGM_DIR, ffprobeAvailable: !!resolveFfprobe(), vocab: VOCAB }
  if (!dir) return { ...base, exists: false, tracks: [], stats: EMPTY_STATS }
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return { ...base, exists: false, tracks: [], stats: EMPTY_STATS }
  }
  const tracks: BgmLibraryTrack[] = []
  for (const name of entries) {
    if (!isBgmTrackName(name)) continue
    const abs = join(dir, name)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    const sidecar = bgmSidecarPath(abs)
    const hasSidecar = existsSync(sidecar)
    let sidecarInvalid = false
    if (hasSidecar) {
      try {
        JSON.parse(readFileSync(sidecar, 'utf8'))
      } catch {
        sidecarInvalid = true
      }
    }
    const { meta } = readBgmMeta(abs, name)
    tracks.push({
      name,
      size: st.size,
      modifiedAt: st.mtimeMs,
      hasSidecar,
      sidecarInvalid,
      durationSec: null,
      mood: meta?.mood ?? [],
      style: meta?.style ?? [],
      stems: meta?.stems ?? null,
      bpm: meta?.bpm ?? null,
      desc: meta?.desc ?? null,
      licenseSource: meta?.license?.source ?? null,
      licenseOrderId: meta?.license?.order_id ?? null,
      licenseScope: meta?.license?.scope ?? null,
      licenseExpires: meta?.license?.expires ?? null,
      licensed: !!meta?.license?.source,
    })
  }
  await runBounded(tracks, 4, async (t) => {
    t.durationSec = await probeDurationAsync(join(dir, t.name), t.size, t.modifiedAt)
  })
  tracks.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  const stats: BgmLibraryStats = {
    total: tracks.length,
    licensed: tracks.filter((t) => t.licensed).length,
    unlicensed: tracks.filter((t) => !t.licensed).length,
    withMood: tracks.filter((t) => t.mood.length > 0).length,
    withoutMood: tracks.filter((t) => t.mood.length === 0).length,
    undecodable: base.ffprobeAvailable ? tracks.filter((t) => t.durationSec === null).length : 0,
    totalDurationSec: tracks.reduce((s, t) => s + (t.durationSec ?? 0), 0),
  }
  return { ...base, exists: true, tracks, stats }
}

/**
 * 曲目名 → 曲库目录内的绝对路径。
 * 三道筛：sanitizeName 后必须与原值相等（挡 `../`、`\`、绝对路径），扩展名在曲目白名单内，文件确实在盘。
 */
export async function resolveTrackAbs(name: string): Promise<{ dir: string; abs: string }> {
  const dir = await resolveBgmLibraryDir()
  if (!dir) throw new WorkbenchError('dir_missing', '曲库目录未配置，请先在页面顶部设定目录', 409)
  const raw = (name ?? '').trim()
  const safe = sanitizeName(raw)
  if (!raw || safe !== raw || !isBgmTrackName(safe)) throw new WorkbenchError('bad_name', `曲目名非法（需是曲库目录内的 ${BGM_TRACK_EXTS.join('/')} 文件名）`)
  const abs = join(dir, safe)
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new WorkbenchError('not_found', `曲目「${safe}」不在曲库目录中`, 404)
  return { dir, abs }
}

export interface BgmSidecarPatch {
  mood?: unknown
  style?: unknown
  stems?: unknown
  bpm?: unknown
  desc?: unknown
  license?: unknown
}

/** 标签写入侧：切词后限长限数量（读取侧不设限，历史文件里的多余标签照样参与 embedding 文本） */
function normalizeTags(value: unknown): string[] {
  const out: string[] = []
  for (const token of tokenizeBgmTags(value)) {
    const t = token.slice(0, 40)
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= 10) break
  }
  return out
}

function normalizeLicense(value: unknown): Record<string, string | null> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const src = value as Record<string, unknown>
  const pick = (k: string): string | null => (typeof src[k] === 'string' ? src[k].trim().slice(0, 120) || null : null)
  const out = { source: pick('source'), order_id: pick('order_id'), scope: pick('scope'), expires: pick('expires') }
  return Object.values(out).some((v) => v !== null) ? out : null
}

/**
 * 写侧车（只合并受管字段，未出现在 patch 里的键原样保留）。
 * 已存在但解析不出对象时拒绝覆盖——侧车是人在环维护的文件，把人家手写的坏 JSON 冲掉不可挽回。
 * 返回落盘后重新读出的 meta 与哈希：哈希变了即触发首用复制入库那条幂等刷新，情绪向量下次选曲自动重算。
 */
export async function writeBgmSidecar(name: string, patch: BgmSidecarPatch): Promise<{ name: string; meta: BgmMeta | null; sidecarHash: string }> {
  const { abs } = await resolveTrackAbs(name)
  const sidecar = bgmSidecarPath(abs)
  let merged: Record<string, unknown> = {}
  if (existsSync(sidecar)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(sidecar, 'utf8'))
    } catch {
      throw new WorkbenchError('sidecar_invalid', '侧车文件不是合法 JSON，请手工修正后再保存（页面不覆盖它，以免丢掉手写内容）', 409)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new WorkbenchError('sidecar_invalid', '侧车顶层不是 JSON 对象，请手工修正后再保存', 409)
    merged = parsed as Record<string, unknown>
  }
  if ('mood' in patch) merged.mood = normalizeTags(patch.mood)
  if ('style' in patch) merged.style = normalizeTags(patch.style)
  if ('stems' in patch) {
    const v = typeof patch.stems === 'string' ? patch.stems.trim().toLowerCase() : ''
    merged.stems = (BGM_STEMS as readonly string[]).includes(v) ? v : null
  }
  if ('bpm' in patch) {
    const n = Number(patch.bpm)
    merged.bpm = Number.isFinite(n) && n > 0 && n <= 999 ? Math.round(n) : null
  }
  if ('desc' in patch) {
    const d = typeof patch.desc === 'string' ? patch.desc.trim().slice(0, 300) : ''
    merged.desc = d || null
  }
  if ('license' in patch) merged.license = normalizeLicense(patch.license)
  const text = `${JSON.stringify(merged, null, 2)}\n`
  try {
    writeFileSync(sidecar, text, 'utf8')
  } catch (err) {
    throw new WorkbenchError('sidecar_unwritable', `侧车写入失败：${err instanceof Error ? err.message : String(err)}`, 500)
  }
  const { meta, sidecarHash } = readBgmMeta(abs, basename(abs))
  return { name: basename(abs), meta, sidecarHash }
}

/**
 * 导入曲目（multipart 落盘）。重名不覆盖：追加 -2/-3…，50 支仍撞则带时间戳——
 * 曲库是人在环积累的资产，覆盖同名文件等于无声丢掉上一支。
 */
export async function importBgmTrack(input: { name: string; data: Uint8Array }): Promise<{ name: string; renamed: boolean }> {
  const dir = await resolveBgmLibraryDir()
  if (!dir) throw new WorkbenchError('dir_missing', '曲库目录未配置，请先在页面顶部设定目录', 409)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const safe = sanitizeName(input.name || '')
  if (!isBgmTrackName(safe)) throw new WorkbenchError('bad_ext', `只接受 ${BGM_TRACK_EXTS.join(' / ')} 音频文件`)
  let target = join(dir, safe)
  let renamed = false
  if (existsSync(target)) {
    const dot = safe.lastIndexOf('.')
    const stem = safe.slice(0, dot)
    const ext = safe.slice(dot)
    for (let i = 2; i <= 50 && existsSync(target); i++) target = join(dir, `${stem}-${i}${ext}`)
    if (existsSync(target)) target = join(dir, `${stem}-${Date.now()}${ext}`)
    renamed = true
  }
  try {
    writeFileSync(target, input.data)
  } catch (err) {
    throw new WorkbenchError('write_failed', `写入失败：${err instanceof Error ? err.message : String(err)}`, 500)
  }
  return { name: basename(target), renamed }
}

/**
 * 删除曲目（连同名侧车一起删，免得留一枚没人认领的孤儿侧车）。
 * 已产出的成片不受影响：首用复制入库会把曲子拷进项目目录，绑定行指向的是项目内那份。
 */
export async function deleteBgmTrack(name: string): Promise<{ name: string; sidecarDeleted: boolean }> {
  const { abs } = await resolveTrackAbs(name)
  const sidecar = bgmSidecarPath(abs)
  const sidecarDeleted = existsSync(sidecar)
  try {
    unlinkSync(abs)
  } catch (err) {
    throw new WorkbenchError('delete_failed', `删除失败：${err instanceof Error ? err.message : String(err)}`, 500)
  }
  if (sidecarDeleted) {
    try {
      unlinkSync(sidecar)
    } catch {
      /* 音频已删：残留侧车不再被任何曲目读到，不为它回滚删除 */
    }
  }
  return { name: basename(abs), sidecarDeleted }
}
