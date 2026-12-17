import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, contentContinuityRecords as records, type Asset } from '../../db/schema'
import { currentRevision, recordAssetTextVersion } from '../provenance'
import { absPathOf, ensureProjectDirs, relPathOf, sha256Hex, writeTextAsset } from '../storage'
import { ContextDocSchema, ContinuityError, EntryDocSchema, UseDocSchema, type DocRef, type Executor, type Unit } from './contract'
import { canonicalHash } from './fold'
import { resolveUnit } from './scope'

const purposes = { entry: 'continuity_entry', context: 'continuity_context', consumption: 'continuity_use' } as const
const schemas = { entry: EntryDocSchema, context: ContextDocSchema, consumption: UseDocSchema }
const pending = new WeakMap<Executor, Set<string>>()
const afterCommit = new WeakMap<Executor, Array<() => Promise<void> | void>>()

/** 由本函数持有事务边界，让回滚（包括提交失败）只回收它自己登记的文件。
 * 发布文档指针的调用方应改用本函数，而不是裸 db.transaction。
 * 裸 Executor 无法在外层回滚时通知文件写入方；这种不安全用法直接拒绝。
 * 并发写入者会在本事务任何语句执行前让驱动报 SQLITE_BUSY；
 * 有界重试让本事务观察到已提交的胜者，并经由自身的 CAS 拒绝冲突。
 */
const isBusy = (e: unknown): boolean => e instanceof Error
  && ((e as { code?: string }).code === 'SQLITE_BUSY' || e.message.includes('SQLITE_BUSY'))
export async function documentTransaction<T>(fn: (ex: Executor) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const files = new Set<string>()
    const commits: Array<() => Promise<void> | void> = []
    try {
      const result = await db.transaction(async tx => {
        pending.set(tx, files)
        afterCommit.set(tx, commits)
        try { return await fn(tx) } finally { pending.delete(tx); afterCommit.delete(tx) }
      })
      // 只在提交成功后清理被替换的旧工作副本；清理失败不回滚已提交的文档指针。
      for (const commit of commits) {
        try { await commit() } catch { /* 旧工作副本清理失败不影响已提交结果 */ }
      }
      return result
    } catch (e) {
      for (const file of files) {
        try { unlinkSync(absPathOf(file)) } catch { /* 未发布的孤儿文件永远无效；不要碰任何更旧的文件。 */ }
      }
      if (attempt < 4 && isBusy(e)) {
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt))
        continue
      }
      throw e
    }
  }
}

/** 新建随机工作文件 + 不可变版本，只使用调用方传入的 executor。 */
export async function writeDocument(ex: Executor, unit: Unit, rowType: keyof typeof purposes, doc: unknown, assetId?: number): Promise<DocRef> {
  const journal = pending.get(ex)
  if (!journal) throw new ContinuityError('continuity_unsupported', 400)
  if (!Object.hasOwn(purposes, rowType)) throw new ContinuityError('continuity_unsupported', 400)
  const actualUnit = await resolveUnit(unit.projectId, unit.unitId, ex)
  if (canonicalHash(actualUnit) !== canonicalHash(unit)) throw new ContinuityError('continuity_source_changed', 409)
  const content = JSON.stringify(doc)
  if (content.length > 200_000) throw new ContinuityError('continuity_context_too_large', 413)
  const parsed = schemas[rowType].safeParse(doc)
  if (!parsed.success) throw new ContinuityError('continuity_evidence_invalid', 400)
  const docUnit = 'unit' in parsed.data ? parsed.data.unit : 'target' in parsed.data ? parsed.data.target.unit : unit
  if (canonicalHash(docUnit) !== canonicalHash(unit)) throw new ContinuityError('continuity_source_invalid', 400)
  const hash = sha256Hex(Buffer.from(content)), purpose = purposes[rowType]
  let asset: Asset
  if (assetId !== undefined) {
    const [old] = await ex.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.projectId, unit.projectId), isNull(assets.deletedAt))).limit(1)
    if (!old) throw new ContinuityError('continuity_source_invalid', 404)
    if (old.purpose !== purpose || old.kind !== 'text' || old.runId !== null || old.stepId !== null) throw new ContinuityError('continuity_conflict', 409)
    const owners = await ex.select().from(records).where(eq(records.documentAssetId, old.id))
    if (owners.some(r => r.rowType !== rowType || r.unitId !== unit.unitId || (rowType === 'entry' && r.status !== 'draft'))) {
      throw new ContinuityError('continuity_conflict', 409)
    }
    ensureProjectDirs(unit.projectId)
    const relPath = relPathOf(unit.projectId, purpose, `${randomUUID()}.json`)
    journal.add(relPath)
    writeFileSync(absPathOf(relPath), content, { flag: 'wx' })
    const updated = await ex.update(assets).set({ relPath, sha256: hash, fileSize: Buffer.byteLength(content), updatedAt: Date.now() })
      .where(and(eq(assets.id, old.id), eq(assets.relPath, old.relPath!), isNull(assets.deletedAt))).returning()
    if (updated.length !== 1) throw new ContinuityError('continuity_conflict', 409)
    asset = updated[0]!
    // 旧工作副本只服务这一行资产；提交后确认没有其他资产行（含回收站）仍指向它才删除。
    const previousRelPath = old.relPath
    const commits = afterCommit.get(ex)
    if (previousRelPath && commits) {
      const [otherOwner] = await ex.select({ id: assets.id }).from(assets).where(eq(assets.relPath, previousRelPath)).limit(1)
      if (!otherOwner) {
        commits.push(async () => {
          const [stillOwned] = await db.select({ id: assets.id }).from(assets).where(eq(assets.relPath, previousRelPath)).limit(1)
          if (stillOwned) return
          try { unlinkSync(absPathOf(previousRelPath)) } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
          }
        })
      }
    }
  } else {
    // writeTextAsset 在内部自选时间戳前缀。要在它落库之前先把路径登记进文件账本，
    // 插入失败也不例外。UUID 保证这不会是其他写入者的文件。
    const insert: typeof ex.insert = ((table: Parameters<typeof ex.insert>[0]) => {
      const builder = ex.insert(table)
      return new Proxy(builder, { get(target, prop, receiver) {
        if (prop !== 'values') return Reflect.get(target, prop, receiver)
        return (value: typeof assets.$inferInsert) => {
          if (typeof value.relPath === 'string') journal.add(value.relPath)
          return builder.values(value)
        }
      } })
    }) as typeof ex.insert
    asset = await writeTextAsset(unit.projectId, { name: `${randomUUID()}.json`, content, purpose, format: 'continuity-json', runId: null }, { insert })
  }
  // 既有溯源文件名是确定性的。写入之前先用同一个 ex 算出确切的下一个路径，
  // 并拒绝任何碰撞，而不是覆盖已存在的孤儿/版本。
  const revision = await currentRevision('asset', asset.id, ex) + 1
  const versionPath = join(String(unit.projectId), 'versions', `v-asset-${asset.id}-${revision}-${hash.slice(0, 8)}.${asset.ext ?? 'txt'}`)
  if (existsSync(absPathOf(versionPath))) throw new ContinuityError('continuity_conflict', 409)
  journal.add(versionPath)
  const version = await recordAssetTextVersion({ asset, content, source: assetId === undefined ? 'generate' : 'edit', executor: ex })
  return { assetId: asset.id, versionId: version.id, hash }
}
