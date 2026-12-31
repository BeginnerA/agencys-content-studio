// 自 services/creation.ts 拆分：节点规格常量/类型与解析校验纯函数（导出面冻结）。
// 节点规格的枚举/类型与 parseNodeSpec、safeParseSpec 定义点已迁到中立模块 ../canvas-spec.ts；
// 这里保留同名再导出，创作画布内部与既有消费方的 './spec' 入口不变（不得在本文件重写一份解析规则）。
import { safeParseRaw, type NodeSpec } from '../canvas-spec'

export {
  COMPOSE_FITS,
  EDIT_MODES,
  GEN_KINDS,
  SUBTITLE_MODES,
  parseNodeSpec,
  safeParseSpec,
} from '../canvas-spec'
export type { ComposeFit, EditMode, GenKind, NodeSpec, NodeSpecEdit, SubtitleMode } from '../canvas-spec'

// ---------- 常量与类型 ----------

export const NODE_KINDS = ['asset', 'gen', 'text', 'entity', 'variant', 'run', 'stage3d'] as const
export type NodeKind = (typeof NODE_KINDS)[number]

export const EDGE_PORTS = ['reference', 'first_frame', 'last_frame', 'source', 'prompt', 'video', 'audio', 'text'] as const
export type EdgePort = (typeof EDGE_PORTS)[number]

/** 参考图端口容量（图片 ≤6 / 视频 ≤2 / llm ≤4；镜像 ai_image / ai_video 单镜参考图上限） */
export const REF_CAP: Record<'image' | 'video' | 'llm', number> = { image: 6, video: 2, llm: 4 }

/** LLM 节点 text 端口（素材文本）上限 */
export const LLM_TEXT_CAP = 4

/** 合成节点单端口输入上限（video / audio 各 ≤4） */
export const COMPOSE_CAP = 4

/** kind=text：提示词/文案节点 */
export interface TextSpec {
  text: string
}

/** kind=entity：实体参考直通（characters 行） */
export interface EntitySpec {
  entityId: number
}

/** kind=variant：实体下的单个形象（entity_references 行） */
export interface VariantSpec {
  entityId: number
  referenceId: number
}

/** kind=run：内嵌运行（pipeline_runs 行，须属同项目） */
export interface RunSpec {
  runId: number
}

/** kind=stage3d：项目 3D 导演台舞台节点（stage3d_scenes 行，须属同项目） */
export interface Stage3dSpec {
  stageId: number
}

/** 读模型节点 spec 联合（按 kind 分派解析） */
export type AnyNodeSpec = NodeSpec | TextSpec | EntitySpec | VariantSpec | RunSpec | Stage3dSpec

/** spec 类型守卫：是否 gen 规范（含 genKind 字段） */
export function isGenSpec(s: unknown): s is NodeSpec {
  return !!s && typeof s === 'object' && typeof (s as Record<string, unknown>)['genKind'] === 'string'
}

export interface Viewport {
  x: number
  y: number
  zoom: number
}

export interface AssetLite {
  id: number
  kind: string
  purpose: string | null
  name: string
  mime: string | null
  width: number | null
  height: number | null
  duration: number | null
  prompt: string | null
  urls: { file: string; thumb: string | null }
}

export interface GenTaskLite {
  id: number
  status: string
  attempts: number
  errorMsg: string | null
  taskId: string | null
  resultAssetId: number | null
  createdAt: number
  completedAt: number | null
}

export interface EditCapability {
  inpaint: boolean
  erase: boolean
  outpaint: boolean
}

export interface UpstreamInfo {
  assetId: number | null
  mediaKind: string | null
  /** text 节点：提示词内容 */
  text?: string | null
  /** entity 节点：参考资产 id 集（执行时按 REF_CAP 截断展开） */
  refAssetIds?: number[] | null
  /** entity 节点：背后实体 id（供参考图实体版本溯源） */
  entityId?: number | null
}

export interface InputPlan {
  referenceAssetIds: number[]
  firstFrameAssetId: number | null
  lastFrameAssetId: number | null
  sourceAssetId: number | null
  /** prompt 端口（text 节点内容；非 null 时覆盖 spec.prompt） */
  promptText: string | null
  /** compose 视频输入（边创建序） */
  videoAssetIds: number[]
  /** compose 音频输入（边创建序） */
  audioAssetIds: number[]
  /** text 端口（llm 素材文本，边创建序 ≤4） */
  textInputs: string[]
  /** prompt 端口来源（节点 id + 背后资产 id；内联 text 节点 assetId=null） */
  promptSource: { nodeId: number; assetId: number | null } | null
  /** text 端口素材来源（与 textInputs 同序；节点 id + 背后资产 id） */
  textSources: Array<{ nodeId: number; assetId: number | null }>
  /** 参考图来源实体 id（entity 节点展开去重；供实体版本溯源） */
  entitySources: number[]
  problems: string[]
  /** 宽容提示（实体截断等；不阻断执行） */
  notes: string[]
}

/** 结果画廊条目（最近成功 ≤12） */
export interface CanvasResultItem {
  taskId: number
  assetId: number
  asset: AssetLite | null
  createdAt: number
}

/** 项目钉住：风格预设多选与全局画幅（生成节点缺省继承；节点显式值优先） */
export interface CanvasPinned {
  stylePresetIds: number[]
  aspectRatio: string | null
}

/** entity 节点下的单个形象（entity_references 行 + 对应资产） */
export interface CanvasEntityVariant {
  referenceId: number
  assetId: number
  role: string
  stateKey: string | null
  viewKey: string | null
  enabled: boolean
  asset: AssetLite | null
}

/** entity 节点实体摘要（variants 由 entity_references 派生；refCount 保持 refAssetIds 旧语义） */
export interface CanvasEntityInfo {
  id: number
  name: string
  kind: string
  refCount: number
  asset: AssetLite | null
  variants: CanvasEntityVariant[]
}

/** variant 节点形象摘要（entity_references 行 + 对应资产） */
export interface CanvasVariantInfo {
  entityId: number
  referenceId: number
  role: string
  stateKey: string | null
  viewKey: string | null
  enabled: boolean
  asset: AssetLite | null
}

/** run 节点运行摘要（pipeline_runs + steps 计数） */
export interface CanvasRunInfo {
  id: number
  templateKey: string
  status: string
  startedAt: number | null
  completedAt: number | null
  steps: { succeeded: number; total: number }
}

/** stage3d 节点舞台摘要（stage3d_scenes 行 + 封面资产缩略） */
export interface CanvasStage3dInfo {
  id: number
  projectId: number
  name: string
  actorCount: number
  cameraCount: number
  coverAssetId: number | null
  cover: AssetLite | null
  updatedAt: number
}

export interface CanvasDocNode {
  id: number
  kind: NodeKind
  x: number
  y: number
  title: string
  /** 故事板序号（1 起；null = 未编号） */
  seq?: number | null
  /** 成组归属（canvas_groups.id；null=未成组） */
  groupId?: number | null
  /** asset 节点：引用资产；gen 节点：显示产物（采纳优先）资产（冗余方便前端） */
  assetId: number | null
  asset: AssetLite | null
  /** gen → NodeSpec；text → TextSpec；entity → EntitySpec；variant → VariantSpec；run → RunSpec；stage3d → Stage3dSpec；损坏 → null + specError */
  spec: AnyNodeSpec | null
  specError: string | null
  /** 仅 gen：latestTask?.status ?? 'idle' */
  status: string | null
  latestTask: GenTaskLite | null
  tasks: GenTaskLite[]
  /** 仅 gen：采纳任务 id（null = 未采纳） */
  adoptedTaskId?: number | null
  /** 仅 gen：显示任务 id（采纳优先派生） */
  displayTaskId?: number | null
  /** 仅 gen：显示任务（含产物资产冗余） */
  displayTask?: (GenTaskLite & { asset: AssetLite | null }) | null
  /** 仅 gen：结果画廊（最近成功 ≤12） */
  results?: CanvasResultItem[]
  readiness: { ready: boolean; problems: string[]; notes?: string[] } | null
  editCapability: EditCapability | null
  canRun: boolean | null
  canCancel: boolean | null
  /** 仅 entity */
  entity?: CanvasEntityInfo | null
  /** 仅 variant */
  variant?: CanvasVariantInfo | null
  /** 仅 run */
  run?: CanvasRunInfo | null
  /** 仅 stage3d */
  stage3d?: CanvasStage3dInfo | null
}

export interface CanvasDocEdgeView {
  id: number
  from: number
  to: number
  port: string
}

/** 画布分组视图（成员由节点 groupId 前端派生；空组用存储 x/y 显示） */
export interface CanvasDocGroup {
  id: number
  title: string
  color: string | null
  collapsed: boolean
  x: number
  y: number
  /** 父组 id（null=顶层；前端嵌套渲染/移组菜单依赖） */
  parentId: number | null
}

/** 出现在本画布的集（按出现节点数降序） */
export interface CanvasEpisodeStat {
  episodeId: number
  number: number
  title: string | null
  nodeCount: number
}

/** 画布节点统计（按当前返回的节点集；byKind 覆盖全部节点类型） */
export interface CanvasStats {
  total: number
  byKind: Record<NodeKind, number>
}

export interface CanvasDoc {
  canvas: { id: number; projectId: number; name: string; viewport: Viewport; pinned: CanvasPinned }
  nodes: CanvasDocNode[]
  edges: CanvasDocEdgeView[]
  /** 节点分组（成组/折叠） */
  groups: CanvasDocGroup[]
  /** 出现在本画布的集（不受 episode 过滤影响，计数为全画布口径） */
  episodes: CanvasEpisodeStat[]
  /** 当前返回节点集的类型计数 */
  stats: CanvasStats
}

export interface CanvasListItem {
  id: number
  projectId: number
  name: string
  nodeCount: number
  createdAt: number
  updatedAt: number
  /** 回收站标记（null=正常；非 null=软删时间戳） */
  deletedAt: number | null
  /** 列表封面：该画布最近完成 succeeded 任务的产物缩略（无 → null） */
  cover: AssetLite | null
}

// ---------- 解析与校验（纯函数，供探针直接断言） ----------

/** text spec 结构校验：{ text: string }（空文本属 readiness 语义） */
export function parseTextSpec(raw: unknown): TextSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('text spec 需为对象（{ text }）')
  const o = raw as Record<string, unknown>
  const text = o['text'] === undefined ? '' : o['text']
  if (typeof text !== 'string') throw new Error('spec.text 需为字符串')
  return { text }
}

/** entity spec 结构校验：{ entityId: 正整数 } */
export function parseEntitySpec(raw: unknown): EntitySpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('entity spec 需为对象（{ entityId }）')
  const o = raw as Record<string, unknown>
  const id = Number(o['entityId'])
  if (!Number.isInteger(id) || id <= 0) throw new Error('spec.entityId 需为正整数')
  return { entityId: id }
}

/** run spec 结构校验：{ runId: 正整数 } */
export function parseRunSpec(raw: unknown): RunSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('run spec 需为对象（{ runId }）')
  const o = raw as Record<string, unknown>
  const id = Number(o['runId'])
  if (!Number.isInteger(id) || id <= 0) throw new Error('spec.runId 需为正整数')
  return { runId: id }
}

/** stage3d spec 结构校验：{ stageId: 正整数 } */
export function parseStage3dSpec(raw: unknown): Stage3dSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('stage3d spec 需为对象（{ stageId }）')
  const o = raw as Record<string, unknown>
  const id = Number(o['stageId'])
  if (!Number.isInteger(id) || id <= 0) throw new Error('spec.stageId 需为正整数')
  return { stageId: id }
}

/** variant spec 结构校验：{ entityId: 正整数, referenceId: 正整数 } */
export function parseVariantSpec(raw: unknown): VariantSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('variant spec 需为对象（{ entityId, referenceId }）')
  const o = raw as Record<string, unknown>
  const entityId = Number(o['entityId'])
  const referenceId = Number(o['referenceId'])
  if (!Number.isInteger(entityId) || entityId <= 0) throw new Error('spec.entityId 需为正整数')
  if (!Number.isInteger(referenceId) || referenceId <= 0) throw new Error('spec.referenceId 需为正整数')
  return { entityId, referenceId }
}

/** spec 宽容解析（text / entity / run / variant） */
export function safeParseTextSpec(raw: string | null): { spec: TextSpec | null; error: string | null } {
  return safeParseRaw(raw, parseTextSpec)
}

export function safeParseEntitySpec(raw: string | null): { spec: EntitySpec | null; error: string | null } {
  return safeParseRaw(raw, parseEntitySpec)
}

export function safeParseRunSpec(raw: string | null): { spec: RunSpec | null; error: string | null } {
  return safeParseRaw(raw, parseRunSpec)
}

export function safeParseVariantSpec(raw: string | null): { spec: VariantSpec | null; error: string | null } {
  return safeParseRaw(raw, parseVariantSpec)
}

export function safeParseStage3dSpec(raw: string | null): { spec: Stage3dSpec | null; error: string | null } {
  return safeParseRaw(raw, parseStage3dSpec)
}

/** spec 业务完备性（readiness 用）：结构合法但有缺失 → 问题清单（ hasPromptInput：prompt 端口已供文本 → 空 prompt 不再报） */
export function specProblems(spec: NodeSpec, hasPromptInput = false): string[] {
  const problems: string[] = []
  if (spec.genKind === 'compose') return problems // 输入全部来自连线；缺 video 输入由 planNodeInputs 报
  if (spec.genKind === 'llm') {
    // 指令 = prompt 端口文本 > spec.prompt（LLM 未配置由 preflight 追加）
    if (!spec.prompt.trim() && !hasPromptInput) problems.push('指令为空（填写 prompt 或连接文本节点）')
    return problems
  }
  if (spec.genKind === 'audio') {
    if (!spec.prompt.trim() && !hasPromptInput) problems.push('朗读文本为空（填写 prompt 或连接文本节点）')
    return problems
  }
  if (spec.edit) {
    if (spec.edit.mode === 'inpaint' && !spec.prompt.trim()) problems.push('局部重绘需填写提示词（要画什么）')
    if ((spec.edit.mode === 'inpaint' || spec.edit.mode === 'erase') && !spec.edit.maskAssetId) {
      problems.push('缺少蒙版（请打开蒙版编辑器涂抹后保存）')
    }
  } else if (!spec.prompt.trim() && !hasPromptInput) {
    problems.push('prompt 为空')
  }
  return problems
}

/** viewport 解析：非法 → null（路由 400）；zoom 宽容 clamp [0.1, 10] */
export function parseViewport(raw: unknown): Viewport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const x = o['x']
  const y = o['y']
  const zoom = o['zoom']
  if (typeof x !== 'number' || !Number.isFinite(x)) return null
  if (typeof y !== 'number' || !Number.isFinite(y)) return null
  if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0) return null
  return { x, y, zoom: Math.min(10, Math.max(0.1, zoom)) }
}

/** characters.refAssetIds（JSON 数组）宽容解析：非法 → [] */
export function parseRefIds(raw: string | null): number[] {
  try {
    const arr: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(arr)) return []
    return arr.map(Number).filter((n) => Number.isInteger(n) && n > 0)
  } catch {
    return []
  }
}
