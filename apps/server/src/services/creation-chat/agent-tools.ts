/**
 * 自主 Agent 循环的工具面入口：把已存在的宿主能力登记成 OpenAI 兼容的工具声明，
 * 执行体一律调用既有动作/服务函数，不复制业务逻辑。
 *
 * 本文件只留公共面（契约类型 re-export、自主循环模板快照、只读类工具与调度 switch）；
 * 按职责分出的同域模块：
 *   agent-tools-base.ts      —— 回执契约形状与不含业务判定的小工具
 *   agent-tools-instances.ts —— 在册 AI 配置、生效端点解析与「首次生成用默认实例」准入
 *   agent-tools-exec.ts      —— 落 pipeline_steps 承载幂等的执行层与动作类工具
 */
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, genTasks, type PipelineRun } from '../../db/schema'
import { isBgmBindingRow, loadBgmAsset } from '../compose-config'
import { budgetGuard, BudgetBlockedError, loadBudget } from '../budget'
import { recipeOf, remainingUnpriced } from './recipe'
import { readTextAsset } from '../storage'
import { usageSummary } from '../usage'
import { AGENT_TOOL_NAMES, TEXT_OUTPUT_FORMATS } from './agent-tool-schemas'
import type { Template } from '../../pipeline/types'
import { AGENT_LOOP_KIND } from '../../pipeline/agent-loop-kind'
import { errorText, fail, positiveInt, positiveInts } from './agent-tools-base'
import type { AgentToolCallContext, AgentToolResult } from './agent-tools-base'
import { listCapabilities } from './agent-tools-instances'
import {
  bindBgm,
  compose,
  generateAudio,
  generateImage,
  generateVideo,
  preflightTool,
  runIdempotentTool,
  webSearch,
} from './agent-tools-exec'

export { AGENT_TOOL_SCHEMAS, AGENT_TOOL_NAMES } from './agent-tool-schemas'
export type {
  AgentRunToolCallContext,
  AgentStepAttribution,
  AgentToolCallContext,
  AgentToolResult,
  AgentToolResultError,
} from './agent-tools-base'

/** 自主循环运行使用的合成模板快照：没有预置步骤，动作由模型按工具调用动态驱动 */
export const agentLoopSpec: Template = {
  key: AGENT_LOOP_KIND,
  version: 1,
  name: '自主 Agent 循环',
  genre: 'other',
  inputs: [],
  steps: [],
}

async function listAssets(projectId: number, includeDeleted: boolean): Promise<AgentToolResult> {
  const conds = [eq(assets.projectId, projectId)]
  if (!includeDeleted) conds.push(isNull(assets.deletedAt))
  const rows = await db
    .select()
    .from(assets)
    .where(and(...conds))
    .orderBy(asc(assets.id))
  return {
    ok: true,
    assets: rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      purpose: row.purpose,
      mime: row.mime,
      duration: row.duration,
      run_id: row.runId,
      step_id: row.stepId,
      rel_path: row.relPath,
      deleted_at: row.deletedAt,
      is_bgm_binding_row: isBgmBindingRow(row),
    })),
  }
}

async function costSnapshot(run: PipelineRun): Promise<AgentToolResult> {
  const projectUsage = await usageSummary({ projectId: run.projectId, groupBy: 'kind' })
  const runUsage = await usageSummary({ projectId: run.projectId, runId: run.id, groupBy: 'kind' })
  const guard = await budgetGuard(run.projectId)
  const config = await loadBudget()
  let remaining: string[] = []
  let remainingNote: string | null = null
  try {
    const recipe = recipeOf(run)
    if (recipe) {
      const tasks = await db.select({ kind: genTasks.kind, status: genTasks.status, params: genTasks.params }).from(genTasks).where(eq(genTasks.runId, run.id))
      const musicPending = (await loadBgmAsset(run.id)) === null
      remaining = remainingUnpriced(recipe, tasks, musicPending)
    } else {
      remainingNote = '本 run 非轻松创作批准链，无冻结配方，剩余未计价项为空'
    }
  } catch (error) {
    remainingNote = `剩余未计价读取失败：${errorText(error).message}`
  }
  return {
    ok: true,
    project_usage: projectUsage,
    run_usage: runUsage,
    budget: { guard, config },
    remaining_unpriced: remaining,
    remaining_unpriced_note: remainingNote,
  }
}

async function readTextTool(projectId: number, args: Record<string, unknown>): Promise<AgentToolResult> {
  const assetId = positiveInt(args.asset_id)
  if (!assetId) return fail('bad_arguments', 'asset_id 必须为正整数')
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, assetId), eq(assets.projectId, projectId), isNull(assets.deletedAt)))
    .limit(1)
  const asset = rows[0]
  if (!asset) return fail('asset_not_found', `资产 #${assetId} 不存在、已删除或不属于本项目`)
  if (asset.kind !== 'text') return fail('bad_asset', `资产 #${assetId} 不是文本资产（实际类型 ${asset.kind}）`)
  const content = await readTextAsset(asset.id)
  return { ok: true, asset_id: asset.id, name: asset.name, content }
}

function requirePrompt(args: Record<string, unknown>): string | null {
  const prompt = args.prompt
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : null
}

export async function executeAgentTool(callCtx: AgentToolCallContext, name: string, rawArguments: unknown): Promise<AgentToolResult> {
  let args: Record<string, unknown> = {}
  if (typeof rawArguments === 'string' && rawArguments.trim()) {
    try {
      const parsed = JSON.parse(rawArguments) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fail('bad_arguments', '工具参数必须是 JSON 对象')
      }
      args = parsed as Record<string, unknown>
    } catch {
      return fail('bad_arguments', `工具参数不是有效 JSON 对象：${rawArguments.slice(0, 200)}`)
    }
  } else if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    args = rawArguments as Record<string, unknown>
  }
  if (!AGENT_TOOL_NAMES.includes(name)) {
    return fail('unknown_tool', `未知工具「${name}」；可用工具：${AGENT_TOOL_NAMES.join(' / ')}`)
  }
  const runCtx = callCtx
  try {
    switch (name) {
      case 'list_project_assets':
        return await listAssets(runCtx.run.projectId, args.include_deleted === true)
      case 'cost_snapshot':
        return await costSnapshot(runCtx.run)
      case 'list_capabilities':
        return await listCapabilities()
      case 'web_search':
        return await webSearch(runCtx, args)
      case 'read_text_asset':
        return await readTextTool(runCtx.run.projectId, args)
      case 'preflight':
        return await preflightTool(runCtx.run, args)
      case 'generate_text': {
        const prompt = requirePrompt(args)
        if (!prompt) return fail('bad_arguments', 'prompt 必须为非空字符串')
        const rawFormat = typeof args.output_format === 'string' ? args.output_format.trim() : ''
        if (rawFormat && !(TEXT_OUTPUT_FORMATS as readonly string[]).includes(rawFormat)) {
          return fail('bad_arguments', `output_format 仅支持：${TEXT_OUTPUT_FORMATS.join(' | ')}；收到「${rawFormat}」`)
        }
        const refs = positiveInts(args.reference_asset_ids)
        if (refs.length > 0) {
          // 文本模型只能读文本资产全文：图片/音视频编号传进来会被静默降级成一行占位说明，
          // 模型会误以为「资料里看到了图」——在工具层直接拒绝并指路，不让它拿着空描述继续编
          const rows = await db
            .select({ id: assets.id, kind: assets.kind, name: assets.name })
            .from(assets)
            .where(and(eq(assets.projectId, runCtx.run.projectId), inArray(assets.id, refs), isNull(assets.deletedAt)))
          const byId = new Map(rows.map((row) => [row.id, row]))
          const missing = refs.filter((id) => !byId.has(id))
          if (missing.length > 0) {
            return fail('bad_asset', `参考资产 ${missing.map((id) => `#${id}`).join('、')} 不存在、已删除或不属于本项目`)
          }
          const nonText = rows.filter((row) => row.kind !== 'text')
          if (nonText.length > 0) {
            return fail(
              'bad_asset',
              `generate_text 只能注入文本资产全文；参考资产 ${nonText.map((row) => `#${row.id}（${row.kind}：${row.name}）`).join('、')} 不是文本资产。本轮附件里的图片在你的消息里已直接可见，无需再传；要按现成模板制作请用 run_template。`,
            )
          }
        }
        return await runIdempotentTool(runCtx, 'generate_text', args, 'ai_text', async () => ({
          inputs: refs.length > 0 ? { refs } : {},
          params: {
            prompt_inline: prompt,
            ...(rawFormat ? { output_format: rawFormat } : {}),
            ...(typeof args.output_purpose === 'string' && args.output_purpose.trim() ? { output_purpose: args.output_purpose.trim() } : {}),
          },
        }))
      }
      case 'generate_image':
        return await generateImage(runCtx, args)
      case 'generate_audio':
        return await generateAudio(runCtx, args)
      case 'generate_video':
        return await generateVideo(runCtx, args)
      case 'compose':
        return await compose(runCtx, args)
      case 'bind_bgm':
        return await bindBgm(runCtx, args)
      default:
        return fail('unknown_tool', `未知工具「${name}」`)
    }
  } catch (error) {
    if (error instanceof BudgetBlockedError) throw error
    const info = errorText(error)
    return fail(info.code, info.message)
  }
}
