import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { BRAND_DIR, DATA_DIR, PROJECTS_DIR, PROMPTS_DIR, ROOT, RUN_LOGS_DIR, TEMPLATES_DIR } from '../env'
import { createLogger } from '../logger'
import * as schema from './schema'
import { seedProviders, seedVendorCredentials, seedStylePresets, migrateCredentialsFromConfigs, migrateAliyunBailianRows, migrateGatewayRowsToOpenAI, removeGatewayPrivateProtocolRows, cleanupRetiredVendorCredentials } from './seed'

const log = createLogger('db')

/** 启动前确保运行时目录存在 */
export function ensureDirs(): void {
  for (const dir of [DATA_DIR, TEMPLATES_DIR, PROMPTS_DIR, PROJECTS_DIR, RUN_LOGS_DIR, BRAND_DIR]) {
    mkdirSync(dir, { recursive: true })
  }
}

export const sqlite = createClient({
  url: `file:${join(DATA_DIR, 'studio.db')}`,
})

export const db = drizzle(sqlite, { schema })

const MIGRATIONS_DIR = join(ROOT, 'apps', 'server', 'drizzle')

/** 初始化：PRAGMA + 迁移 + 种子（幂等，仅首次启动建库）。进程内单次执行：迁移/清理是启动期一次性动作，
 * 重复跑会误删探针在 initDb 后插入的夹具行（如网关私有协议 key），故用 promise 防重入。 */
let initDbOnce: Promise<void> | null = null
export function initDb(): Promise<void> {
  initDbOnce ??= doInitDb()
  return initDbOnce
}

async function doInitDb(): Promise<void> {
  ensureDirs()
  await sqlite.execute('PRAGMA journal_mode = WAL')
  await sqlite.execute('PRAGMA foreign_keys = ON')
  await sqlite.execute('PRAGMA busy_timeout = 5000')
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR })
  // 阿里千问/万相行收敛为百炼统一行：须在 seedProviders 前执行（旧行删除 → 新行补种）
  await migrateAliyunBailianRows()
  // 网关 OpenAI 兼容行（siliconflow/pollinations 的 LLM·图像·语音）收编进 openai_* 协议行：同样须在 seedProviders 前执行
  await migrateGatewayRowsToOpenAI()
  // 网关私有协议能力（视频/音乐）不支持 OpenAI 协议：按用户决定直接移除、不再单独适配
  await removeGatewayPrivateProtocolRows()
  await seedVendorCredentials()
  // 退役网关残留凭证回收（如 openrouter：代码已回退但旧库只插不删）：在补种后执行，不会被重新插入
  await cleanupRetiredVendorCredentials()
  await seedProviders()
  await migrateCredentialsFromConfigs()
  // 内置常用风格预设（幂等补缺，不覆盖用户编辑）：表由迁移基线创建后写入
  await seedStylePresets()
  log.info('db ready', { file: join(DATA_DIR, 'studio.db') })
}
