/**
 * AI 产物显示名派生（纯函数）：显式标题 → 引用实体名 → 内容片段 → 画布名 → 类型兜底。
 * 生成通道共用同一套规则，资产在资产库与预览器上读起来是人话，而不是时间戳文件名。
 */

const SNIPPET_MAX = 20
const NAME_MAX = 80

/** 内容片段：折叠空白、截断到 max 字并附省略号；空文本返回空串 */
export function nameSnippet(text: string | null | undefined, max = SNIPPET_MAX): string {
  const flat = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
  if (!flat) return ''
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export interface GeneratedAssetNameInput {
  /** 产物类型短标签（图片 / 视频 / 编辑图 / 配音 / 成片 等） */
  kindLabel: string
  /** 兜底编号（画布节点 id / 镜头 id / 步骤序号） */
  fallbackId: string | number
  /** 用户显式命名（画布节点标题 / 步骤标题） */
  title?: string | null
  /** 引用实体名（角色/场景/道具）；多个用顿号连接 */
  entityNames?: readonly string[]
  /** 内容文本（提示词 / 台词 / 指令） */
  text?: string | null
  /** 画布名（合成节点兜底） */
  canvasName?: string | null
}

/** 生成可读显示名（不带扩展名，由调用方按载体追加）：标题 > 实体名 > 内容片段 > 画布名 > 「类型 #编号」 */
export function generatedAssetName(input: GeneratedAssetNameInput): string {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (title) return clipName(title)
  const entities = [...new Set((input.entityNames ?? []).map((n) => n.trim()).filter(Boolean))]
  if (entities.length > 0) return clipName(`${entities.join('、')}-${input.kindLabel}`)
  const snippet = nameSnippet(input.text)
  if (snippet) return clipName(`${snippet}-${input.kindLabel}`)
  const canvas = typeof input.canvasName === 'string' ? input.canvasName.trim() : ''
  if (canvas) return clipName(`${canvas}-${input.kindLabel}`)
  return `${input.kindLabel} #${input.fallbackId}`
}

function clipName(name: string): string {
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX)}…` : name
}
