/**
 * 反推参考包的持久化与应用（轻松创作：反推结果跨创作复用）。
 *
 * saveReversePack：把会话已有反推结果（方案里的 refsAnalysis/imageAnalysis + 分镜，或纯图片反推消息）
 *   写成会话项目内的文本资产（purpose=reverse_pack）→ 素材库可找回、首页可列出；同内容按 sha256 去重。
 * pageReversePacks：跨项目列出参考包（含未转正的草稿项目，排除已删除），摘要取自写入时 params，
 *   并同批带出过滤条件下的总数；listReversePacks 是它的数组视图。
 * applyReversePack：从参考包建 deferred 会话（零规划零计费）→ 参考素材按字节复制并登记附件 →
 *   写 reverse_seed 种子消息（资产 id 已重映射），首个用户输入规划时直接消费；同一请求键幂等。
 * 源素材缺失时跳过并计数（种子消息明示），绝不拿旧解析冒充本次已解析、也不静默丢包。
 */
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../db'
import { assets, creationMessages, projects } from '../../db/schema'
import { readTextAsset, sha256Hex, writeTextAsset } from '../storage'
import { creationPlanSchema, CreationError, requestKeySchema, type CreationPlan, type CreationRef } from './contract'
import { addAttachmentFromAsset, VALID_ROLES } from './attachments'
import { createSession } from './planning'
import { creationDetail, sessionRow, type CreationListPage } from './store'
import {
  buildReversePack, loadReverseSeed, parseReversePack, planShotsToDraft, remapReversePack,
  serializeReversePack, reverseSeedSchema, REVERSE_PACK_FORMAT, REVERSE_PACK_PURPOSE,
  type ReversePackDoc, type ReversePackRef, type ReverseSeed,
} from './reverse-pack'

function jsonOf(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try { return JSON.parse(raw) as Record<string, unknown> } catch { return null }
}

function planOf(raw: string | null): CreationPlan | null {
  if (!raw) return null
  try { return creationPlanSchema.parse(JSON.parse(raw)) } catch { return null }
}

interface AttachmentRecord { ref: CreationRef }
function attachmentsOf(rows: Array<{ role: string; payload: string | null }>): AttachmentRecord[] {
  const out: AttachmentRecord[] = []
  for (const row of rows) {
    const p = jsonOf(row.payload)
    if (p?.['kind'] === 'attachment' && p['ref'] && typeof p['ref'] === 'object') out.push({ ref: p['ref'] as CreationRef })
  }
  return out
}

/** 最新一条携反推产物的 assistant 消息（纯反推交付形；方案缺失时保存参考包的唯一来源） */
function latestMessageImageAnalysis(rows: Array<{ role: string; payload: string | null }>): CreationPlan['imageAnalysis'] | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.role !== 'assistant') continue
    const p = jsonOf(row.payload)
    const entries = p?.['imageAnalysis']
    if (Array.isArray(entries) && entries.length) return entries as NonNullable<CreationPlan['imageAnalysis']>
  }
  return undefined
}

function latestMessageRefsAnalysis(rows: Array<{ role: string; payload: string | null }>): CreationPlan['refsAnalysis'] | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.role !== 'assistant') continue
    const p = jsonOf(row.payload)
    const entries = p?.['refsAnalysis']
    if (Array.isArray(entries) && entries.length) return entries as NonNullable<CreationPlan['refsAnalysis']>
  }
  return undefined
}

export interface SavedReversePack {
  assetId: number
  created: boolean
  title: string
  kind: 'image' | 'video' | 'mixed'
}

/**
 * 保存当前会话反推结果为参考包资产（去重）：方案存在时取方案内服务端权威产物；
 * 纯图片反推（无方案）取最新 assistant 消息 payload.imageAnalysis。三样产物皆空 → 可见拒绝。
 */
export async function saveReversePack(sessionId: number): Promise<SavedReversePack> {
  const session = await sessionRow(sessionId)
  const rows = await db.select({ role: creationMessages.role, payload: creationMessages.payload })
    .from(creationMessages).where(eq(creationMessages.sessionId, sessionId))
  const plan = planOf(session.plan)
  const attachments = attachmentsOf(rows)
  const imageAnalysis = plan?.imageAnalysis?.length ? plan.imageAnalysis : latestMessageImageAnalysis(rows)
  const messageRefsAnalysis = latestMessageRefsAnalysis(rows)
  const refsSource = plan?.refs?.length
    ? plan.refs.map((r) => ({ assetId: r.assetId, kind: r.kind, role: r.role }))
    : attachments.map((a) => ({ assetId: a.ref.assetId, kind: a.ref.kind, role: a.ref.role }))
  const shipRefs: ReversePackRef[] = refsSource.map((r) => ({ ...r }))
  if (!plan && !imageAnalysis?.length && !messageRefsAnalysis?.length) throw new CreationError('no_reverse_result', '当前会话还没有可保存的反推结果（先反推图片或视频再试）', 422)

  // 资产名只作展示（缺失/已删不阻断保存）
  const names = shipRefs.length
    ? await db.select({ id: assets.id, name: assets.name }).from(assets).where(inArray(assets.id, shipRefs.map((r) => r.assetId)))
    : []
  const nameById = new Map(names.map((n) => [n.id, n.name]))
  const refs = shipRefs.map((r) => ({ ...r, ...(nameById.get(r.assetId) ? { name: nameById.get(r.assetId) } : {}) }))
  const shots = plan ? planShotsToDraft(plan) : []
  const refsAnalysis = plan?.refsAnalysis ?? messageRefsAnalysis ?? []
  const pack = buildReversePack({
    sessionId, projectId: session.projectId, planTitle: plan?.title,
    refs, imageAnalysis: imageAnalysis ?? [], refsAnalysis, shots,
  })
  if (!pack.imageAnalysis.length && !pack.refsAnalysis.length && !pack.shots.length) {
    throw new CreationError('no_reverse_result', '当前会话没有可打包的反推产物', 422)
  }
  const content = serializeReversePack(pack)
  const sha = sha256Hex(new TextEncoder().encode(content))
  const [existing] = await db.select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.projectId, session.projectId), eq(assets.purpose, REVERSE_PACK_PURPOSE), eq(assets.sha256, sha), isNull(assets.deletedAt)))
    .limit(1)
  if (existing) return { assetId: existing.id, created: false, title: pack.title, kind: pack.kind }
  const asset = await writeTextAsset(session.projectId, {
    name: `反推参考包-${pack.title}`.slice(0, 160),
    content,
    purpose: REVERSE_PACK_PURPOSE,
    format: REVERSE_PACK_FORMAT,
    params: {
      packVersion: pack.v, packKind: pack.kind, title: pack.title,
      imageCount: pack.imageAnalysis.length, shotCount: pack.shots.length, refCount: pack.refs.length,
      sourceSessionId: sessionId,
    },
    tags: ['反推参考包', pack.kind],
  })
  return { assetId: asset.id, created: true, title: pack.title, kind: pack.kind }
}

export interface ReversePackListItem {
  assetId: number
  projectId: number
  projectName: string
  purpose: string
  title: string
  kind: 'image' | 'video' | 'mixed'
  imageCount: number
  shotCount: number
  refCount: number
  createdAt: number
  sourceSessionId: number | null
}

/** 列表与总数共用的过滤条件：两处各写一遍迟早漂移成「共 N」和实际条数对不上 */
const reversePackVisible = and(
  eq(assets.purpose, REVERSE_PACK_PURPOSE),
  eq(assets.kind, 'text'),
  isNull(assets.deletedAt),
  isNull(projects.deletedAt),
)

/**
 * 跨项目反推参考包总数（含草稿项目；项目或资产已删则不计）。
 * 只在窗口读一行都没拿到、且 offset>0（跳到区间外，无从带出窗口值）时兜底；正常路径不用它。
 */
async function countReversePacks(): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(assets)
    .innerJoin(projects, eq(assets.projectId, projects.id))
    .where(reversePackVisible)
  return Number(row?.n ?? 0)
}

/**
 * 本页参考包 + 「共多少条」，两者来自同一条语句的同一个读快照（count(*) over () 在 LIMIT 前算完全量）。
 * 分两次读时，夹在中间的删除会让总数比本页多一，界面的「还有更早的」就永远清不掉。
 */
export async function pageReversePacks(page?: CreationListPage): Promise<{ items: ReversePackListItem[]; total: number }> {
  const rows = await db.select({
    assetId: assets.id, projectId: assets.projectId, projectName: projects.name,
    name: assets.name, params: assets.params, createdAt: assets.createdAt,
    totalRows: sql<number>`count(*) over ()`,
  }).from(assets)
    .innerJoin(projects, eq(assets.projectId, projects.id))
    .where(reversePackVisible)
    .orderBy(desc(assets.createdAt))
    .limit(page?.limit ?? 100)
    .offset(page?.offset ?? 0)
  const items: ReversePackListItem[] = rows.map((row) => {
    const p = jsonOf(row.params) ?? {}
    const kind = p['packKind'] === 'video' || p['packKind'] === 'mixed' ? p['packKind'] : 'image'
    return {
      assetId: row.assetId,
      projectId: row.projectId,
      projectName: row.projectName,
      purpose: REVERSE_PACK_PURPOSE,
      title: typeof p['title'] === 'string' ? p['title'] : row.name,
      kind,
      imageCount: typeof p['imageCount'] === 'number' ? p['imageCount'] : 0,
      shotCount: typeof p['shotCount'] === 'number' ? p['shotCount'] : 0,
      refCount: typeof p['refCount'] === 'number' ? p['refCount'] : 0,
      createdAt: row.createdAt,
      sourceSessionId: typeof p['sourceSessionId'] === 'number' ? p['sourceSessionId'] : null,
    }
  })
  // 窗口值逐行带回同一个数，读第一行即可；一行都没拿到时 offset=0 就是确实没有，跳到区间外才回查全量
  const windowed = rows[0]?.totalRows
  const total = windowed === undefined ? ((page?.offset ?? 0) > 0 ? await countReversePacks() : 0) : Number(windowed)
  return { items, total }
}

/** 只取本页行——既有调用方沿用数组契约，总数交给界面用 pageReversePacks 同批读 */
export async function listReversePacks(page?: CreationListPage): Promise<ReversePackListItem[]> {
  return (await pageReversePacks(page)).items
}

const applyPackSchema = z.object({
  packAssetId: z.number().int().positive(),
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
}).strict()

function seedNotice(seed: ReverseSeed): string {
  const parts = [
    seed.doc.refs.length ? `参考素材 ${seed.doc.refs.length} 项` : '',
    seed.doc.imageAnalysis.length ? `图片反推 ${seed.doc.imageAnalysis.length} 张` : '',
    seed.doc.shots.length ? `分镜蓝本 ${seed.doc.shots.length} 镜` : '',
  ].filter(Boolean)
  const skipped = seed.skipped ? `；${seed.skipped} 项原参考素材已不可用，仅保留反推文字结果` : ''
  return `已带入反推参考包「${seed.packTitle}」：${parts.join('、') || '反推文字结果'}${skipped}。可直接在下方补充你的创作要求，再点「生成方案」；带入内容不会重复解析、不额外计费。`
}

/**
 * 从反推参考包开新创作：建 deferred 会话（不自动规划）→ 复制并登记参考 →（可选）已有另一份包则拒绝 →
 * 写种子消息 → 返回完整会话快照。同一 requestKey 重试幂等（createSession 与种子检查双保险）。
 */
export async function applyReversePack(raw: unknown, callerId?: string | null) {
  const input = applyPackSchema.parse(raw)
  const [packAsset] = await db.select()
    .from(assets)
    .where(and(eq(assets.id, input.packAssetId), eq(assets.kind, 'text'), eq(assets.purpose, REVERSE_PACK_PURPOSE), isNull(assets.deletedAt)))
    .limit(1)
  if (!packAsset) throw new CreationError('pack_not_found', '反推参考包不存在或已删除', 404)
  if (!packAsset.relPath) throw new CreationError('pack_invalid', '参考包缺少本地文件，无法应用', 422)
  let pack: ReversePackDoc | null = null
  try { pack = parseReversePack(await readTextAsset(packAsset.id)) } catch { /* 落盘文件缺失/不可读 → 下方可见拒绝 */ }
  if (!pack) throw new CreationError('pack_invalid', '参考包内容损坏或版本不兼容，无法应用', 422)
  // 角色与类型先整体校验，避免复制到一半才因坏包中断
  for (const ref of pack.refs) {
    if (!(VALID_ROLES[ref.kind] ?? []).includes(ref.role)) throw new CreationError('pack_invalid', '参考包内素材用途与类型不匹配', 422)
  }

  const detail = await createSession({ content: input.content, requestKey: input.requestKey, deferPlanning: true }, callerId)
  const sessionId = detail.session.id as number
  const prior = await loadReverseSeed(sessionId)
  if (prior) {
    if (prior.packAssetId !== input.packAssetId) throw new CreationError('session_already_seeded', '该会话已带入另一份反推参考包', 409)
    return creationDetail(sessionId)
  }
  const session = await sessionRow(sessionId)
  if (session.status !== 'draft' || session.plan || session.runId) {
    throw new CreationError('not_draft', '当前会话已开始制作，无法再带入反推参考包', 409)
  }
  const idMap = new Map<number, number>()
  let skipped = 0
  for (const ref of pack.refs) {
    try {
      const attached = await addAttachmentFromAsset(sessionId, ref.assetId, ref.role)
      idMap.set(ref.assetId, attached.assetId)
    } catch (err) {
      if (err instanceof CreationError && ['asset_not_found', 'no_file', 'empty_file', 'too_large'].includes(err.code)) { skipped += 1; continue }
      throw err
    }
  }
  const doc = remapReversePack(pack, idMap)
  const seedRefs: ReverseSeed['refs'] = pack.refs.flatMap((ref) => {
    const to = idMap.get(ref.assetId)
    return to ? [{ assetId: to, sourceAssetId: ref.assetId, kind: ref.kind, role: ref.role, ...(ref.name ? { name: ref.name } : {}) }] : []
  })
  const seed = reverseSeedSchema.parse({
    kind: 'reverse_seed', packAssetId: input.packAssetId, packTitle: pack.title, packKind: pack.kind,
    refs: seedRefs, skipped, doc,
  })
  await db.insert(creationMessages).values({
    sessionId, role: 'system', content: seedNotice(seed), payload: JSON.stringify(seed), createdAt: Date.now(),
  })
  return creationDetail(sessionId)
}
