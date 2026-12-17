/**
 * 自主 Agent 循环命令行入口——手动执行：
 *   cd apps/server && npx tsx scripts/agent-loop-cli.ts --project=<项目编号> --goal="一句目标描述" [--max-steps=1..50，缺省沿用服务默认上限] [--caller=<调用方标识>]
 *   pnpm --filter @acs/server agent:loop -- --project=<项目编号> --goal="一句目标描述" [--max-steps=1..50，缺省沿用服务默认上限] [--caller=<调用方标识>]
 *
 * 只负责解析参数、初始化数据库与逐条打印人话结果；循环、工具调用、预算闸与归属判定全部由
 * 既有服务真源 createAgentLoopRun 执行，不在入口复制任何循环逻辑。
 * 输出包含：终止原因、步数与轮次、每条工具轨迹（工具名、成败、真实返回的资产编号、失败中文原因）、
 * 交付产物、预算是否拦截与终止说明。
 * 退出码：0 = 模型显式交付（delivered）；1 = 循环未交付（步数上限 / 预算拦截 / 模型请求失败）；2 = 参数或项目不合法。
 */
import type { AgentLoopSummary } from '../src/services/creation-chat/agent-loop'
import type { PipelineRun } from '../src/db/schema'

const USAGE = ['用法：npx tsx scripts/agent-loop-cli.ts --project=<项目编号> --goal="一句目标描述" [--max-steps=1..50] [--caller=<调用方标识>]', '示例：npx tsx scripts/agent-loop-cli.ts --project=1 --goal="用项目里的原始音频配一段口播并合成成片" --caller=cli-user'].join('\n')

const TERMINATION_TEXT: Record<string, string> = {
  delivered: '模型显式交付终态产物',
  max_steps: '达到步数上限',
  budget_blocked: '预算闸拦截',
  model_error: '模型请求失败',
}

interface ParsedArgs {
  projectId: number
  goal: string
  maxSteps?: number
  callerId?: string
}

function flagValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`
  const withEq = argv.find((arg) => arg.startsWith(prefix))
  if (withEq !== undefined) return withEq.slice(prefix.length)
  const index = argv.indexOf(`--${name}`)
  if (index >= 0) return argv[index + 1]
  return undefined
}

function parseArgs(argv: string[]): { ok: true; value: ParsedArgs } | { ok: false; message: string } {
  if (argv.includes('--help') || argv.includes('-h')) return { ok: false, message: '帮助' }
  const projectRaw = flagValue(argv, 'project')
  if (!projectRaw) return { ok: false, message: '缺少 --project=<项目编号>' }
  const projectId = Number(projectRaw)
  if (!Number.isInteger(projectId) || projectId <= 0) return { ok: false, message: `--project 需为正整数，收到「${projectRaw}」` }
  const goal = (flagValue(argv, 'goal') ?? '').trim()
  if (!goal) return { ok: false, message: '缺少 --goal="一句目标描述"（目标描述不能为空）' }
  let maxSteps: number | undefined
  const maxStepsRaw = flagValue(argv, 'max-steps')
  if (maxStepsRaw !== undefined) {
    maxSteps = Number(maxStepsRaw)
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 50) {
      return { ok: false, message: `--max-steps 需为 1..50 的整数，收到「${maxStepsRaw}」` }
    }
  }
  const callerRaw = flagValue(argv, 'caller')
  const callerId = callerRaw !== undefined && callerRaw.trim() ? callerRaw.trim() : undefined
  return { ok: true, value: { projectId, goal, maxSteps, callerId } }
}

function assetIdsOfEvent(event: Record<string, unknown>): number[] {
  const raw = Array.isArray(event.asset_ids) ? event.asset_ids : []
  return raw.map(Number).filter((id) => Number.isInteger(id) && id > 0)
}

function printResult(run: PipelineRun, summary: AgentLoopSummary): void {
  console.log('== 自主 Agent 循环 ==')
  console.log(`运行编号：#${run.id} · 状态：${run.status} · 模板键：${run.templateKey} · 链种：${run.chainKind}`)
  console.log(`目标：${summary.goal}`)
  console.log(`终止原因：${summary.termination}（${TERMINATION_TEXT[summary.termination] ?? '未知终止原因'}）`)
  console.log(`步数：${summary.steps}/${summary.max_steps} · 轮次：${summary.rounds} · 模型调用：${summary.model_calls}`)
  console.log('工具轨迹：')
  if (summary.tool_events.length === 0) {
    console.log('  （无工具调用）')
  } else {
    summary.tool_events.forEach((event, index) => {
      const tool = String(event.tool ?? '')
      if (event.ok === true) {
        const ids = assetIdsOfEvent(event)
        const idsText = ids.length > 0 ? `资产编号：${ids.join('、')}` : '无资产编号返回'
        const replay = event.idempotent_replay === true ? '（幂等复放）' : ''
        console.log(`  ${index + 1}. [成功] ${tool} → ${idsText}${replay}`)
      } else {
        const err = (event.error ?? {}) as { code?: unknown; message?: unknown }
        console.log(`  ${index + 1}. [失败] ${tool} → ${String(err.code ?? 'tool_failed')}：${String(err.message ?? '工具执行失败')}`)
      }
    })
  }
  if (summary.delivery) {
    const ids = summary.delivery.asset_ids.join('、')
    console.log(`交付产物：资产编号 ${ids} · ${summary.delivery.summary || '（无交付说明）'}`)
  } else {
    console.log('交付产物：无')
  }
  if (summary.budget_block) {
    console.log(`预算拦截：已拦截（${summary.budget_block.code} @ ${summary.budget_block.where}）· ${summary.budget_block.message}`)
  } else {
    console.log('预算拦截：未触发')
  }
  if (summary.error) console.log(`终止说明：${summary.error}`)
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2))
  if (!parsed.ok) {
    if (parsed.message !== '帮助') console.error(`参数错误：${parsed.message}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  const { initDb } = await import('../src/db')
  const { createAgentLoopRun } = await import('../src/services/creation-chat/agent-loop')
  await initDb()
  let result: { run: PipelineRun; summary: AgentLoopSummary }
  try {
    result = await createAgentLoopRun({
      projectId: parsed.value.projectId,
      goal: parsed.value.goal,
      callerId: parsed.value.callerId,
      maxSteps: parsed.value.maxSteps,
    })
  } catch (error) {
    const err = error as { code?: unknown; message?: unknown; status?: unknown }
    const detail = typeof err?.message === 'string' && err.message ? err.message : String(error)
    console.error(`错误：${detail}`)
    process.exitCode = typeof err?.status === 'number' && err.status >= 400 && err.status < 500 ? 2 : 1
    return
  }
  printResult(result.run, result.summary)
  process.exitCode = result.summary.termination === 'delivered' ? 0 : 1
}

void main()
