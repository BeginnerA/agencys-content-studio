import type { GenTask } from '../../../db/schema'

export interface ShotSpec {
  id: string
  image_prompt: string
  duration?: number
  /** 角色名（含别名）列表：命中角色库 → 自动注入 appearance/negative 锚定 */
  characters?: string[]
  /** 场景名（与场景库对齐）：命中 → 注入场景锚定 + 参考图 */
  location?: string
  /** 道具名列表（与道具库对齐）：命中 → 注入道具锚定 + 参考图 */
  props?: string[]
  /** 素材参考图链分类（scene|prop；output_purpose_by_category 按此分派 purpose） */
  category?: string
  /** 场次号（storyboard-ep v7 的 scene）：states「第N场」定位词命中依据；缺失 → 场次档不命中 */
  scene?: number
  /** 时间线/分支标签（如 现实线 / 梦境线）：states「第N集+分支词」双条件档的权威命中依据；缺失时回退镜头文本 */
  branch?: string
  /** 画面主体动作描述（中文，来自分镜 action）：参与 states 分支/状态词文本匹配 */
  action?: string
  /** 画布直通参考图资产 id（前插注入，保序去重；与实体锚定参考共存） */
  ref_asset_ids?: number[]
}

export interface AiImageApprovedPolicy {
  readonly dialogue: boolean
  readonly maxAttempts: number
  readonly unitPrice: number | null
  readonly refReadFailureMessage: string | null
  assertShots(shots: ShotSpec[]): void
  assertRefCapability(shots: ShotSpec[], refCap: 'none' | 'base64'): void
  approvedRefIds(shotId: string): number[]
  promptForShot(shotId: string, fallback: string): string
  rejectParamDrift(): void
  assertCanSubmit(task: Pick<GenTask, 'attempts' | 'taskId' | 'status'>): void
}

export interface AiImagePolicy {
  approved?: AiImageApprovedPolicy
}
