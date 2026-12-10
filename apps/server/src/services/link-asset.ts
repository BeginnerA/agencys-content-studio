/**
 * 网址资产（kind=link）：只登记外部 URL，不落任何本地文件。
 *
 * 与 URL 抓正文（fetch-source）的分工：本模块不发起网络请求，登记一条链接即可回溯核验；
 * 需要正文时由调用方另走 fetch-source 落成文本资产，网址资产保持无 relPath 的终态。
 * 去重按项目内规范化 URL —— 网址资产没有文件，sha256 去重不可用。
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../db'
import { assets, type Asset } from '../db/schema'

/** URL 长度上限：与主流浏览器地址栏口径一致，超出视为脏数据 */
const MAX_URL_LEN = 2048

/** 展示名截断长度（与 URL 抓正文的命名口径一致） */
const MAX_NAME_LEN = 60

export type LinkAssetErrorCode = 'bad_url' | 'bad_scheme' | 'too_long'

export class LinkAssetError extends Error {
  constructor(
    readonly code: LinkAssetErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'LinkAssetError'
  }
}

/** URL 规范化：必须绝对且是 http(s)；丢弃 hash（scheme 与 host 由 URL 归一为小写） */
export function normalizeLinkUrl(raw: string): { url: string; host: string } {
  const trimmed = raw.trim()
  if (!trimmed) throw new LinkAssetError('bad_url', 'url 需为非空字符串')
  if (trimmed.length > MAX_URL_LEN)
    throw new LinkAssetError('too_long', `url 超过 ${MAX_URL_LEN} 字符上限`)
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new LinkAssetError('bad_url', `url 需为含协议的绝对地址：${trimmed.slice(0, 60)}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new LinkAssetError('bad_scheme', `仅支持 http/https 链接（当前协议 ${parsed.protocol}）`)
  parsed.hash = ''
  return { url: parsed.toString(), host: parsed.hostname }
}

/** 展示名：标题优先、退回域名；剥掉路径分隔符与换行 */
export function linkAssetName(title: string | null | undefined, host: string): string {
  const raw = (title?.trim() || host)
    .slice(0, MAX_NAME_LEN)
    .replace(/[\\/:*?"<>|\r\n]/g, ' ')
    .trim()
  return raw || host
}

/**
 * 登记网址资产。同项目内规范化 URL 相同且未软删 → 复用既有行（created=false），不重复入库。
 * 软删行不参与去重：还原或重新登记同一条 URL 时按新行入库，避免复活回收站里的旧记录。
 */
export async function registerLinkAsset(
  projectId: number,
  data: {
    url: string
    title?: string | null
    stepId?: number
    runId?: number | null
    tags?: string[]
  },
): Promise<{ asset: Asset; created: boolean }> {
  const { url, host } = normalizeLinkUrl(data.url)
  const existing = await db
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.projectId, projectId),
        eq(assets.kind, 'link'),
        isNull(assets.deletedAt),
        // 历史脏行 params 可能不是合法 JSON：json_valid 守卫防炸查询（与资产 tag 过滤同一姿势）
        sql`json_valid(${assets.params}) AND json_extract(${assets.params}, '$.link.url') = ${url}`,
      ),
    )
    .limit(1)
  if (existing[0]) return { asset: existing[0], created: false }

  const now = Date.now()
  const title = data.title?.trim() || null
  const row = await db
    .insert(assets)
    .values({
      projectId,
      stepId: data.stepId,
      runId: data.runId ?? null,
      kind: 'link',
      purpose: 'link',
      name: linkAssetName(title, host),
      params: JSON.stringify({ link: { url, host, title, at: now } }),
      tags: JSON.stringify([...new Set(['link', ...(data.tags ?? [])])]),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return { asset: row[0]!, created: true }
}
