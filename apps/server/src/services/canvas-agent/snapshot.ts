/**
 * 画布现状快照：给 Agent 工具（get_canvas_state）与系统消息共用的结构化事实。
 * 基于 buildCanvasDoc 读模型再压缩成对话可消费的形状，不另查原始行、不复制就绪判定；
 * gen 节点规格字段名与工具参数同名（NodeSpec 原样 camelCase），模型读到的键可直接回填。
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { projects } from '../../db/schema'
import { buildCanvasDoc } from '../creation/doc'
import { isGenSpec, type CanvasDocNode, type NodeKind, type NodeSpec } from '../creation/spec'

export interface AgentAssetView {
  id: number
  kind: string
  name: string
  duration: number | null
}

export interface AgentNodeView {
  id: number
  kind: NodeKind
  title: string
  x: number
  y: number
  seq: number | null
  group_id: number | null
  asset_id: number | null
  asset?: AgentAssetView | null
  gen_kind?: string
  spec?: Record<string, unknown>
  text?: string
  status?: string
  latest_task_id?: number | null
  result_asset_id?: number | null
  error?: string | null
  problems?: string[]
  notes?: string[]
}

export interface AgentCanvasSnapshot {
  canvas: { id: number; name: string }
  project: { id: number; name: string; brief: string | null; genre: string }
  pinned: { aspectRatio: string | null; stylePresetIds: number[] }
  nodes: AgentNodeView[]
  edges: Array<{ id: number; from: number; to: number; port: string }>
  groups: Array<{ id: number; title: string; parent_id: number | null }>
  truncated?: boolean
  total_nodes?: number
}

export interface SnapshotOptions {
  /** 提示词/文本截断长度（工具回执给足，系统消息快照收紧） */
  clip?: number
  /** 最多返回的节点数（按 id 升序取前 N，超出标记 truncated） */
  maxNodes?: number
}

export function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function nodeViewOf(n: CanvasDocNode, clipLen: number): AgentNodeView {
  const out: AgentNodeView = {
    id: n.id,
    kind: n.kind,
    title: n.title,
    x: n.x,
    y: n.y,
    seq: n.seq ?? null,
    group_id: n.groupId ?? null,
    asset_id: n.assetId ?? null,
  }
  if (n.asset) {
    out.asset = {
      id: n.asset.id,
      kind: n.asset.kind,
      name: n.asset.name,
      duration: n.asset.duration,
    }
  }
  if (n.kind === 'gen') {
    const spec = isGenSpec(n.spec) ? (n.spec as NodeSpec) : null
    if (spec) {
      out.gen_kind = spec.genKind
      out.spec = { ...spec, prompt: clipText(spec.prompt ?? '', clipLen) }
    }
    out.status = n.status ?? 'idle'
    out.latest_task_id = n.latestTask?.id ?? null
    out.result_asset_id = n.latestTask?.resultAssetId ?? null
    out.error = n.latestTask?.errorMsg ?? null
  } else if (n.kind === 'text') {
    const raw = (n.spec as { text?: unknown } | null)?.text
    out.text = clipText(typeof raw === 'string' ? raw : '', clipLen)
  } else if (n.spec && typeof n.spec === 'object') {
    out.spec = n.spec as unknown as Record<string, unknown>
  }
  const problems = n.readiness?.problems
  if (problems && problems.length > 0) out.problems = [...problems]
  const notes = n.readiness?.notes
  if (notes && notes.length > 0) out.notes = [...notes]
  return out
}

export async function buildAgentCanvasSnapshot(
  canvasId: number,
  opts: SnapshotOptions = {},
): Promise<AgentCanvasSnapshot | null> {
  const doc = await buildCanvasDoc(canvasId)
  if (!doc) return null
  const clipLen = opts.clip ?? 1500
  const maxNodes = opts.maxNodes ?? 200
  const [project] = await db
    .select({ id: projects.id, name: projects.name, brief: projects.brief, genre: projects.genre })
    .from(projects)
    .where(eq(projects.id, doc.canvas.projectId))
    .limit(1)
  const sorted = [...doc.nodes].sort((a, b) => a.id - b.id)
  return {
    canvas: { id: doc.canvas.id, name: doc.canvas.name },
    project: project ?? { id: doc.canvas.projectId, name: '', brief: null, genre: '' },
    pinned: { aspectRatio: doc.canvas.pinned.aspectRatio, stylePresetIds: doc.canvas.pinned.stylePresetIds },
    nodes: sorted.slice(0, maxNodes).map((n) => nodeViewOf(n, clipLen)),
    ...(sorted.length > maxNodes ? { truncated: true, total_nodes: sorted.length } : {}),
    edges: doc.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, port: e.port })),
    groups: doc.groups.map((g) => ({ id: g.id, title: g.title, parent_id: g.parentId ?? null })),
  }
}
