import { templateFlags } from '../../pipeline/loader'

/** 历史轻松创作模板名单：只减不增；判定不依赖模板文件是否仍在磁盘。 */
export const RETIRED_EASY_TEMPLATE_KEYS = ['easy-video', 'easy-dialogue', 'easy-video-review'] as const

/** 键是否属于历史轻松创作内部模板（纯内存判定，不读盘）。 */
export function isRetiredEasyTemplate(key: string): boolean {
  return (RETIRED_EASY_TEMPLATE_KEYS as readonly string[]).includes(key)
}

/** 对话专用内部模板判定：先查历史轻松创作模板名单（不读盘），未命中再走各模板 YAML 顶层 `visibility: conversation` 标记。
 *  治理可见性阻断（专业选择器/默认模板/路由白名单/启动守卫）一律按此判定，不维护第二份中心键集。 */
export function isCreationTemplate(key: string): boolean {
  return isRetiredEasyTemplate(key) || templateFlags(key).conversationOnly
}
