/// <reference types="node" />
/**
 * 画布学习实例 seed · HTTP 工具 + 领域操作 + 真实素材上挂 + 共享类型。
 *
 * 从 seed-learning-canvases.ts 拆分而来：纯 HTTP API 驱动（服务需已启动，默认 http://127.0.0.1:3001），
 * 供 seed 主流程与画布构建器（basic / drama）共同复用。
 *
 * 素材一律走 `seed-learning-media.ts` 的真实通道（网络实拍镜头 / 照片 / 音乐 + 本机中文朗读），
 * 上挂后写入 ffprobe 实测时长与画幅，供合成节点排字幕与锁版；不再生产占位图与静音音轨。
 */
import type { BlobBytes } from './node-body-types'
import { clip, music, photo, shot, srt, voice, type ClipHandle, type MediaMeta, type ShotSpec } from './seed-learning-media'
import { createHash } from 'node:crypto'

const BASE = process.env.CSTUDIO_BASE_URL ?? 'http://127.0.0.1:3001'
const API = `${BASE}/api/v1`
const PROJECT_NAME = '画布学习实例'

/** 重建模式：清空已有画布再按最新脚本铺一遍（快照先留档，避免用户改动直接丢失） */
export const REBUILD = /^(1|true)$/i.test(process.env.ACS_SEED_REBUILD ?? '')

export function log(msg: string): void {
  console.log(`[seed] ${msg}`)
}

// ---------- HTTP 工具 ----------

export async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    /* 保留原始文本用于报错 */
  }
  if (!res.ok) {
    const detail = data?.error?.message ?? text.slice(0, 300)
    throw new Error(`${method} ${path} → ${res.status}：${detail}`)
  }
  return data
}

export async function uploadMedia(projectId: number, filename: string, bytes: Buffer | Uint8Array, mime: string, purpose: string): Promise<number> {
  const fd = new FormData()
  fd.set('purpose', purpose)
  fd.set('file', new Blob([bytes as unknown as BlobBytes], { type: mime }), filename)
  const res = await fetch(`${API}/projects/${projectId}/imports`, { method: 'POST', body: fd })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    /* ignore */
  }
  if (!res.ok || !data?.items?.[0]) {
    throw new Error(`上传素材 ${filename} 失败：${res.status} ${data?.error?.message ?? text.slice(0, 200)}`)
  }
  return data.items[0].id as number
}

export async function uploadEntityRef(entityId: number, filename: string, bytes: Buffer, mime: string): Promise<void> {
  const fd = new FormData()
  fd.set('file', new Blob([bytes as unknown as BlobBytes], { type: mime }), filename)
  const res = await fetch(`${API}/entities/${entityId}/ref-images`, { method: 'POST', body: fd })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`上传实体参考图 ${filename} 失败：${res.status} ${text.slice(0, 200)}`)
  }
}

/**
 * 把已入库的项目资产挂成实体参考图（并集挂接，重复挂接幂等）。
 * 定妆照走真实照片通道：先 photoAsset 入库，再挂到实体上，避免同一张图在库里留两份字节。
 */
export async function attachEntityRefs(entityId: number, refs: Array<MediaRef | number>): Promise<void> {
  const ids = refs.map((r) => (typeof r === 'number' ? r : r.id))
  await api('POST', `/entities/${entityId}/ref-assets`, { asset_ids: ids })
}

/**
 * 资产打标（导入接口不收 tags，落库后补写）：把素材溯源写进标签，
 * 使用者在素材库/画布里能直接看出这张图、这段镜头来自哪个授权站。
 */
export async function tagAsset(assetId: number, tags: string[]): Promise<void> {
  try {
    await api('PATCH', `/assets/${assetId}`, { tags })
  } catch (err) {
    log(`  ⚠️ 资产 #${assetId} 打标失败（不影响画布可用性）：${(err as Error).message}`)
  }
}

// ---------- 领域操作 ----------

export async function ensureProject(): Promise<number> {
  const list = await api('GET', '/projects?status=active')
  const found = (list.items as any[]).find((p) => p.name === PROJECT_NAME)
  if (found) {
    log(`复用项目 #${found.id}（${PROJECT_NAME}）`)
    return found.id as number
  }
  const r = await api('POST', '/projects', {
    name: PROJECT_NAME,
    genre: 'other',
    template_key: 'mengbao-episode',
    brief: '内置 9 个复杂画布示例（含短剧实战、三级与季级四级合成链），素材为真实下载/派生内容，合成链已锁版可直接运行。',
    tags: ['学习', '画布示例'],
  })
  log(`已创建项目 #${r.project.id}（${PROJECT_NAME}）`)
  return r.project.id as number
}

export async function ensureEntity(projectId: number, kind: string, name: string, extra: Record<string, unknown>): Promise<number> {
  const list = await api('GET', `/entities?project_id=${projectId}&kind=${kind}`)
  const found = (list.items as any[]).find((e) => e.name === name)
  if (found) return found.id as number
  const r = await api('POST', '/entities', { kind, name, project_id: projectId, ...extra })
  log(`  已创建实体【${kind}】${name} #${r.entity.id}`)
  return r.entity.id as number
}

export async function ensureCanvas(projectId: number, name: string): Promise<{ id: number; needFill: boolean }> {
  const list = await api('GET', `/projects/${projectId}/canvases`)
  const found = (list.items as any[]).find((c) => c.name === name)
  if (found) {
    const id = found.id as number
    if (REBUILD) await resetCanvas(id)
    const doc = await api('GET', `/canvases/${id}`)
    return { id, needFill: (doc.nodes as any[]).length === 0 }
  }
  const r = await api('POST', `/projects/${projectId}/canvases`, { name })
  return { id: r.canvas.id as number, needFill: true }
}

/**
 * 清空画布（重建用）：先存一份快照留档，再解组、批量删节点（边随节点级联删除）。
 * 顺序上先解组后删节点：解组只清归属、不删成员，反向操作会把成员一起带走。
 */
async function resetCanvas(cid: number): Promise<void> {
  const doc = await api('GET', `/canvases/${cid}`)
  const nodes = (doc.nodes ?? []) as any[]
  const groups = (doc.groups ?? []) as any[]
  if (nodes.length === 0 && groups.length === 0) return
  await snapshot(cid, '重建前留档 · 自动快照')
  for (const g of groups) {
    try {
      await api('DELETE', `/canvases/${cid}/groups/${g.id}`)
    } catch (err) {
      log(`  ⚠️ 画布 #${cid} 解组 #${g.id} 失败：${(err as Error).message}`)
    }
  }
  if (nodes.length > 0) await api('POST', `/canvases/${cid}/nodes/delete`, { ids: nodes.map((x) => x.id) })
  log(`  画布 #${cid} 已清空（原 ${nodes.length} 节点 / ${groups.length} 分组，快照已留档）`)
}

export interface NodeIds {
  [key: string]: number
}

export async function addText(cid: number, x: number, y: number, title: string, text: string): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/nodes`, { kind: 'text', spec: { text }, x, y, title })
  return r.node.id as number
}

export async function addGen(cid: number, x: number, y: number, title: string, spec: Record<string, unknown>): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/nodes`, { kind: 'gen', spec, x, y, title })
  return r.node.id as number
}

export async function addAssetNode(cid: number, x: number, y: number, title: string, asset: number | MediaRef): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/nodes`, { kind: 'asset', assetId: typeof asset === 'number' ? asset : asset.id, x, y, title })
  return r.node.id as number
}

export async function addEntityNode(cid: number, x: number, y: number, title: string, entityId: number): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/nodes`, { kind: 'entity', entityId, x, y, title })
  return r.node.id as number
}

export async function link(cid: number, from: number, to: number, port: string): Promise<void> {
  await api('POST', `/canvases/${cid}/edges`, { from, to, port })
}

export async function setSeq(nodeId: number, seq: number): Promise<void> {
  await api('PATCH', `/nodes/${nodeId}`, { seq })
}

export async function group(cid: number, title: string, color: string, nodeIds?: number[], groupIds?: number[]): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/groups`, { title, color, nodeIds, groupIds })
  return r.group.id as number
}

export async function setViewport(cid: number, zoom: number): Promise<void> {
  await api('PATCH', `/canvases/${cid}`, { viewport: { x: 0, y: 0, zoom } })
}

export async function snapshot(cid: number, label: string): Promise<void> {
  await api('POST', `/canvases/${cid}/snapshots`, { label })
}

// ---------- 真实素材上挂（取字节 → 入库 → 写入实测元数据） ----------

export interface MediaRef {
  id: number
  /** ffprobe 实测时长（秒）；null = 未知（合成执行侧自会 ffprobe 兜底） */
  durationSec: number | null
  width: number | null
  height: number | null
  /** 授权溯源（同时写进资产标签） */
  credit: string
}

const mediaCache = new Map<string, MediaRef>()
const voiceCache = new Map<string, VoiceRef>()

/** 入库 + 打标 + 组装 MediaRef（同一份字节重复上挂走服务端内容去重，天然幂等） */
async function mountMedia(pid: number, key: string, filename: string, bytes: Buffer, mime: string, purpose: string, meta: MediaMeta, credit: string): Promise<MediaRef> {
  const cached = mediaCache.get(key)
  if (cached) return cached
  const id = await uploadMedia(pid, filename, bytes, mime, purpose)
  await tagAsset(id, ['真实素材', credit])
  const ref: MediaRef = { id, durationSec: meta.durationSec, width: meta.width, height: meta.height, credit }
  mediaCache.set(key, ref)
  return ref
}

/** 实拍照片（键同 PHOTO_SOURCES） */
export async function photoAsset(pid: number, key: string, label: string): Promise<MediaRef> {
  const p = await photo(key)
  return mountMedia(pid, `photo:${key}`, `实拍-${label}.jpg`, p.buf, 'image/jpeg', 'source', p.meta, p.credit)
}

/** 实拍镜头（键同 CLIP_SOURCES；shape 决定裁切画幅） */
export async function clipAsset(pid: number, key: string, shape: 'portrait' | 'landscape', seconds: number, label: string): Promise<MediaRef> {
  const c: ClipHandle = await clip(key, shape, seconds)
  return mountMedia(pid, `clip:${key}:${shape}:${seconds}`, `实拍镜头-${label}-${seconds}s.mp4`, c.buf, 'video/mp4', 'source', c.meta, c.credit)
}

/**
 * 镜头位 → 合成链的 video 输入资产（实拍动态素材优先，缺直链时用实拍照片派生的运镜短片）。
 * 缓存键含底图/画幅/时长/运镜方向，同一镜头位重跑 seed 复用同一份字节。
 */
export async function shotAsset(pid: number, spec: ShotSpec): Promise<MediaRef> {
  const s = await shot(spec)
  return mountMedia(pid, `shot:${spec.photo}:${spec.shape}:${spec.seconds}s:${spec.move ?? 'in'}:${spec.label}`, `镜头-${spec.label}-${spec.seconds}s.mp4`, s.buf, 'video/mp4', 'source', s.meta, s.credit)
}

/** 真背景音乐（键同 MUSIC_SOURCES） */
export async function musicAsset(pid: number, key: string, label: string): Promise<MediaRef> {
  const m = await music(key)
  return mountMedia(pid, `music:${key}`, `BGM-${label}.mp3`, m.buf, 'audio/mpeg', 'bgm', m.meta, m.credit)
}

/**
 * 一句台词 → 真实中文朗读资产（键为文本哈希：同句复用，跨画布重跑不重复合成）。
 * 朗读文本即字幕文本，声与字同源，避免两条链各说各话。
 */
export async function voiceAsset(pid: number, text: string, label: string, rate = 0): Promise<VoiceRef> {
  const key = `${createHash('sha256').update(`${text}|${rate}`, 'utf8').digest('hex').slice(0, 12)}`
  const cached = voiceCache.get(key)
  if (cached) return cached
  const v = voice(key, text, rate)
  const id = await uploadMedia(pid, `配音-${label}.wav`, v.buf, 'audio/wav', 'voice')
  await tagAsset(id, ['真实素材', '本机中文朗读（离线）'])
  const ref: VoiceRef = { id, durationSec: v.meta.durationSec, width: null, height: null, credit: '本机中文朗读', text }
  voiceCache.set(key, ref)
  return ref
}

/**
 * 一段合成链 → SRT 字幕资产（cue 数必须等于合成节点的 video 段数，否则执行侧判不符、降级不出字幕）。
 * 时间轴按「镜头时长与朗读时长取大」排布，与 align 模式「第 i 段画面对第 i 段配音」的排段方式一致。
 */
export async function subtitleAsset(pid: number, name: string, segments: Array<{ line: string; clip?: MediaRef | null; voice?: VoiceRef | null }>): Promise<number> {
  const cues = segments.map((s) => ({
    text: s.line,
    sec: Math.max(s.clip?.durationSec ?? 0, s.voice?.durationSec ?? 0) || 3,
  }))
  const buf = Buffer.from(srt(cues), 'utf8')
  return uploadMedia(pid, `字幕-${name}.srt`, buf, 'text/plain', 'subtitle')
}

/**
 * 锁版配对：把合成节点的每个镜头/配音上游钉到真实素材，并给出排好字幕所需的段序数据。
 * 返回 spec.pin 表与段清单，供调用方一次写进 compose spec。
 */
export interface LockPair {
  /** 上游视频生成节点 id */
  videoNode: number
  /** 上游配音生成节点 id（可省：无配音链） */
  audioNode?: number
  clip: MediaRef
  voice?: VoiceRef
  /** 该段字幕文本 */
  line: string
}

export function pinOf(pairs: LockPair[]): Record<string, number> {
  const pin: Record<string, number> = {}
  for (const p of pairs) {
    pin[String(p.videoNode)] = p.clip.id
    if (p.audioNode != null && p.voice) pin[String(p.audioNode)] = p.voice.id
  }
  return pin
}

// ---------- 执行与验收 ----------

/** 合成节点的一步：节点 id + 需要锁版的上游（上游节点 id → 真实素材资产 id） */
export interface ComposeStep {
  node: number
  pin?: Record<string, number>
}

export interface CanvasPlan {
  /** 逐层执行：层内并行、层间必须等终态（上层吃下层的产物） */
  layers: ComposeStep[][]
  /**
   * 允许在 seed 结束时仍未就绪的节点：教学链里「必须先跑上游付费节点」的那些
   * （LLM 产物喂下游、auto 字幕吃真实配音）。不在清单里的未就绪节点一律判为缺陷。
   */
  blocked?: number[]
}

export interface LayerOutcome {
  succeeded: number
  failed: Array<{ nodeId: number; status: string; error: string | null }>
}

/**
 * 锁版落库（重建 pin 用）：读回当前 spec、合并 spec.pin 后整体写回。
 * 走读模型再写，是为了不在此处重复各画布构建期的 spec 字面量（那些字段由构建器负责）。
 */
export async function applyPin(nodeId: number, pin: Record<string, number>, cid: number): Promise<void> {
  const doc = await api('GET', `/canvases/${cid}`)
  const node = (doc.nodes as any[]).find((x) => x.id === nodeId)
  if (!node) throw new Error(`锁版失败：画布 #${cid} 内找不到节点 #${nodeId}`)
  const spec = node.spec ?? {}
  await api('PATCH', `/nodes/${nodeId}`, { spec: { ...spec, pin: { ...(spec.pin ?? {}), ...pin } } })
}

/**
 * 逐层执行合成节点并等待终态（合成走本机 ffmpeg，零外部计费，可安全自跑）。
 * 层级顺序即依赖顺序：上一层的产物是下一层的输入，故必须等终态再跑下一层。
 */
export async function runComposeLayers(cid: number, layers: ComposeStep[][], timeoutMs = 8 * 60_000): Promise<LayerOutcome> {
  const outcome: LayerOutcome = { succeeded: 0, failed: [] }
  for (const layer of layers) {
    const stepByNode = new Map(layer.map((s) => [s.node, s]))
    const ids = [...stepByNode.keys()]
    for (const id of ids) {
      const pin = stepByNode.get(id)!.pin
      if (pin && Object.keys(pin).length > 0) await applyPin(id, pin, cid)
    }
    const r = await api('POST', `/canvases/${cid}/run`, { nodeIds: ids })
    const skipped = (r.skipped ?? []) as Array<{ nodeId: number; problems?: string[] }>
    for (const s of skipped) outcome.failed.push({ nodeId: s.nodeId, status: 'skipped', error: (s.problems ?? []).join('；') || '未就绪' })
    const pending = new Set(ids.filter((id) => !skipped.some((s) => s.nodeId === id)))
    if (pending.size === 0) continue
    const deadline = Date.now() + timeoutMs
    while (pending.size > 0 && Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, 1500))
      const doc = await api('GET', `/canvases/${cid}`)
      for (const node of doc.nodes as any[]) {
        if (!pending.has(node.id)) continue
        const st = node.latestTask?.status as string | undefined
        if (st === 'succeeded') {
          pending.delete(node.id)
          outcome.succeeded += 1
        } else if (st === 'failed' || st === 'cancelled') {
          pending.delete(node.id)
          outcome.failed.push({ nodeId: node.id, status: st, error: node.latestTask?.errorMsg ?? node.latestTask?.error ?? null })
        }
      }
    }
    for (const id of pending) outcome.failed.push({ nodeId: id, status: 'timeout', error: `超过 ${Math.round(timeoutMs / 60000)} 分钟未终态` })
  }
  return outcome
}

export interface CanvasAudit {
  nodes: number
  edges: number
  groups: number
  /** 意外未就绪节点（expected 之外的全部未就绪） */
  unexpected: Array<{ id: number; title: string; problems: string[] }>
  /** 教学链里刻意留给用户先跑上游的节点 */
  expected: Array<{ id: number; title: string; problems: string[] }>
  specErrors: Array<{ id: number; title: string; error: string }>
  /** 已出产物的合成节点数（真实成片落库的直接证据） */
  composed: number
}

/** 画布验收读数：坏 spec、未就绪节点（区分「刻意留白」与「真缺陷」）、已产出合成的节点数 */
export async function auditCanvas(cid: number, expected: number[] = []): Promise<CanvasAudit> {
  const doc = await api('GET', `/canvases/${cid}`)
  const nodes = (doc.nodes ?? []) as any[]
  const expectedSet = new Set(expected)
  const notReady = nodes.filter((x) => x.kind === 'gen' && x.readiness && x.readiness.ready === false).map((x) => ({ id: x.id, title: x.title, problems: x.readiness.problems ?? [] }))
  return {
    nodes: nodes.length,
    edges: (doc.edges ?? []).length,
    groups: (doc.groups ?? []).length,
    unexpected: notReady.filter((x) => !expectedSet.has(x.id)),
    expected: notReady.filter((x) => expectedSet.has(x.id)),
    specErrors: nodes.filter((x) => x.specError).map((x) => ({ id: x.id, title: x.title, error: x.specError })),
    composed: nodes.filter((x) => x.kind === 'gen' && x.spec?.genKind === 'compose' && x.latestTask?.status === 'succeeded' && x.latestTask?.resultAssetId).length,
  }
}

// ---------- 共享类型 ----------

export interface VoiceRef extends MediaRef {
  /** 朗读文本（= 该段字幕文本） */
  text: string
}

export interface Assets {
  projectId: number
  /**
   * 实拍照片，键同 PHOTO_SOURCES（尺寸是 ffprobe 实测值，画幅取向由读数决定，不靠命名猜）。
   * 定妆照进角色实体，场景/道具图进参考图、首尾帧与编辑底图。
   */
  photos: Record<'cafe' | 'counter' | 'dusk' | 'night' | 'camera' | 'cup' | 'woman' | 'man' | 'youth' | 'dessert' | 'notes' | 'friends', MediaRef>
  /** 蒙版（脚本构造，尺寸跟随底图；蒙版是用户在编辑器里涂的区域，无实拍来源） */
  maskImg: number
  /** 真音乐（mp3）：compose spec.bgmAssetId */
  bgm: MediaRef
  /** 真音乐（mp3）：第二首，避免 09 全季与 08 共用同一 BGM */
  bgmAlt: MediaRef
  /** 真音乐（mp3）：第三首。第二首开头 25 秒实测只有 -34.5dB（前奏极轻），
   *  20 秒上下的幕片拿去当唯一音轨会听不见，所以给幕片层用这首开头就饱满的 */
  bgmComic: MediaRef
}

export interface Entities {
  xiaoyang: number
  cafeScene: number
  ale: number
  duskStreet: number
  /** 09 季级实战新增：学徒小宇 */
  xiaoyu: number
}

export { BASE, API, PROJECT_NAME }
