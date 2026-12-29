/**
 * 自动更新探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-updater.ts [--section=version|check|download|launcher|routes]
 *
 * 验的东西：
 *   version  —— 语义化版本比较（忽略前缀与后缀、逐段数值比较）与应用版本号读取；
 *   check    —— 走本地 HTTP 发布桩：已是最新 → idle；缺附件 → error；有新版本 → available；
 *   download —— 真下载 + 校验值核对 + 解压暂存：校验值不符落到 error 且不留残余；
 *               正确包落到 ready、暂存目录结构完整、状态文件落盘；
 *   launcher —— 启动器换入更新：程序目录整块替换、用户数据原样保留、workspace 出厂资产只补缺不覆盖、
 *               坏包被清理并报告、旧目录备份由清理函数回收且不误删唯一副本；
 *   routes   —— 真实 app 上的三枚端点：状态查询、未就绪时 apply 409、手动检查后后台下载到 ready、
 *               apply 写标记并调度退出钩子。
 *
 * 隔离策略：isolatedEnv 一次性数据库/工作区 + 临时便携包根目录 + 自定义更新目录与发布接口桩；
 * 全程零真实外网（发布接口与附件都由本探针的本地 HTTP 桩提供）。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync, strToU8 } from 'fflate'
import { createProbeScratchDir, isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker, type ProbeScratchDir } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('updater')
const { createLogger } = await import('../src/logger')
const log = createLogger('probe-updater')
const checker: Checker = makeChecker(log)
const check = checker.check

const SECTIONS = ['version', 'check', 'download', 'launcher', 'routes'] as const

const STAGE_PREFIX = '百工工作室-便携版'
const rootA = createProbeScratchDir('updater-root-a')
const rootB = createProbeScratchDir('updater-root-b')

let stub: Server | null = null
let stubPort = 0
let zipBuf: Uint8Array = new Uint8Array()
let zipSha = ''

/** 当前发布桩返回的 payload：由各节按用例改写 */
let releasePayload: Record<string, unknown> = {}

interface LauncherMod {
  hasPendingApply: (root: string) => boolean
  applyStagedUpdate: (root: string) => { ok: boolean; skipped?: boolean; reason?: string; version?: string }
  cleanupOldEntries: (root: string) => void
}

let launcher: LauncherMod | null = null
let updater: typeof import('../src/services/updater') | null = null

function currentAppVersion(): string {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'server', 'package.json'), 'utf8')) as { version?: string }
  return pkg.version ?? '0.0.0'
}

function nextMajorVersion(version: string): string {
  const major = Number.parseInt(version.split('.')[0] ?? '0', 10) || 0
  return `${major + 1}.0.0`
}

const CURRENT_VERSION = currentAppVersion()
const NEW_VERSION = nextMajorVersion(CURRENT_VERSION)

function buildFixtureZip(): Uint8Array {
  const p = STAGE_PREFIX
  return zipSync({
    [`${p}/launcher.mjs`]: strToU8('// new launcher code'),
    [`${p}/runtime/node.exe`]: strToU8('MZ-new-node-binary-content'),
    [`${p}/启动.bat`]: strToU8('@echo off\r\nrem new start'),
    [`${p}/使用说明.txt`]: strToU8('new manual'),
    [`${p}/NOTICE-第三方组件.txt`]: strToU8('new notice'),
    [`${p}/apps/server/package.json`]: strToU8(JSON.stringify({ name: '@acs/server', version: NEW_VERSION })),
    [`${p}/apps/server/src/index.ts`]: strToU8('// new server entry'),
    [`${p}/apps/web/dist/index.html`]: strToU8('<!doctype html><div id="app">new</div>'),
    [`${p}/data/models/model.txt`]: strToU8('new-model-file'),
    [`${p}/workspace/templates/new-template.yaml`]: strToU8('key: new-template'),
    [`${p}/workspace/templates/user-template.yaml`]: strToU8('key: from-package-should-not-overwrite'),
    [`${p}/workspace/prompts/p.md`]: strToU8('from-package-should-not-overwrite'),
  })
}

function releaseJson(version: string, opts: { asset?: boolean; digest?: string; body?: string } = {}): Record<string, unknown> {
  const pkgName = `Baigong-Studio-portable-v${version}-win-x64.zip`
  return {
    tag_name: `v${version}`,
    html_url: `https://example.invalid/releases/tag/v${version}`,
    body: opts.body ?? `发布说明：${version}`,
    assets:
      opts.asset === false
        ? []
        : [
            {
              name: pkgName,
              size: zipBuf.length,
              browser_download_url: `http://127.0.0.1:${stubPort}/asset.zip`,
              digest: opts.digest ?? `sha256:${zipSha}`,
            },
          ],
  }
}

async function startStub(): Promise<void> {
  zipBuf = buildFixtureZip()
  zipSha = createHash('sha256').update(zipBuf).digest('hex')
  stub = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/releases/latest')) {
      const body = JSON.stringify(releasePayload)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
      res.end(body)
      return
    }
    if (url.startsWith('/asset.zip')) {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zipBuf.length })
      res.end(Buffer.from(zipBuf))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })
  await new Promise<void>((resolve) => stub!.listen(0, '127.0.0.1', () => resolve()))
  const addr = stub.address()
  stubPort = typeof addr === 'object' && addr ? addr.port : 0
}

function seedPortableRoot(root: string, opts: { withPendingUpdateDir?: boolean } = {}): void {
  mkdirSync(join(root, 'runtime'), { recursive: true })
  mkdirSync(join(root, 'apps', 'server', 'src'), { recursive: true })
  mkdirSync(join(root, 'apps', 'web', 'dist'), { recursive: true })
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'templates'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'prompts'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'compliance'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'projects', 'p1'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'logs', 'runs'), { recursive: true })
  mkdirSync(join(root, 'workspace', 'brand'), { recursive: true })
  writeFileSync(join(root, 'launcher.mjs'), '// old launcher', 'utf8')
  writeFileSync(join(root, 'runtime', 'node.exe'), 'MZ-old', 'utf8')
  writeFileSync(join(root, '启动.bat'), 'old bat', 'utf8')
  writeFileSync(join(root, 'NOTICE-第三方组件.txt'), 'old notice', 'utf8')
  writeFileSync(join(root, 'apps', 'server', 'package.json'), JSON.stringify({ name: '@acs/server', version: CURRENT_VERSION }), 'utf8')
  writeFileSync(join(root, 'apps', 'server', 'src', 'index.ts'), '// old server entry', 'utf8')
  writeFileSync(join(root, 'apps', 'web', 'dist', 'index.html'), 'old html', 'utf8')
  writeFileSync(join(root, 'data', 'studio.db'), 'db-bytes', 'utf8')
  writeFileSync(join(root, 'data', 'secrets.json'), '{"k":"v"}', 'utf8')
  writeFileSync(join(root, '.env'), 'CSTUDIO_PORT=3001', 'utf8')
  writeFileSync(join(root, 'workspace', 'templates', 'user-template.yaml'), 'key: user-edited', 'utf8')
  writeFileSync(join(root, 'workspace', 'prompts', 'p.md'), 'user prompt', 'utf8')
  writeFileSync(join(root, 'workspace', 'compliance', 'words.txt'), 'user words', 'utf8')
  writeFileSync(join(root, 'workspace', 'projects', 'p1', 'a.txt'), 'user project file', 'utf8')
  writeFileSync(join(root, 'workspace', 'logs', 'runs', 'x.log'), 'run log', 'utf8')
  writeFileSync(join(root, 'workspace', 'brand', 'w.png'), 'brand bytes', 'utf8')
  if (opts.withPendingUpdateDir) mkdirSync(join(root, '.update'), { recursive: true })
}

function useRoot(root: string): void {
  process.env.CSTUDIO_UPDATE_ROOT = root
  process.env.CSTUDIO_UPDATE_DIR = join(root, '.update')
}

function markerPath(root: string): string {
  return join(root, '.update', 'apply.json')
}

async function pollStatus(read: () => { phase: string }, want: string, timeoutMs = 15_000): Promise<{ phase: string }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const s = read()
    if (s.phase === want) return s
    await new Promise((r) => setTimeout(r, 100))
  }
  return read()
}

await startStub()
useRoot(rootA.dir)
seedPortableRoot(rootA.dir)
process.env.CSTUDIO_UPDATE_RELEASE_API = `http://127.0.0.1:${stubPort}/releases/latest`
updater = await import('../src/services/updater')
launcher = (await import(pathToFileURL(join(REPO_ROOT, 'apps', 'server', 'scripts', 'portable', 'launcher.mjs')).href)) as LauncherMod

await runSections({
  log,
  title: 'UPDATER',
  checker,
  sections: SECTIONS,
  cleanup: () => {
    try {
      stub?.close()
    } catch {
      /* 忽略 */
    }
    rootA.release()
    rootB.release()
    envCleanup()
  },
  runners: {
    version: async () => {
      const cmp = updater!.compareVersions
      check(cmp('1.0.0', '1.0.0') === 0, '相等版本返回 0')
      check(cmp('1.0.1', '1.0.0') > 0, '补丁位更大判新')
      check(cmp('1.1.0', '1.0.9') > 0, '次版本更大判新')
      check(cmp('2.0.0', '10.0.0') < 0, '主版本按数值比较而非字符串字典序')
      check(cmp('v1.2.3', '1.2.3') === 0, '前缀 v 不影响比较')
      check(cmp('1.2.3-beta.1', '1.2.3') === 0, '预发布后缀不影响比较')
      const status = updater!.getUpdateStatus()
      check(status.currentVersion === CURRENT_VERSION, `当前版本号取服务端 package.json（${status.currentVersion}）`)
      check(status.portable === true, '临时便携包根被识别为便携版（有 launcher.mjs 与 runtime/node.exe）')
      check(status.phase === 'idle' && status.latestVersion === null, '初始状态为 idle 且无最新版本号')
    },
    check: async () => {
      releasePayload = releaseJson(CURRENT_VERSION)
      const same = await updater!.checkForUpdate()
      check(same.phase === 'idle', `发布版本与当前相同 → idle（实得 ${same.phase}）`)
      check(same.latestVersion === CURRENT_VERSION, 'idle 时仍记录最新发布版本号')
      check(same.lastCheckAt !== null, '记录最近检查时间')

      releasePayload = releaseJson(NEW_VERSION, { asset: false })
      const noAsset = await updater!.checkForUpdate()
      check(noAsset.phase === 'error', `发布缺少便携包附件 → error（实得 ${noAsset.phase}）`)
      check((noAsset.error ?? '').includes('未提供'), `缺附件错误文案说明原因（${noAsset.error}）`)

      releasePayload = releaseJson(NEW_VERSION)
      const newer = await updater!.checkForUpdate()
      check(newer.phase === 'available', `发现更高版本 → available（实得 ${newer.phase}）`)
      check(newer.latestVersion === NEW_VERSION, '记录新版本号')
      check(newer.assetName === `Baigong-Studio-portable-v${NEW_VERSION}-win-x64.zip`, '选中 Windows 便携包附件')
      check(newer.releaseUrl === `https://example.invalid/releases/tag/v${NEW_VERSION}`, '带回发布页链接')
      check(newer.portable === true && newer.canApply === false, '仅检查完成时 canApply 为假')

      const unreachable = updater!.getUpdateStatus()
      check(unreachable.phase === 'available', '状态与检查结果一致')
    },
    download: async () => {
      // 校验值不符：落到 error，不留残包
      releasePayload = releaseJson(NEW_VERSION, { digest: `sha256:${'0'.repeat(64)}` })
      await updater!.checkForUpdate()
      const bad = await updater!.startUpdateDownload()
      check(bad.phase === 'error', `校验值不符时下载失败落到 error（实得 ${bad.phase}）`)
      check((bad.error ?? '').includes('校验值不符'), `错误文案点名校验值（${bad.error}）`)
      check(!existsSync(join(rootA.dir, '.update', 'download.zip')), '失败后不留下载压缩包')
      check(!existsSync(join(rootA.dir, '.update', 'staged')), '失败后不留下 staging 目录')

      // 正确包 + 正确校验值 + 大小一致
      releasePayload = releaseJson(NEW_VERSION)
      const avail = await updater!.checkForUpdate()
      check(avail.phase === 'available', '重新检查回到 available')
      const ready = await updater!.startUpdateDownload()
      check(ready.phase === 'ready', `校验通过后进入 ready（实得 ${ready.phase}）`)
      check(ready.canApply === true, 'ready 后 canApply 为真')
      check(ready.downloadedBytes === zipBuf.length, `进度字节数等于包大小（${ready.downloadedBytes} / ${zipBuf.length}）`)
      const stagedPkg = join(rootA.dir, '.update', 'staged', STAGE_PREFIX)
      check(existsSync(join(stagedPkg, 'launcher.mjs')) && existsSync(join(stagedPkg, 'apps', 'server', 'src', 'index.ts')) && existsSync(join(stagedPkg, 'apps', 'web', 'dist', 'index.html')) && existsSync(join(stagedPkg, 'runtime', 'node.exe')), '暂存包解压出完整程序主体')
      check(!existsSync(join(rootA.dir, '.update', 'download.zip')), '解压校验后清理下载压缩包')
      const stateOnDisk = JSON.parse(readFileSync(join(rootA.dir, '.update', 'state.json'), 'utf8')) as { phase?: string; latestVersion?: string }
      check(stateOnDisk.phase === 'ready' && stateOnDisk.latestVersion === NEW_VERSION, '更新状态落盘可跨进程恢复')
    },
    launcher: async () => {
      const root = rootA.dir
      // 单跑本节时先补齐暂存包（全量运行时 download 节已备好）
      if (updater!.getUpdateStatus().phase !== 'ready') {
        releasePayload = releaseJson(NEW_VERSION)
        await updater!.checkForUpdate()
        await updater!.startUpdateDownload()
      }
      mkdirSync(join(root, '.update'), { recursive: true })
      writeFileSync(markerPath(root), JSON.stringify({ version: NEW_VERSION, requestedAt: Date.now() }), 'utf8')
      check(launcher!.hasPendingApply(root) === true, '待应用标记存在时 hasPendingApply 为真')
      const res = launcher!.applyStagedUpdate(root)
      check(res.ok === true && res.version === NEW_VERSION, `换入成功并带回目标版本（${res.version}）`)
      check(JSON.parse(readFileSync(join(root, 'apps', 'server', 'package.json'), 'utf8')).version === NEW_VERSION, '程序目录 apps 被替换为新版本')
      check(readFileSync(join(root, 'apps', 'server', 'src', 'index.ts'), 'utf8').includes('new server entry'), '服务端入口已被覆盖')
      check(readFileSync(join(root, 'launcher.mjs'), 'utf8').includes('new launcher code'), '启动器脚本已被覆盖')
      check(readFileSync(join(root, 'runtime', 'node.exe'), 'utf8').includes('MZ-new-node-binary-content'), '运行时程序已换新')
      check(readFileSync(join(root, 'data', 'models', 'model.txt'), 'utf8') === 'new-model-file', '模型目录整块替换')
      check(readFileSync(join(root, 'data', 'studio.db'), 'utf8') === 'db-bytes', '用户数据库原样保留')
      check(readFileSync(join(root, 'data', 'secrets.json'), 'utf8') === '{"k":"v"}', '用户密钥原样保留')
      check(readFileSync(join(root, '.env'), 'utf8') === 'CSTUDIO_PORT=3001', '根目录 .env 原样保留')
      check(readFileSync(join(root, 'workspace', 'projects', 'p1', 'a.txt'), 'utf8') === 'user project file', '用户项目文件原样保留')
      check(readFileSync(join(root, 'workspace', 'logs', 'runs', 'x.log'), 'utf8') === 'run log', '运行日志原样保留')
      check(readFileSync(join(root, 'workspace', 'brand', 'w.png'), 'utf8') === 'brand bytes', '品牌素材原样保留')
      check(readFileSync(join(root, 'workspace', 'templates', 'user-template.yaml'), 'utf8') === 'key: user-edited', '已有模板不被覆盖（保留用户改动）')
      check(readFileSync(join(root, 'workspace', 'prompts', 'p.md'), 'utf8') === 'user prompt', '已有提示词不被覆盖')
      check(readFileSync(join(root, 'workspace', 'compliance', 'words.txt'), 'utf8') === 'user words', '合规词库不被覆盖')
      check(readFileSync(join(root, 'workspace', 'templates', 'new-template.yaml'), 'utf8') === 'key: new-template', '新版本新增模板被补入')
      check(!existsSync(markerPath(root)), '换入后待应用标记被移除')
      check(!existsSync(join(root, '.update', 'staged')), '换入后暂存目录被清理')
      check(!existsSync(join(root, '.update', 'download.zip')), '换入后下载压缩包被清理')
      const rootNames = readdirSync(root)
      check(
        rootNames.some((n) => /^apps\.old-\d+$/.test(n)),
        '旧程序目录改名为备份保留',
      )
      // 清理函数：有备份也有新目录 → 回收；只有备份没有新目录 → 保留唯一副本
      mkdirSync(join(root, 'keepme.old-123'), { recursive: true })
      writeFileSync(join(root, 'keepme.old-123', 'precious.txt'), 'only copy', 'utf8')
      launcher!.cleanupOldEntries(root)
      check(!readdirSync(root).some((n) => /^apps\.old-\d+$/.test(n)), '新目录在位时清理旧备份')
      check(existsSync(join(root, 'keepme.old-123', 'precious.txt')), '新目录缺失时不删备份（防止误删唯一副本）')

      // 坏包：缺程序主体 → 报告原因并清掉标记与暂存，避免反复失败
      const bad = rootB.dir
      seedPortableRoot(bad)
      mkdirSync(join(bad, '.update', 'staged', STAGE_PREFIX, 'apps'), { recursive: true })
      writeFileSync(markerPath(bad), '{}', 'utf8')
      const badRes = launcher!.applyStagedUpdate(bad)
      check(badRes.ok === false && (badRes.reason ?? '').includes('不完整'), `坏包被拒绝并说明缺项（${badRes.reason}）`)
      check(!existsSync(markerPath(bad)), '坏包处理后清除待应用标记')
      check(!existsSync(join(bad, '.update', 'staged')), '坏包处理后清除暂存目录')
    },
    routes: async () => {
      // 新根 + 新更新目录：状态独立，验证真实 app 路由
      useRoot(rootB.dir)
      releasePayload = releaseJson(NEW_VERSION)
      const { app } = await import('../src/app')
      const { sqlite, initDb } = await import('../src/db')
      await initDb()
      const resStatus = await app.request('/api/v1/system/update')
      const statusBody = (await resStatus.json()) as { currentVersion?: string; portable?: boolean; phase?: string }
      check(resStatus.status === 200, `GET /api/v1/system/update 返回 200（实得 ${resStatus.status}）`)
      check(statusBody.currentVersion === CURRENT_VERSION && statusBody.portable === true, '状态接口带回当前版本与便携标记')
      const resApplyEarly = await app.request('/api/v1/system/update/apply', { method: 'POST' })
      const earlyBody = (await resApplyEarly.json()) as { error?: { code?: string } }
      check(resApplyEarly.status === 409 && earlyBody.error?.code === 'update_not_ready', `更新包未就绪时 apply 返回 409 update_not_ready（实得 ${resApplyEarly.status} / ${earlyBody.error?.code}）`)
      const resCheck = await app.request('/api/v1/system/update/check', { method: 'POST' })
      const checkBody = (await resCheck.json()) as { phase?: string; latestVersion?: string }
      check(resCheck.status === 200, `POST /api/v1/system/update/check 返回 200（实得 ${resCheck.status}）`)
      check(checkBody.latestVersion === NEW_VERSION, '检查接口返回新版本号')
      const reached = await pollStatus(() => updater!.getUpdateStatus(), 'ready')
      check(reached.phase === 'ready', `手动检查触发后台下载并到达 ready（实得 ${reached.phase}）`)
      const exitState = { called: false }
      updater!.registerUpdateExitHook(() => {
        exitState.called = true
      })
      const resApply = await app.request('/api/v1/system/update/apply', { method: 'POST' })
      const applyBody = (await resApply.json()) as { ok?: boolean; version?: string; restarting?: boolean }
      check(resApply.status === 200 && applyBody.ok === true && applyBody.version === NEW_VERSION && applyBody.restarting === true, `apply 成功并声明重启（实得 ${resApply.status} / ${JSON.stringify(applyBody)}）`)
      check(existsSync(markerPath(rootB.dir)), 'apply 写入待应用标记文件')
      await new Promise((r) => setTimeout(r, 800))
      check(exitState.called === true, 'apply 后调度退出钩子（由主进程优雅停机）')
      const resHealth = await app.request('/api/v1/health')
      const healthBody = (await resHealth.json()) as { version?: string; db?: string }
      check(healthBody.version === CURRENT_VERSION && healthBody.db === 'ok', 'health 带回版本号且数据库连通')
      // 收尾：关掉可能存在的数据库句柄（Windows 下句柄占用失败不阻断）
      try {
        sqlite.close()
      } catch {
        /* 关闭失败不影响退出 */
      }
    },
  },
})
