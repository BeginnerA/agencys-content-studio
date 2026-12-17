/**
 * 配音声线回显的判定与措辞单一真源：启动表单声线面板与「一句话任务」面板共用，
 * 保证人看到的回显与服务端启动闸（voice-effective）的放行/注入行为一致。
 * 语义对齐闸的两条事实：
 * - genderVoice 存在时闸会直接注入该声线并放行，实例男声/未设置不再是最终生效值；
 * - 实例现配音色是未过音色库核验的克隆引用时，该令牌不会被执行链使用，
 *   展示它等于假承诺，改说「无效引用」；此形态连确认勾选都不放行。
 */
import type { VoiceOverride } from './types'

/** 实例档生效声线是否为核验未通过的克隆引用（幽灵态） */
export function isGhostInstanceVoice(v: VoiceOverride): boolean {
  return v.source === 'instance' && !!v.cloneIssue && v.cloneIssue !== 'ok'
}

/** 幽灵态所属音频实例的归属描述（指明该修正哪个实例） */
export function ghostInstDesc(v: VoiceOverride): string {
  return v.providerKey ? `${v.providerKey}/${v.model ?? '?'}` : '默认音频实例'
}

/** 生效声线展示值：本集手填优先；幽灵态不展示假承诺令牌而说「无效引用」；其余按预填生效值 */
export function effectiveVoiceDisplay(
  v: VoiceOverride | null,
  runVoice: string,
): string {
  const s = runVoice.trim()
  if (s) return s
  if (v && isGhostInstanceVoice(v))
    return `无效引用（${ghostInstDesc(v)}现配音色不可用）`
  return v?.voice || '未设定'
}

/** 声线来源的中文标签（上屏用；未登记的来源按「未设置」说） */
export const VOICE_SOURCE_LABEL: Record<string, string> = {
  run: '本集覆盖',
  template: '模板默认',
  settings: '项目设置',
  instance: '全局实例',
  unset: '未设置',
}

/**
 * 生效声线的来源标签：本集已填即「本集覆盖」——服务端预填只反映已保存状态，
 * 不随输入变化，因此来源由前端按实际提交口径判。
 */
export function voiceSourceLabel(
  v: VoiceOverride | null,
  runVoice: string,
): string {
  if (runVoice.trim()) return VOICE_SOURCE_LABEL.run!
  return VOICE_SOURCE_LABEL[v?.source ?? 'unset'] ?? VOICE_SOURCE_LABEL.unset!
}

/** 性别自动选用话术：存在性别推导声线且本集未显式填写时，闸将按此注入放行；不适用返回空串 */
export function genderEchoSuffix(
  v: VoiceOverride | null,
  runVoice: string,
): string {
  if (!v?.genderVoice || runVoice.trim()) return ''
  return `→ ${v.genderVoice}（按人设「${v.genderCharacter ?? ''}」性别自动选用）`
}

/** 配音池空的成因话术（能力判定后无一可配音行）：闸绝对拒绝，确认勾选无意义；逐行区分转写登记与用途不明 */
export function audioBlockedDesc(v: VoiceOverride | null): string {
  const b = v?.audioBlocked
  if (!b) return ''
  const scope = b.provider ? `${b.provider} ` : ''
  const fmt = (i: { name: string; model: string | null }) =>
    `${i.name}（${i.model ?? '未填型号'}）`
  const asr = b.instances.filter((i) => i.reason !== 'unknown')
  const unknown = b.instances.filter((i) => i.reason === 'unknown')
  const causes: string[] = []
  if (asr.length) causes.push(`按转写用途登记：${asr.map(fmt).join('、')}`)
  if (unknown.length)
    causes.push(
      `用途判不出（非已知型号族、未声明能力也未登记配音声线）：${unknown.map(fmt).join('、')}`,
    )
  return (
    `该${scope}音频实例池没有可用配音实例——现有实例${causes.join('；')}。` +
    `配音请求发给转写或未知用途端点不会得到可靠声音。` +
    `请到系统设置 → API 实例新建或启用一个配音实例；用途看不出来的实例在其扩展参数声明配音能力` +
    `（audio_caps 含 "tts"）或登记配音声线即可入选，确认勾选无法放行。`
  )
}

/** 性别注入被拦的成因话术：needsAck 场景下解释「为什么不按人设性别自动选声」，而不是静默只剩一个勾选框 */
export function genderBlockedNote(v: VoiceOverride | null): string {
  if (!v?.genderBlocked || !v.gender) return ''
  const g = v.gender === 'female' ? '女声' : '男声'
  const who = `人设「${v.genderCharacter ?? ''}」为${g}`
  switch (v.genderBlocked) {
    case 'no_catalog':
      return `${who}，但该配音端点未登记候选声线目录，无法按性别挑选${g}；请显式选声线，或确认后沿用实例现配`
    case 'unaligned':
      return `${who}，但实例现配音线「${v.instanceVoice ?? ''}」与候选目录不同族对不上，不会把可用声音换成未核实令牌；请显式选声线，或知情确认沿用实例现配`
    case 'no_gendered':
      return `${who}，但候选目录里没有标注${g}的声线，不替你猜声；请显式选声线，或确认后沿用默认`
    default:
      return ''
  }
}

/**
 * 手输声线的即时预警（与服务端显式档核验同判据的本地子集）：
 * 非 ASCII 令牌执行时按无效静默丢弃、目录有枚举却不含该值提交必被供应商拒；
 * clone: 令牌由音色库核验、无枚举供应商不判——两者返回空串。
 */
export function manualVoiceIssue(
  v: VoiceOverride | null,
  runVoice: string,
): string {
  const s = runVoice.trim()
  if (!s || !v || s.startsWith('clone:')) return ''
  if (!/^[\x20-\x7e]+$/.test(s))
    return '声线令牌含非 ASCII 字符，执行时会被当作无效丢弃并静默回落到默认实例声线（等于没指定）；请改用候选声线或供应商文档中的 ASCII 音色名'
  if (v.candidates.length > 0 && !v.candidates.some((c) => c.value === s))
    return `输入「${s}」不在该配音端点的候选声线内，提交会被供应商拒绝；请从候选选择，或确认该实例真实支持此音色`
  return ''
}
