/**
 * 便携版自动更新：检查 GitHub 最新发布 → 下载并校验更新包 → 解压暂存 → 启动器换入新版本。
 *
 * 分工：服务端只负责检查 / 下载 / 校验 / 暂存，并在用户点「立即重启并更新」时写一个待应用标记后退出；
 * 真正替换程序文件的是启动器（launcher.mjs）——服务端进程自身占着 runtime/node.exe 与已加载的
 * 原生模块，Windows 下无法替换自己正在使用的文件。
 *
 * 数据边界：更新只替换程序目录（runtime / apps / 启动文件 / data/models），
 * workspace 出厂资产只补缺失文件、不覆盖已有文件（用户可能改过）；用户数据（data 下的数据库、
 * 密钥、.env、workspace/projects、workspace/logs、workspace/brand）永不被更新触碰。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { APP_VERSION, ROOT } from '../env'
import { createLogger } from '../logger'

const log = createLogger('updater')

/** 便携包顶层目录名，与打包脚本产物一致 */
const PORTABLE_DIR_NAME = '百工工作室-便携版'
const RELEASE_API_DEFAULT = 'https://api.github.com/repos/BeginnerA/agencys-content-studio/releases/latest'
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 8_000
const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000
const PROGRESS_SAVE_INTERVAL_MS = 800

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateStatus {
  currentVersion: string
  portable: boolean
  phase: UpdatePhase
  latestVersion: string | null
  releaseUrl: string | null
  releaseNotes: string | null
  assetName: string | null
  assetSize: number | null
  downloadedBytes: number
  error: string | null
  lastCheckAt: number | null
  canApply: boolean
}

interface UpdateState {
  phase: UpdatePhase
  latestVersion: string | null
  releaseUrl: string | null
  releaseNotes: string | null
  assetName: string | null
  assetUrl: string | null
  assetSize: number | null
  assetDigest: string | null
  downloadedBytes: number
  error: string | null
  lastCheckAt: number | null
}

interface GhAsset {
  name?: string
  size?: number
  browser_download_url?: string
  digest?: string
}

interface GhRelease {
  tag_name?: string
  html_url?: string
  body?: string
  assets?: GhAsset[]
}

/** 领域错误：路由层转成对应状态码（非便携环境的拒绝 / 状态未就绪） */
export class UpdateError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

function updateRoot(): string {
  return resolve(process.env.CSTUDIO_UPDATE_ROOT || ROOT)
}

function updateDir(): string {
  return resolve(process.env.CSTUDIO_UPDATE_DIR || join(updateRoot(), '.update'))
}

function releaseApi(): string {
  return process.env.CSTUDIO_UPDATE_RELEASE_API || RELEASE_API_DEFAULT
}

function stagedParentDir(): string {
  return join(updateDir(), 'staged')
}

function stagedPkgDir(): string {
  return join(stagedParentDir(), PORTABLE_DIR_NAME)
}

function downloadFile(): string {
  return join(updateDir(), 'download.zip')
}

function stateFile(): string {
  return join(updateDir(), 'state.json')
}

function applyMarkerFile(): string {
  return join(updateDir(), 'apply.json')
}

/** 自动更新只对便携包生效：包根有启动器与自带 Node 运行时，且不是源码仓库 */
export function isPortableInstall(): boolean {
  const root = updateRoot()
  return (
    existsSync(join(root, 'launcher.mjs')) &&
    existsSync(join(root, 'runtime', 'node.exe')) &&
    !existsSync(join(root, 'pnpm-workspace.yaml'))
  )
}

/** 语义化版本比较（忽略前缀 v 与预发布后缀）：a>b 返回正数，相等返回 0 */
export function compareVersions(a: string, b: string): number {
  const norm = (v: string): number[] =>
    v
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .slice(0, 3)
      .map((s) => {
        const n = Number.parseInt(s, 10)
        return Number.isFinite(n) ? n : 0
      })
  const pa = norm(a)
  const pb = norm(b)
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

const EMPTY_STATE: UpdateState = {
  phase: 'idle',
  latestVersion: null,
  releaseUrl: null,
  releaseNotes: null,
  assetName: null,
  assetUrl: null,
  assetSize: null,
  assetDigest: null,
  downloadedBytes: 0,
  error: null,
  lastCheckAt: null,
}

let state: UpdateState | null = null
let stateLoadedFrom: string | null = null

function cleanupUpdateArtifacts(): void {
  for (const target of [stagedParentDir(), downloadFile(), applyMarkerFile()]) {
    try {
      rmSync(target, { recursive: true, force: true })
    } catch {
      /* 句柄占用（Windows）→ 下次启动或覆盖时再清 */
    }
  }
}

function loadStateFromDisk(): UpdateState {
  try {
    const parsed = JSON.parse(readFileSync(stateFile(), 'utf8')) as Partial<UpdateState>
    return { ...EMPTY_STATE, ...parsed }
  } catch {
    return { ...EMPTY_STATE }
  }
}

/** 启动对账：上次崩在检查/下载中 → 回到可重试态；暂存包缺失或版本已追平 → 清理并归位 */
function reconcileState(s: UpdateState): UpdateState {
  const latest = s.latestVersion
  if (latest && compareVersions(latest, APP_VERSION) <= 0) {
    cleanupUpdateArtifacts()
    return { ...s, phase: 'idle', downloadedBytes: 0, error: null }
  }
  if (s.phase === 'checking' || s.phase === 'downloading') {
    return { ...s, phase: latest ? 'available' : 'idle', downloadedBytes: 0 }
  }
  if (s.phase === 'ready' && !stagedPackageLooksValid(latest ?? '')) {
    try {
      rmSync(stagedParentDir(), { recursive: true, force: true })
    } catch {
      /* 句柄占用 → 留待下次 */
    }
    return { ...s, phase: latest ? 'available' : 'idle', downloadedBytes: 0 }
  }
  return s
}

function getState(): UpdateState {
  const dir = stateFile()
  if (!state || stateLoadedFrom !== dir) {
    state = reconcileState(loadStateFromDisk())
    stateLoadedFrom = dir
  }
  return state
}

function saveState(): void {
  if (!isPortableInstall()) return
  const file = stateFile()
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state ?? EMPTY_STATE, null, 2), 'utf8')
  } catch (err) {
    log.warn(`更新状态写入失败：${(err as Error).message}`)
  }
}

/** 暂存包完整性：程序主体齐全，且包内版本号与目标版本一致 */
function stagedPackageLooksValid(expectedVersion: string): boolean {
  const dir = stagedPkgDir()
  const mustHave = [
    'launcher.mjs',
    join('runtime', 'node.exe'),
    join('apps', 'server', 'src', 'index.ts'),
    join('apps', 'server', 'package.json'),
    join('apps', 'web', 'dist', 'index.html'),
  ]
  for (const rel of mustHave) {
    if (!existsSync(join(dir, rel))) return false
  }
  if (!expectedVersion) return true
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'apps', 'server', 'package.json'), 'utf8')) as { version?: string }
    return pkg.version === expectedVersion
  } catch {
    return false
  }
}

export function getUpdateStatus(): UpdateStatus {
  const s = getState()
  const portable = isPortableInstall()
  const ready = s.phase === 'ready' && stagedPackageLooksValid(s.latestVersion ?? '')
  return {
    currentVersion: APP_VERSION,
    portable,
    phase: s.phase === 'ready' && !ready ? 'available' : s.phase,
    latestVersion: s.latestVersion,
    releaseUrl: s.releaseUrl,
    releaseNotes: s.releaseNotes,
    assetName: s.assetName,
    assetSize: s.assetSize,
    downloadedBytes: s.downloadedBytes,
    error: s.error,
    lastCheckAt: s.lastCheckAt,
    canApply: portable && ready,
  }
}

function pickPortableAsset(assets: GhAsset[]): GhAsset | null {
  const exact = assets.find((a) => /^Baigong-Studio-portable-v.+-win-x64\.zip$/i.test(a.name ?? ''))
  if (exact) return exact
  return assets.find((a) => /portable/i.test(a.name ?? '') && /\.zip$/i.test(a.name ?? '')) ?? null
}

let checkInFlight: Promise<UpdateStatus> | null = null

/** 检查最新发布：有新版本置 available（同版本暂存包已在盘上则直接 ready），否则 idle */
export function checkForUpdate(): Promise<UpdateStatus> {
  if (checkInFlight) return checkInFlight
  checkInFlight = doCheck().finally(() => {
    checkInFlight = null
  })
  return checkInFlight
}

/**
 * 拉一次 GitHub 公开发布清单。
 * 预算口径（有意裁定）：出网对象是公开发布接口，不产生任何供应商调用与计费承诺，不设调用前熔断闸——耗尽态放行是有意裁定。
 */
async function doCheck(): Promise<UpdateStatus> {
  const s = getState()
  if (s.phase === 'downloading' || (s.phase === 'ready' && stagedPackageLooksValid(s.latestVersion ?? ''))) {
    return getUpdateStatus()
  }
  const prevPhase = s.phase
  s.phase = 'checking'
  s.error = null
  s.lastCheckAt = Date.now()
  saveState()
  try {
    const res = await fetch(releaseApi(), {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'baigong-studio-updater' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`发布接口返回 HTTP ${res.status}`)
    const release = (await res.json()) as GhRelease
    const tag = (release.tag_name ?? '').trim()
    if (!tag) throw new Error('发布信息缺少版本号')
    const latest = tag.replace(/^v/i, '')
    const asset = pickPortableAsset(release.assets ?? [])
    if (!asset?.browser_download_url) throw new Error(`v${latest} 未提供 Windows 便携包下载附件`)
    s.latestVersion = latest
    s.releaseUrl = release.html_url ?? null
    s.releaseNotes = typeof release.body === 'string' ? release.body.slice(0, 4000) : null
    s.lastCheckAt = Date.now()
    if (compareVersions(latest, APP_VERSION) <= 0) {
      s.phase = 'idle'
      s.error = null
      s.downloadedBytes = 0
      cleanupUpdateArtifacts()
      saveState()
      return getUpdateStatus()
    }
    s.assetName = asset.name ?? null
    s.assetUrl = asset.browser_download_url
    s.assetSize = typeof asset.size === 'number' ? asset.size : null
    s.assetDigest = typeof asset.digest === 'string' ? asset.digest : null
    s.error = null
    if (stagedPackageLooksValid(latest)) {
      s.phase = 'ready'
      s.downloadedBytes = s.assetSize ?? 0
    } else {
      s.phase = 'available'
      s.downloadedBytes = 0
    }
    saveState()
    log.info(`发现新版本 v${latest}（当前 v${APP_VERSION}）`)
    return getUpdateStatus()
  } catch (err) {
    const keepReady = prevPhase === 'ready' && stagedPackageLooksValid(s.latestVersion ?? '')
    s.phase = keepReady ? 'ready' : 'error'
    s.error = `检查更新失败：${(err as Error).message}`
    saveState()
    return getUpdateStatus()
  }
}

let downloadInFlight: Promise<UpdateStatus> | null = null

/** 下载并校验更新包到暂存区；同一时刻只跑一份 */
export function startUpdateDownload(): Promise<UpdateStatus> {
  if (downloadInFlight) return downloadInFlight
  downloadInFlight = doDownload().finally(() => {
    downloadInFlight = null
  })
  return downloadInFlight
}

function extractZip(zipFile: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true })
  const systemTar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : ''
  const tarBin = systemTar && existsSync(systemTar) ? systemTar : 'tar'
  const r = spawnSync(tarBin, ['-xf', zipFile, '-C', destDir], { stdio: 'ignore', timeout: 5 * 60 * 1000 })
  if (r.status === 0) return
  if (process.platform === 'win32') {
    const q = (p: string): string => p.replace(/'/g, "''")
    const ps = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${q(zipFile)}' -DestinationPath '${q(destDir)}' -Force`],
      { stdio: 'ignore', timeout: 10 * 60 * 1000 },
    )
    if (ps.status === 0) return
  }
  throw new Error(`更新包解压失败（tar 退出码 ${r.status}）`)
}

/**
 * 下载便携包附件到暂存目录。
 * 预算口径（有意裁定）：附件取自公开发布页、不走供应商通道，与供应商额度无关，熔断闸不拦自更新——耗尽态放行是有意裁定。
 */
async function doDownload(): Promise<UpdateStatus> {
  const s = getState()
  if (!isPortableInstall()) throw new UpdateError(409, 'update_not_supported', '仅便携版支持自动更新')
  if (s.phase === 'downloading') return getUpdateStatus()
  if (s.phase === 'ready' && stagedPackageLooksValid(s.latestVersion ?? '')) return getUpdateStatus()
  const version = s.latestVersion
  const url = s.assetUrl
  if (!version || !url) throw new UpdateError(409, 'update_not_checked', '尚未检查到可用更新')
  s.phase = 'downloading'
  s.downloadedBytes = 0
  s.error = null
  saveState()
  mkdirSync(updateDir(), { recursive: true })
  const tmpZip = downloadFile()
  try {
    rmSync(tmpZip, { force: true })
    rmSync(stagedParentDir(), { recursive: true, force: true })
    const res = await fetch(url, {
      headers: { 'user-agent': 'baigong-studio-updater' },
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!res.ok || !res.body) throw new Error(`更新包下载返回 HTTP ${res.status}`)
    const total = s.assetSize ?? Number(res.headers.get('content-length')) ?? 0
    const hash = createHash('sha256')
    let received = 0
    let lastSaved = Date.now()
    const body = Readable.fromWeb(res.body as unknown as NodeReadableStream)
    body.on('data', (chunk: Buffer) => {
      hash.update(chunk)
      received += chunk.length
      s.downloadedBytes = received
      if (Date.now() - lastSaved > PROGRESS_SAVE_INTERVAL_MS) {
        lastSaved = Date.now()
        saveState()
      }
    })
    await pipeline(body, createWriteStream(tmpZip))
    if (total > 0 && received !== total) {
      throw new Error(`更新包大小不符（期望 ${total} 字节，实得 ${received} 字节）`)
    }
    if (s.assetDigest) {
      const expected = s.assetDigest.replace(/^sha256:/i, '').toLowerCase()
      const actual = hash.digest('hex')
      if (expected && expected !== actual) {
        throw new Error(`更新包校验值不符（期望 ${expected.slice(0, 12)}…，实得 ${actual.slice(0, 12)}…）`)
      }
    }
    extractZip(tmpZip, stagedParentDir())
    if (!stagedPackageLooksValid(version)) {
      throw new Error('更新包内容校验失败（缺少程序主体或版本号与发布不一致）')
    }
    rmSync(tmpZip, { force: true })
    s.phase = 'ready'
    s.downloadedBytes = total > 0 ? total : received
    saveState()
    log.info(`新版本 v${version} 已下载并校验，下次启动自动换入（也可在关于页立即重启更新）`)
    return getUpdateStatus()
  } catch (err) {
    try {
      rmSync(tmpZip, { force: true })
      rmSync(stagedParentDir(), { recursive: true, force: true })
    } catch {
      /* 清理失败交给下次检查 */
    }
    s.phase = 'error'
    s.error = `下载更新失败：${(err as Error).message}`
    saveState()
    log.warn(s.error)
    return getUpdateStatus()
  }
}

let exitHook: (() => void) | null = null

/** 服务端主进程注册：写入待应用标记后由它执行优雅停机 */
export function registerUpdateExitHook(fn: () => void): void {
  exitHook = fn
}

/** 写入待应用标记并安排退出（启动器等子进程退出后换入新版本并重新拉起） */
export function requestApplyUpdate(): { version: string; restarting: boolean } {
  if (!isPortableInstall()) throw new UpdateError(409, 'update_not_supported', '仅便携版支持自动更新')
  const s = getState()
  const version = s.latestVersion ?? ''
  if (s.phase !== 'ready' || !version || !stagedPackageLooksValid(version)) {
    throw new UpdateError(409, 'update_not_ready', '更新包尚未准备好，请等待下载完成')
  }
  mkdirSync(dirname(applyMarkerFile()), { recursive: true })
  writeFileSync(applyMarkerFile(), JSON.stringify({ version, requestedAt: Date.now() }), 'utf8')
  s.phase = 'ready'
  s.error = null
  saveState()
  log.info(`已写入待应用标记（v${version}），即将退出由启动器换入新版本`)
  // 留出响应写回时间再停机
  setTimeout(() => {
    if (exitHook) exitHook()
    else process.exit(0)
  }, 500)
  return { version, restarting: true }
}

/** 便携版自动更新巡检：启动后延迟一次 + 每 6 小时一次；发现可用更新自动下载暂存 */
export function startUpdateAutoCheck(): void {
  if (!isPortableInstall()) return
  if (process.env.CSTUDIO_UPDATE_DISABLED === '1') return
  const tick = (): void => {
    void (async () => {
      const cur = getUpdateStatus()
      if (cur.phase === 'downloading' || cur.phase === 'ready' || cur.phase === 'checking') return
      const next = await checkForUpdate()
      if (next.phase === 'available') await startUpdateDownload()
    })().catch((err) => log.warn(`自动更新任务异常：${(err as Error).message}`))
  }
  const first = setTimeout(tick, FIRST_CHECK_DELAY_MS)
  first.unref()
  const timer = setInterval(tick, CHECK_INTERVAL_MS)
  timer.unref()
}
