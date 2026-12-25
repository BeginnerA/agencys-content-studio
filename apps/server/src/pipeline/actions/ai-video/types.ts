export interface VideoShotSpec {
  id: string
  image_prompt: string
  duration?: number
  /** 场景名（与场景库对齐）：命中 → 注入场景参考图（无首帧时） */
  location?: string
  /** 道具名列表（与道具库对齐）：命中 → 注入道具参考图（无首帧时） */
  props?: string[]
  /** 画布/模板直通首帧资产（优先于 gen_frames 索引）；正整数 */
  first_frame_asset_id?: number
  /** 画布/模板直通参考资产（与场景/道具收集合并，保序去重）；正整数 */
  ref_asset_ids?: number[]
}