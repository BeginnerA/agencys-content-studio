import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { is } from 'drizzle-orm'
import * as schema from '../src/db/schema'

interface ColumnShape {
  name: string
  notNull: boolean
  primary: boolean
  default: unknown
  type: string
}

function sqliteType(columnType: string): string {
  if (columnType.includes('Integer')) return 'integer'
  if (columnType.includes('Text')) return 'text'
  if (columnType.includes('Real')) return 'real'
  if (columnType.includes('Blob')) return 'blob'
  if (columnType.includes('Numeric')) return 'numeric'
  return columnType.toLowerCase()
}

interface TableShape {
  name: string
  columns: ColumnShape[]
}

function expectedTables(): TableShape[] {
  return Object.values(schema)
    .filter((value) => is(value, SQLiteTable))
    .map((table) => {
      const config = getTableConfig(table as SQLiteTable)
      return {
        name: config.name,
        columns: config.columns.map((column) => ({
          name: column.name,
          notNull: column.notNull,
          primary: column.primary,
          default: column.default,
          type: sqliteType(column.columnType),
        })),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

async function actualTables(url: string): Promise<TableShape[]> {
  const client = createClient({ url })
  try {
    const rows = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'")
    const names = rows.rows.map((row) => String(row.name)).sort()
    const tables: TableShape[] = []
    for (const name of names) {
      const info = await client.execute(`PRAGMA table_info('${name.replaceAll("'", "''")}')`)
      tables.push({
        name,
        columns: info.rows.map((row) => ({
          name: String(row.name),
          notNull: Number(row.notnull) === 1,
          primary: Number(row.pk) > 0,
          default: row.dflt_value,
          type: String(row.type ?? '').toLowerCase(),
        })),
      })
    }
    return tables
  } finally {
    client.close()
  }
}

function normalizeDefault(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'function') return '[function]'
  const text = String(value)
  return text.length >= 2 && text.startsWith("'") && text.endsWith("'")
    ? text.slice(1, -1).replaceAll("''", "'")
    : text
}

function compareColumns(expected: TableShape[], actual: TableShape[]): string[] {
  const issues: string[] = []
  const actualByName = new Map(actual.map((table) => [table.name, table]))
  const expectedNames = new Set(expected.map((table) => table.name))
  for (const table of expected) {
    const got = actualByName.get(table.name)
    if (!got) {
      issues.push(`missing table: ${table.name}`)
      continue
    }
    const gotColumns = new Map(got.columns.map((column) => [column.name, column]))
    for (const column of table.columns) {
      const actualColumn = gotColumns.get(column.name)
      if (!actualColumn) {
        issues.push(`missing column: ${table.name}.${column.name}`)
        continue
      }
      if (!column.primary && actualColumn.notNull !== column.notNull) issues.push(`notNull drift: ${table.name}.${column.name}`)
      if (actualColumn.primary !== column.primary) issues.push(`primary drift: ${table.name}.${column.name}`)
      if (actualColumn.type !== column.type) issues.push(`type drift: ${table.name}.${column.name} expected=${column.type} actual=${actualColumn.type}`)
      if (normalizeDefault(actualColumn.default) !== normalizeDefault(column.default)) {
        issues.push(`default drift: ${table.name}.${column.name}`)
      }
    }
    const expectedColumns = new Set(table.columns.map((column) => column.name))
    for (const column of got.columns) {
      if (!expectedColumns.has(column.name)) issues.push(`extra column: ${table.name}.${column.name}`)
    }
  }
  for (const table of actual) {
    if (!expectedNames.has(table.name)) issues.push(`extra table: ${table.name}`)
  }
  return issues
}

async function main(): Promise<void> {
  const migrationsFolder = join(process.cwd(), 'drizzle')
  const target = process.argv[2]
  let url: string
  let cleanup: (() => void) | null = null
  if (target) {
    url = `file:${target}`
  } else {
    const temp = mkdtempSync(join(tmpdir(), 'acs-schema-parity-'))
    const file = join(temp, 'fresh.db')
    const client = createClient({ url: `file:${file}` })
    try {
      await migrate(drizzle(client, { schema }), { migrationsFolder })
    } finally {
      client.close()
    }
    url = `file:${file}`
    cleanup = () => {
      try {
        rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      } catch {
        // Windows libsql 句柄可能延迟释放；临时目录不影响判定
      }
    }
  }
  try {
    const issues = compareColumns(expectedTables(), await actualTables(url))
    if (issues.length > 0) {
      console.error(`schema parity failed (${issues.length})`)
      for (const issue of issues) console.error(`- ${issue}`)
      process.exitCode = 1
      return
    }
    console.log('schema parity ok')
  } finally {
    cleanup?.()
  }
}

void main()