/**
 * run 级合成设置服务（BGM 绑定 + _compose 配置）。
 * - BGM 事实源：assets 行 {projectId, runId, kind='audio', purpose='bgm', deletedAt=null}
 *   （至多 1 条有效——绑定即软删旧行；复制行/上传两类来源）
 * - BGM 默认不走 refs 通道（run 级直查）：任意模板快照版本的 run 可用；产物 params.bgm 记录审计
 *   （ 例外：严格交付下仅当批准方案含 role:'bgm' ref 时按该 assetId 窄口径 opt-in 消费）
 * - _compose：run.input JSON 下划线内部键（transition / transition_duration / bgm_volume / bgm_fade / brand / multi_aspect）
 * - brand：品牌 run 级覆盖（字段级合并到平台/项目层；槽值 null = 清除该槽覆盖回落继承）
 * - SFX：per-shot 音效（purpose='sfx'，params.shotId 为键；每镜 ≤1 条有效；_compose.sfx_volume clamp 0–2）
 * - multi_aspect：多画幅原生渲染（enabled + aspects 1–3 + strategy crop|pad；未启用 → 合成链逐字节不变）
 * - run 状态校验：completed/failed（活跃/取消/其他一律拒绝——与工作台 assertRepairable 同语义）
 */
import { writeFileSync } from 'node:fs'
import { extname } from 'node:path'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../db'
import { assets, pipelineRuns, type Asset, type PipelineRun } from '../db/schema'
import { WorkbenchError } from './shot'
import { mergeBrand, normalizeBrandPatch, type BrandConfig } from './brand-config'
import { isEasyChainRun } from '../pipeline/chain'
import { EASY_CHAIN_REWORK_DENIED_MESSAGE } from './easy-chain-retire'
import {
  absPathOf,
  ensureProjectDirs,
  kindByExt,
  mimeOfExt,
  registerAsset,
  relPathOf,
  sanitizeName,
  sha256Hex,
} from './storage'

/** 转场枚举（对齐 ffmpeg xfade 常用子集） */
export const TRANSITIONS = ['none', 'fade', 'fadeblack', 'slideleft', 'slideright', 'dissolve'] as const

/** 镜头时长返修单镜上限（秒，防御性上界；normalizeComposeConfigPatch 与 shot-duration 契约共用真源） */
export const SHOT_DURATION_MAX_SEC = 600

/** 派生画幅枚举（主画幅之外的常用发布比例） */
export const ASPECTS = ['9:16', '1:1', '4:5', '16:9'] as const
/** 画幅适配策略：crop 居中裁切（不留边）| pad 等比缩放补黑边 */
export const ASPECT_STRATEGIES = ['crop', 'pad'] as const

/**
 * 分镜原生音轨并入形态：off 丢弃（现行为）| mix 与配音混音（压低作底）。整段替换形态不提供——原声与人声同字同句会互压，需先有逐镜时间对齐能力。
 * 生效范围：仅非混剪链（旁白/口播）；对白批准链的原声已经是主轨，设 mix 不产生第二条原声轨。
 * 与混剪态的 keep_clip_audio 同语义不同域：那个键在 run 参数侧（params.keep_clip_audio）且只在混剪态生效，本键在合成配置侧（_compose.live_audio）且只在非混剪态生效。
 */
export const LIVE_AUDIO_MODES = ['off', 'mix'] as const
export type LiveAudioMode = (typeof LIVE_AUDIO_MODES)[number]

/**
 * live_audio 入参规范化（写入入口共用）：非法值响亮拒绝并回显可用档位，
 * 不静默回落 off（回落会让用户以为已生效，实际出货面没变）。状态码走 WorkbenchError 默认 400，与本文件其它枚举校验同形。
 */
export function normalizeLiveAudioMode(raw: unknown): LiveAudioMode {
  if (typeof raw !== 'string' || !(LIVE_AUDIO_MODES as readonly string[]).includes(raw)) {
    throw new WorkbenchError('bad_field', `live_audio 需为 ${LIVE_AUDIO_MODES.join('|')}`)
  }
  return raw as LiveAudioMode
}

/** 多画幅原生渲染配置（_compose.multi_aspect；aspects 去重后 1–3 项） */
export interface MultiAspectConfig {
  enabled: boolean
  aspects: string[]
  strategy: 'crop' | 'pad'
}

/** run 级合成配置（run.input._compose；解析经 readComposeConfig） */
export interface ComposeConfig {
  transition?: string
  transition_duration?: number
  bgm_volume?: number
  bgm_fade?: number
  /** per-shot 音效全局音量（默认 1；clamp 0–2） */
  sfx_volume?: number
  /** 品牌 run 级覆盖（字段级合并到平台/项目层） */
  brand?: BrandConfig
  /** 轻松创作成片是否应用品牌叠加（水印/片头尾/字幕）：缺省/true = 继承平台/项目品牌；
   *  仅 false 时确认卡逐次关闭 → 严格合成分支 brand={}（与 _compose.brand 同级不同键，无碰撞）。 */
  brandApply?: boolean
  /** 轻松创作成片是否烧录硬字幕：缺省/true = 烧录；仅 false 时确认卡逐次关闭 → ffmpeg-merge 不喂字幕滤镜，
   *  但 captions 步骤字幕文件仍照常生成/校验（可单独下载）。与 brandApply 同级不同键（一个管有无字幕、一个管品牌样式）。 */
  subtitleBurn?: boolean
  /** 多画幅原生渲染（合成内多路输出） */
  multi_aspect?: MultiAspectConfig
  /** 分镜原生音轨并入成片：缺省/off = 丢弃（出货面不变）；mix = 逐镜原声压低并入配音轨（对白批准链设 mix 无效，原声已占主轨）。
   *  改后需「重新合成」进入成片（只影响合成期 filter，不动台词与镜头时序）；配置持久在 run 上，重合成沿用。 */
  live_audio?: LiveAudioMode
  /** 镜头时长本地返修覆盖：shotId → 显示时长秒；仅经 compose-input 返修闸写入（草稿直写排除本键，Q1）。
   *  有效段长仍受音频对齐下限约束（短于该镜对齐语音 Σ → 合成期 planVoiceAlignedSegments 回落 Σ，不音画脱节）。 */
  shot_durations?: Record<string, number>
}

/**
 * multi_aspect 入参规范化（写入口共用）：enabled 必为布尔；strategy 缺省 crop、非法拒绝；
 * aspects 去重后逐项校验 ∈ ASPECTS（启用时 1–3 项，未启用允许空）。
 */
export function normalizeMultiAspect(raw: unknown): MultiAspectConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorkbenchError('bad_field', 'multi_aspect 需为对象 { enabled, aspects, strategy }')
  }
  const o = raw as Record<string, unknown>
  if (typeof o.enabled !== 'boolean') throw new WorkbenchError('bad_field', 'multi_aspect.enabled 需为布尔')
  const strategy = o.strategy === undefined ? 'crop' : o.strategy
  if (typeof strategy !== 'string' || !(ASPECT_STRATEGIES as readonly string[]).includes(strategy)) {
    throw new WorkbenchError('bad_field', `multi_aspect.strategy 需为 ${ASPECT_STRATEGIES.join('|')}`)
  }
  if (o.aspects !== undefined && !Array.isArray(o.aspects)) {
    throw new WorkbenchError('bad_field', 'multi_aspect.aspects 需为数组')
  }
  const list = (o.aspects ?? []) as unknown[]
  const aspects: string[] = []
  for (const a of list) {
    if (typeof a !== 'string' || !(ASPECTS as readonly string[]).includes(a)) {
      throw new WorkbenchError('bad_field', `multi_aspect.aspects 含非法画幅（可用：${ASPECTS.join('|')}）`)
    }
    if (!aspects.includes(a)) aspects.push(a)
  }
  if (aspects.length > 3) throw new WorkbenchError('bad_field', 'multi_aspect.aspects 最多 3 项（编码耗时 ×(1+k)）')
  if (o.enabled && aspects.length === 0) throw new WorkbenchError('bad_field', '启用多画幅时 aspects 至少 1 项')
  return { enabled: o.enabled, aspects, strategy: strategy as 'crop' | 'pad' }
}

/** multi_aspect 读取兜底（历史脏数据 / 结构缺失 → null = 不启用，合成链保持现行为） */
export function readMultiAspect(cfg: ComposeConfig): MultiAspectConfig | null {
  const m = cfg.multi_aspect
  if (!m || typeof m !== 'object' || m.enabled !== true) return null
  const aspects = Array.isArray(m.aspects)
    ? m.aspects.filter((a): a is string => typeof a === 'string' && (ASPECTS as readonly string[]).includes(a)).slice(0, 3)
    : []
  if (aspects.length === 0) return null
  return { enabled: true, aspects, strategy: m.strategy === 'pad' ? 'pad' : 'crop' }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** run 可编辑性校验（completed/failed 才可改合成设置） */
async function requireEditableRun(runId: number, denyEasy = false): Promise<PipelineRun> {
  const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  const run = rows[0]
  if (!run) throw new WorkbenchError('not_found', `run ${runId} 不存在`, 404)
  if (denyEasy && isEasyChainRun(run)) throw new WorkbenchError('easy_retired', EASY_CHAIN_REWORK_DENIED_MESSAGE, 410)
  if (run.status === 'running' || run.status === 'queued' || run.status === 'waiting_input') {
    throw new WorkbenchError('run_active', `run 正在执行/排队（${run.status}），请等待收敛后再操作`)
  }
  if (run.status === 'cancelled') {
    throw new WorkbenchError('run_cancelled', 'run 已取消，请走「断点续跑」创建续跑 run')
  }
  if (run.status !== 'completed' && run.status !== 'failed') {
    throw new WorkbenchError('bad_status', `run 状态 ${run.status} 不支持合成设置`)
  }
  return run
}

/**
 * 轻松创作 run 的配乐/音效执行输入随批准方案冻结：工作台「选哪支乐 / 加哪条音效」的写入
 * 在合成期不被读取，必须显式拒绝，否则界面报「已绑定（重新合成后生效）」是假承诺。
 * 判定复用 isEasyChainRun 单一真源（不在此复制「什么算轻松创作 run」）；
 * 音量/淡入淡出等严格合成确实读取的键不在拒绝面内，仍走 updateComposeConfig。
 * 两条文案常量 export 供返修合成输入校验（compose-input-preview）复用：工作台绑定与返修换绑
 * 是同一假承诺面，拒绝文案必须逐字同源，不在返修侧另抄一份字符串。
 */
export const EASY_CHAIN_BGM_MESSAGE = '轻松创作的背景音乐随批准方案冻结：请在对话里把音频挂为参考（批准后生效），或在确认卡改配乐方式；如需逐次调整请用专业链模板'
export const EASY_CHAIN_SFX_MESSAGE = '轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作'
function assertEasyChainMusicWritable(run: PipelineRun, message: string): void {
  if (isEasyChainRun(run)) throw new WorkbenchError('easy_chain_locked', message, 409)
}

/** run.input._compose 解析（损坏/缺省 → {}；ffmpeg-merge 亦复用） */
export function readComposeConfig(inputJson: string | null): ComposeConfig {
  if (!inputJson) return {}
  try {
    const obj = JSON.parse(inputJson) as { _compose?: unknown }
    const c = obj._compose
    if (c && typeof c === 'object' && !Array.isArray(c)) return c as ComposeConfig
    return {}
  } catch {
    return {}
  }
}

/** 当前 BGM 资产（本 run 最新有效行；合成期 ffmpeg-merge 消费） */
export async function loadBgmAsset(runId: number): Promise<Asset | null> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.runId, runId), eq(assets.purpose, 'bgm'), isNull(assets.deletedAt)))
    .orderBy(desc(assets.updatedAt))
    .limit(1)
  return rows[0] ?? null
}

/** 按 id 取有效资产（严格合成期 BGM opt-in 消费；项目/kind/内容摘要已由 assertRecipeSources 核验） */
export async function loadAssetById(assetId: number): Promise<Asset | null> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, assetId), isNull(assets.deletedAt)))
    .limit(1)
  return rows[0] ?? null
}

/** 配置 + BGM 聚合读（GET 两端点共用）；easyChain 透出供前端隐藏轻松创作 run 上不被合成读取的绑定入口 */
export async function getComposeConfig(runId: number): Promise<{ config: ComposeConfig; bgm: Asset | null; easyChain: boolean }> {
  const run = await requireEditableRun(runId)
  const bgm = await loadBgmAsset(runId)
  return { config: readComposeConfig(run.input), bgm, easyChain: isEasyChainRun(run) }
}

/**
 * _compose 配置逐键规范化真源（纯函数，无 DB）：枚举/范围 clamp/结构校验全部收敛于此，
 * 供 updateComposeConfig（草稿直写）与合成输入返修（compose-input）共用，杜绝两套 magic number 漂移。
 * - 白名单外键 → bad_field「未知配置键」（内部键如 _subtitleEdits 无法伪造写入）；
 * - value===null → 删除该键回落缺省（统一清除语义：transition/时长/音量/开关/brand/multi_aspect 同规则）；
 * - brandApply：成片是否应用品牌叠加（与确认卡同一 _compose 键），布尔直存 / null 清除。
 * 抛 WorkbenchError（bad_field），与既有 updateComposeConfig 逐字一致的 code/message。
 */
export function normalizeComposeConfigPatch(base: ComposeConfig, patch: Record<string, unknown>): ComposeConfig {
  const next: ComposeConfig = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete (next as Record<string, unknown>)[key]
      continue
    }
    if (key === 'transition') {
      if (typeof value !== 'string' || !(TRANSITIONS as readonly string[]).includes(value)) {
        throw new WorkbenchError('bad_field', `transition 需为 ${TRANSITIONS.join('|')}`)
      }
      next.transition = value
      continue
    }
    if (key === 'transition_duration' || key === 'bgm_volume' || key === 'bgm_fade' || key === 'sfx_volume') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new WorkbenchError('bad_field', `${key} 需为数字`)
      }
      if (key === 'transition_duration') next.transition_duration = clamp(value, 0.1, 2)
      else if (key === 'bgm_volume') next.bgm_volume = clamp(value, 0, 1)
      else if (key === 'sfx_volume') next.sfx_volume = clamp(value, 0, 2)
      else next.bgm_fade = clamp(value, 0, 2)
      continue
    }
    if (key === 'multi_aspect') {
      next.multi_aspect = normalizeMultiAspect(value)
      continue
    }
    if (key === 'live_audio') {
      next.live_audio = normalizeLiveAudioMode(value)
      continue
    }
    if (key === 'brand') {
      let brandPatch: BrandConfig
      try {
        brandPatch = normalizeBrandPatch(value)
      } catch (err) {
        throw new WorkbenchError('bad_field', (err as Error).message)
      }
      const merged = mergeBrand(next.brand, brandPatch)
      // 槽级清除：patch 显式 null 的槽从 run 覆盖删除（回落继承）
      const raw = value as Record<string, unknown>
      for (const slot of ['subtitle', 'watermark', 'intro', 'outro'] as const) {
        if (raw[slot] === null) delete merged[slot]
      }
      next.brand = Object.keys(merged).length > 0 ? merged : undefined
      continue
    }
    if (key === 'subtitleBurn') {
      // 成片是否烧录硬字幕（与轻松创作确认卡同一 _compose 键、同一 ffmpeg-merge 烧录门）：
      // 布尔直存；null = 清除该键回落缺省（烧录，见函数头统一 null 分支）。改后需「重新合成」进入成片。
      if (typeof value !== 'boolean') {
        throw new WorkbenchError('bad_field', 'subtitleBurn 需为布尔')
      }
      next.subtitleBurn = value
      continue
    }
    if (key === 'brandApply') {
      // 成片是否应用品牌叠加（与 subtitleBurn 同级不同键）：布尔直存；null 清除回落缺省（继承）。
      if (typeof value !== 'boolean') {
        throw new WorkbenchError('bad_field', 'brandApply 需为布尔')
      }
      next.brandApply = value
      continue
    }
    if (key === 'shot_durations') {
      // 镜头时长覆盖：{ shotId: 秒 }；键非空 shotId、值逐项有限正数并封顶到 MAX。整键 null 走函数头统一清除。
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new WorkbenchError('bad_field', 'shot_durations 需为 { shotId: 秒 } 对象')
      }
      const map: Record<string, number> = {}
      for (const [sid, sec] of Object.entries(value as Record<string, unknown>)) {
        const shotKey = typeof sid === 'string' ? sid.trim() : ''
        if (!shotKey) throw new WorkbenchError('bad_field', 'shot_durations 键需为非空 shotId')
        if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) {
          throw new WorkbenchError('bad_field', `shot_durations.${shotKey} 需为有限正数秒`)
        }
        map[shotKey] = Math.min(sec, SHOT_DURATION_MAX_SEC)
      }
      next.shot_durations = map
      continue
    }
    throw new WorkbenchError('bad_field', `未知配置键：${key}`)
  }
  return next
}

/** 配置合并写（字段白名单 + 枚举 + clamp；只动 _compose 键） */
export async function updateComposeConfig(runId: number, patch: Record<string, unknown>): Promise<ComposeConfig> {
  const run = await requireEditableRun(runId, true)
  // Q1：镜头时长覆盖只经受控返修闸（compose-input apply）写入，草稿直写口不放开本键。
  if ('shot_durations' in patch) {
    throw new WorkbenchError('bad_field', 'shot_durations 需经合成返修闸修改，不支持草稿直写')
  }
  const next = normalizeComposeConfigPatch(readComposeConfig(run.input), patch)
  let inputObj: Record<string, unknown>
  try {
    inputObj = JSON.parse(run.input) as Record<string, unknown>
  } catch {
    throw new WorkbenchError('bad_input', 'run.input 不是合法 JSON，无法写入合成配置')
  }
  inputObj['_compose'] = next
  await db
    .update(pipelineRuns)
    .set({ input: JSON.stringify(inputObj), updatedAt: Date.now() })
    .where(eq(pipelineRuns.id, run.id))
  return next
}

/** 软删该 run 全部有效 bgm 行（绑定替换/移除共用） */
async function softDeleteBgmRows(runId: number): Promise<void> {
  const now = Date.now()
  await db
    .update(assets)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(eq(assets.runId, runId), eq(assets.purpose, 'bgm'), isNull(assets.deletedAt)))
}

/**
 * 上传绑定：kind 校验（audio）→ 软删旧行 → sha256 查重（命中复制行 / 未命中落盘 purpose=bgm 子目录）+ 建行。
 * 行属性：runId=本 run、stepId=null、params={source:'upload', original_name}。
 */
export async function bindBgmFromUpload(
  runId: number,
  file: { name: string; data: Uint8Array },
): Promise<Asset> {
  const run = await requireEditableRun(runId)
  assertEasyChainMusicWritable(run, EASY_CHAIN_BGM_MESSAGE)
  const ext = extname(file.name)
  if (kindByExt(ext) !== 'audio') {
    throw new WorkbenchError('bad_kind', `文件类型不符（需音频，得到${ext ? ` ${ext}` : '未知类型'}）`)
  }
  const hash = sha256Hex(file.data)
  await softDeleteBgmRows(run.id)
  const existed = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, run.projectId), eq(assets.sha256, hash), isNull(assets.deletedAt)))
    .limit(1)
  const base = {
    name: file.name,
    mime: mimeOfExt(ext),
    ext: ext.slice(1),
    sha256: hash,
  }
  const params = { source: 'upload', original_name: file.name }
  const src = existed[0]
  if (src && src.relPath) {
    return await bindBgmSlotFromAsset(
      run,
      {
        ...base,
        relPath: src.relPath,
        fileSize: src.fileSize ?? file.data.byteLength,
        duration: src.duration ?? undefined,
      },
      { params, softDeleteExisting: false },
    )
  }
  ensureProjectDirs(run.projectId)
  const fileName = `${Date.now()}-${sanitizeName(file.name)}`
  const relPath = relPathOf(run.projectId, 'bgm', fileName)
  writeFileSync(absPathOf(relPath), file.data)
  return await bindBgmSlotFromAsset(run, { ...base, relPath, fileSize: file.data.byteLength }, { params, softDeleteExisting: false })
}

/**
 * BGM 槽位绑定内核（工作台与自动补乐共用）：先软删本 run 全部有效 bgm 绑定行，
 * 再以源音频资产新建一条绑定行（params.source_asset_id 指回源资产，relPath 复用）。
 * 源资产行本身保持原 purpose/runId/deletedAt，不被改写或软删。
 */
export interface BgmSlotSource {
  id?: number
  name: string
  /** 源资产用途；仅用于拒绝把 binding 行再当源资产绑定 */
  purpose?: string | null
  /** 源资产 params（JSON 文本）；身份判定读取其中 source_asset_id 回指 */
  params?: string | null
  mime?: string | null
  ext?: string | null
  sha256?: string | null
  relPath?: string | null
  fileSize?: number | null
  duration?: number | null
}

/** 是否为某次合成建立的 BGM 绑定行（写入侧拒绝链式绑定的共享判定：purpose=bgm 且带合法 source_asset_id 回指） */
export function isBgmBindingRow(asset: { purpose?: string | null; params?: string | null | Record<string, unknown> }): boolean {
  return asset.purpose === 'bgm' && sourceAssetIdOfParams(asset.params ?? null) !== null
}

/** 链式绑定（绑定行当源资产再绑）的中文拒绝文案（内核与画布预检共用） */
export function bgmBindingRowMessage(asset: { id?: number; name?: string }): string {
  return `资产 #${asset.id ?? asset.name} 是某次合成建立的 BGM 绑定行，不是原始音频资产；请改选项目素材库中的原始音频重新绑定`
}

export interface BindBgmSlotOptions {
  params?: Record<string, unknown>
  softDeleteExisting?: boolean
}

export async function bindBgmSlotFromAsset(
  run: { id: number; projectId: number },
  source: BgmSlotSource,
  options: BindBgmSlotOptions = {},
): Promise<Asset> {
  if (isBgmBindingRow(source)) throw new WorkbenchError('bad_asset', bgmBindingRowMessage(source))
  if (!source.relPath) throw new WorkbenchError('bad_asset', `资产 #${source.id ?? source.name} 无文件（relPath 缺失）`)
  if (options.softDeleteExisting !== false) await softDeleteBgmRows(run.id)
  return await registerAsset(run.projectId, {
    name: source.name,
    kind: 'audio',
    purpose: 'bgm',
    mime: source.mime ?? undefined,
    ext: source.ext ?? undefined,
    sha256: source.sha256 ?? undefined,
    relPath: source.relPath,
    fileSize: source.fileSize ?? undefined,
    duration: source.duration ?? undefined,
    params: options.params ?? { source: 'asset', source_asset_id: source.id ?? null, original_name: source.name },
    runId: run.id,
  })
}

/** 项目音频复制行绑定（relPath 复用；不污染源资产行） */
export async function bindBgmFromAsset(runId: number, assetId: number): Promise<Asset> {
  const run = await requireEditableRun(runId)
  assertEasyChainMusicWritable(run, EASY_CHAIN_BGM_MESSAGE)
  const rows = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1)
  const a = rows[0]
  if (!a) throw new WorkbenchError('bad_asset', `资产 #${assetId} 不存在`)
  if (a.projectId !== run.projectId) throw new WorkbenchError('bad_asset', `资产 #${assetId} 不属于本项目`)
  if (a.deletedAt) throw new WorkbenchError('bad_asset', `资产 #${assetId} 已删除`)
  if (a.kind !== 'audio') throw new WorkbenchError('bad_asset', `资产 #${assetId} 类型不符（需 audio）`)
  if (!a.relPath) throw new WorkbenchError('bad_asset', `资产 #${assetId} 无文件（relPath 缺失）`)
  return await bindBgmSlotFromAsset(run, a)
}

/** 绑定行 params.source_asset_id（合法正整数才返回；非法/缺失返回 null；兼容 JSON 文本与已解析对象） */
function sourceAssetIdOfParams(params: string | null | Record<string, unknown> | undefined): number | null {
  if (!params) return null
  try {
    const p = typeof params === 'string' ? (JSON.parse(params) as Record<string, unknown>) : params
    const sid = p['source_asset_id']
    return typeof sid === 'number' && Number.isSafeInteger(sid) && sid > 0 ? sid : null
  } catch {
    return null
  }
}

/**
 * BGM 身份归一化唯一真源：绑定行沿 params.source_asset_id 解析到主源资产（防历史链递归，带环保护），
 * 非绑定行原样返回自身 id 与行；无有效回指/断链则回退绑定行自身（兼容旧夹具）。
 * diff 比较、目标校验、应用回执的 BGM 身份都经此归一化为源资产域。
 */
export async function resolveBgmSourceRef(row: Asset | null): Promise<{ id: number | null; row: Asset | null }> {
  if (!row) return { id: null, row: null }
  if (!isBgmBindingRow(row)) return { id: row.id, row }
  let current = row
  const seen = new Set<number>()
  while (isBgmBindingRow(current) && !seen.has(current.id)) {
    seen.add(current.id)
    const sid = sourceAssetIdOfParams(current.params)
    if (!sid || sid === current.id) break
    const next = (await db.select().from(assets).where(eq(assets.id, sid)).limit(1))[0]
    if (!next) break
    current = next
  }
  if (!isBgmBindingRow(current) && current.id !== row.id) return { id: current.id, row: current }
  return { id: row.id, row }
}

/** 移除 BGM（软删本 run 全部有效行） */
export async function removeBgm(runId: number): Promise<void> {
  await requireEditableRun(runId)
  await softDeleteBgmRows(runId)
}

// ===== per-shot 音效（SFX；镜像 BGM 先例，params.shotId 为键，每镜 ≤1 条有效） =====

/** 资产 params.shotId（SFX 匹配键，与 ai_image/ai_video 产物口径一致） */
function shotIdOfParams(paramsJson: string | null): string | null {
  if (!paramsJson) return null
  try {
    const p = JSON.parse(paramsJson) as { shotId?: unknown }
    return typeof p.shotId === 'string' && p.shotId ? p.shotId : null
  } catch {
    return null
  }
}

/** shotId 校验（非空字符串；trim 后返回） */
function requireShotId(shotId: string): string {
  const sid = typeof shotId === 'string' ? shotId.trim() : ''
  if (!sid) throw new WorkbenchError('bad_shot', 'shot_id 需为非空字符串')
  return sid
}

/** 本 run 全部有效 SFX 行（id 升序；列表端点与合成期共用） */
async function loadSfxRows(runId: number): Promise<Asset[]> {
  return await db
    .select()
    .from(assets)
    .where(and(eq(assets.runId, runId), eq(assets.purpose, 'sfx'), isNull(assets.deletedAt)))
    .orderBy(asc(assets.id))
}

/** shotId → 当前有效 SFX 资产（每镜 ≤1 条；params.shotId 缺失行防御跳过；合成期 ffmpeg-merge 消费） */
export async function loadSfxAssets(runId: number): Promise<Map<string, Asset>> {
  const map = new Map<string, Asset>()
  for (const a of await loadSfxRows(runId)) {
    const sid = shotIdOfParams(a.params)
    if (sid && !map.has(sid)) map.set(sid, a)
  }
  return map
}

/** SFX 列表（GET 端点；run 状态校验与 BGM 同语义） */
export async function getSfxList(runId: number): Promise<Array<{ shotId: string; asset: Asset }>> {
  await requireEditableRun(runId)
  const items: Array<{ shotId: string; asset: Asset }> = []
  for (const [shotId, asset] of await loadSfxAssets(runId)) items.push({ shotId, asset })
  return items
}

/** 软删该 run 该镜全部有效 SFX 行（绑定替换/移除共用） */
async function softDeleteSfxRows(runId: number, shotId: string): Promise<void> {
  const ids = (await loadSfxRows(runId)).filter((r) => shotIdOfParams(r.params) === shotId).map((r) => r.id)
  if (ids.length === 0) return
  const now = Date.now()
  await db.update(assets).set({ deletedAt: now, updatedAt: now }).where(inArray(assets.id, ids))
}

/**
 * 上传绑定 SFX：kind 校验（audio）→ 软删同镜旧行 → sha256 查重（命中复制行 / 未命中落盘 purpose=sfx 子目录）+ 建行。
 * 行属性：runId=本 run、stepId=null、params={shotId, source:'upload', original_name}。
 */
export async function bindSfxFromUpload(
  runId: number,
  shotId: string,
  file: { name: string; data: Uint8Array },
): Promise<Asset> {
  const run = await requireEditableRun(runId)
  assertEasyChainMusicWritable(run, EASY_CHAIN_SFX_MESSAGE)
  const sid = requireShotId(shotId)
  const ext = extname(file.name)
  if (kindByExt(ext) !== 'audio') {
    throw new WorkbenchError('bad_kind', `文件类型不符（需音频，得到${ext ? ` ${ext}` : '未知类型'}）`)
  }
  const hash = sha256Hex(file.data)
  await softDeleteSfxRows(run.id, sid)
  const existed = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, run.projectId), eq(assets.sha256, hash), isNull(assets.deletedAt)))
    .limit(1)
  const base = {
    name: file.name,
    kind: 'audio' as const,
    purpose: 'sfx',
    mime: mimeOfExt(ext),
    ext: ext.slice(1),
    sha256: hash,
    params: { shotId: sid, source: 'upload', original_name: file.name },
    runId: run.id,
  }
  const src = existed[0]
  if (src && src.relPath) {
    return await registerAsset(run.projectId, {
      ...base,
      relPath: src.relPath,
      fileSize: src.fileSize ?? file.data.byteLength,
      duration: src.duration ?? undefined,
    })
  }
  ensureProjectDirs(run.projectId)
  const fileName = `${Date.now()}-${sanitizeName(file.name)}`
  const relPath = relPathOf(run.projectId, 'sfx', fileName)
  writeFileSync(absPathOf(relPath), file.data)
  return await registerAsset(run.projectId, { ...base, relPath, fileSize: file.data.byteLength })
}

/** 项目音频复制行绑定（relPath 复用；不污染源资产行） */
export async function bindSfxFromAsset(runId: number, shotId: string, assetId: number): Promise<Asset> {
  const run = await requireEditableRun(runId)
  assertEasyChainMusicWritable(run, EASY_CHAIN_SFX_MESSAGE)
  const sid = requireShotId(shotId)
  const rows = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1)
  const a = rows[0]
  if (!a) throw new WorkbenchError('bad_asset', `资产 #${assetId} 不存在`)
  if (a.projectId !== run.projectId) throw new WorkbenchError('bad_asset', `资产 #${assetId} 不属于本项目`)
  if (a.deletedAt) throw new WorkbenchError('bad_asset', `资产 #${assetId} 已删除`)
  if (a.kind !== 'audio') throw new WorkbenchError('bad_asset', `资产 #${assetId} 类型不符（需 audio）`)
  if (!a.relPath) throw new WorkbenchError('bad_asset', `资产 #${assetId} 无文件（relPath 缺失）`)
  await softDeleteSfxRows(run.id, sid)
  return await registerAsset(run.projectId, {
    name: a.name,
    kind: 'audio',
    purpose: 'sfx',
    mime: a.mime ?? undefined,
    ext: a.ext ?? undefined,
    sha256: a.sha256 ?? undefined,
    relPath: a.relPath,
    fileSize: a.fileSize ?? undefined,
    duration: a.duration ?? undefined,
    params: { shotId: sid, source: 'asset', source_asset_id: assetId, original_name: a.name },
    runId: run.id,
  })
}

/** 移除该镜 SFX（软删全部有效行） */
export async function removeSfx(runId: number, shotId: string): Promise<void> {
  await requireEditableRun(runId)
  await softDeleteSfxRows(runId, requireShotId(shotId))
}
