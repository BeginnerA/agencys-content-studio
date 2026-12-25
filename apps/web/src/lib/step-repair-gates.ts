/**
 * 运行返修入口的显隐判据（纯函数、零依赖）：把「服务端何时拒」翻译成页面可见性。
 * 调用方只喂服务端详情/画布下发的既有事实（链退场标记、受理不明任务标记、run 与步骤状态、级联目标集），
 * 前端不再用「有无创作会话」「模板名前缀」之类的代理去猜链型——代理判据与真实链型可以完全反相关；
 * 也不再自己推级联范围（哪些目标可级联、为什么不可），那份判定只有一个真源，在服务端的纯评估体里。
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
 * - 级联返修：`services/shot/inspect.ts` 的写闸 `assertChainRepairable` 与只读目标集 `computeCascadeTargets`
 *   共用同一份纯评估体（先 run 级段、再目标级段，顺序一致），所以「哪些目标可级联、不可级联的原因」由服务端
 *   逐目标下发，前端不再自己推范围规则。每个目标带 `allowed`、`reason`（拒绝码，可级联时恒为 `ok`）、
 *   `chainKeys`（级联闭包含自身，模板依赖图解析不出时为空数组）、`hasDownstream`（末步 false）。
 *   九枚拒绝码 ok / run_active / run_cancelled / bad_status / easy_retired / bad_step_status / bad_chain /
 *   other_failed / upstream_not_ready 的中文说明在本文件的 `CASCADE_REASON_TEXTS` 单点导出，页面只调不抄。
 *   其中 bad_chain（依赖图解析不出）、other_failed（级联范围外另有失败步）、upstream_not_ready（上游未就绪）
 *   三条过去要模板依赖图才判得动、前端拿不到事实，入口只能照常呈现再让服务端 400 兜底；现在随目标一起下发，
 *   入口要么不开、要么开得出一句看得懂的原因。
 *   退场链在这里是**按链身份无条件 410**：旧口径「failed 说明批准链没跑完、级联只是完成既定方案所以
 *   放行」随会话通道下线一并作废，不再按 run 状态或任务受理分档。级联的预览与执行同走这道闸
 *   （`services/shot/reset.ts` 的 `describeChainRerun` 与 `resetChainForRerun`），所以链退场时两个出口一起关。
 *   整体隐藏的判据是视图上的 `chainRetired`，不去逐条数 reason——退场时 targets 仍全量下发、每条都带
 *   easy_retired，数 reason 等于把一条整体判据拆成逐条判据，多一步就多一处腐化面。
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
 * 已知不等价处（两侧各自多出的那一条都写明方向；前端比服务端**宽**且方向为假入口的都已消解）：
 * - 级联（前端**更严**，有意保留）：服务端接受以末步为目标的级联，前端对 `hasDownstream === false` 的目标
 *   不开入口——级联的语义是连带下游重做，末步没有下游可重做，开出来只是让用户点向一句拒绝。
 *   这条不与服务端对齐，是裁定不是遗漏；下游事实取服务端下发的 `hasDownstream`（按模板依赖图的级联闭包算），
 *   不再用前端自己的「步骤行里还有没有更大的 seq」。
 * - 级联（前端**关闭并说明**）：`cascadeTargets` 没到手、或该步骤键不在 targets 里 ⇒ 判不可级联并给可见说明。
 *   读模型漏装配时这条守卫是唯一报警器：宁可少开入口，绝不给假入口，也不静默让按钮消失。
 * - 级联（已消解，留档不重演）：旧口径在「链退场 + run 失败 + 受理不明为零」时留着救援分支把入口开着，
 *   而服务端 `assertChainRepairable` 对链退场 run 一律 410、预览与执行一起拒——那是前端比服务端宽，
 *   且方向是假入口不是保守。该分档已删除：链退场时 `chainRetired` 直接把两个出口一起关，
 *   这一维度两侧同集合，不存在「还能救」的前端分支。
 * - 级联（已消解，留档不重演）：`bad_chain`、级联范围外 failed 步、上游未就绪三条前端曾拿不到事实、
 *   入口照呈现。现在三条都由服务端逐目标下发 `reason`，前端只翻文案不重抄范围规则——重抄就是两套口径，
 *   各坏一次。
 * - 任务重试：模板维度不命中的 run 上，前端仍会为受理状态不明的任务弹成本确认，而服务端不会 409——多问一次是
 *   保守方向；反向不成立，不能因为服务端不拦就把确认闸关掉。
 */

/** 一扇门所需的全部事实（均来自服务端下发或 run/step 行本身） */
export interface RepairGateFacts {
  runStatus: string | null
  stepStatus: string
  /** 除本步之外是否还有失败步骤 */
  hasOtherFailedStep: boolean
  /** 服务端按链身份标记的退场态（详情 resumeRetired / 画布 runActions.resumeRetired） */
  chainRetired: boolean
  /** 服务端标记：本 run 存在受理状态不明的任务（详情 resumeNeedsVerification）。
   *  旧级联判据曾拿它在链退场时分档救援，服务端现对退场链一律 410、该分档已删——此事实不再被任何门消费，
   *  保留为调用方照常下发的输入面字段（级联图解析、上游就绪等真正需要它的判定都在服务端一侧）。 */
  hasAmbiguousTask: boolean
}

/**
 * 服务端下发的单个级联目标。字段名与服务端读模型逐字同形（`stepKey` / `allowed` / `reason` / `chainKeys` /
 * `hasDownstream` / `title`）；这里按结构声明而不是 import 类型镜像，因为本模块必须零静态依赖——
 * 探针用 node:vm 直接装载本文件，多一条 import 就多一处桩化面。
 */
export interface CascadeTargetFact {
  stepKey: string
  allowed: boolean
  /** 拒绝码；`allowed=true` 时恒为 `ok` */
  reason: string
  /** 该目标的级联闭包（含自身）；模板依赖图解析不出 → 空数组 */
  chainKeys: string[]
  /** 该目标在模板图里是否真有下游（末步 false） */
  hasDownstream: boolean
  title: string
}

/** 服务端下发的级联目标视图（详情顶层 `cascadeTargets` 与画布 `runActions.cascadeTargets` 同一形状） */
export interface CascadeTargetsFact {
  chainRetired: boolean
  targets: CascadeTargetFact[]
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
 * 九枚级联拒绝码的中文说明（单点导出）。运行详情、重跑弹窗、画布抽屉都调本表取文案，
 * 任何一处自己抄一份，就会出现「同一个拒绝在两页说法不同」的两套口径。
 * `ok` 也给了句子：入口可用时它作悬停说明，不必让调用方另编一句。
 * `easy_retired` 与服务端 410 原文只差动作名与句末标点：界面按钮写作「级联返修」，服务端那句是已定稿的
 * 契约原文（改它要连改钉住它的整句针），两侧的同异由服务端探针逐字对账，不许在这里单边改写。
 */
export const CASCADE_REASON_TEXTS: Readonly<Record<string, string>> = {
  ok: '该步骤可以级联返修：从本步起重做到末尾，下游按新产物依次重做。',
  run_active: '运行还在执行或排队，等它收敛后再级联返修。',
  run_cancelled: '运行已取消，不能就地级联返修；请改用断点续跑新建续跑运行。',
  bad_status: '运行的当前状态不支持级联返修。',
  easy_retired:
    '所属运行来自已下线的轻松创作批准链，不再提供级联返修；历史产物可在运行详情与素材库查看。',
  bad_step_status:
    '该步骤既未成功也未失败，不能作为级联返修的起点；等它跑完或先修好这一步。',
  bad_chain:
    '解析不出这条运行的步骤依赖关系（模板快照缺失或该步骤不在模板内），级联范围无从确定，入口不开。',
  other_failed:
    '级联范围外还有失败步骤，从本步级联会绕开它——请改从失败的那一步起级联，或先修好它。',
  upstream_not_ready:
    '该步骤的上游没有全部成功，级联会拿未就绪的输入重做——请改从更早的步骤起级联，或先修好上游。',
}

/** 未知拒绝码的兜底说明：服务端新增码时不给空句——拒绝却无声，等价于入口旁边的一段沉默 */
export const CASCADE_UNKNOWN_REASON_TEXT =
  '服务端已拒绝对该步骤做级联返修，请查看运行详情的最新状态后重试。'

/** 读模型没到手（整份缺失，或本步骤键不在目标清单里）的说明：这条同时是装配腐化的唯一报警器 */
export const CASCADE_TARGETS_MISSING_TEXT =
  '级联返修的可用范围尚未从服务端取到，入口已关闭；请刷新运行详情，持续出现说明读模型装配缺失。'

/** 末步说明：前端有意比服务端严的那条判据，把「为什么不给末步开级联」讲给用户 */
export const CASCADE_NO_DOWNSTREAM_TEXT =
  '该步骤已是链尾，级联返修需要连带下游重做而它没有下游；要重跑这一步请用单步重跑。'

/** 拒绝码 → 用户看得懂的中文（本表之外的码走兜底句，不裸奔英文枚举） */
export function cascadeReasonText(reason: string): string {
  return CASCADE_REASON_TEXTS[reason] ?? CASCADE_UNKNOWN_REASON_TEXT
}

/** 级联门的判定结果：可见性与给用户的一句原因 */
export interface CascadeGateDecision {
  allowed: boolean
  /** 不可级联时展示的原因；可级联时为空串 */
  notice: string
}

/**
 * 级联返修门：入参是服务端下发的目标视图与本步骤键，前端不再自算范围规则。
 * 判据形状：`chainRetired` 命中 ⇒ 整体关闭（预览与执行一起，依据是视图上的标记而非逐条 reason）；
 * 否则取该 stepKey 的 target，`allowed === true && hasDownstream === true` 才开——
 * 末步那条是**有意比服务端严**（服务端接受以末步为目标的级联，级联的语义是连带下游重做，末步无下游可重做）。
 * 视图缺失、`targets` 不成形、本步骤键不在清单里 ⇒ 一律判不可级联并给出可见说明：宁可少开入口，
 * 绝不给假入口，也不要让入口静默消失却无人知道是读模型没装配。
 */
export function cascadeRepairGate(
  view: CascadeTargetsFact | null | undefined,
  stepKey: string,
): CascadeGateDecision {
  if (!view || !Array.isArray(view.targets)) {
    return { allowed: false, notice: CASCADE_TARGETS_MISSING_TEXT }
  }
  if (view.chainRetired === true) {
    return { allowed: false, notice: cascadeReasonText('easy_retired') }
  }
  const target = view.targets.find((t) => t && t.stepKey === stepKey)
  if (!target) {
    return { allowed: false, notice: CASCADE_TARGETS_MISSING_TEXT }
  }
  if (target.allowed !== true) {
    return { allowed: false, notice: cascadeReasonText(target.reason) }
  }
  if (target.hasDownstream !== true) {
    return { allowed: false, notice: CASCADE_NO_DOWNSTREAM_TEXT }
  }
  return { allowed: true, notice: '' }
}

/** 级联入口是否可见（只要可见性的调用方用这枚；要给用户看原因请用 `cascadeRepairGate`） */
export function cascadeRepairAllowed(
  view: CascadeTargetsFact | null | undefined,
  stepKey: string,
): boolean {
  return cascadeRepairGate(view, stepKey).allowed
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
