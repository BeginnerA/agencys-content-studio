/**
 * 运行返修入口的显隐判据：每门都要对上服务端「何时拒」，且链型只吃服务端下发的退场标记。
 * 要拦的改坏：拿「有无创作会话」当链型代理（route 运行也会挂会话、退场链的历史运行也可能查不到会话），
 * 结果是在跑的正常运行被误关单步重跑与级联入口；反过来已退场链的入口漏关，点下去只是服务端一句拒绝。
 * 级联门的范围判定（哪些目标可级联、不可级联的原因）真源在服务端，读模型逐目标下发；
 * 本分节同时拦「前端又自己抄一套范围规则」和「服务端下发被前端忽略」两个方向的腐化。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

type AnyRecord = Record<string, unknown>

/** 服务端级联拒绝码集合（写闸与只读目标集共用；前端翻译表必须与此一一对应） */
const CASCADE_CODES = ['ok', 'run_active', 'run_cancelled', 'bad_status', 'easy_retired', 'bad_step_status', 'bad_chain', 'other_failed', 'upstream_not_ready']

export function makeRepairSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const g = load<{ stepRerunAllowed: (f: AnyRecord) => boolean; cascadeRepairAllowed: (v: AnyRecord | null | undefined, stepKey: string) => boolean; cascadeRepairGate: (v: AnyRecord | null | undefined, stepKey: string) => { allowed: boolean; notice: string }; cascadeReasonText: (reason: string) => string; CASCADE_REASON_TEXTS: Record<string, string>; CASCADE_TARGETS_MISSING_TEXT: string; CASCADE_NO_DOWNSTREAM_TEXT: string; CASCADE_UNKNOWN_REASON_TEXT: string; taskRetryAllowed: (retired: boolean, status: string) => boolean; retryCostConfirmNeeded: (ambiguous: boolean) => boolean; taskRetryRetiredNotice: (retired: boolean, failedCount: number) => string }>('lib/step-repair-gates.ts')
    const facts = (over: AnyRecord = {}): AnyRecord => ({ runStatus: 'completed', stepStatus: 'succeeded', hasOtherFailedStep: false, chainRetired: false, hasAmbiguousTask: false, ...over })
    /** 服务端下发的单个级联目标（默认形态：通用链、可级联、非末步） */
    const target = (over: AnyRecord = {}): AnyRecord => ({ stepKey: 'shot_script', allowed: true, reason: 'ok', chainKeys: ['shot_script', 'shot_images'], hasDownstream: true, title: '分镜脚本', ...over })
    const view = (over: AnyRecord = {}): AnyRecord => ({ chainRetired: false, targets: [target()], ...over })
    const KEY = 'shot_script'
    check(g.stepRerunAllowed(facts()) && g.cascadeRepairAllowed(view(), KEY), '未退场链的收敛运行：单步重跑与级联返修都开（有创作会话不再是隐藏条件）')
    const failedAmbiguous = facts({ runStatus: 'failed', stepStatus: 'failed', hasAmbiguousTask: true })
    check(g.stepRerunAllowed(failedAmbiguous) && g.cascadeRepairAllowed(view({ targets: [target({ allowed: true, reason: 'ok' })] }), KEY), '未退场链带受理不明任务：两门仍开（服务端只在退场链上拦级联，前端不自扩面；计费风险由重试确认闸兜）')
    check(!g.stepRerunAllowed(facts({ chainRetired: true })), '已退场链：单步重跑关闭（服务端 resetStepForRerun 对该链一律拒绝，与 run 状态无关）')
    const retiredTargets = { chainRetired: true, targets: [target({ allowed: false, reason: 'easy_retired' })] }
    check(!g.cascadeRepairAllowed(retiredTargets, KEY), '已退场链的失败运行且无受理不明任务：级联同样关闭——旧救援分档已随服务端对退场链一律 410 而删除，链退场时前端不存在还能救的分支（与单步重跑同形，不留假入口）')
    check(!g.cascadeRepairAllowed({ chainRetired: true, targets: [target({ allowed: false, reason: 'easy_retired' }), target({ stepKey: 'shot_images', allowed: false, reason: 'easy_retired' })] }, 'shot_images'), '已退场链的已完成运行：级联关闭（服务端已把退场链的级联一律 410，逐目标都带 easy_retired，这条关闭只是它的子集）')
    check(!g.cascadeRepairAllowed({ chainRetired: true, targets: [] }, KEY) && !g.cascadeRepairAllowed({ chainRetired: true, targets: [target({ allowed: true, reason: 'ok', hasAmbiguousTask: true })] }, KEY), '已退场链带受理不明任务 / 目标清单为空：级联关闭（旧口径按任务受理分档，现服务端只按链身份一律拒，前端这条同样落在其内）')
    check(!g.stepRerunAllowed(facts({ runStatus: 'running' })) && !g.stepRerunAllowed(facts({ runStatus: 'waiting_input' })) && !g.stepRerunAllowed(facts({ runStatus: 'cancelled' })), '未收敛运行（执行中 / 等闸门 / 已取消）：单步重跑不开')
    check(!g.stepRerunAllowed(facts({ stepStatus: 'pending' })), '步骤不是 succeeded/failed：单步重跑不开')
    check(!g.stepRerunAllowed(facts({ runStatus: null })), 'run 状态还没取到：单步重跑不开，空状态不当收敛态')
    check(!g.stepRerunAllowed(facts({ chainRetired: true, runStatus: 'waiting_input' })), '已退场链的闸门暂停 run：链标记不替代收敛态判定，单步门仍不开')
    check(!g.stepRerunAllowed(facts({ hasOtherFailedStep: true })) && g.cascadeRepairAllowed(view(), KEY), '存在其他失败步骤：单步关闭；级联只看服务端该目标的下发结论（前端不把范围规则抄进级联门，抄了就会与服务端两套口径各坏一次）')
    check(!g.cascadeRepairAllowed(view({ targets: [target({ hasDownstream: false })] }), KEY), '末步没有下游：级联入口不开')
    // 级联门的范围事实全部来自服务端下发：run 态、步骤态这些前端不再自己判（判了就与服务端两套口径）。
    check(g.cascadeRepairAllowed(view(), KEY) && g.cascadeRepairAllowed(view({ targets: [target({ hasDownstream: false })] }), KEY) === false, '级联门只认目标上的 allowed 与 hasDownstream：服务端放行且真有下游才开，其余一律不开（run 态与步骤态由服务端折进 allowed）')
    const bodyOf = (src: string, name: string): string => new RegExp('export function ' + name + '\\([\\s\\S]*?\\n}').exec(src)?.[0] ?? ''
    const gateSrc = readFileSync(join(REPO_ROOT, 'apps/web/src/lib/step-repair-gates.ts'), 'utf8')
    const gateCode = lexSource(gateSrc).code
    const cascadeBody = bodyOf(gateCode, 'cascadeRepairGate')
    check(cascadeBody.includes('hasDownstream') && !/runStatus|stepStatus|hasOtherFailedStep|CONVERGED_RUN_STATUSES/.test(cascadeBody), `级联门体内不含前端自推的收敛态/步骤态/其他失败步判据（自推一次就多一套与服务端分叉的口径；实得函数体长度 ${cascadeBody.length}）`)
    check(g.cascadeRepairAllowed(view({ targets: [target({ allowed: false, reason: 'run_active' })] }), KEY) === false && g.cascadeRepairAllowed(view({ targets: [target({ allowed: false, reason: 'bad_step_status' })] }), KEY) === false, '运行未收敛 / 步骤非终态：服务端把结论折进 reason，前端据此关闭入口（不再自己重判 run 与步骤状态）')
    const factKeys = [...(/export interface RepairGateFacts \{([\s\S]*?)\n\}/.exec(gateCode)?.[1] ?? '').matchAll(/^\s*([A-Za-z][A-Za-z0-9]*)\??:/gm)].map((m) => m[1] ?? '')
    check(factKeys.join(',') === 'runStatus,stepStatus,hasOtherFailedStep,chainRetired,hasAmbiguousTask', `单步门可拿到的事实键集钉死（新增事实必须同步判据与本针，防服务端已下发而显隐没吃：[${factKeys.join(',')}]）`)
    const ifaceKeys = (src: string, name: string): string[] => [...(new RegExp('export interface ' + name + ' \\{([\\s\\S]*?)\\n\\}').exec(src)?.[1] ?? '').matchAll(/^\s*([A-Za-z][A-Za-z0-9]*)\??:/gm)].map((m) => m[1] ?? '')
    const serverFields = 'stepKey,allowed,reason,chainKeys,hasDownstream,title'
    check(ifaceKeys(gateCode, 'CascadeTargetFact').join(',') === serverFields, `判据侧级联目标的结构声明与服务端字段逐字同形（漂移即红：实得 [${ifaceKeys(gateCode, 'CascadeTargetFact').join(',')}]）`)
    check(ifaceKeys(gateCode, 'CascadeTargetsFact').join(',') === 'chainRetired,targets', '判据侧目标视图的形状声明含 chainRetired 与 targets 两键（与服务端 CascadeTargetsView 同形）')
    // ①末步有意更严：服务端放行末步，前端有意不开——这条是裁定，不许"顺手对齐服务端"。
    const lastStepView = view({ targets: [target({ allowed: true, reason: 'ok', chainKeys: ['shot_script'], hasDownstream: false })] })
    check(g.cascadeRepairAllowed(lastStepView, KEY) === false && g.cascadeRepairGate(lastStepView, KEY).notice === g.CASCADE_NO_DOWNSTREAM_TEXT, `末步有意更严：服务端 allowed=true 而 hasDownstream=false ⇒ 前端仍不开级联，且给出末步专句而非空说明（实得「${g.cascadeRepairGate(lastStepView, KEY).notice}」`)
    check(g.stepRerunAllowed(facts()) && !g.cascadeRepairAllowed(lastStepView, KEY), '末步：单步仍开而级联不开——服务端 assertChainRepairable 其实接受以末步为目标，前端有意更严（级联的语义是连带下游重做）')
    // ②chainRetired 整体隐藏：依据是标记本身，不是逐条数 reason。
    check(g.cascadeRepairAllowed({ chainRetired: true, targets: [target({ allowed: true, reason: 'ok' })] }, KEY) === false, 'chainRetired=true 整体隐藏：即使装配错位让某条目标仍写着 allowed=true，前端也按标记关闭（隐藏判据不逐条数 reason，也不被单条放行翻盘）')
    check(cascadeBody.indexOf('chainRetired') > -1 && cascadeBody.indexOf('chainRetired') < cascadeBody.indexOf('stepKey ==='), '级联门体内 chainRetired 先于逐目标查找命中（顺序即语义：先整体隐藏，再谈单条目标）')
    // ③三枚依赖图原因各有可见中文（本轮消掉的那条已知不等价）。
    const graphCodes = ['bad_chain', 'other_failed', 'upstream_not_ready']
    graphCodes.forEach((code) => {
      const d = g.cascadeRepairGate(view({ targets: [target({ allowed: false, reason: code })] }), KEY)
      check(!d.allowed && d.notice.length > 0 && /[㐀-䶿一-鿿]/.test(d.notice) && d.notice === g.CASCADE_REASON_TEXTS[code], `${code}：入口关闭且有可见中文说明「${d.notice}」`)
    })
    check(new Set(graphCodes.map((code) => g.CASCADE_REASON_TEXTS[code])).size === 3, '依赖图三枚原因的说明各不相同（同一句糊三事等于没告诉用户该修哪一步）')
    // ④cascadeTargets 缺失守卫：装配腐化的唯一报警器，必须自己出声。
    check(g.cascadeRepairAllowed(undefined, KEY) === false && g.cascadeRepairGate(undefined, KEY).notice === g.CASCADE_TARGETS_MISSING_TEXT, 'cascadeTargets 整份缺失：判不可级联并给装配缺失说明（宁可少开入口绝不给假入口，也不静默隐藏）')
    check(g.cascadeRepairAllowed(null, KEY) === false && g.cascadeRepairAllowed({ chainRetired: false }, KEY) === false && g.cascadeRepairAllowed({ chainRetired: false, targets: 'oops' }, KEY) === false, '视图为 null / targets 缺失 / targets 不是数组：一律按缺失关闭（不把畸形载荷当放行）')
    check(g.cascadeRepairAllowed(view(), 'other_step') === false && g.cascadeRepairGate(view(), 'other_step').notice === g.CASCADE_TARGETS_MISSING_TEXT, '该步骤键不在 targets 内：同样判缺失并报警（读模型漏装配某一步时不静默放行）')
    check(g.CASCADE_TARGETS_MISSING_TEXT !== g.CASCADE_NO_DOWNSTREAM_TEXT && g.CASCADE_TARGETS_MISSING_TEXT !== g.CASCADE_REASON_TEXTS.easy_retired && g.CASCADE_NO_DOWNSTREAM_TEXT !== g.CASCADE_UNKNOWN_REASON_TEXT, '缺失报警、末步说明、退场说明、未知码兜底四句各不相同（混用会让读者把装配故障读成业务拒绝）')
    // 翻译表单点导出：九枚码全覆盖、无英文枚举外泄、未知码有兜底。
    const texts = g.CASCADE_REASON_TEXTS
    const bareCodes = CASCADE_CODES.filter((c) => typeof texts[c] !== 'string' || texts[c].length === 0 || !/[㐀-䶿一-鿿]/.test(texts[c]))
    check(bareCodes.length === 0, `九枚级联拒绝码逐枚都有中文说明（缺码：${bareCodes.join('、') || '无'}）`)
    check(Object.keys(texts).length === CASCADE_CODES.length && CASCADE_CODES.every((c) => c in texts), `翻译表键集与服务端码集合一一对应，既不漏也不夹带前端自造码（实得 ${Object.keys(texts).length} 枚：[${Object.keys(texts).join(',')}]）`)
    check(g.cascadeReasonText('brand_new_code') === g.CASCADE_UNKNOWN_REASON_TEXT && g.cascadeReasonText('bad_chain').length > 0, '未收录的码走兜底句：服务端加码时不给空说明（拒绝却无声等价于假入口旁边的一段沉默）')
    check(CASCADE_CODES.every((c) => g.cascadeReasonText(c) !== c) && g.cascadeReasonText('bad_chain') !== 'bad_chain', '任何码都不会把英文枚举原样甩给用户（本轮登记在案的退场口径：界面措辞不外泄内部码）')
    check(g.cascadeRepairGate.length === 2 && g.cascadeRepairAllowed.length === 2, `级联门入参是「服务端目标视图 + 本步骤键」，不收前端自推的布尔袋（实得 ${g.cascadeRepairGate.length}/${g.cascadeRepairAllowed.length}）`)
    check(g.retryCostConfirmNeeded.length === 1 && g.taskRetryAllowed.length === 2, `成本确认与重试可见两门不吃链标记（入参个数钉死，防把退场态重新接回计费确认：实得 ${g.retryCostConfirmNeeded.length}/${g.taskRetryAllowed.length}）`)
    check(g.taskRetryAllowed(false, 'failed') && g.taskRetryAllowed(false, 'cancelled') && !g.taskRetryAllowed(true, 'failed') && !g.taskRetryAllowed(true, 'cancelled') && !g.taskRetryAllowed(false, 'processing'), '任务级重试：未退场链放 failed 与 cancelled（与服务端重试端点、画布 retryables 同集合），已退场链两态一律不给，其余状态不给')
    check(g.retryCostConfirmNeeded(true) && !g.retryCostConfirmNeeded(false), '重试前的成本确认只看任务是否受理状态不明（重复计费风险与链型无关）')
    const note = g.taskRetryRetiredNotice(true, 2)
    check(note.length > 0 && note.includes('重试') && g.taskRetryRetiredNotice(true, 0) === '' && g.taskRetryRetiredNotice(false, 2) === '', `重试被停用时给一行可见原因，无可重试任务时不占位（实得「${note}」）`)
    check(note === '该运行来自已下线的轻松创作流程，任务级重试已停用；已生成的产物仍可在运行详情与素材库查看。' && !gateSrc.includes('在创作会话中查看'), '退场说明文案钉死为与服务端 410 同出口（运行详情与素材库），旧句「创作会话中查看」在判据文件全文不再出现——新串整句命中、旧串锚点落空，两侧都是实证不是空操作')
    // 级联档的退场说明原先只有服务端那一侧有整句针，前端表里同档那句无人对账——单边改写会静默漂成两套口径。
    // 这里既钉住前端整句，又跨文件回读服务端定稿句做逐字对照；两侧有意保留的差别只有动作名（界面按钮叫级联返修，
    // 服务端 410 原文是契约面不改）与句末标点，除此之外任一处改动都判红。
    const cascadeRetired = g.CASCADE_REASON_TEXTS.easy_retired ?? ''
    check(cascadeRetired === '所属运行来自已下线的轻松创作批准链，不再提供级联返修；历史产物可在运行详情与素材库查看。', `级联档退场说明整句钉死（措辞随界面按钮词表；实得「${cascadeRetired}」`)
    const serverCascadeSentence = /new WorkbenchError\('easy_retired', '([^']+)', 410\)/.exec(readFileSync(join(REPO_ROOT, 'apps/server/src/services/shot/inspect.ts'), 'utf8'))?.[1] ?? ''
    check(serverCascadeSentence.startsWith('所属运行来自已下线的轻松创作批准链，不再提供') && serverCascadeSentence.endsWith('历史产物可在运行详情与素材库查看'), `服务端级联定稿句仍与前端同前缀、同出口（出口写歪一次，用户就在两页拿到两个去处；实得「${serverCascadeSentence}」`)
    check(cascadeRetired.replace('级联返修', '级联重跑').replace(/。$/, '') === serverCascadeSentence, `级联档两侧除动作名与句末标点外逐字相同（实得服务端「${serverCascadeSentence}」`)
    // 接线以源码形态钉住（探针不执行 Vue 组件）：说明行要有渲染出口，链型标记必须来自服务端详情字段
    const tp = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/components/run/TaskPanel.vue'), 'utf8')).code
    check(/v-if="showRetry\(t\)"/.test(tp) && /class="retired-note"/.test(tp) && /sum\.value\.retryable/.test(tp), 'TaskPanel：重试按钮走判据函数，停用说明按可重试集合（failed+cancelled）计数且有渲染出口（按钮不会静默消失）')
    const rdPath = join(REPO_ROOT, 'apps/web/src/views/run-detail/use-run-detail.ts')
    const rd = lexSource(readFileSync(rdPath, 'utf8')).code
    check(!/\bisCreationRun\b/.test(rd) && /chainRetired: resumeRetired\.value/.test(rd), '运行详情：链型只从服务端 resumeRetired 取，会话存在性代理不再参与写入口判定')
    // ⑤结构针：级联范围规则不再在前端自行推导（行 seq 推下游、自扫其他失败步、自己解依赖图一律判红）
    check(!/hasDownstreamStep/.test(gateCode) && !/hasDownstreamStep/.test(rd), '前端自推的「本步之后还有步骤行」布尔已从判据与调用方一并退场（末步事实只吃服务端下发的 hasDownstream）')
    check(!/seq\s*>/.test(rd), '运行详情不再用「行 seq 更大」自行推级联下游范围')
    check(!/chainKeysOf|upstreamKeysOf|resolveChainGraph/.test(rd), '运行详情不解析依赖图也不求上游键集（模板图判定只有一个真源，在服务端）')
    check(/cascadeRepairGate\(detail\.value\?\.cascadeTargets/.test(rd) && /function cascadeStepNotice\(s: RunStep\): string \{\n\s*return cascadeGate\(s\)\.notice/.test(rd), '级联门的输入是服务端详情下发的 cascadeTargets，且拒绝说明与可见性同取一次门判定（不是页面另写一份文案）')
    const ri = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/views/run-detail/RunInspector.vue'), 'utf8')).code
    check(/v-if="cascadeNote"/.test(ri) && /canCascadeStep\(s\)/.test(ri) && /cascadeStepNotice\(s\)/.test(ri), '运行详情右栏给级联拒绝留了渲染出口：按选中步骤取判据文案，入口关闭时用户看得见原因（不是静默消失）')
    const bt = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/lib/types/base.ts'), 'utf8')).code
    const pc = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/lib/types/pipeline-canvas.ts'), 'utf8')).code
    check(ifaceKeys(bt, 'CascadeTarget').join(',') === serverFields, `前端类型镜像的服务端字段逐字同形（漂移即红：实得 [${ifaceKeys(bt, 'CascadeTarget').join(',')}]）`)
    check(ifaceKeys(bt, 'CascadeTargetsView').join(',') === 'chainRetired,targets' && /cascadeTargets\?:\s*CascadeTargetsView/.test(bt), '运行详情读模型镜像了 cascadeTargets 顶层字段（服务端已下发而前端没类型，等于判据拿不到事实）')
    check(/cascadeTargets\?:\s*CascadeTargetsView/.test(pc) && !/import[^;]*from '\.\.\/\.\.\/\.\.\/server/.test(pc) && !/from '@acs\/server/.test(pc), '画布 runActions 镜像同一份 cascadeTargets，且前端类型不 import 服务端源码（两侧同形靠本针而不是跨包引用）')
    const dw = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/components/pipeline-canvas/drawer/use-canvas-drawer.ts'), 'utf8')).code
    check(/retryCostConfirmNeeded\(t\.ambiguous === true\)/.test(tp) && /retryCostConfirmNeeded\(t\.ambiguous === true\)/.test(dw), '任务重试的成本确认闸只看受理状态：运行详情与画布抽屉两处同判据，链型标记不得再削弱它')
    const dwTpl = readFileSync(join(REPO_ROOT, 'apps/web/src/components/pipeline-canvas/drawer/index.vue'), 'utf8')
    const canvasIndex = readFileSync(join(REPO_ROOT, 'apps/web/src/views/canvas/index.vue'), 'utf8')
    const cascadeFn = /async function doCascadeRerun\(\)[\s\S]*?\n  \}/.exec(dw)?.[0] ?? ''
    const cascadeGateComputed = /const cascadeGate = computed\(\(\) => \{[\s\S]*?\n  \}\)/.exec(dw)?.[0] ?? ''
    check(cascadeGateComputed.includes('cascadeRepairGate(props.cascadeTargets') && /cascadeTargets\?:/.test(dw) && /:cascade-targets="runCanvas\?\.runActions\.cascadeTargets/.test(canvasIndex) && !/function\s+cascadeRepairGate|CASCADE_REASON_TEXTS|easy_retired/.test(dw) && (gateCode.match(/export function cascadeRepairGate\(/g) ?? []).length === 1, '画布抽屉级联入口消费唯一判据 cascadeRepairGate（由 runActions.cascadeTargets 供数），抽屉内无第二份判据或拒绝码表')
    check(/@click="doCascadeRerun"/.test(dwTpl) && /:disabled="[^"]*!cascadeGate\?\.allowed[^"]*cascadeBusy/.test(dwTpl) && /cascadeGate\.notice/.test(dwTpl) && /!cascadeGate\.allowed/.test(dwTpl), '画布抽屉级联返修入口拒绝时可见：按钮由 cascadeGate.allowed 控制禁用态并在面板内渲染 cascadeGate.notice，不静默隐藏')
    const confirmIdx = cascadeFn.indexOf('confirmDialog(')
    const cascadeApiIdx = cascadeFn.indexOf('stepApi.rerunCascade(')
    check(cascadeFn.includes('cascadeRepairGate(props.cascadeTargets') && confirmIdx >= 0 && cascadeApiIdx > confirmIdx && cascadeFn.includes('会连带下游重做、可能产生计费') && !/\bfetch\(|axios/.test(cascadeFn), '画布抽屉级联返修付费确认：先过判据，再经既有 confirmDialog 明示连带下游重做与可能计费，确认后才调用 stepApi.rerunCascade（无裸请求）')
  }
}
