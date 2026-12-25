/**
 * 工作区专用工具声明与参数解析：ask_user / propose_changes / present_result / list_versions / get_version。
 * 与生成类工具（agent-tool-schemas）合起来构成对话工作区的完整工具面；本文件只做声明、标题与参数校验，
 * 落库与挂起由 turn 引擎处理。
 */
import type { ToolSchema } from '../creation-chat/agent-tool-schemas'
import { agentToolTitle } from '../creation-chat/agent-tool-schemas'
import type { CreationVersion } from '../../db/schema'

export const WORKSPACE_TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '向用户提问以补齐会明显影响方向或花费的信息。调用后本轮暂停，等用户回答后自动继续。仅在确实需要用户决定时使用，能从上下文推断的不要问。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '向用户提出的问题（一句简短中文）' },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: '给用户的候选答案（2-5 个简短选项，用户仍可自由输入）',
          },
          allow_free_text: { type: 'boolean', description: '是否允许自由输入，缺省 true' },
        },
        required: ['question', 'options'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_changes',
      description: '修改已有作品前，先提交改动预览：逐镜头写明要改哪个字段、改成什么。用户批准后再执行重做，用户拒绝则调整方案或询问。',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: '一句话说明这次改什么、为什么' },
          changes: {
            type: 'array',
            description: '逐镜头的改动列表（下标从当前版本镜头清单里取 shot_id）',
            items: {
              type: 'object',
              properties: {
                shot_id: { type: 'string', description: '当前版本里的镜头编号' },
                field: { type: 'string', enum: ['image_prompt', 'motion_prompt', 'lines', 'duration'], description: '要修改的字段' },
                to: { type: 'string', description: '改成的新值（lines 用换行分隔多句；duration 为秒数字符串）' },
              },
              required: ['shot_id', 'field', 'to'],
            },
          },
        },
        required: ['reason', 'changes'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'present_result',
      description: '交付本轮成果：提交最终产物资产编号与简短说明，系统据此创建新版本。每轮制作完成时调用一次；asset_ids 只能填本轮工具真实返回过或当前版本已有的资产编号。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '给用户看的一两句自然中文说明：做了什么或改了什么' },
          change_note: { type: 'string', description: '可选：相对上一版本的变更摘要' },
          asset_ids: {
            type: 'array',
            items: { type: 'number' },
            description: '最终产物资产编号（成片/图片/文本等）',
          },
        },
        required: ['summary', 'asset_ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_versions',
      description: '列出当前会话的所有成片版本（版本号、摘要、时间）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_version',
      description: '读取指定版本（缺省为当前版本）的镜头清单与资产信息，修改作品前可先查看。',
      parameters: {
        type: 'object',
        properties: { version_no: { type: 'number', description: '版本号；缺省取当前版本' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_template',
      description:
        '按模板目录里的现成模板启动一次制作（模板真源执行：模板快照、步骤与产物都落成一条独立运行），并等到运行完成、失败或停在人工审阅闸（waiting_input）后返回结果。模板目录见系统消息的「可调度模板目录」，template_key 逐字取自目录，input 的键必须取自该模板声明的输入。input 取值约定：text/select/date 传字符串，int/float 传数字，bool 传布尔，files 传本项目资产编号数组（先 list_project_assets 查看），multi_select 传选项字符串数组；省略的键取模板默认值。用户提供的照片/视频原片要直接拼成片时优先走模板（如 photo-montage 的 photos/clips 填原素材编号），不要把原片当参考另画新画面。',
      parameters: {
        type: 'object',
        properties: {
          template_key: { type: 'string', description: '模板键，逐字取自「可调度模板目录」' },
          input: { type: 'object', description: '模板输入对象：键为模板声明的输入键，值为按类型约定的取值' },
        },
        required: ['template_key'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_run',
      description:
        '继续等待一条模板运行推进：阻塞到完成/失败/停在人工审阅闸（waiting_input）或等待超时后返回当前状态。完成时 asset_ids 是各步骤产物资产编号；停在审阅闸时 gate 给出步骤、提示语与预览产物编号；失败时返回错误原因与步骤列表。上一枚工具返回 status=running（等待超时）时用它接着等。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'number', description: 'run_template 返回的运行编号' },
          timeout_seconds: { type: 'number', description: '最多等待秒数（缺省 180，上限 300）' },
        },
        required: ['run_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'review_run',
      description:
        '对停在人工审阅闸（waiting_input）的模板运行作出审阅决定：approve 批准继续/交付；reject 驳回（可附 note 修改意见，重做或终止取决于模板）。作出决定后会等到下一个稳定点（完成/失败/再次审阅闸或等待超时）再返回。必须先经用户明确同意才能调用，不能代替用户表态。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'number', description: '停在审阅闸的运行编号' },
          decision: { type: 'string', enum: ['approve', 'reject'], description: '审阅决定' },
          note: { type: 'string', description: '可选：审阅意见（驳回时的修改意见）' },
        },
        required: ['run_id', 'decision'],
      },
    },
  },
]

export const WORKSPACE_TOOL_NAMES: string[] = WORKSPACE_TOOL_SCHEMAS.map((t) => t.function.name)

export const WORKSPACE_TOOL_TITLES: Record<string, string> = {
  ask_user: '向你确认',
  propose_changes: '提交改动预览',
  present_result: '交付本轮成果',
  list_versions: '查看历史版本',
  get_version: '查看版本详情',
  run_template: '按模板制作',
  wait_run: '等待模板制作',
  review_run: '审阅确认',
}

export function workspaceToolTitle(name: string): string {
  return WORKSPACE_TOOL_TITLES[name] ?? agentToolTitle(name)
}

function clip(text: string, max = 80): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

/** 工具动作行的参数摘要（给用户看的一句短话，不泄漏完整提示词） */
export function toolBriefOf(name: string, args: Record<string, unknown>): string {
  const shots = Array.isArray(args.shots) ? args.shots.length : 0
  const lines = Array.isArray(args.lines) ? args.lines.length : 0
  switch (name) {
    case 'generate_image':
      return shots ? `${shots} 个镜头` : '生成镜头画面'
    case 'generate_video':
      return shots ? `${shots} 个镜头` : '生成镜头视频'
    case 'generate_audio':
      return lines ? `${lines} 句台词` : '合成配音'
    case 'generate_text':
      return typeof args.prompt === 'string' ? clip(args.prompt, 60) : '生成文本'
    case 'compose':
      return '合并画面、配音与字幕'
    case 'preflight':
      return '校验创作方案'
    case 'bind_bgm':
      return '绑定背景音乐'
    case 'read_text_asset':
      return typeof args.asset_id === 'number' ? `资产 #${args.asset_id}` : '读取文本资产'
    case 'ask_user':
      return typeof args.question === 'string' ? clip(args.question, 80) : '需要你的确认'
    case 'propose_changes':
      return typeof args.reason === 'string' ? clip(args.reason, 80) : '改动预览'
    case 'present_result':
      return typeof args.summary === 'string' ? clip(args.summary, 80) : '交付本轮成果'
    case 'list_versions':
      return '查看历史版本'
    case 'get_version':
      return typeof args.version_no === 'number' ? `v${args.version_no}` : '当前版本'
    case 'run_template':
      return typeof args.template_key === 'string' ? `模板「${args.template_key}」` : '按模板制作'
    case 'wait_run':
      return typeof args.run_id === 'number' ? `运行 #${args.run_id}` : '等待模板制作'
    case 'review_run':
      return args.decision === 'approve' ? '批准' : args.decision === 'reject' ? '驳回' : '审阅决定'
    default:
      return ''
  }
}

export interface AskUserPayload {
  question: string
  options: string[]
  allow_free_text: boolean
}

export function parseAskUserArgs(args: Record<string, unknown>): { ok: true; value: AskUserPayload } | { ok: false; message: string } {
  const question = typeof args.question === 'string' ? args.question.trim() : ''
  if (!question) return { ok: false, message: 'question 必须是非空字符串' }
  if (question.length > 500) return { ok: false, message: 'question 不能超过 500 字' }
  const rawOptions = Array.isArray(args.options) ? args.options : []
  const options = rawOptions
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0)
    .slice(0, 5)
  if (options.length < 2) return { ok: false, message: 'options 至少要给 2 个非空选项' }
  return { ok: true, value: { question, options, allow_free_text: args.allow_free_text !== false } }
}

export const PROPOSAL_FIELDS = ['image_prompt', 'motion_prompt', 'lines', 'duration'] as const
export type ProposalField = (typeof PROPOSAL_FIELDS)[number]

export interface ProposalTarget {
  shot_id: string
  field: ProposalField
  from: string
  to: string
}

export interface ProposalPreview {
  reason: string
  targets: ProposalTarget[]
  notes: string[]
}

function fieldText(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v)).join('\n')
  if (typeof value === 'number') return String(value)
  return typeof value === 'string' ? value : ''
}

/** 对照当前版本 manifest 的镜头清单生成改动 diff；没有当前版本或镜头编号对不上时显式拒绝 */
export function buildProposalPreview(
  currentVersion: CreationVersion | null,
  args: Record<string, unknown>,
): { ok: true; value: ProposalPreview } | { ok: false; message: string } {
  const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
  if (!reason) return { ok: false, message: 'reason 必须是非空字符串' }
  const rawChanges = Array.isArray(args.changes) ? args.changes : []
  if (rawChanges.length === 0) return { ok: false, message: 'changes 不能为空，至少要写明一处改动' }
  if (rawChanges.length > 12) return { ok: false, message: 'changes 一次最多 12 处改动' }
  if (!currentVersion) return { ok: false, message: '当前会话还没有已交付的版本，直接制作即可，不需要提交改动预览' }
  let manifestShots: Array<Record<string, unknown>> = []
  try {
    const manifest = JSON.parse(currentVersion.manifest) as { shots?: unknown }
    if (Array.isArray(manifest?.shots)) manifestShots = manifest.shots.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
  } catch {
    manifestShots = []
  }
  if (!manifestShots.length) return { ok: false, message: '当前版本没有可分镜修改的镜头清单，请直接重新制作' }
  const byId = new Map(manifestShots.map((shot) => [String(shot.id ?? ''), shot]))
  const targets: ProposalTarget[] = []
  const notes: string[] = []
  for (const raw of rawChanges) {
    const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    if (!item) return { ok: false, message: 'changes 里的每一项都必须是对象' }
    const shotId = typeof item.shot_id === 'string' ? item.shot_id.trim() : String(item.shot_id ?? '').trim()
    const field = typeof item.field === 'string' ? item.field : ''
    if (!byId.has(shotId)) {
      return { ok: false, message: `当前版本没有镜头「${shotId}」；可用镜头：${[...byId.keys()].join('、')}` }
    }
    if (!(PROPOSAL_FIELDS as readonly string[]).includes(field)) {
      return { ok: false, message: `field 只支持 ${PROPOSAL_FIELDS.join(' / ')}；收到「${field}」` }
    }
    const to = typeof item.to === 'string' ? item.to.trim() : field === 'duration' && typeof item.to === 'number' ? String(item.to) : ''
    if (!to) return { ok: false, message: `镜头「${shotId}」的「${field}」缺少新值 to` }
    const from = fieldText(byId.get(shotId)?.[field])
    targets.push({ shot_id: shotId, field: field as ProposalField, from, to })
  }
  if (targets.length > 8) notes.push('本次改动较多，重做费用会相应增加，请留意成本估算。')
  return { ok: true, value: { reason, targets, notes } }
}

/** 从挂起载荷里取回已生成的改动目标（校验字段形状，丢弃残缺项） */
export function approvedTargetsOf(pending: Record<string, unknown>): ProposalTarget[] {
  const raw = Array.isArray(pending.targets) ? pending.targets : []
  const out: ProposalTarget[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const shotId = typeof row.shot_id === 'string' ? row.shot_id.trim() : ''
    const field = typeof row.field === 'string' ? row.field : ''
    const to = typeof row.to === 'string' ? row.to.trim() : ''
    if (!shotId || !to || !(PROPOSAL_FIELDS as readonly string[]).includes(field)) continue
    out.push({
      shot_id: shotId,
      field: field as ProposalField,
      from: typeof row.from === 'string' ? row.from : '',
      to,
    })
  }
  return out
}

/**
 * 挂起时给同批剩余工具调用补占位回执：OpenAI 兼容消息链要求 assistant 消息里的每枚 tool_call
 * 都有对应 tool 回执，否则回答后继续请求会因缺失回执被拒；待回答的那枚由 answerTurn 覆盖为真实结果，
 * 其余未执行调用明确告知模型「已暂停，需在续跑后重新调用」。
 */
export function suspendedToolResults(
  toolCalls: Array<{ id: string }>,
  fromIndex: number,
  pendingCallId: string,
  pendingMessage: string,
): Array<Record<string, unknown>> {
  return toolCalls.slice(fromIndex).map((tc) => ({
    role: 'tool',
    tool_call_id: tc.id,
    content: JSON.stringify(
      tc.id === pendingCallId
        ? { ok: false, error: { code: 'awaiting_user', message: pendingMessage }, step_attribution: 'not_created' }
        : { ok: false, error: { code: 'suspended', message: '本轮已暂停等待用户处理，该工具调用未执行；请在续跑后按需重新调用。' }, step_attribution: 'not_created' },
    ),
  }))
}
