/**
 * 运行返修入口的显隐判据：每门都要对上服务端「何时拒」，且链型只吃服务端下发的退场标记。
 * 要拦的改坏：拿「有无创作会话」当链型代理（route 运行也会挂会话、退场链的历史运行也可能查不到会话），
 * 结果是在跑的正常运行被误关单步重跑与级联入口；反过来已退场链的入口漏关，点下去只是服务端一句拒绝。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

type AnyRecord = Record<string, unknown>

export function makeRepairSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const g = load<{ stepRerunAllowed: (f: AnyRecord) => boolean; cascadeRepairAllowed: (f: AnyRecord) => boolean; taskRetryAllowed: (retired: boolean, status: string) => boolean; retryCostConfirmNeeded: (ambiguous: boolean) => boolean; taskRetryRetiredNotice: (retired: boolean, failedCount: number) => string }>('lib/step-repair-gates.ts')
    const facts = (over: AnyRecord = {}): AnyRecord => ({ runStatus: 'completed', stepStatus: 'succeeded', hasOtherFailedStep: false, hasDownstreamStep: true, chainRetired: false, hasAmbiguousTask: false, ...over })
    check(g.stepRerunAllowed(facts()) && g.cascadeRepairAllowed(facts()), '未退场链的收敛运行：单步重跑与级联返修都开（有创作会话不再是隐藏条件）')
    const failedAmbiguous = facts({ runStatus: 'failed', stepStatus: 'failed', hasAmbiguousTask: true })
    check(g.stepRerunAllowed(failedAmbiguous) && g.cascadeRepairAllowed(failedAmbiguous), '未退场链带受理不明任务：两门仍开（服务端只在退场链上拦级联，前端不自扩面；计费风险由重试确认闸兜）')
    check(!g.stepRerunAllowed(facts({ chainRetired: true })), '已退场链：单步重跑关闭（服务端 resetStepForRerun 对该链一律拒绝，与 run 状态无关）')
    check(!g.cascadeRepairAllowed(facts({ chainRetired: true, runStatus: 'failed', stepStatus: 'failed' })), '已退场链的失败运行且无受理不明任务：级联同样关闭——旧救援分档已随服务端对退场链一律 410 而删除，链退场时前端不存在还能救的分支（与单步重跑同形，不留假入口）')
    check(!g.cascadeRepairAllowed(facts({ chainRetired: true })), '已退场链的已完成运行：级联关闭（服务端已把退场链的级联一律 410，这条关闭只是它的子集）')
    check(!g.cascadeRepairAllowed(facts({ chainRetired: true, runStatus: 'failed', stepStatus: 'failed', hasAmbiguousTask: true })), '已退场链带受理不明任务：级联关闭（旧口径按任务受理分档，现服务端只按链身份一律拒，前端这条同样落在其内）')
    check(!g.stepRerunAllowed(facts({ runStatus: 'running' })) && !g.cascadeRepairAllowed(facts({ runStatus: 'waiting_input' })) && !g.stepRerunAllowed(facts({ runStatus: 'cancelled' })), '未收敛运行（执行中 / 等闸门 / 已取消）：两门都不开')
    check(!g.stepRerunAllowed(facts({ stepStatus: 'pending' })) && !g.cascadeRepairAllowed(facts({ stepStatus: 'skipped' })), '步骤不是 succeeded/failed：两门都不开')
    check(!g.stepRerunAllowed(facts({ hasOtherFailedStep: true })) && g.cascadeRepairAllowed(facts({ hasOtherFailedStep: true })), '存在其他失败步骤：单步关闭，级联把范围判定交给服务端返修 preview（前端不重抄一套范围规则）')
    check(!g.cascadeRepairAllowed(facts({ hasDownstreamStep: false })), '末步没有下游：级联入口不开')
    // 下面五枚来自真库只读派生对账（逐 run 比对服务端允许集与前端可见集）后落进纯函数面的边界：等价与不等价都直述，不靠措辞糊过去。
    check(g.stepRerunAllowed(facts({ hasDownstreamStep: false })) && !g.cascadeRepairAllowed(facts({ hasDownstreamStep: false })), '末步：单步仍开而级联不开——服务端 assertChainRepairable 其实接受以末步为目标，前端有意更严（级联的语义是连带下游重做）')
    check(!g.stepRerunAllowed(facts({ runStatus: null })) && !g.cascadeRepairAllowed(facts({ runStatus: null })), 'run 状态还没取到：两门都不开，空状态不当收敛态')
    check(!g.stepRerunAllowed(facts({ chainRetired: true, runStatus: 'waiting_input' })) && !g.cascadeRepairAllowed(facts({ chainRetired: true, runStatus: 'waiting_input' })), '已退场链的闸门暂停 run：链标记不替代收敛态判定，两门都不开')
    check(g.retryCostConfirmNeeded.length === 1 && g.taskRetryAllowed.length === 2, `成本确认与重试可见两门不吃链标记（入参个数钉死，防把退场态重新接回计费确认：实得 ${g.retryCostConfirmNeeded.length}/${g.taskRetryAllowed.length}）`)
    const gateCode = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/lib/step-repair-gates.ts'), 'utf8')).code
    const factKeys = [...(/export interface RepairGateFacts \{([\s\S]*?)\n\}/.exec(gateCode)?.[1] ?? '').matchAll(/^\s*([A-Za-z][A-Za-z0-9]*)\??:/gm)].map((m) => m[1] ?? '')
    check(factKeys.join(',') === 'runStatus,stepStatus,hasOtherFailedStep,hasDownstreamStep,chainRetired,hasAmbiguousTask', `判据可拿到的事实键集钉死（新增事实必须同步判据与本针，防服务端已下发而显隐没吃：[${factKeys.join(',')}]）`)
    check(g.taskRetryAllowed(false, 'failed') && g.taskRetryAllowed(false, 'cancelled') && !g.taskRetryAllowed(true, 'failed') && !g.taskRetryAllowed(true, 'cancelled') && !g.taskRetryAllowed(false, 'processing'), '任务级重试：未退场链放 failed 与 cancelled（与服务端重试端点、画布 retryables 同集合），已退场链两态一律不给，其余状态不给')
    check(g.retryCostConfirmNeeded(true) && !g.retryCostConfirmNeeded(false), '重试前的成本确认只看任务是否受理状态不明（重复计费风险与链型无关）')
    const note = g.taskRetryRetiredNotice(true, 2)
    check(note.length > 0 && note.includes('重试') && g.taskRetryRetiredNotice(true, 0) === '' && g.taskRetryRetiredNotice(false, 2) === '', `重试被停用时给一行可见原因，无可重试任务时不占位（实得「${note}」）`)
    check(note === '该运行来自已下线的轻松创作流程，任务级重试已停用；已生成的产物仍可在运行详情与素材库查看。' && !readFileSync(join(REPO_ROOT, 'apps/web/src/lib/step-repair-gates.ts'), 'utf8').includes('在创作会话中查看'), '退场说明文案钉死为与服务端 410 同出口（运行详情与素材库），旧句「创作会话中查看」在判据文件全文不再出现——新串整句命中、旧串锚点落空，两侧都是实证不是空操作')
    // 接线以源码形态钉住（探针不执行 Vue 组件）：说明行要有渲染出口，链型标记必须来自服务端详情字段
    const tp = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/components/run/TaskPanel.vue'), 'utf8')).code
    check(/v-if="showRetry\(t\)"/.test(tp) && /class="retired-note"/.test(tp) && /sum\.value\.retryable/.test(tp), 'TaskPanel：重试按钮走判据函数，停用说明按可重试集合（failed+cancelled）计数且有渲染出口（按钮不会静默消失）')
    const rd = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/views/run-detail/use-run-detail.ts'), 'utf8')).code
    check(!/\bisCreationRun\b/.test(rd) && /chainRetired: resumeRetired\.value/.test(rd), '运行详情：链型只从服务端 resumeRetired 取，会话存在性代理不再参与写入口判定')
    const dw = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/components/pipeline-canvas/drawer/use-canvas-drawer.ts'), 'utf8')).code
    check(/retryCostConfirmNeeded\(t\.ambiguous === true\)/.test(tp) && /retryCostConfirmNeeded\(t\.ambiguous === true\)/.test(dw), '任务重试的成本确认闸只看受理状态：运行详情与画布抽屉两处同判据，链型标记不得再削弱它')
  }
}
