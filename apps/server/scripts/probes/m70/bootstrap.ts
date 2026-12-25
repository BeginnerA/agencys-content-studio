import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isolatedEnv, localMigrationPaths, REPO_ROOT } from '../../probe-lib'

// 在 data/workspace 与 ROOT 两者都被隔离之前，不得加载任何 src 运行时导入。
const env = isolatedEnv('m70')
process.env.CSTUDIO_ROOT = env.tmp
const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('M70 probe forbids unmocked fetch') }
// workspace/prompts/creation-plan.md 已随人物对白通道退场从出厂清单与工作区删除；git 索引仍列出该历史路径，
// 夹具拷贝时显式跳过，不复活已退场提示词资产。
const RETIRED_PROMPT_PATHS = new Set(['workspace/prompts/creation-plan.md'])
const paths = execFileSync('git', ['ls-files', '-z', '--', 'apps/server/drizzle', 'workspace/templates', 'workspace/prompts'], {
  cwd: REPO_ROOT, encoding: 'utf8',
}).split('\0').filter(Boolean).filter((rel) => !RETIRED_PROMPT_PATHS.has(rel))
// 迁移以磁盘为准：新生成的迁移在提交前尚未被 git 跟踪，而 journal 已登记它，缺文件会让临时库整体迁移失败
for (const rel of localMigrationPaths()) {
  if (!paths.includes(rel)) paths.push(rel)
}
for (const rel of paths) {
  assert.ok(!rel.includes('..') && !rel.endsWith('.env'))
  const target = join(env.tmp, rel)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join(REPO_ROOT, rel), target)
}
export const migrationsDir = join(env.tmp, 'apps/server/drizzle')
export const temporaryRoot = env.tmp
let closeDatabase: (() => void) | undefined
export function cleanup() {
  closeDatabase?.()
  globalThis.fetch = originalFetch
  env.cleanup()
}

// 各区段（含并发调用方）共用同一次初始化；绝不重跑旧数据种子。
let database: ReturnType<typeof initializeDatabase> | undefined
export function initDatabase() {
  return database ??= initializeDatabase()
}

/** 从真实迁移 0002 起步（合成旧数据），再走生产路径 initDb 升级。 */
async function initializeDatabase() {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  const baseline = join(env.tmp, 'baseline')
  mkdirSync(join(baseline, 'meta'), { recursive: true })
  const journal = JSON.parse(readFileSync(join(migrationsDir, 'meta/_journal.json'), 'utf8'))
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 2)
  writeFileSync(join(baseline, 'meta/_journal.json'), JSON.stringify(journal))
  for (const e of journal.entries) copyFileSync(join(migrationsDir, `${e.tag}.sql`), join(baseline, `${e.tag}.sql`))
  const client = createClient({ url: `file:${join(env.tmp, 'data/studio.db')}` })
  try {
    await migrate(drizzle(client), { migrationsFolder: baseline })
    assert.equal((await client.execute("SELECT name FROM sqlite_master WHERE name='content_continuity_records'")).rows.length, 0)
    await client.execute("INSERT INTO projects(id,name,created_at,updated_at) VALUES(7001,'M70 old project',11,12)")
    await client.execute("INSERT INTO content_versions(id,project_id,obj_kind,obj_id,revision,payload_kind,doc,created_at) VALUES(7001,7001,'asset',7001,1,'json','old immutable text',13)")
    await client.execute("INSERT INTO pipeline_runs(id,project_id,template_key,input,created_at,updated_at) VALUES(7001,7001,'old-template','{}',14,15)")
  } finally { client.close() }
  const runtimeEnv = await import('../../../src/env')
  assert.equal(runtimeEnv.ROOT, resolve(env.tmp))
  assert.equal(runtimeEnv.DATA_DIR, resolve(env.tmp, 'data'))
  assert.equal(runtimeEnv.WORKSPACE_DIR, resolve(env.tmp, 'workspace'))
  assert.ok(!existsSync(join(env.tmp, '.env')) && !existsSync(join(env.tmp, 'data/secrets.json')))
  const { initDb, sqlite } = await import('../../../src/db')
  closeDatabase = () => sqlite.close()
  await initDb()
  await (await import('../channel-seed')).ensureProbeChannelConfigs({ image: true, video: true })
  return { initDb, sqlite }
}
