/**
 * 便携包启动器（分发面唯一可执行入口；纯 Node，无任何依赖）。
 *
 * 职责：定位包根 → 清理上次更新遗留的旧目录 → 选端口（已在跑则直接开浏览器）→ 应用已下载的更新
 * → 以子进程拉起服务端（tsx 直跑源码）→ 轮询健康检查 → 打开默认浏览器 → 挂起等待服务退出
 * → 若服务端因更新退出，则换入新版本并重新拉起自己。
 *
 * 更新约定（与 services/updater.ts 同一套路径）：
 *   `.update/apply.json` 是服务端写下的待应用标记；`.update/staged/百工工作室-便携版/` 是已校验的更新包。
 *   换入时整块替换程序目录（runtime / apps / 启动文件 / data/models），workspace 出厂资产只补缺失文件、
 *   不覆盖已有文件（用户可能改过），用户数据（data 下的数据库、密钥、.env、workspace 项目与日志）原样保留。
 *   旧目录先改名为 `*.old-<时间戳>` 再拷新文件——Windows 允许给运行中的 node.exe 所在目录改名，
 *   新进程起来后由下一次启动清理这些备份目录（只有新目录已在位时才删，防止误删唯一副本）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const SERVER_DIR = join(ROOT, 'apps', 'server')
const PORT_BASE = 3001
const PORT_MAX_TRY = 15
const HEALTH_TIMEOUT_MS = 120_000

const UPDATE_DIR_NAME = '.update'
const STAGE_PARENT_NAME = 'staged'
const STAGE_PKG_NAME = '百工工作室-便携版'
const APPLY_MARKER_NAME = 'apply.json'
const DOWNLOAD_ZIP_NAME = 'download.zip'

/** 整块替换的程序目录/文件（相对包根）；均在更新包里且与用户数据分离 */
const REPLACE_TARGETS = ['runtime', 'apps', 'launcher.mjs', '启动.bat', '使用说明.txt', 'NOTICE-第三方组件.txt', 'NOTICES.txt']
/** 出厂资产目录：升级只补缺失文件，不覆盖已有文件 */
const WORKSPACE_ASSET_DIRS = ['workspace/templates', 'workspace/prompts', 'workspace/compliance']
/** 可选整块替换的本地模型目录（更新包未带模型时保留现有目录） */
const MODEL_TARGET = 'data/models'
/** 更新包必须自带的程序主体，缺任一项视为坏包 */
const REQUIRED_STAGE_FILES = [
  'launcher.mjs',
  join('runtime', 'node.exe'),
  join('apps', 'server', 'src', 'index.ts'),
  join('apps', 'server', 'package.json'),
  join('apps', 'web', 'dist', 'index.html'),
]

function updatePaths(root) {
  const updateDir = join(root, UPDATE_DIR_NAME)
  return {
    updateDir,
    stageParent: join(updateDir, STAGE_PARENT_NAME),
    stagePkg: join(updateDir, STAGE_PARENT_NAME, STAGE_PKG_NAME),
    applyMarker: join(updateDir, APPLY_MARKER_NAME),
    downloadZip: join(updateDir, DOWNLOAD_ZIP_NAME),
  }
}

/** 是否存在待应用的更新标记（更新包残缺时也返回真，由 applyStagedUpdate 负责清理坏包并报告） */
export function hasPendingApply(root = ROOT) {
  return existsSync(updatePaths(root).applyMarker)
}

/** 把目录 srcDir 里缺的文件补到 dstDir；已存在的文件一律跳过（保留用户改动） */
function copyMissingFiles(srcDir, dstDir) {
  if (!existsSync(srcDir)) return
  mkdirSync(dstDir, { recursive: true })
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    const s = join(srcDir, ent.name)
    const d = join(dstDir, ent.name)
    if (ent.isDirectory()) {
      if (existsSync(d) && !safeIsDir(d)) continue
      copyMissingFiles(s, d)
    } else if (ent.isFile() && !existsSync(d)) {
      cpSync(s, d)
    }
  }
}

function safeIsDir(p) {
  try {
    return readdirSync(p) !== null
  } catch {
    return false
  }
}

/** 判断两处文件是否同大小（runtime/node.exe 未变时跳过替换，避免给运行中的 Node 所在目录改名） */
function sameFileSize(a, b) {
  try {
    const sa = statSync(join(a, 'node.exe')).size
    const sb = statSync(join(b, 'node.exe')).size
    return sa > 0 && sa === sb
  } catch {
    return false
  }
}

/**
 * 应用待更新：校验暂存包 → 备份并整块替换程序目录 → 补缺 workspace 出厂资产 → 清理暂存与标记。
 * 任一步失败都回滚已替换的程序目录，保留用户数据与旧版本可启动。返回 { ok, skipped?, reason?, version? }。
 */
export function applyStagedUpdate(root = ROOT) {
  const p = updatePaths(root)
  if (!existsSync(p.applyMarker)) return { ok: false, skipped: true, reason: '没有待应用的更新' }
  const missing = REQUIRED_STAGE_FILES.filter((rel) => !existsSync(join(p.stagePkg, rel)))
  if (missing.length > 0) {
    // 坏包：移除标记与暂存，避免每次启动重试同一个残缺包
    rmSync(p.applyMarker, { force: true })
    rmSync(p.stageParent, { recursive: true, force: true })
    rmSync(p.downloadZip, { force: true })
    return { ok: false, reason: `更新包不完整（缺少 ${missing[0]}）` }
  }
  let version = ''
  try {
    const pkgPath = join(p.stagePkg, 'apps', 'server', 'package.json')
    version = JSON.parse(readFileSync(pkgPath, 'utf8')).version || ''
  } catch {
    /* 版本号读取失败不影响换入，仅用于提示文案 */
  }

  const targets = [...REPLACE_TARGETS]
  if (existsSync(join(p.stagePkg, 'data', 'models'))) targets.push(MODEL_TARGET)
  const moved = []
  const created = []
  try {
    for (const rel of targets) {
      const src = join(p.stagePkg, rel)
      if (!existsSync(src)) continue
      // 运行时未升级（node.exe 同大小）时不替换 runtime 目录，改旧目录名对运行中的外层进程是空操作
      if (rel === 'runtime' && sameFileSize(src, join(root, 'runtime'))) continue
      const target = join(root, rel)
      if (existsSync(target)) {
        const backup = `${target}.old-${Date.now()}`
        rmSync(backup, { recursive: true, force: true })
        renameSync(target, backup)
        moved.push([target, backup])
      }
      mkdirSync(dirname(target), { recursive: true })
      created.push(target)
      try {
        // 暂存目录就在包根 .update 下，同卷改名是瞬时操作，不额外占一份磁盘
        renameSync(src, target)
      } catch {
        cpSync(src, target, { recursive: true })
      }
    }
    for (const dirRel of WORKSPACE_ASSET_DIRS) {
      copyMissingFiles(join(p.stagePkg, dirRel), join(root, dirRel))
    }
  } catch (err) {
    for (const target of created) {
      try {
        rmSync(target, { recursive: true, force: true })
      } catch {
        /* 回滚尽力而为 */
      }
    }
    for (const [target, backup] of moved) {
      try {
        if (!existsSync(target)) renameSync(backup, target)
      } catch {
        /* 回滚尽力而为 */
      }
    }
    return { ok: false, reason: `更新换入失败：${err instanceof Error ? err.message : String(err)}` }
  }

  rmSync(p.applyMarker, { force: true })
  rmSync(p.stageParent, { recursive: true, force: true })
  rmSync(p.downloadZip, { force: true })
  return { ok: true, version }
}

/** 清理 `*.old-<时间戳>` 备份目录：只在新目录已在位时删，避免误删唯一副本；删不掉（仍被占用）留待下次 */
export function cleanupOldEntries(root = ROOT) {
  const scan = (dir) => {
    let names = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      const m = /^(.+)\.old-\d+$/.exec(name)
      if (!m) continue
      if (!existsSync(join(dir, m[1]))) continue
      try {
        rmSync(join(dir, name), { recursive: true, force: true })
      } catch {
        /* 被运行中的程序占用 → 下次启动再清 */
      }
    }
  }
  scan(root)
  scan(join(root, 'data'))
}

/** 包内自带 node：不存在则退回 PATH（开发者场景） */
function resolveNodeExe() {
  const bundled = join(ROOT, 'runtime', 'node.exe')
  if (existsSync(bundled)) return bundled
  return 'node'
}

async function fetchJson(url, timeoutMs = 3000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/** 端口上是否已跑着本应用（health 返回 ok:true 才算） */
async function isOurApp(port) {
  const j = await fetchJson(`http://127.0.0.1:${port}/api/v1/health`)
  return !!j && typeof j === 'object' && j.ok === true
}

/** 端口是否空闲（无任何监听） */
function isPortFree(port) {
  const r = spawnSync(process.execPath, ['-e', `
    const net = require('net')
    const s = net.createServer()
    s.once('error', () => process.exit(1))
    s.listen(${port}, '127.0.0.1', () => { s.close(() => process.exit(0)) })
  `], { timeout: 5000 })
  return r.status === 0
}

async function pickPort() {
  for (let i = 0; i < PORT_MAX_TRY; i++) {
    const port = PORT_BASE + i
    if (await isOurApp(port)) return -port // 负数 = 已在运行
    if (isPortFree(port)) return port
  }
  return null
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    spawnSync('cmd', ['/c', 'start', '', url], { shell: false })
  } else {
    for (const opener of ['xdg-open', 'open']) {
      try { spawnSync(opener, [url], { stdio: 'ignore' }); break } catch { /* 试下一个 */ }
    }
  }
}

function banner(url) {
  const line = '='.repeat(56)
  console.log('')
  console.log(line)
  console.log('  百工工作室 已启动')
  console.log(`  浏览器没有自动打开的话，请手动访问：${url}`)
  console.log('')
  console.log('  · 本窗口是程序运行窗口，使用期间请不要关闭')
  console.log('  · 想退出程序：直接关闭本窗口即可')
  console.log('  · 首次使用：进入网页后打开「AI 配置」，填入你的 API Key')
  console.log(line)
  console.log('')
}

function applyReport(res, okText) {
  if (res.ok) console.log(`${okText}${res.version ? `（v${res.version}）` : ''}…`)
  else if (!res.skipped) console.error(`[更新提示] ${res.reason}（将按当前版本继续）`)
}

async function main() {
  cleanupOldEntries(ROOT)
  if (!existsSync(join(SERVER_DIR, 'src', 'index.ts'))) {
    console.error(`[启动失败] 未找到程序主体：${SERVER_DIR}\\src\\index.ts（包不完整，请重新解压）`)
    process.exit(1)
  }

  const picked = await pickPort()
  if (picked === null) {
    console.error(`[启动失败] ${PORT_BASE}~${PORT_BASE + PORT_MAX_TRY - 1} 端口都被占用，无法启动。请关闭占用这些端口的程序后重试。`)
    process.exit(1)
  }
  if (picked < 0) {
    const url = `http://127.0.0.1:${-picked}`
    console.log('检测到百工工作室已在运行，直接打开浏览器…')
    openBrowser(url)
    process.exit(0)
  }
  const port = picked

  // 上次已下载但未换入（或服务端退出后启动器未能继续）：先应用更新再启动
  if (hasPendingApply(ROOT)) {
    const res = applyStagedUpdate(ROOT)
    applyReport(res, '已应用新版本')
    if (res.ok) cleanupOldEntries(ROOT)
  }

  const nodeExe = resolveNodeExe()

  console.log('正在启动（首次启动需要初始化数据，可能需要 10~60 秒）…')
  const child = spawn(
    nodeExe,
    ['--import', 'tsx', 'src/index.ts'],
    {
      cwd: SERVER_DIR,
      stdio: 'inherit',
      env: {
        ...process.env,
        CSTUDIO_ROOT: ROOT,
        CSTUDIO_HOST: '127.0.0.1',
        CSTUDIO_PORT: String(port),
      },
    },
  )

  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  let ready = false
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break // 进程已死，跳出等 health
    if (await isOurApp(port)) { ready = true; break }
    await new Promise((r) => setTimeout(r, 500))
  }

  if (ready) {
    banner(url)
    // 更新后重新拉起时，原有网页会自行探测到新版本并刷新，不再重复开一个浏览器标签
    if (process.env.CSTUDIO_RELAUNCH_AFTER_UPDATE !== '1') openBrowser(url)
    // 挂起直到服务进程退出（用户关窗/Ctrl+C）；转发 Ctrl+C 让服务端走优雅停机
    process.on('SIGINT', () => { child.kill('SIGINT') })
    const code = await new Promise((resolve) => {
      child.once('exit', (c) => resolve(c))
      process.on('SIGINT', () => resolve(null))
    })
    // 服务端因「立即重启并更新」退出后会留下待应用标记：换入新版本并重新拉起启动器
    if (hasPendingApply(ROOT)) {
      const res = applyStagedUpdate(ROOT)
      if (res.ok) {
        applyReport(res, '已应用新版本，正在重新启动')
        cleanupOldEntries(ROOT)
        const next = spawn(resolveNodeExe(), [join(ROOT, 'launcher.mjs')], {
          cwd: ROOT,
          stdio: 'inherit',
          env: { ...process.env, CSTUDIO_RELAUNCH_AFTER_UPDATE: '1' },
        })
        const nextCode = await new Promise((resolve) => {
          next.once('exit', (c) => resolve(c))
          process.on('SIGINT', () => { next.kill('SIGINT'); resolve(null) })
        })
        process.exit(nextCode ?? 0)
      }
      applyReport(res, '')
    }
    process.exit(code ?? 0)
  }

  // 未就绪：进程还活着但 health 超时，或进程已退（错误已由继承 stdio 打到本窗口）
  if (child.exitCode === null) {
    console.error(`[启动异常] 服务进程仍在运行但 ${HEALTH_TIMEOUT_MS / 1000} 秒内未就绪。请把本窗口内容截图反馈。`)
    child.kill('SIGINT')
  } else {
    console.error(`[启动失败] 服务进程已退出（退出码 ${child.exitCode}）。请把本窗口内容截图反馈。`)
  }
  process.exit(1)
}

const isDirectRun = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url
if (isDirectRun) {
  main().catch((err) => {
    console.error(`[启动失败] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
