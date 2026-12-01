import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@libsql/client'

interface JournalEntry { tag: string; when: number }

const ADOPTABLE: Record<string, { table: string; columns: string[] }> = {
  '0008_quality_evaluability': { table: 'quality_scores', columns: ['evaluability'] },
  '0009_schema_closure': {
    table: 'pipeline_runs',
    columns: ['chain_kind'],
  },
}

const CLOSURE_COLUMNS: Array<{ table: string; column: string }> = [
  { table: 'pipeline_runs', column: 'chain_kind' },
  { table: 'creation_sessions', column: 'agent_mode' },
  { table: 'creation_sessions', column: 'decision' },
  { table: 'creation_sessions', column: 'decision_hash' },
  { table: 'creation_sessions', column: 'workflow_id' },
  { table: 'creation_messages', column: 'agent_role' },
]

async function columnsOf(client: ReturnType<typeof createClient>, table: string): Promise<Set<string>> {
  const info = await client.execute(`PRAGMA table_info('${table.replaceAll("'", "''")}')`)
  return new Set(info.rows.map((row) => String(row.name)))
}

async function effectExists(client: ReturnType<typeof createClient>, tag: string): Promise<boolean> {
  if (tag === '0009_schema_closure') {
    const present = await Promise.all(CLOSURE_COLUMNS.map(async (item) => (await columnsOf(client, item.table)).has(item.column)))
    if (present.some(Boolean) && !present.every(Boolean)) {
      throw new Error('0009 的列只存在一部分，禁止自动认领；请先人工核对 schema')
    }
    return present.every(Boolean)
  }
  const spec = ADOPTABLE[tag]!
  const columns = await columnsOf(client, spec.table)
  return spec.columns.every((column) => columns.has(column))
}

export async function adoptLegacyMigrations(dbPath: string, migrationsFolder: string): Promise<string[]> {
  const journal = JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as { entries: JournalEntry[] }
  const client = createClient({ url: `file:${dbPath}` })
  try {
    const ledger = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'")
    if (ledger.rows.length === 0) return []
    const existing = new Set((await client.execute('SELECT hash FROM __drizzle_migrations')).rows.map((row) => String(row.hash)))
    const adopted: string[] = []
    for (const entry of journal.entries) {
      if (!(entry.tag in ADOPTABLE)) continue
      const sql = readFileSync(join(migrationsFolder, `${entry.tag}.sql`), 'utf8')
      const hash = createHash('sha256').update(sql).digest('hex')
      if (existing.has(hash)) continue
      if (!await effectExists(client, entry.tag)) continue
      await client.execute({
        sql: 'INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
        args: [hash, entry.when],
      })
      adopted.push(entry.tag)
    }
    return adopted
  } finally {
    client.close()
  }
}

async function main(): Promise<void> {
  const dbArg = process.argv.indexOf('--db')
  const dbPath = dbArg >= 0 ? process.argv[dbArg + 1]! : join(process.cwd(), '..', '..', 'data', 'studio.db')
  const migrationsFolder = join(process.cwd(), 'drizzle')
  const adopted = await adoptLegacyMigrations(dbPath, migrationsFolder)
  console.log(adopted.length > 0 ? `adopted: ${adopted.join(', ')}` : 'adopted: none')
}

if (process.argv[1]?.endsWith('adopt-legacy-migrations.ts')) void main()