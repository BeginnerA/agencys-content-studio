/**
 * 模板目录（Agent 路由决策的「可调度清单」真源）。
 * 轻松创作 Agent 化后，LLM 不再受限于 easy-* 二选一，而是从专业模板全目录中智能选型；
 * 目录 = listTemplates() 摘要 + inputs 声明面（kind/required/options/default/range/visible_when）+ 能力事实（推荐下游、是否自带强制审阅闸、是否自带配音／剪辑合成／合规核验环节），
 * 供 LLM 产出可物化的 inputSpec；服务端以 snapshot() 快照，确认前重验「目录命中 + 版本一致」，
 * 避免确认间隙模板被修改导致执行内容与决策时所见不一致（同 planHash 作废律）。
 * 对话专用内部模板不进目录：那是 Agent 的 easy 模式专用执行载体，不是调度目标。
 */
import { listTemplates, loadTemplate } from '../../../pipeline/loader'
import type { TemplateGate, TemplateInputDef } from '../../../pipeline/types'
import { formatInputRange } from '../../../pipeline/types'
import { isCreationTemplate } from '../retired-easy-templates'

export interface CatalogInput {
  key: string
  label?: string
  kind: TemplateInputDef['kind']
  required: boolean
  options?: string[]
  default?: string | number | boolean | string[]
  /** 数值输入值域（闭区间）：模型据此把用户口述的数字收敛进合法范围，越界会被启动校验拒绝 */
  range?: TemplateInputDef['range']
  /** 条件显隐表达式：表达为假时该输入不参与必填校验（同名字段在下游被剔除），必填与否随此条件切换 */
  visibleWhen?: string
}

export interface CatalogEntry {
  key: string
  name: string
  description?: string
  genre: string
  version: number
  stepCount: number
  scene?: string
  next?: string[]
  inputs: CatalogInput[]
  /**
   * 是否自带「不可免审」的人工审阅闸口：存在某步 gate.mode=required 且未声明 skip_label。
   * 声明 skip_label 的闸口可一键免审直过（产物保留），不算强制审片；带条件（gate.when）的闸口
   * 仍计入——静态无法判定是否触发，宁保守登记为有闸口，真正不执行时由运行期跳过。
   */
  reviewGate: boolean
  /**
   * 是否自带配音步骤（声音设计角色的调度范围真源）：无配音步骤的链不产人声轨，
   * 运行期声线选择对它没有作用点，故不可由声音设计署名。
   */
  voiceTrack: boolean
  /**
   * 是否自带剪辑合成作用点（剪辑合成角色的调度范围真源）：有成片合成或字幕步骤的链才有时间线、
   * 镜长与字幕时序可返修；纯图文／脚本链不产这些产物，署名为剪辑合成即是空头问责。
   */
  postEdit: boolean
  /**
   * 是否自带合规核验步骤（合规审校角色的调度范围真源）：跑过词库核验的链才会留下命中与分级事实，
   * 「改哪个词、为什么会被限流」在这类链上可复算；不跑核验的链上该角色无从指认具体命中。
   */
  complianceCheck: boolean
}

/** 模板是否含强制人工审阅闸（审片质检角色的调度范围真源，取自已解析的步骤定义） */
function hasForcedReviewGate(steps: Array<{ gate?: TemplateGate }>): boolean {
  return steps.some((s) => s.gate?.mode === 'required' && !s.gate.skip_label)
}

/**
 * 模板是否含配音步骤（声音设计角色的调度范围真源）：action 名取自 pipeline 动作白名单 KNOWN_ACTIONS
 * 里的 'tts'。没有配音步骤即不产人声轨——声线／语速／情绪类判断在这条链上没有作用点。
 */
function hasVoiceTrackStep(steps: Array<{ action: string }>): boolean {
  return steps.some((s) => s.action === 'tts')
}

/**
 * 模板是否含剪辑合成作用点（剪辑合成角色的调度范围真源）：action 名取自 KNOWN_ACTIONS 里的
 * 'ffmpeg_merge'（成片合成：拼接、镜长、配乐叠放）与 'subtitle'（字幕烧录：时序与样式）。
 * 两者今日同面（同一批产线各含一步），分开判定是为了「只出字幕不合成」的链也不会被漏认。
 */
function hasPostEditStep(steps: Array<{ action: string }>): boolean {
  return steps.some((s) => s.action === 'ffmpeg_merge' || s.action === 'subtitle')
}

/**
 * 模板是否含合规核验步骤（合规审校角色的调度范围真源）：action 名取自 KNOWN_ACTIONS 里的
 * 'compliance_check'。没跑核验即没有命中与分级记录，审校意见只能凭语感，无法指认改哪条词。
 */
function hasComplianceStep(steps: Array<{ action: string }>): boolean {
  return steps.some((s) => s.action === 'compliance_check')
}

/** 全量可调度目录（排除对话专用模板；坏文件由 listTemplates 自身跳过并告警） */
export function buildTemplateCatalog(): CatalogEntry[] {
  const out: CatalogEntry[] = []
  for (const meta of listTemplates()) {
    if (isCreationTemplate(meta.key)) continue
    try {
      const tpl = loadTemplate(meta.key)
      out.push({
        key: meta.key,
        name: meta.name,
        description: meta.description,
        genre: meta.genre,
        version: meta.version,
        stepCount: meta.stepCount,
        scene: meta.scene,
        next: meta.next,
        reviewGate: hasForcedReviewGate(tpl.steps),
        voiceTrack: hasVoiceTrackStep(tpl.steps),
        postEdit: hasPostEditStep(tpl.steps),
        complianceCheck: hasComplianceStep(tpl.steps),
        inputs: tpl.inputs.map((i) => ({
          key: i.key,
          label: i.label,
          kind: i.kind,
          required: i.required,
          ...(i.options ? { options: i.options } : {}),
          ...(i.default !== undefined ? { default: i.default } : {}),
          ...(i.range ? { range: i.range } : {}),
          ...(i.visible_when ? { visibleWhen: i.visible_when } : {}),
        })),
      })
    } catch {
      // 坏模板已被 listTemplates 列入 meta 但 loadTemplate 失败时跳过，不让目录整体崩
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** 注入规划 LLM 的紧凑目录文本（每模板一段：key/版本/用途/输入面/推荐下游） */
export function renderCatalogForPrompt(catalog: CatalogEntry[]): string {
  return catalog.map((t) => {
    const inputs = t.inputs.length
      ? t.inputs.map((i) => {
        const opts = i.options ? `，可选值=${i.options.join('|')}` : ''
        const def = i.default !== undefined ? `，默认=${JSON.stringify(i.default)}` : ''
        // 值域必须让模型看见：否则用户报的越界数字会被原样填进 inputSpec，到启动校验才被拒
        const rng = i.range ? `，范围=${formatInputRange(i.range)}` : ''
        // 条件必填必须让模型看见：只标「必填」不标条件时，互斥的两个分支会同时读成必填，逼模型去反问用户
        const when = i.visibleWhen ? `，仅当 ${i.visibleWhen}` : ''
        return `${i.key}(${i.kind}${i.required ? ',必填' : ',可选'}${opts}${def}${rng}${when})`
      }).join('；')
      : '（无声明输入）'
    const next = t.next?.length ? `\n  推荐下游: ${t.next.join(', ')}` : ''
    // 闸口事实进提示词：只接具备该能力的链，模型看不到这条就只能瞎选再被拉回（各角色的调度范围见注册表注入行）
    const gate = t.reviewGate ? '\n  自带不可免审的人工审阅闸口' : ''
    const voice = t.voiceTrack ? '\n  含配音环节（运行期声线在此生效）' : ''
    const edit = t.postEdit ? '\n  含剪辑合成环节（成片拼接与字幕时序在此返修）' : ''
    const law = t.complianceCheck ? '\n  含合规核验环节（词库命中与分级在此产出）' : ''
    return `- ${t.key} v${t.version}「${t.name}」${t.scene ? `[${t.scene}]` : ''}: ${t.description ?? '（无描述）'}\n  输入: ${inputs}${next}${gate}${voice}${edit}${law}`
  }).join('\n')
}
