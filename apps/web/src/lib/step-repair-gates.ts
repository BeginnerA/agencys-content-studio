/**
 * 运行返修入口的显隐判据（纯函数、零依赖）：把「服务端何时拒」翻译成页面可见性。
 * 调用方只喂服务端详情/画布下发的既有事实（链退场标记、受理不明任务标记、run 与步骤状态），
 * 前端不再用「有无创作会话」「模板名前缀」之类的代理去猜链型——代理判据与真实链型可以完全反相关。
 *
 * 下面逐门写的是**核对过源码的服务端事实**，不是等价关系；前端有意更严与服务端多出的门列在末尾。
 *
 * - 单步重跑：`services/shot/reset.ts` 的 `resetStepForRerun` 先走 `services/shot/inspect.ts` 的
 *   `assertRepairable`（不申请闸门暂停放行）：run 必须落在 completed/failed——running/queued/waiting_input/
 *   cancelled 以及任何其它状态一律拒；本步必须 succeeded/failed；同 run 内不得另有 failed 步骤。
 *   `services/canvas.ts` 的 `computeRerun` 用同一组条件出读侧提示，两侧收敛态集合相同。
 *   随后 `resetStepForRerun` 调同文件的 `assertNotEasyRework`：`isEasyChainRun(run)` 命中即 410 `easy_retired`
 *   （与 `routes/tasks.ts` 的任务级重试同 code 同句式登记）——**这道闸按链身份，不按模板维度**，
 *   `services/canvas.ts` 的 `computeRerun` 读侧拒绝用的也是 `isEasyChainRun`。所以本模块拿服务端下发的链退场
 *   标记关闭单步重跑，与服务端是同一条谓词，不是近似；模板维度只在任务重试的成本确认那道 409 上出现，见下。
 *   停在审阅闸的 run 只有逐镜重出与选片放行（`services/shot/edits.ts`、`services/shot/selection.ts` 向
 *   `assertRepairable` 显式申请 `allowGatePause`），那条路径不经本判据，所以这里不放开 waiting_input。
 * - 级联返修：`services/shot/inspect.ts` 的 `assertChainRepairable` 同样要求 run ∈ {completed, failed}、
 *   本步 ∈ {succeeded, failed}，再加三条前端没有事实的门：模板依赖图解析不出即 `bad_chain`（目标步键不在模板
 *   步集内就算解析不出）、级联集合外不得有 failed 步、目标的全部传递上游必须 succeeded/skipped。
 *   退场链在这里是**按链身份无条件 410**：旧口径「failed 说明批准链没跑完、级联只是完成既定方案所以
 *   放行」随会话通道下线一并作废，不再按 run 状态或任务受理状态分档。级联的预览与执行同走这道闸
 *   （`services/shot/reset.ts` 的 `describeChainRerun` 与 `resetChainForRerun`），所以链退场时两个出口一起关。
 *   本模块与这道闸同形：`chainRetired` 命中即关，不看 run 状态也不看任务受理。旧前端曾保留的
 *   「已完成关闭、失败且受理不明关闭、失败且受理不明为零时救援仍开」分档中，最后一条与服务端反向
 *   ——入口呈现而服务端 410，属假入口，该分档已删除。
 * - 任务级重试：`routes/tasks.ts` 的重试端点按此顺序抛：任务态不是 failed/cancelled → 400；所属 run 命中
 *   `isEasyChainRun` → 410 `easy_retired`（在任何写之前拦下，排在任务态 400 之后，判定只看链身份）；
 *   其余再按模板维度要确认：`isCreationTemplate(run.templateKey) && isAmbiguousSubmitted(task)` 命中才要求
 *   带 `confirm_ambiguous`，未确认抛 409 `creation_confirmation_required`——这条与链身份无关，命中时
 *   服务端才读请求体的 `confirm_ambiguous`。「已提交却无回执」的重复计费风险来自任务自身状态，与链型无关，
 *   所以确认闸只看任务的 ambiguous。已下线批准链的运行按只读查看处置：任务级重试入口整体停用，
 *   并在面板内说明原因，不静默消失按钮。
 *
 * 链身份不等于模板维度：链身份真源是 run 行的 chain_kind 列（`pipeline/chain.ts` 的 `isEasyChainRun`），
 * 模板维度真源是 `services/creation-chat/retired-easy-templates.ts` 的 `isCreationTemplate` = 已退场的历史
 * easy 模板键名单 ∪ `pipeline/loader.ts` 的 `templateFlags(key).conversationOnly`（读各模板 YAML 顶层
 * visibility 标记）。分工要写清：返修侧的拒绝（单步重跑、级联、任务级重试的 410）都按**链身份**，只有
 * 「已提交却没回执要先确认」那道 409 按**模板维度**，而 `services/canvas.ts` 的 `runAllowsRetry` 两条并用
 * （链身份命中即关，模板命中且该节点有受理不明任务也关）。现量没有任何模板带该标记，所以两条谓词对库里的 run
 * 恰好给出同一集合（只读对账实测两个命中集合相同、差集为空）；一旦出现仅对话
 * 专用的新模板、或 easy 模板键被通用链复用，集合就分叉，届时前端按链身份隐藏、服务端按模板要求确认（或反之）
 * 会静默错位。改判据前必须同时读这两条谓词，别把「今天重合」当「同义」。
 *
 * 已知不等价处（真库派生对账实测；前端比服务端**宽**且方向为假入口的那条已消解，其余保留）：
 * - 级联（已消解，留档不重演）：旧口径在「链退场 + run 失败 + 受理不明为零」时留着救援分支把入口开着，
 *   而服务端 `assertChainRepairable` 对链退场 run 一律 410、预览与执行一起拒——那是前端比服务端宽，
 *   且方向是假入口不是保守。该分档已删除：`cascadeRepairAllowed` 现与 `stepRerunAllowed` 同形
 *   （`chainRetired` 即 false），这一维度两侧同集合，不存在「还能救」的前端分支。
 * - 级联：前端要求本步之后还有步骤行，末步因此隐藏，而服务端允许以末步为目标的级联——有意更严：级联的语义是
 *   连带下游重做，末步没有下游可重做。
 * - 级联：`bad_chain`、级联范围外 failed 步、上游未就绪这三条前端拿不到事实，入口仍会呈现，由服务端写门禁的
 *   400 与返修 preview 兜底说明（前端不重抄一套范围规则，抄了就会与服务端两套口径各坏一次）。
 * - 任务重试：模板维度不命中的 run 上，前端仍会为受理状态不明的任务弹成本确认，而服务端不会 409——多问一次是
 *   保守方向；反向不成立，不能因为服务端不拦就把确认闸关掉。
 */

/** 一扇门所需的全部事实（均来自服务端下发或 run/step 行本身） */
export interface RepairGateFacts {
  runStatus: string | null
  stepStatus: string
  /** 除本步之外是否还有失败步骤 */
  hasOtherFailedStep: boolean
  /** 本步之后是否还有下游步骤 */
  hasDownstreamStep: boolean
  /** 服务端按链身份标记的退场态（详情 resumeRetired / 画布 runActions.resumeRetired） */
  chainRetired: boolean
  /** 服务端标记：本 run 存在受理状态不明的任务（详情 resumeNeedsVerification）。
   *  旧级联判据曾拿它在链退场时分档救援，服务端现对退场链一律 410、该分档已删——此事实不再被任何门消费，
   *  保留为调用方照常下发的输入面字段（级联图解析、上游就绪等真正需要它的判定都在服务端一侧）。 */
  hasAmbiguousTask: boolean
}

const CONVERGED_RUN_STATUSES = ['completed', 'failed']
const REPAIRABLE_STEP_STATUSES = ['succeeded', 'failed']

/**
 * 单步重跑是否可用。收敛态判据与服务端 `assertRepairable` 同集合（不含闸门暂停那条放行路径）；
 * 链退场那条与服务端 `services/shot/reset.ts` 的 `assertNotEasyRework` 是同一条谓词 `isEasyChainRun`，不是近似。
 */
export function stepRerunAllowed(f: RepairGateFacts): boolean {
  if (!CONVERGED_RUN_STATUSES.includes(f.runStatus ?? '')) return false
  if (!REPAIRABLE_STEP_STATUSES.includes(f.stepStatus)) return false
  if (f.hasOtherFailedStep) return false
  return !f.chainRetired
}

/**
 * 级联返修是否可用。链退场那条与服务端同形：`chainRetired` 命中即 false（与 `stepRerunAllowed` 同一判据），
 * 因为服务端 `assertChainRepairable` 对退场链一律 410 且预览与执行同闸——旧「失败且无受理不明任务时救援仍开」
 * 分档已删除，链退场不存在前端还能救的分支。
 * 有意比服务端严：末步没有下游步骤行，入口不开（服务端会接受以末步为目标的级联）。
 * 有意比服务端宽（由服务端拒绝兜底，不是假入口方向的放宽）：级联图可解析性、级联范围外失败步、上游就绪
 * 三条需要模板依赖图，前端没有这些事实，也不重抄一份——重抄就是两套口径，
 * 服务端 `assertChainRepairable` 的 400 与返修 preview 才是真源。
 */
export function cascadeRepairAllowed(f: RepairGateFacts): boolean {
  if (!CONVERGED_RUN_STATUSES.includes(f.runStatus ?? '')) return false
  if (!REPAIRABLE_STEP_STATUSES.includes(f.stepStatus)) return false
  if (!f.hasDownstreamStep) return false
  return !f.chainRetired
}

/**
 * 已下线批准链的任务级重试说明文案（面板内可见，不让按钮凭空消失）。
 * 出口必须与服务端 410 给出的真实能力一致：历史产物可在运行详情与素材库查看。旧文案把查看去处指向了
 * 创作会话，而那是一条无出口的承诺——链退场的 run 在真库里定位不到任何会话
 * （`services/creation-chat/run-link.ts` 的 `findCreationSessionForRun` 先按会话行的 run 归属、
 * 再按编排链归属，两条都落空），故新句不再提创作会话。
 */
export const TASK_RETRY_RETIRED_NOTICE =
  '该运行来自已下线的轻松创作流程，任务级重试已停用；已生成的产物仍可在运行详情与素材库查看。'

/**
 * 任务行是否呈现「重试」：任务态落在 failed 或 cancelled，且所属运行未随批准链退场。
 * 三处口径现已同集合：服务端重试端点接受 failed 与 cancelled（其余状态 400）；画布读模型
 * `services/canvas.ts` 的 retryables = tasks.failed + tasks.cancelled；本判据放开同一组状态——
 * 「画布报可重试 N、面板只给其中 failed 几枚按钮」的错位不复存在。链退场一律不给（服务端对退场链 410）。
 */
export function taskRetryAllowed(
  chainRetired: boolean,
  taskStatus: string,
): boolean {
  return (
    !chainRetired && (taskStatus === 'failed' || taskStatus === 'cancelled')
  )
}

/**
 * 重试前是否需要成本确认：任务已提交却无回执＝可能已被计费，与链型无关。
 * 服务端那道 409 只在 `isCreationTemplate(run.templateKey)` 命中时才要求带 `confirm_ambiguous`，通用链上
 * 这个分支根本不进，于是前端在这些 run 上多问一次。多问属保守方向；反过来给确认闸加链标记才是错的——
 * 那会让模板维度命中的 run 错过 409 的预告，点下去只剩一句拒绝。
 */
export function retryCostConfirmNeeded(taskAmbiguous: boolean): boolean {
  return taskAmbiguous === true
}

/** 任务面板的退场说明行：有可重试任务（与重试按钮同集合 failed/cancelled）却被停用时才占位 */
export function taskRetryRetiredNotice(
  chainRetired: boolean,
  retryableTaskCount: number,
): string {
  return chainRetired && retryableTaskCount > 0 ? TASK_RETRY_RETIRED_NOTICE : ''
}
