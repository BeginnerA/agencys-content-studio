// 迁移基线取证脚本：在一次性临时目录里跑 initDb，验 fresh（空目录建库）与 upgrade（老库副本升库）两条路径。
// 用法: npx tsx scripts/_verify_rebaseline.ts <fresh|upgrade> [backupDir]
//   upgrade 传含 studio.db(+wal/shm) 的备份目录；脚本把它复制进临时目录后再初始化。
// 只写临时目录，绝不触碰真实 data/studio.db；成功标志是末行 INITDB_OK 带耗时。
// 保留理由：schema 基线或迁移文件变更后，需要一条可复跑的「老库还升得上吗」证据入口，因此它不是一次性件。
import { mkdirSync, mkdtempSync, cpSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

const mode = process.argv[2]
if (mode !== 'fresh' && mode !== 'upgrade') {
  console.error('mode must be fresh|upgrade')
  process.exit(2)
}
const srcBackup = process.argv[3] // upgrade 模式：含 studio.db(+wal/shm) 的目录

const tmp = mkdtempSync(join(tmpdir(), 'acs-rebase-verify-'))
const dataDir = join(tmp, 'data')
const wsDir = join(tmp, 'workspace')
mkdirSync(dataDir, { recursive: true })
mkdirSync(wsDir, { recursive: true })

if (mode === 'upgrade') {
  if (!srcBackup || !existsSync(join(srcBackup, 'studio.db'))) {
    console.error('upgrade 需含 studio.db 的备份目录')
    process.exit(2)
  }
  for (const f of ['studio.db', 'studio.db-wal', 'studio.db-shm']) {
    const p = join(srcBackup, f)
    if (existsSync(p)) cpSync(p, join(dataDir, f))
  }
}

// 必须在动态 import src/db 之前固化 env（client/logger 首 import 定形）
process.env.CSTUDIO_ROOT = REPO_ROOT
process.env.CSTUDIO_DATA = dataDir
process.env.CSTUDIO_WORKSPACE = wsDir

const t0 = Date.now()
try {
  const { initDb } = await import('../src/db')
  await initDb()
  console.log(`INITDB_OK mode=${mode} dataDir=${dataDir} ms=${Date.now() - t0}`)
} catch (err) {
  console.error(`INITDB_FAIL mode=${mode}: ${(err as Error).message}`)
  process.exitCode = 1
}
