/**
 * 每轮首次进入循环时的上下文装配：系统层（人设 + 工作方式 + 工作区快照）、
 * 项目记忆、历史轮次（用户原文 + 交付摘要）与本轮用户消息（含参考附件）。
 * 工作区快照是结构化的当前事实（项目、当前版本 manifest），不依赖模型的记忆。
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, projects, type Asset, type CreationSession, type CreationTurn, type CreationVersion } from '../../db/schema'
import { assetToVisionDataUri } from '../asset-ref'
import { buildProjectMemoryContext } from '../creation-chat/memory-context'
import { buildTemplateCatalog, renderCatalogForPrompt, UNREFERENCED_INPUT_MARKER } from '../creation-chat/agent/template-catalog'
import { todayStamp } from '../date-stamp'
import { WORKSPACE_TOOL_NAMES } from './workspace-tools'
import { isSettledTurnStatus } from './contract'

/** 模型消息里图片资产的占位 URL：loop_state 只存这把小标记，真实 data URI 在发请求前展开 */
const ASSET_IMAGE_MARKER = /^acs-asset:\/\/(\d+)$/

export function assetImageMarker(assetId: number): string {
  return `acs-asset://${assetId}`
}

/**
 * 把消息里的图片占位展开成缩放后的 data URI，供真正发往模型的请求使用。
 * 返回新数组、不改原消息（loop_state 与挂起状态里始终留着轻量占位）；无占位时原样返回。
 * 单图不可读不阻断本轮：该占位换成文字说明，避免把内部占位 URL 当图片地址发给模型。
 */
export async function expandMessageImages(
  messages: Record<string, unknown>[],
  projectId: number,
  cache?: Map<number, string>,
): Promise<Record<string, unknown>[]> {
  let changed = false
  const out: Record<string, unknown>[] = []
  for (const message of messages) {
    const content = message['content']
    if (!Array.isArray(content)) {
      out.push(message)
      continue
    }
    let partsChanged = false
    const parts: unknown[] = []
    for (const part of content) {
      const url = part && typeof part === 'object' ? (part as { image_url?: { url?: unknown } }).image_url?.url : undefined
      const match = typeof url === 'string' ? ASSET_IMAGE_MARKER.exec(url) : null
      if (!part || typeof part !== 'object' || (part as { type?: unknown }).type !== 'image_url' || !match) {
        parts.push(part)
        continue
      }
      const assetId = Number(match[1])
      try {
        const resolved = await assetToVisionDataUri(assetId, projectId, cache)
        parts.push({ ...(part as Record<string, unknown>), image_url: { url: resolved } })
      } catch {
        parts.push({ type: 'text', text: `（参考图 #${assetId} 无法读取，已省略）` })
      }
      partsChanged = true
    }
    if (partsChanged) changed = true
    out.push(partsChanged ? { ...message, content: parts } : message)
  }
  return changed ? out : messages
}

export const WORKSPACE_PERSONA = [
  '你是「轻松创作助手」：一个可以调用工具的视频创作 Agent。在同一个创作会话里持续帮用户把想法做成成片，并按照用户的反馈迭代修改。',
  '',
  '【工作方式】',
  '- 理解用户目标后直接动手，不要让用户先确认方案。只有信息缺失且会明显影响方向或花费时，才调用 ask_user 提问（给出 2-5 个简短选项）。',
  '- 有现成模板能覆盖用户诉求时，优先用 run_template 按模板制作：模板目录见下方系统消息的「可调度模板目录」，template_key 与 input 键都逐字取自目录。用户已上传照片/视频原片并要直接拼成片时走模板（把原素材编号填进对应输入，如 photo-montage 的 photos/clips），不要把原片当画面参考另画新画面。run_template 会等到运行完成、失败或停在人工审阅闸才返回：completed 用 present_result 交付；failed 向用户说明原因或改道重试；waiting_input（人工审阅闸）本轮会自动挂出审阅卡等用户批准或驳回，决定后系统续跑并把最终结果回给你——你不需要也不能替用户决定；若返回 status=running（等待超时）就继续调用 wait_run，不要直接结束本轮。',
  '- 交付范围按用户要求来：用户只要图片（例如只给了一段画面/照片描述，或说「先出图看看」「确认没问题再继续」）时，只调用 generate_image 出图并用 present_result 交付，到此为止；不要自动写脚本、配旁白、生成视频或合成成片，等用户看过后再按下一句要求推进。只有用户要成片或视频、且没有现成模板可覆盖时，才走生成式制作流程：先用 preflight 校验创作方案，再按需调用 generate_text（写脚本/分镜）、generate_image 或 generate_video（镜头画面）、generate_audio（配音）、compose（合成成片）。每次工具调用都会返回真实结果；失败时阅读原因自行改道或重试，并告诉用户。',
  '- 消息末尾括号里的偏好设置（画幅 / 旁白语言 / 字幕）只是界面参数记录，不代表交付类型，也不代表一定要做视频：只在真正制作对应内容时才采用，不要因为偏好里有旁白或字幕就扩大制作范围，也不要让偏好覆盖用户明确写出的构图或画幅要求。',
  '- 需要最新或外部事实（今天有哪些比赛、球队近况、赛程、新闻、价格等）时，先调用 web_search 查证，再据此作答或填模板输入；查不到来源就如实说明，不要凭记忆编造。用户没点名具体对象（如没说哪场比赛）时，自己用 web_search 查清楚后选一条最相关的推进，不要反问用户。',
  '- 生成类工具优先用默认实例（list_capabilities 里 is_default=true）；首次调用不要指定 provider / model。',
  '- 修改已有作品：先调用 get_version 看清当前镜头清单，再用 propose_changes 提交改动预览（逐镜头写清 旧→新）；用户批准后再重做受影响的部分并重新合成，最后调用 present_result 交付新版本；用户拒绝则调整方案或改用 ask_user 确认。',
  '- 完成制作时调用 present_result 交付：summary 用一两句自然中文说明做了什么或改了什么，asset_ids 只能填本轮工具真实返回过或当前版本已有的资产编号，不得编造。',
  '- 用户只是闲聊、提问或想让你解释时，直接用简短自然的中文回答，不必调用工具，也不要说系统字段或内部术语。',
  '- 金钱纪律：生成类工具会产生费用；拿不准预算时先调用 cost_snapshot 查看。',
  `- 可用工具：${WORKSPACE_TOOL_NAMES.join(' / ')} 以及生成与查询工具。`,
].join('\n')

interface ManifestView {
  primary_asset_id?: number
  assets?: Array<{ id: number; kind: string; name: string; purpose?: string | null }>
  shots?: Array<Record<string, unknown>>
  change_note?: string
}

function parseManifest(raw: string): ManifestView {
  try {
    const parsed = JSON.parse(raw) as ManifestView
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function shotLine(shot: Record<string, unknown>, index: number): string {
  const id = String(shot.id ?? `s${index + 1}`)
  const duration = typeof shot.duration === 'number' ? `${shot.duration}s` : '?'
  const image = typeof shot.image_prompt === 'string' ? clip(shot.image_prompt, 220) : ''
  const motion = typeof shot.motion_prompt === 'string' ? clip(shot.motion_prompt, 160) : ''
  const lines = Array.isArray(shot.lines) ? shot.lines.map((l) => String(l)).filter(Boolean) : []
  const parts = [`镜头 ${id}（${duration}）`, `画面：${image || '（无）'}`]
  if (motion) parts.push(`动态：${motion}`)
  if (lines.length) parts.push(`台词：${clip(lines.join(' / '), 160)}`)
  return `- ${parts.join('；')}`
}

/** 工作区快照：当前版本、镜头清单与资产；无版本时明确注明，让模型从零开始制作 */
export function describeWorkspaceSnapshot(version: CreationVersion | null): string {
  if (!version) return '当前还没有已交付的版本（这是本会话的第一次制作）。'
  const manifest = parseManifest(version.manifest)
  const lines: string[] = [
    `当前版本：v${version.versionNo}（版本编号 ${version.id}）`,
    `版本摘要：${clip(version.summary ?? '（无）', 600)}`,
    ...(version.changeNote ? [`相对上一版的变更：${clip(version.changeNote, 400)}`] : []),
    ...(manifest.primary_asset_id ? [`主产物资产编号：#${manifest.primary_asset_id}`] : []),
    ...(manifest.assets?.length
      ? [`版本资产：${manifest.assets.map((a) => `#${a.id}（${a.kind}，${a.name}）`).join('、')}`]
      : []),
    ...(manifest.shots?.length
      ? ['镜头清单（propose_changes 的 shot_id 取自这里）：', ...manifest.shots.map((shot, i) => shotLine(shot, i))]
      : []),
  ]
  return lines.join('\n')
}

async function loadAttachments(projectId: number, ids: number[]): Promise<Asset[]> {
  if (!ids.length) return []
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), isNull(assets.deletedAt), inArray(assets.id, ids)))
  const order = new Map(ids.map((id, index) => [id, index]))
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
}

export interface BuildTurnMessagesInput {
  session: CreationSession
  projectId: number
  currentVersion: CreationVersion | null
  historyTurns: CreationTurn[]
  content: string
  attachmentIds: number[]
  vision: boolean
}

/** 已收口轮次里没送出去的用户补充话：只从该轮状态快照取，脏数据按「没有」处理，不让历史装配整轮失败 */
function unconsumedPendingNotes(turn: CreationTurn): string[] {
  if (!isSettledTurnStatus(turn.status) || !turn.loopState) return []
  try {
    const parsed = JSON.parse(turn.loopState) as { pendingNotes?: unknown }
    return Array.isArray(parsed.pendingNotes) ? parsed.pendingNotes.map((note) => String(note)).filter(Boolean) : []
  } catch {
    return []
  }
}

export async function buildTurnMessages(input: BuildTurnMessagesInput): Promise<Record<string, unknown>[]> {
  const [project] = await db
    .select({ name: projects.name, brief: projects.brief })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .limit(1)
  const memoryContext = await buildProjectMemoryContext(input.projectId)
  const systemParts = [
    WORKSPACE_PERSONA,
    `【当前工作区】\n项目：${project?.name ?? '未命名'}\n目标：${project?.brief ?? '（未填写）'}\n${describeWorkspaceSnapshot(input.currentVersion)}`,
    `【当前日期】今天是 ${todayStamp()}。用户说「今天」「昨天」「明天」「下周一」这类相对日期时，都按这一天换算成 YYYY-MM-DD 后再填进模板输入。`,
  ]
  const catalog = buildTemplateCatalog()
  if (catalog.length) {
    systemParts.push(
      `【可调度模板目录】用 run_template 制作时 template_key 必须逐字取自下列 key，input 的键必须取自该模板的「输入」声明（未声明的键会被忽略、不会报错，回执的 ignored_keys 会列出被丢弃的键；未写的键取默认值；标了${UNREFERENCED_INPUT_MARKER}的键不要填，它改了成品也不会有任何变化，更不能向用户说已按它调整）：\n${renderCatalogForPrompt(catalog)}`,
    )
  }
  if (memoryContext) systemParts.push(memoryContext)
  const messages: Record<string, unknown>[] = [{ role: 'system', content: systemParts.join('\n\n') }]

  const history = input.historyTurns.slice(-8)
  for (const turn of history) {
    if (turn.status === 'waiting_user') continue
    // 挂起期间说的话先攒在本轮状态上，正常续跑时会随消息链送出；本轮若在送出之前就收口（取消、失败、重启中断），
    // 时间线里用户看得见这句，历史装配就要把它带回下一轮——否则用户问「我刚说的那句加上了吗」只能靠模型猜。
    const stranded = unconsumedPendingNotes(turn)
    const strandedBlock = stranded.length
      ? `\n（用户在等助手处理卡片期间还说了这些，当时没送到助手：${stranded.slice(-4).map((note) => clip(note, 600)).join(' / ')}）`
      : ''
    messages.push({ role: 'user', content: `${clip(turn.userContent, 1200)}${strandedBlock}` })
    const summary = turn.status === 'completed'
      ? turn.summary || '（已交付）'
      : turn.status === 'completed_awaiting_delivery'
        ? `（上一轮成片已产出但交付收尾未完成：${turn.error ?? '未知原因'}）`
        : turn.status === 'failed'
          ? `（上一轮未完成：${turn.error ?? '未知原因'}）`
          : '（上一轮已取消）'
    messages.push({ role: 'assistant', content: clip(summary, 900) })
  }

  const attachments = await loadAttachments(input.projectId, input.attachmentIds)
  const refLines = attachments.map((a) => `#${a.id}（${a.kind}，${a.name}）`)
  const text = refLines.length
    ? `${input.content}\n\n（本轮附带的参考素材：${refLines.join('、')}）`
    : input.content
  const imageAssets = input.vision ? attachments.filter((a) => a.kind === 'image') : []
  if (imageAssets.length) {
    const parts: unknown[] = [{ type: 'text', text }]
    for (const asset of imageAssets) {
      parts.push({ type: 'image_url', image_url: { url: assetImageMarker(asset.id) } })
    }
    messages.push({ role: 'user', content: parts })
  } else {
    messages.push({ role: 'user', content: text })
  }
  return messages
}
