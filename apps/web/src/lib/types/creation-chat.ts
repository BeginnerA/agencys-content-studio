// ===== 对话式参考输入：参考素材类型 / 用途 / 附件返回（与 routes/creation-chat.ts 附件入口对齐） =====

export type CreationRefKind = 'image' | 'video' | 'audio'
/** 参考用途：风格 / 首帧 / 主体一致性 / 视频内容解析 / 背景乐 */
export type CreationRefRole =
  'style' | 'first_frame' | 'subject' | 'content' | 'bgm'

/** POST /:id/attachments 返回体（不计费、不触发规划） */
export interface CreationAttachmentResult {
  assetId: number
  kind: CreationRefKind
  role: CreationRefRole
  hash: string
  name: string
  thumbUrl: string | null
}
