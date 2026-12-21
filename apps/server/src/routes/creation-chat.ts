import { Hono, type Context } from 'hono'
import { ZodError } from 'zod'
import { CreationError } from '../services/creation-chat/contract'
import { ContinuityError } from '../services/continuity/contract'
import { createSession, refreshPreflight, sendCreationMessage } from '../services/creation-chat/planning'
import { addAttachment, addAttachmentFromAsset } from '../services/creation-chat/attachments'
import { bindCreationRef } from '../services/creation-chat/ref-bind'
import { bindCreationMusic } from '../services/creation-chat/music-bind'
import { cancelCreation, confirmCreation, retryCreation } from '../services/creation-chat/execution'
import { advanceChainSegment } from '../services/creation-chat/chain-advance'
import { graduateCreation } from '../services/creation-chat/graduate'
import { decideCreationGate } from '../services/creation-chat/gate'
import { creationShotBoard, recomposeCreation, selectCreationShots } from '../services/creation-chat/candidates'
import { applyRework, planRework } from '../services/creation-chat/rework'
import { deleteCreationSession } from '../services/creation-chat/session-delete'
import { creationDetail, pageCreationSessions } from '../services/creation-chat/store'
import { applyReversePack, pageReversePacks, saveReversePack } from '../services/creation-chat/reverse-pack-store'
import { InvalidRunInputError } from '../services/run-create'
import { jsonError } from '../services/http-error'
import { createAgentLoopRun } from '../services/creation-chat/agent-loop'
import { BudgetBlockedError } from '../services/budget'
import { CALLER_HEADER, CONFIRM_FOREIGN_QUERY, readCallerId } from '../services/run-delete'
import { toRunView } from '../services/run-view'
import { createLogger } from '../logger'

export const creationChatRoutes = new Hono()
const log = createLogger('route:creation-chat')
const path = '/creation-sessions'
const id = (c: Context) => {
  const value = Number(c.req.param('id'))
  if (!Number.isInteger(value) || value <= 0) throw new CreationError('bad_id', '会话编号非法')
  return value
}
const body = async (c: Context) => {
  const text = await c.req.text()
  if (text.length > 16000) throw new CreationError('too_large', '请求过长，最多 6000 字创作需求', 422)
  try { return JSON.parse(text) as unknown } catch { throw new CreationError('bad_json', '请求不是有效 JSON') }
}
/** 未分类异常的定位线索：异常名 + 消息 + 抛出栈前若干帧。栈帧只含源码路径与行列号（V8 不写入实参值），
 *  因此透出它不会带出密钥或请求体内容；消息按长度截断，避免超长上游回包整段进日志。 */
function failureTrace(error: unknown): { name: string; message: string; frames: string[] } {
  const err = error as { name?: unknown; message?: unknown; stack?: unknown } | null
  const frames = typeof err?.stack === 'string'
    ? err.stack.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('at ')).slice(0, 14)
    : []
  return {
    name: typeof err?.name === 'string' ? err.name : error === null ? 'null' : typeof error,
    message: typeof err?.message === 'string' ? err.message.slice(0, 300) : String(error).slice(0, 300),
    frames,
  }
}
function route(fn: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    try { return await fn(c) }
    catch (error) {
      if (error instanceof CreationError) {
        return jsonError(c, error.status, error.code, error.message, { errorExtra: error.extra })
      }
      // 连续性错误在 CreationError 边界原样保留 404/409/413 与 operationId（绝不落默认 503）
      if (error instanceof ContinuityError) {
        return jsonError(c, error.status, error.code, error.message, {
          errorExtra: error.operationId === undefined ? undefined : { operationId: error.operationId },
        })
      }
      if (error instanceof ZodError) return jsonError(c, 422, 'invalid_request', '请求字段不符合契约，请刷新并检查输入长度')
      // 建 run 契约的输入类拒绝（含声线闸 voice_required）保留领域码与指引原样透出——
      // 与直启/批量入口同口径；落进默认 503 会把「缺声线凭证」伪装成服务不可用，用户无从补救
      if (error instanceof InvalidRunInputError) return jsonError(c, 400, error.code, error.message)
      if (error instanceof BudgetBlockedError) return jsonError(c, 409, error.code, error.message)
      // 落到这里说明是一条没有任何领域契约的异常（多为代码缺陷，而非用户输入问题）。
      // 沉默地返回 503 会把缺陷伪装成「服务暂时不可用」：客户端只会重试一个重试不出来的东西，
      // 用户无从补救，排障也拿不到抛出位置——故返回前响亮记一条 error（异常名/消息/抛出帧，不含请求体）。
      log.error(`未分类异常落默认 503：${c.req.method} ${c.req.path}`, failureTrace(error))
      return jsonError(c, 503, 'creation_failed', '创作请求未完成，请刷新核对状态；不会自动重复提交')
    }
  }
}
// 列表分页：?limit=&offset=。两者都不传时返回 undefined，领域函数沿用旧的默认窗口——不带参数的调用方行为逐字不变。
// limit 上界 50 是单次响应体量闸（列表行含逐行 run 投影），不是给用户设的内容上限：翻到底靠 offset。
function pageQuery(c: Context): { limit: number; offset: number } | undefined {
  const limitRaw = c.req.query('limit')
  const offsetRaw = c.req.query('offset')
  if (limitRaw === undefined && offsetRaw === undefined) return undefined
  const limitNum = Number(limitRaw)
  const offsetNum = Number(offsetRaw)
  return {
    limit: Number.isFinite(limitNum) && limitNum > 0 ? Math.min(Math.floor(limitNum), 50) : 9,
    offset: Number.isFinite(offsetNum) && offsetNum > 0 ? Math.floor(offsetNum) : 0,
  }
}
// 自主 Agent 循环：一句目标描述即交由模型在循环内选工具、观察真实返回并交付终态产物；归属戳沿用 X-Caller-Id。
creationChatRoutes.post('/agent-loops', route(async (c) => {
  const req = (await body(c)) as { projectId?: unknown; goal?: unknown; maxSteps?: unknown }
  if (typeof req?.projectId !== 'number' || !Number.isInteger(req.projectId) || req.projectId <= 0) {
    throw new CreationError('bad_project', 'projectId 需为正整数', 400)
  }
  if (typeof req.goal !== 'string' || !req.goal.trim()) throw new CreationError('bad_goal', '目标描述不能为空', 400)
  let maxSteps: number | undefined
  if (req.maxSteps !== undefined) {
    if (typeof req.maxSteps !== 'number' || !Number.isInteger(req.maxSteps) || req.maxSteps < 1 || req.maxSteps > 50) {
      throw new CreationError('bad_max_steps', 'maxSteps 需为 1..50 的整数', 400)
    }
    maxSteps = req.maxSteps
  }
  const callerId = readCallerId(c.req.header(CALLER_HEADER)) ?? undefined
  const result = await createAgentLoopRun({ projectId: req.projectId, goal: req.goal, callerId, maxSteps })
  return c.json({ run: toRunView(result.run), summary: result.summary }, 201)
}))
// 会话列表（?limit=&offset=；返回 {items,total}，total 为未删除项目下的会话总数——界面据此区分「一共这些」与「还有更早的」）。
// 一次领域调用即同一读快照里的本页 + 总数；这里不再分两条查询取，否则并发删除会让 total 比 items 多一，
// 界面亮出的「还有更早的」永远清不掉。
creationChatRoutes.get(path, route(async (c) => c.json(await pageCreationSessions(pageQuery(c)))))
// 反推参考包：跨项目列出 / 从包开新创作（deferred，不自动规划、零计费）。声明在 /:id 之前，避免被会话编号路由吞掉。
creationChatRoutes.get(`${path}/reverse-packs`, route(async (c) => c.json(await pageReversePacks(pageQuery(c)))))
creationChatRoutes.post(`${path}/from-pack`, route(async (c) => {
  const callerId = readCallerId(c.req.header(CALLER_HEADER)) ?? undefined
  return c.json(await applyReversePack(await body(c), callerId), 201)
}))
creationChatRoutes.post(path, route(async (c) => {
  const callerId = readCallerId(c.req.header(CALLER_HEADER)) ?? undefined
  return c.json(await createSession(await body(c), callerId), 201)
}))
creationChatRoutes.get(`${path}/:id`, route(async (c) => c.json(await creationDetail(id(c)))))
// 把本会话反推结果保存为可复用参考包（零模型调用、零计费；同内容去重）
creationChatRoutes.post(`${path}/:id/reverse-pack`, route(async (c) => c.json(await saveReversePack(id(c)), 201)))
// 附件上传（multipart file+role）：落会话所属项目、核验类型/大小、记 attachment 消息；不触发规划、不计费。
creationChatRoutes.post(`${path}/:id/attachments`, route(async (c) => {
  const sessionId = id(c)
  const form = await c.req.formData().catch(() => { throw new CreationError('bad_form', '非 multipart/form-data 请求') })
  const fileVal = form.get('file')
  if (!(fileVal instanceof File) || fileVal.size === 0) throw new CreationError('no_file', '未收到参考文件')
  const roleVal = form.get('role')
  const buf = new Uint8Array(await fileVal.arrayBuffer())
  return c.json(await addAttachment(sessionId, { name: fileVal.name || `reference-${Date.now()}`, data: buf }, typeof roleVal === 'string' ? roleVal : undefined), 201)
}))
// 从素材选取：存量资产登记为参考（跨项目自动复制进会话项目）；规则与上传一致，不触发规划、不计费。
creationChatRoutes.post(`${path}/:id/attachments/from-asset`, route(async (c) => {
  const sessionId = id(c)
  const req = (await body(c)) as { assetId?: unknown; role?: unknown }
  if (typeof req.assetId !== 'number') throw new CreationError('bad_asset', 'assetId 需为数字', 400)
  return c.json(await addAttachmentFromAsset(sessionId, req.assetId, typeof req.role === 'string' ? req.role : undefined), 201)
}))
// 参考绑定：用途 + 逐镜 shotId 共用写入口（双写 payload + plan.refs，hash 变则需重新确认）；零 LLM、零计费。
creationChatRoutes.patch(`${path}/:id/attachments/:assetId/ref`, route(async (c) => {
  const sessionId = id(c)
  const assetId = Number(c.req.param('assetId'))
  if (!Number.isInteger(assetId) || assetId <= 0) throw new CreationError('bad_asset', '素材编号非法', 400)
  return c.json(await bindCreationRef(sessionId, assetId, await body(c)))
}))
// 配乐档位：确认卡三档单选的唯一写入口（重写 plan.music + 重跑预检，哈希变则需重新确认）；零 LLM、零计费。
creationChatRoutes.patch(`${path}/:id/music`, route(async (c) => c.json(await bindCreationMusic(id(c), await body(c)))))
creationChatRoutes.post(`${path}/:id/messages`, route(async (c) => c.json(await sendCreationMessage(id(c), await body(c)))))
creationChatRoutes.post(`${path}/:id/preflight`, route(async (c) => c.json(await refreshPreflight(id(c)))))
creationChatRoutes.post(`${path}/:id/confirm`, route(async (c) => c.json(await confirmCreation(id(c), await body(c)), 202)))
// chain 段间批准续跑（G1）：对话内「继续下一段」→ 编排器单段推进（预算/输入/幂等同源）→ 回读最新快照（chainAwaiting 自然回落）。
creationChatRoutes.post(`${path}/:id/advance-chain`, route(async (c) => { const r = await advanceChainSegment(id(c), await body(c)); return c.json({ ...(await creationDetail(id(c))), advance: r }, 202) }))
creationChatRoutes.post(`${path}/:id/cancel`, route(async (c) => { await cancelCreation(id(c)); return c.json(await creationDetail(id(c))) }))
creationChatRoutes.post(`${path}/:id/retry`, route(async (c) => c.json(await retryCreation(id(c), await body(c)), 202)))
// 毕业通道：把已确认方案升级到专业链——建 queued 专业 run（不自动 start、零计费），批准剧本经 setting_docs/plan_doc 锚定。
creationChatRoutes.post(`${path}/:id/graduate`, route(async (c) => c.json(await graduateCreation(id(c), await body(c)), 202)))
// 中途审阅：approve 继续制作 / reject 整阶段重做（会再次计费，前端已二次确认）。幂等由 idempotencyKey 保证。
creationChatRoutes.post(`${path}/:id/gate`, route(async (c) => { await decideCreationGate(id(c), await body(c)); return c.json(await creationDetail(id(c))) }))
// 候选版本：看板只读聚合 / 选定在用版本（零计费）/ 本地重新合成（不调用付费模型，但会重跑合成）。
creationChatRoutes.get(`${path}/:id/board`, route(async (c) => c.json(await creationShotBoard(id(c), c.req.query('step')))))
creationChatRoutes.post(`${path}/:id/selection`, route(async (c) => { await selectCreationShots(id(c), await body(c)); return c.json(await creationDetail(id(c))) }))
creationChatRoutes.post(`${path}/:id/recompose`, route(async (c) => { await recomposeCreation(id(c), await body(c)); return c.json(await creationDetail(id(c)), 202) }))
// 局部返修：第一步只解析（零媒体计费，返回预览 + 当前会话快照）；第二步用户显式确认后才重置目标镜并续跑。
creationChatRoutes.post(`${path}/:id/rework/plan`, route(async (c) => c.json({ ...(await creationDetail(id(c))), reworkPreview: await planRework(id(c), await body(c)) })))
creationChatRoutes.post(`${path}/:id/rework`, route(async (c) => { await applyRework(id(c), await body(c)); return c.json(await creationDetail(id(c)), 202) }))
// 删除会话：未立项时连影子项目一并清除；已立项只删会话记录（项目保留），mode/reason 如实回传。
creationChatRoutes.delete(`${path}/:id`, route(async (c) => c.json(await deleteCreationSession(id(c), { callerHeader: c.req.header(CALLER_HEADER), confirmed: c.req.query(CONFIRM_FOREIGN_QUERY) === '1' }))))
