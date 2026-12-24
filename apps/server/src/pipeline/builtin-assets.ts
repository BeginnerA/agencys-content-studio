import { templateFlags } from './loader'
import { isCreationTemplate } from '../services/creation-chat/retired-easy-templates'

/**
 * 内置资产清单（系统出厂提示词的唯一真源）。
 *
 * 语义：随产品发布、写在出厂 workspace/ 里的资产属于「系统内置」——用户只读，不可修改、不可删除
 * （服务端 routes + loader 据此拒绝，前端据此锁定编辑/删除入口）；用户运行期新建 / 另存为副本 / 画布编辑落盘的资产视为「自定义」，可随意改删。
 *
 * 模板的「是否内置 / 是否轻松创作专用 / 审阅变体」已下沉为各出厂 YAML 顶层的
 * builtin/visibility/review_variant 标记（单一真源在模板文件自身，由 loader.templateFlags 派生）：
 * 新增或下架一份出厂模板只需改该模板自身文件，无需再维护中心清单——这正是本次架构根治的动机。
 * 提示词暂仍以下面的路径集合维护（新增一份出厂提示词时把相对路径同步进来）。
 */

/** 出厂内置提示词相对路径（workspace/prompts/*.md，POSIX 斜杠，共 60 份） */
export const BUILTIN_PROMPT_NAMES: ReadonlySet<string> = new Set<string>([
  'adapt-audit.md',
  'adapt-script.md',
  'adapt-text.md',
  'adapt-video.md',
  'agent-route.md',
  'article-draft.md',
  'canvas-advice.md',
  'chapter-events.md',
  'char-profile.md',
  'compliance-review.md',
  'continuity-extract.md',
  'cover-note.md',
  'cover-talking.md',
  'draft-note.md',
  'draft-talking.md',
  'edit-audit.md',
  'entity-polish.md',
  'eval-consistency.md',
  'event-graph.md',
  'image-analyze.md',
  'image-copy.md',
  'inline-note.md',
  'lines-cast-ep.md',
  'lines-cast.md',
  'lines-timing.md',
  'memory-summary.md',
  'monetize-structure.md',
  'plan-episodes.md',
  'plan-video.md',
  'publish-note.md',
  'quick-script.md',
  'ref-prompts.md',
  'restock-topics.md',
  'review-data.md',
  'roles/compliance.md',
  'roles/editor.md',
  'roles/operator.md',
  'roles/planner.md',
  'roles/producer.md',
  'roles/qc.md',
  'roles/screenwriter.md',
  'roles/storyboard.md',
  'roles/voice.md',
  'script-audit.md',
  'script-ep.md',
  'series-setup.md',
  'set-profile.md',
  'set-ref-prompts.md',
  'split-regex.md',
  'storyboard-ep.md',
  'storyboard-narrative.md',
  'style-extract.md',
  'title-card-bg.md',
  'title-style.md',
  'topic-radar.md',
  'translate-lines.md',
  'translate-text.md',
  'video-analyze.md',
  'video-copy.md',
  'video-storyboard.md',
])

/** 是否系统内置模板（用户不可改删）：真源 = 该出厂 YAML 顶层 `builtin: true` 标记（loader.templateFlags 派生，小写比对覆盖 Windows 不分大小写文件系统绕过）。
 *  loader 内部改用 templateFlags(key).builtin 直接判定以断开循环依赖；此处保留同名导出供 routes 等外部消费方。 */
export function isBuiltinTemplate(key: string): boolean {
  return templateFlags(key).builtin
}

/** 模板来源三值分类：列表筛选、来源徽标与内置保护共用同一归类结果。 */
export type TemplateOrigin = 'conversation' | 'builtin' | 'custom'

/**
 * 模板来源归类（单一真源）：对话内部优先——由 isCreationTemplate 判定（先查历史轻松创作模板名单，
 * 不读盘；未命中再读 YAML 顶层 visibility: conversation 标记），因此已列入名单的模板即使删去 YAML
 * 仍归「对话内部」，不会漂成自定义；其余按出厂 builtin 标记二分为「内置 / 自定义」。
 * 「自定义」包含根本不写 builtin 键的缺省形态；文件缺失或解析失败时 templateFlags 保守返回
 * 全 false，归类为自定义，与展示面的宽松语义一致（真正的解析错误由 loadTemplate 另管）。
 */
export function templateOrigin(key: string): TemplateOrigin {
  if (isCreationTemplate(key)) return 'conversation'
  return templateFlags(key).builtin ? 'builtin' : 'custom'
}

/** 是否系统内置提示词（相对路径统一 POSIX 斜杠 + 去前缀 ./ + 小写后比对；用户不可改删）。
 *  注：调用方应传入由真实落点反推的规范相对路径，不含 . / .. 冗余段（见 routes 层 resolvePromptPath）。*/
export function isBuiltinPrompt(relName: string): boolean {
  const norm = relName.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  return BUILTIN_PROMPT_NAMES.has(norm)
}
