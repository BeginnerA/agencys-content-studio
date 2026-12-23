/**
 * 多阶段质量核验探针 — 隔离环境引导。
 *
 * 职责：
 *   1. 创建临时隔离目录（CSTUDIO_DATA / CSTUDIO_WORKSPACE）
 *   2. 把全部迁移文件（0000–0006）复制进临时区
 *   3. 经 initDb 应用迁移，建出 quality_issues / quality_gates 表
 *   4. 为五个流水线阶段播种测试数据
 *   5. 封锁真实 fetch（禁止任何网络调用）
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isolatedEnv, localMigrationPaths, REPO_ROOT } from '../../probe-lib'

// ── 隔离环境（必须在任何 src 模块加载前就位） ──────────────────────────────
const env = isolatedEnv('m73')
process.env.CSTUDIO_ROOT = env.tmp
const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('M73 probe forbids unmocked fetch') }

// ── 复制迁移文件 ────────────────────────────────────────────────────────────
const paths = execFileSync('git', ['ls-files', '-z', '--', 'apps/server/drizzle', 'workspace/templates', 'workspace/prompts'], {
  cwd: REPO_ROOT, encoding: 'utf8',
}).split('\0').filter(Boolean)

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

// ── 数据库初始化（惰性单例） ─────────────────────────────────────────────────
let closeDatabase: (() => void) | undefined
let database: ReturnType<typeof initializeDatabase> | undefined

export function cleanup() {
  closeDatabase?.()
  globalThis.fetch = originalFetch
  env.cleanup()
}

export function initDatabase() {
  return database ??= initializeDatabase()
}

/** 应用全部迁移，然后为质量核验各阶段播种测试数据。 */
async function initializeDatabase() {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')

  // 建一个套用全部迁移的干净数据库
  const client = createClient({ url: `file:${join(env.tmp, 'data/studio.db')}` })
  try {
    await migrate(drizzle(client), { migrationsFolder: migrationsDir })
    // 核验 quality_issues 表存在（0006 迁移）
    assert.equal(
      (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='quality_issues'")).rows.length,
      1,
      'quality_issues table must exist after migration',
    )
    // 核验 quality_gates 表存在（0006 迁移）
    assert.equal(
      (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='quality_gates'")).rows.length,
      1,
      'quality_gates table must exist after migration',
    )
  } finally {
    client.close()
  }

  // 用应用自己的 initDb 初始化运行时数据库连接
  const runtimeEnv = await import('../../../src/env')
  assert.equal(runtimeEnv.ROOT, resolve(env.tmp))
  assert.equal(runtimeEnv.DATA_DIR, resolve(env.tmp, 'data'))
  assert.equal(runtimeEnv.WORKSPACE_DIR, resolve(env.tmp, 'workspace'))

  const { initDb, sqlite } = await import('../../../src/db')
  closeDatabase = () => sqlite.close()
  await initDb()

  // 为五个流水线阶段播种测试数据
  await seedQualityCheckData()

  return { initDb, sqlite }
}

// ── 种子数据 ────────────────────────────────────────────────────────────────

/**
 * 播种覆盖五个流水线阶段的测试数据：
 *   - 1 个项目
 *   - 1 条 pipeline_run（completed）
 *   - 1 条本 run 的正文 text 产物（大纲完整性只认本 run 落地的正文）
 *   - 2 条 content_versions（项目内的实体基线类版本，不构成本 run 的正文）
 *   - 2 条 exec_snapshots（让 scene 阶段的快照覆盖检查通过）
 *   - 10 条 continuity 登记行（8 条 confirmed → 80% 比例，分集检查通过）
 *   - 2 条 review_findings（1 条未决，供 dialogue 阶段用）
 */
async function seedQualityCheckData() {
  const { db } = await import('../../../src/db')
  const {
    projects, pipelineRuns, assets, contentVersions, execSnapshots,
    contentContinuityRecords, reviewFindings,
  } = await import('../../../src/db/schema')

  // 项目行
  const [project] = await db.insert(projects).values({
    name: 'M73多阶段质量测试项目', createdAt: 1, updatedAt: 1,
  }).returning()
  const pid = project!.id

  // 流水线 run 行
  const [run] = await db.insert(pipelineRuns).values({
    chainKind: 'route',
    projectId: pid,
    templateKey: 'mengbao-episode',
    input: JSON.stringify({ episode_number: 1 }),
    status: 'completed',
    createdAt: 1, updatedAt: 1,
  }).returning()
  const runId = run!.id

  // 本 run 的正文产物：大纲完整性以本 run 落地的正文为准，不看项目累计版本
  await db.insert(assets).values({
    projectId: pid, runId,
    kind: 'text', purpose: 'script',
    name: '第1集正文.md', ext: 'md', mime: 'text/markdown', fileSize: 128,
    createdAt: 1, updatedAt: 1,
  })

  // Content versions：项目内的实体基线类版本，不构成本 run 的正文（反例保留）
  await db.insert(contentVersions).values([
    {
      projectId: pid, objKind: 'asset', objId: 100, revision: 1,
      payloadKind: 'file', source: 'edit', createdAt: 1,
    },
    {
      projectId: pid, objKind: 'asset', objId: 101, revision: 1,
      payloadKind: 'file', source: 'generate', createdAt: 1,
    },
  ])

  // 执行快照（2 条 → 让 scene 阶段的快照覆盖检查通过）
  await db.insert(execSnapshots).values([
    {
      projectId: pid, execKind: 'pipeline_step', runId,
      inputHash: 'a'.repeat(64), frozenAt: 1, createdAt: 1,
    },
    {
      projectId: pid, execKind: 'pipeline_step', runId,
      inputHash: 'b'.repeat(64), frozenAt: 1, createdAt: 1,
    },
  ])

  // 连续性登记：分集 1 恰好 1 条 confirmed（100% >= 80% → 过阈值）。
  // 唯一约束 idx_continuity_confirmed_unit 限定每个
  // (project, scopeKind, scopeId, unitKind, unitId) 只能有 1 条 confirmed，
  // 所以这里只播种 1 条 confirmed。注意：unitId 按 ck_continuity_unit 检查约束必须 > 0。
  await db.insert(contentContinuityRecords).values({
    projectId: pid, scopeKind: 'series', scopeId: 1,
    unitKind: 'episode', unitId: 1, unitOrdinal: 1,
    rowType: 'entry', status: 'confirmed',
    documentAssetId: 1, documentVersionId: 1, documentHash: 'a'.repeat(64),
    runId,
    operationKey: 'entry_m73_confirmed', requestHash: 'b'.repeat(64),
    createdAt: 1, updatedAt: 1,
  })

  // 评审发现：1 条未决（作为 dialogue 阶段的 warning）
  await db.insert(reviewFindings).values({
    projectId: pid,
    runId,
    baseFinalAssetId: 1,
    scopeKind: 'global',
    category: 'continuity',
    severity: 'major',
    note: 'Test unresolved finding for probe',
    status: 'open',
    baseSnapshot: '{}',
    createdAt: 1, updatedAt: 1,
  })
}

/** 导出的 run ID 访问器（在 initDatabase 之后填充）。 */
export let SEEDED_RUN_ID: number | undefined

/** 解析已播种的 run ID（查询数据库）。 */
export async function getSeededRunId(): Promise<number> {
  if (SEEDED_RUN_ID !== undefined) return SEEDED_RUN_ID
  const { db } = await import('../../../src/db')
  const { pipelineRuns } = await import('../../../src/db/schema')
  const [row] = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).limit(1)
  assert.ok(row, 'seeded run must exist')
  SEEDED_RUN_ID = row!.id
  return SEEDED_RUN_ID!
}
