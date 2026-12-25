import { extname } from 'node:path'
import { and, eq, like } from 'drizzle-orm'
import { db } from '../../db'
import { type Asset, creationMessages } from '../../db/schema'
import { importFiles, kindByExt, sha256Hex } from '../storage'
import { CreationError, refSchema, type CreationRef, type CreationRefRole } from './contract'
import { sessionRow } from './store'

// 对话式参考输入：附件上传（复用 imports 落盘链，落到会话所属项目）——新对话工作区的参考素材仍走这一入口。
// 零新表零新列：附件引用以 payload{kind:'attachment',...} 记在 creation_messages，工作区按 assetId 取用参考资产。
// 红线：不计费、不触发规划；类型/大小/内容核验不符一律 CreationError 拒绝，绝不静默忽略。

const IMAGE_MAX = 20 * 1024 * 1024
const VIDEO_MAX = 512 * 1024 * 1024
const AUDIO_MAX = 100 * 1024 * 1024

const ROLE_BY_KIND: Record<string, CreationRefRole> = { image: 'style', video: 'content', audio: 'bgm' }
// 与 web REF_VALID_ROLES 同源，新增取值两端同改（旧版参考绑定端点已退场，仅本模块按 kind 校验用途）
export const VALID_ROLES: Record<string, CreationRefRole[]> = {
  image: ['style', 'first_frame', 'subject'],
  video: ['content'],
  audio: ['bgm'],
}

export interface AttachmentInput {
  name: string
  data: Uint8Array
}

/** 附件登记返回体（上传入口的响应形状，前端 CreationAttachmentResult 对齐） */
export interface AttachmentResult {
  assetId: number
  kind: CreationRef['kind']
  role: CreationRefRole
  hash: string
  name: string
  thumbUrl: string | null
}

function thumbUrlFor(kind: string, assetId: number): string | null {
  return kind === 'image' || kind === 'video' ? `/api/v1/assets/${assetId}/thumb?v=2` : null
}

function sizeCap(kind: string): { max: number; label: string } {
  if (kind === 'image') return { max: IMAGE_MAX, label: '图片' }
  if (kind === 'video') return { max: VIDEO_MAX, label: '视频' }
  if (kind === 'audio') return { max: AUDIO_MAX, label: '音频' }
  return { max: 0, label: kind }
}

/** 落一个附件资产到会话项目并记 attachment 消息（不规划、不计费）。 */
export async function addAttachment(
  sessionId: number,
  file: AttachmentInput,
  requestedRole?: string,
): Promise<AttachmentResult> {
  const session = await sessionRow(sessionId)
  const data = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data)
  if (data.byteLength === 0) throw new CreationError('empty_file', '上传文件为空', 400)
  const kind = kindByExt(extname(file.name))
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') {
    throw new CreationError('bad_kind', '参考仅支持图片 / 视频 / 音频文件', 422)
  }
  const { max, label } = sizeCap(kind)
  if (data.byteLength > max) {
    throw new CreationError('too_large', `${label}参考超过 ${Math.floor(max / 1024 / 1024)}MB 上限`, 422)
  }
  const valid = VALID_ROLES[kind] ?? []
  const role: CreationRefRole = requestedRole && requestedRole !== '' ? (requestedRole as CreationRefRole) : ROLE_BY_KIND[kind] ?? 'style'
  if (!valid.includes(role)) throw new CreationError('bad_role', `${label}参考不支持该用途（可选：${valid.join(' / ')}）`, 422)

  const [asset] = await importFiles(session.projectId, [{ name: file.name, data: new Uint8Array(data) }], { purpose: 'source' })
  const hash = asset!.sha256 ?? sha256Hex(data)
  return registerAttachment(sessionId, asset!, kind, role, hash)
}

/** 把会话项目内的资产登记为参考：同资产已有 attachment 消息则原地更新 payload，否则插入新行（不规划、不计费）。
*  同内容重复登记只改用途不插新行，否则对话流出现多条同图卡片、旧条目沦为幽灵记录。 */
async function registerAttachment(
  sessionId: number,
  asset: Asset,
  kind: CreationRef['kind'],
  role: CreationRefRole,
  hash: string,
): Promise<AttachmentResult> {
  const ref = refSchema.parse({ assetId: asset.id, kind, role, hash })
  const now = Date.now()
  const payload = JSON.stringify({ kind: 'attachment', assetId: asset.id, ref })
  const existing = await db
    .select({ id: creationMessages.id, payload: creationMessages.payload })
    .from(creationMessages)
    .where(and(eq(creationMessages.sessionId, sessionId), like(creationMessages.content, '已上传参考素材：%')))
  const dup = existing.find((m) => {
    try {
      const p = JSON.parse(m.payload ?? '') as { kind?: string; assetId?: number }
      return p.kind === 'attachment' && p.assetId === asset.id
    } catch {
      return false
    }
  })
  if (dup) {
    await db.update(creationMessages).set({ payload }).where(eq(creationMessages.id, dup.id))
  } else {
    await db.insert(creationMessages).values({
      sessionId,
      role: 'user',
      content: `已上传参考素材：${asset.name}`,
      payload,
      requestKey: `att_${asset.id}_${now}`,
      createdAt: now,
    })
  }
  return { assetId: asset.id, kind, role, hash, name: asset.name, thumbUrl: thumbUrlFor(kind, asset.id) }
}
