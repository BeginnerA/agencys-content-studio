/**
 * 探针（自主 Agent 循环命令行入口的真实子进程闭环）——手动执行：
 *   cd apps/server && node --import tsx scripts/probe-agent-loop-cli.ts
 *
 * 走真实入口：异步 spawn 子进程执行 scripts/agent-loop-cli.ts（与用户手动执行同一文件），
 * 父进程在 127.0.0.1 随机端口起离线 HTTP 桩承担外层模型回复与内层生文/生图/配音，
 * 全部 apiConfigs.baseUrl 指向本地桩，零外部出网零付费；隔离临时库与工作区，用完清理。
 *
 * 断言覆盖：只给目标描述即可产出成片；工具轨迹逐条可见（含真实返回资产编号与一次失败的中文原因）；
 * 终止原因、步数、预算拦截可见；_caller 归属与既有链一致；预算闸越线硬终止与参数错误退出码。
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('agent-loop-cli', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_AGENT_LOOP_CLI_KEY = 'probe-offline-secret-key-agent-loop-cli'
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

const SECTION = 'cli'
const SERVER_DIR = join(REPO_ROOT, 'apps', 'server')
const CLI_PATH = join(SERVER_DIR, 'scripts', 'agent-loop-cli.ts')

type ToolCallArg = { id: string; name: string; args?: unknown }
type Reply = {
  content?: string | null
  tool_calls?: ToolCallArg[]
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}
type ChatMessage = { role: string; content?: unknown; tool_calls?: Array<{ id: string; function: { name: string } }> }

const OUTER_TEXT = '这是自主循环生成的口播稿。'
const PROMPT_TEXT = '写一句口播稿'
const VOICE_TEXT = '这是自主循环生成的口播。'
const GOAL = '用项目里的原始音频配一段口播并合成成片'

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text || '{}') as Record<string, unknown>
  } catch {
    return {}
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-agent-loop-cli')
  const checker = makeChecker(log)
  const check = checker.check

  const { initDb, db } = await import('../src/db')
  await initDb()
  const { apiConfigs, assets, pipelineRuns, projects, settings } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { resolveFfmpeg } = await import('../src/services/ffmpeg')
  const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
  const { isBgmBindingRow } = await import('../src/services/compose-config')
  const { saveBudget } = await import('../src/services/budget')
  // 缺省上限取服务真源：CLI 不传 --max-steps 时输出里的那个分母就是它，探针不再抄第二份数值
  const { AGENT_LOOP_DEFAULT_MAX_STEPS } = await import('../src/services/creation-chat/agent-loop')

  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) throw new Error('探针需要可用的 ffmpeg 以生成离线音频夹具')
  const mp3Path = join(tmp, 'fixture.mp3')
  const gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '64k', mp3Path], { timeout: 120_000, windowsHide: true })
  if (gen.status !== 0) throw new Error(`探针生成 mp3 夹具失败：${(gen.stderr ?? '').slice(-200)}`)
  const mp3Bytes = readFileSync(mp3Path)
  const pngPath = join(tmp, 'fixture.png')
  const png = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x240', '-frames:v', '1', '-update', '1', pngPath], { timeout: 120_000, windowsHide: true })
  if (png.status !== 0) throw new Error(`探针生成 png 夹具失败：${(png.stderr ?? '').slice(-200)}`)
  const pngB64 = readFileSync(pngPath).toString('base64')

  /* ---------------- 本地离线 HTTP 桩：子进程经真实网络栈访问 127.0.0.1 ---------------- */
  let outerHandler: (messages: ChatMessage[]) => Reply = () => {
    throw new Error('未设置脚本化外层模型回复')
  }
  let handlerError: string | null = null
  let requests: Array<{ url: string; body: Record<string, unknown> }> = []

  const sendJson = (res: ServerResponse, payload: unknown, status = 200): void => {
    const text = JSON.stringify(payload)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const raw = Buffer.concat(chunks).toString('utf8')
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      const url = req.url ?? ''
      requests.push({ url, body })
      if (url.endsWith('/chat/completions')) {
        if (Array.isArray(body.tools)) {
          const reply = outerHandler((body.messages ?? []) as ChatMessage[])
          const toolCalls = (reply.tool_calls ?? []).map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
          }))
          sendJson(res, {
            choices: [{ message: { content: reply.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
            ...(reply.usage ? { usage: reply.usage } : {}),
          })
          return
        }
        sendJson(res, { choices: [{ message: { content: OUTER_TEXT }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } })
        return
      }
      if (url.endsWith('/images/generations')) {
        sendJson(res, { data: [{ b64_json: pngB64 }] })
        return
      }
      if (url.endsWith('/audio/speech')) {
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': mp3Bytes.byteLength })
        res.end(mp3Bytes)
        return
      }
      sendJson(res, { error: `未预期离线端点：${url}` }, 404)
    } catch (error) {
      handlerError = (error as Error).message
      if (!res.headersSent) sendJson(res, { error: handlerError }, 500)
      else res.end()
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address() as { port: number }
  const stubBase = `http://127.0.0.1:${address.port}/offline`

  const resetStub = (): void => {
    requests = []
    handlerError = null
  }
  const outerRequests = () => requests.filter((r) => Array.isArray(r.body.tools))
  const innerChatRequests = () => requests.filter((r) => r.url.endsWith('/chat/completions') && !Array.isArray(r.body.tools))
  const imageRequests = () => requests.filter((r) => r.url.endsWith('/images/generations'))
  const speechRequests = () => requests.filter((r) => r.url.endsWith('/audio/speech'))

  /* ---------------- 夹具与公共辅助 ---------------- */
  const seedEndpoints = async (): Promise<void> => {
    await db.delete(apiConfigs)
    const t = Date.now()
    const insert = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: unknown; pricing?: string; isDefault?: number }): Promise<void> => {
      await db.insert(apiConfigs).values({
        name: v.name,
        providerKey: v.providerKey,
        serviceType: v.serviceType,
        apiKeyRef: 'env:PROBE_AGENT_LOOP_CLI_KEY',
        baseUrl: stubBase,
        model: v.model,
        extra: JSON.stringify(v.extra ?? {}),
        pricing: v.pricing ?? '{}',
        isActive: 1,
        isDefault: v.isDefault ?? 0,
        priority: 0,
        createdAt: t,
        updatedAt: t,
      })
    }
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}', isDefault: 1 })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}', isDefault: 1 })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}', isDefault: 1 })
  }

  const mkProject = async (name: string): Promise<number> => {
    const t = Date.now()
    const rows = await db
      .insert(projects)
      .values({
        name,
        brief: 'b',
        genre: 'other',
        templateKey: 'easy-video',
        status: 'draft',
        settings: JSON.stringify({ audio: { voice: 'alloy' } }),
        tags: '[]',
        createdAt: t,
        updatedAt: t,
      })
      .returning()
    return rows[0]!.id
  }

  const seedSourceAudio = async (projectId: number, name = 'source-track.mp3'): Promise<number> => {
    const rel = relPathOf(projectId, 'audio', name)
    mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
    writeFileSync(absPathOf(rel), mp3Bytes)
    const asset = await registerAsset(projectId, {
      name,
      kind: 'audio',
      purpose: 'source',
      relPath: rel,
      ext: 'mp3',
      mime: 'audio/mpeg',
      fileSize: mp3Bytes.byteLength,
      duration: 1,
      tags: [],
      params: {},
    })
    return asset.id
  }

  const tool = (name: string, args?: unknown, id?: string): ToolCallArg => ({ id: id ?? `call_${name}_${Math.random().toString(36).slice(2, 8)}`, name, args })

  const toolResults = (messages: ChatMessage[]): Array<{ name: string; result: Record<string, unknown> }> => {
    const names = new Map<string, string>()
    for (const m of messages) {
      for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function.name)
    }
    const out: Array<{ name: string; result: Record<string, unknown> }> = []
    for (const m of messages) {
      if (m.role !== 'tool') continue
      const id = (m as unknown as { tool_call_id?: string }).tool_call_id ?? ''
      try {
        out.push({ name: names.get(id) ?? '', result: JSON.parse(String(m.content)) as Record<string, unknown> })
      } catch {
        out.push({ name: names.get(id) ?? '', result: { parse_error: true } })
      }
    }
    return out
  }
  const lastResult = (messages: ChatMessage[], name: string): Record<string, unknown> | undefined =>
    toolResults(messages)
      .filter((r) => r.name === name)
      .pop()?.result
  const assetIdsOf = (result: Record<string, unknown> | undefined): number[] => {
    const ids = Array.isArray(result?.asset_ids) ? result!.asset_ids : []
    return ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
  }

  const runCli = (args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
        cwd: SERVER_DIR,
        env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk
      })
      const timer = setTimeout(() => {
        child.kill()
      }, 180_000)
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        resolve({ code, stdout, stderr })
      })
    })

  const parseRunId = (stdout: string): number => {
    const matched = stdout.match(/运行编号：#(\d+)/)
    return matched ? Number(matched[1]) : 0
  }

  const traceLines = (stdout: string): string[] => stdout.split(/\r?\n/).filter((line) => /^\s+\d+\. \[(成功|失败)\]/.test(line))

  const runner = async (): Promise<void> => {
    await seedEndpoints()

    // 1) 端到端交付：一句目标描述经 CLI 子进程跑完工具循环并产出成片
    resetStub()
    handlerError = null
    const projectId = await mkProject('probe-agent-loop-cli-e2e')
    const sourceId = await seedSourceAudio(projectId)
    const callerId = 'probe-cli-caller-e2e'

    outerHandler = (messages) => {
      const done = messages.filter((m) => m.role === 'tool').length
      if (done === 0) return { tool_calls: [tool('list_project_assets', {}, 'c1')] }
      if (done === 1) {
        const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<Record<string, unknown>> } | undefined
        const source = listed?.assets?.find((a) => a.kind === 'audio' && a.purpose === 'source' && a.is_bgm_binding_row === false)
        if (!source) throw new Error('模型未从资产清单看到原始音频（非绑定行）')
        return { tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, output_format: 'markdown', idempotency_key: 'cli-text' }, 'c2')] }
      }
      if (done === 2) return { tool_calls: [tool('read_text_asset', { asset_id: 999999 }, 'c3')] }
      if (done === 3) {
        const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
        return { tool_calls: [tool('read_text_asset', { asset_id: textId }, 'c4')] }
      }
      if (done === 4) return { tool_calls: [tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT }], idempotency_key: 'cli-audio' }, 'c5')] }
      if (done === 5) return { tool_calls: [tool('generate_image', { shots: [{ id: 's1', image_prompt: '窗边的一只猫' }], idempotency_key: 'cli-image' }, 'c6')] }
      if (done === 6) {
        const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
        const audioId = listed?.assets?.find((a) => a.id === sourceId)?.id ?? sourceId
        return { tool_calls: [tool('bind_bgm', { source_asset_id: audioId, idempotency_key: 'cli-bgm' }, 'c7')] }
      }
      if (done === 7) {
        const voiceId = assetIdsOf(lastResult(messages, 'generate_audio'))[0]
        const imageId = assetIdsOf(lastResult(messages, 'generate_image'))[0]
        return { tool_calls: [tool('compose', { images: [imageId], voices: [voiceId], resolution: '640x480', duration_per_shot: 2, idempotency_key: 'cli-compose' }, 'c8')] }
      }
      if (done === 8) return { tool_calls: [tool('cost_snapshot', {}, 'c9')] }
      if (done === 9) {
        const videoId = assetIdsOf(lastResult(messages, 'compose'))[0]
        return { content: JSON.stringify({ delivery: { asset_ids: [videoId], summary: '已完成口播、配音与合成' } }) }
      }
      throw new Error(`端到端脚本超出预期工具步数：${done}`)
    }

    const out = await runCli([`--project=${projectId}`, `--goal=${GOAL}`, `--caller=${callerId}`, '--max-steps=12'])
    check(out.code === 0, `CLI 子进程退出码 0（实际 ${out.code}）`)
    check(out.stdout.includes('终止原因：delivered（模型显式交付终态产物）'), '输出可见终止原因（delivered 对应中文说明）')
    check(out.stdout.includes(`目标：${GOAL}`), '输出回显目标描述')
    check(out.stdout.includes('步数：9/12 · 轮次：9 · 模型调用：10'), '输出可见步数/轮次/模型调用次数')
    check(out.stdout.includes('预算拦截：未触发'), '输出可见预算闸未触发')

    const lines = traceLines(out.stdout)
    check(lines.length === 9, `工具轨迹逐条输出（实际 ${lines.length} 条）`)
    const failedLine = lines.find((l) => l.includes('[失败] read_text_asset')) ?? ''
    check(failedLine.includes('asset_not_found') && failedLine.includes('资产 #999999 不存在、已删除或不属于本项目'), '失败工具行带错误码与中文失败原因')
    check(lines.filter((l) => l.includes('[成功]')).length === 8 && lines.filter((l) => l.includes('[失败]')).length === 1, '成功/失败行数与工具轨迹一致')
    const order = ['list_project_assets', 'generate_text', 'read_text_asset', 'read_text_asset', 'generate_audio', 'generate_image', 'bind_bgm', 'compose', 'cost_snapshot']
    check(
      order.every((name, i) => lines[i]?.includes(`] ${name} `)),
      '工具轨迹按真实执行顺序逐条列出工具名',
    )
    check((lines[0] ?? '').includes('资产编号：') && (lines[0] ?? '').includes(String(sourceId)), '清单工具行带出真实返回的原始音频资产编号')
    const textLine = lines.find((l) => l.includes('[成功] generate_text')) ?? ''
    const textId = Number(textLine.match(/资产编号：(\d+)/)?.[1] ?? 0)
    check(textId > 0 && textLine.includes(`资产编号：${textId}`), '生文工具行带出真实返回的文本资产编号')
    const composeLine = lines.find((l) => l.includes('[成功] compose')) ?? ''
    const videoId = Number(composeLine.match(/资产编号：(\d+)/)?.[1] ?? 0)
    check(videoId > 0, '合成工具行带出真实返回的成片资产编号')
    const bindLine = lines.find((l) => l.includes('[成功] bind_bgm')) ?? ''
    const bindingId = Number(bindLine.match(/资产编号：(\d+)/)?.[1] ?? 0)
    check(bindingId > 0, '绑定工具行带出真实返回的绑定行资产编号')
    check(out.stdout.includes(`交付产物：资产编号 ${videoId}`) && out.stdout.includes('已完成口播、配音与合成'), '交付产物行引用成片编号并带出中文交付说明')

    const runId = parseRunId(out.stdout)
    check(runId > 0, '输出可见运行编号')
    const runRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]
    check(runRow !== undefined, 'CLI 运行落库为 pipelineRuns 行')
    if (runRow) {
      const input = parseJsonObject(runRow.input)
      check(runRow.status === 'completed' && runRow.templateKey === 'agent-loop' && runRow.chainKind === 'route', 'CLI 运行与既有链路一致：completed / agent-loop / route')
      check(input._caller === callerId, 'CLI 的 --caller 落入 run.input._caller 归属戳')
      check(input.goal === GOAL, 'CLI 目标描述写入 run.input.goal')
      const summary = parseJsonObject(runRow.summary ?? '{}')
      check(summary.termination === 'delivered' && summary.steps === 9 && summary.model_calls === 10, 'run.summary 与输出口径一致（delivered/9 步/10 次模型调用）')
    }

    const videoRow = (await db.select().from(assets).where(eq(assets.id, videoId)))[0]
    check(videoRow !== undefined && videoRow.kind === 'video' && videoRow.purpose === 'final_video', '成片资产落库且为 video / final_video')
    check(videoRow !== undefined && videoRow.projectId === projectId && videoRow.runId === runId && videoRow.stepId !== null, '成片资产归属当前项目与当前 run 的合成步骤')
    const bindingRow = (await db.select().from(assets).where(eq(assets.id, bindingId)))[0]
    check(bindingRow !== undefined && bindingRow.purpose === 'bgm' && bindingRow.runId === runId && isBgmBindingRow(bindingRow), 'BGM 绑定行归属当前 run 且身份按 source_asset_id 回指成立')
    check(bindingRow !== undefined && Number(parseJsonObject(bindingRow.params ?? '{}').source_asset_id) === sourceId, 'BGM 绑定行 params.source_asset_id 指回原始音频')

    check(outerRequests().length === 10, `零付费桩：外层模型请求次数等于脚本轮次（实际 ${outerRequests().length}）`)
    check(innerChatRequests().length === 1 && imageRequests().length === 1 && speechRequests().length === 1, '零付费桩：内层生文/生图/配音各恰好一次')
    check(requests.length === 13 && requests.every((r) => r.url.startsWith('/offline/')), '全部请求只到达本地离线桩的前缀路径')
    check(handlerError === null, `离线桩未发生未预期端点或脚本异常（实际：${handlerError ?? '无'}）`)

    // 2) 预算闸拦截：模型用量越线后下一次模型请求前被硬阻断，CLI 如实输出预算拦截
    resetStub()
    handlerError = null
    const budgetPid = await mkProject('probe-agent-loop-cli-budget')
    await saveBudget({ projects: { [String(budgetPid)]: { total: 0.001 } } })
    outerHandler = () => ({ content: '未按交付格式回复', usage: { prompt_tokens: 100000, completion_tokens: 0, total_tokens: 100000 } })
    const budgetOut = await runCli([`--project=${budgetPid}`, '--goal=模型用量越线后不得再次请求模型', '--caller=probe-cli-caller-budget'])
    check(budgetOut.code === 1, `预算拦截时 CLI 退出码 1（实际 ${budgetOut.code}）`)
    check(budgetOut.stdout.includes('终止原因：budget_blocked（预算闸拦截）'), '预算场景输出可见终止原因（budget_blocked）')
    check(budgetOut.stdout.includes('预算拦截：已拦截（budget_total_exceeded @ model_request）'), '预算场景输出可见拦截码与拦截位置')
    check(budgetOut.stdout.includes('项目总预算 0.001 元') && budgetOut.stdout.includes(`步数：1/${AGENT_LOOP_DEFAULT_MAX_STEPS}`), '预算场景输出带出预算金额与已执行步数')
    check(budgetOut.stdout.includes('终止说明：预算阻断（模型请求前）'), '预算场景输出写明阻断发生的位点（模型请求前）')
    check(budgetOut.stdout.includes('交付产物：无') && budgetOut.stdout.includes('终止说明：预算阻断（模型请求前）'), '预算场景输出写明无交付与中文终止说明')
    check(outerRequests().length === 1, `预算越线后不再发起新的模型请求（实际 ${outerRequests().length} 次）`)
    const budgetRunId = parseRunId(budgetOut.stdout)
    const budgetRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, budgetRunId)))[0]
    check(budgetRun !== undefined && budgetRun.status === 'failed' && String(budgetRun.error ?? '').includes('预算阻断（模型请求前）'), '预算拦截运行落库为 failed 并写入中文原因')
    check(budgetRun !== undefined && parseJsonObject(budgetRun.input)._caller === 'probe-cli-caller-budget', '预算场景 _caller 归属戳同样落入 run.input')
    await db.delete(settings).where(eq(settings.key, 'budgets'))

    // 3) 参数校验与退出码约定
    const missingGoal = await runCli([`--project=${projectId}`])
    check(missingGoal.code === 2 && missingGoal.stderr.includes('缺少 --goal') && missingGoal.stderr.includes('用法：'), '缺少 --goal → 退出码 2 并打印中文参数错误与用法')
    const badProject = await runCli(['--project=999999', '--goal=项目不存在'])
    check(badProject.code === 2 && badProject.stderr.includes('项目不存在或已删除'), '不存在的项目 → 退出码 2 并打印项目错误')
  }

  try {
    await runSections({
      log,
      title: 'agent-loop-cli',
      checker,
      sections: [SECTION],
      runners: { [SECTION]: runner },
      cleanup: envCleanup,
    })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  }
}

main().catch((err) => {
  console.error(err)
  try {
    envCleanup()
  } catch {
    /* 清理失败不覆盖原始异常 */
  }
  process.exit(1)
})
