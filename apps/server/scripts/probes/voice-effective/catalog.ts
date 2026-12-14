/**
 * catalog 节：本仓网关声线目录真源的反例钉（零库表；合成出口用本地桩，零真实 provider 调用）。
 * 钉死「静默男声」根治判据：
 * - 逐型号目录默认绝不落 alloy（CosyVoice2 → {model}:alex；qwen/qwen-audio-3.0-tts-flash → longanhuan_v3.6 裸令牌）；
 * - 目录按锚定完整型号命中：qwen3-tts-flash 在线目录未声明音色 → text 型，不借 3.0 的枚举（旧 qwen/* 通配已拆）；
 * - 显式值永远优先但目录不符给响亮 issue（3.0 收 alloy / 收「模型:音色」拼接形态）；
 * - 未知型号与 text 型网关目录返回空——「无可用默认」交预检 missing_voice，不补 alloy；
 * - 退场名单命中即拒：候选/默认/兼容判定与未配置解析全部呈现「已停服务」，无确认放行通道；
 * - clone: 引用不经目录枚举语义（不被目录默认顶掉）；
 * - 执行链末级（resolveVoiceChain 带端点上下文 / synthSpeech 无 opts.voice）绝不把 alloy
 *   落到已知非 OpenAI 音色体系：要么目录默认，要么抛可读拒绝；旧无上下文签名维持 alloy。
 */
import type { Checker } from '../../probe-lib'

const COSY = 'FunAudioLLM/CosyVoice2-0.5B'
const QWEN30 = 'qwen/qwen-audio-3.0-tts-flash'

export const runCatalog = async (checker: Checker): Promise<void> => {
  const check = checker.check
  const gw = await import('../../../src/adapters/gateway-voice-catalog')
  const { resolveTtsVoice, synthSpeech } = await import('../../../src/services/tts')
  const { resolveVoiceChain } = await import('../../../src/pipeline/actions/tts')
  const ve = await import('../../../src/services/voice-effective')

  // —— 目录默认：型号级事实，绝不 alloy ——
  check(gw.gatewayVoiceDefault(COSY) === `${COSY}:alex`, 'CosyVoice2 目录默认 = 「模型:alex」（{model} 按实例型号拼接）')
  check(gw.gatewayVoiceDefault(QWEN30) === 'longanhuan_v3.6', 'qwen-audio-3.0 目录默认 = 裸令牌 longanhuan_v3.6（加模型前缀会被网关 400）')
  check(gw.gatewayVoiceDefault('elevenlabs/anything') === null && gw.gatewayVoiceDefault('hexgrad/Kokoro-82M') === null, 'text 型（音色集未核实）无目录默认 → null（宁缺勿错，不猜枚举）')
  check(gw.gatewayVoiceCandidates(QWEN30)?.length === 12 && (gw.gatewayVoiceCandidates(QWEN30) ?? []).every((v) => v.label === v.value), 'qwen-audio-3.0 十二音色：label 即令牌、无性别事实（2026-12-12 在线目录核实）')
  check(gw.isNonOpenAiVoiceModel('openai/gpt-4o-audio') && !gw.isNonOpenAiVoiceModel('tts-1-hd'), '命名空间形态判非 OpenAI 体系；tts-1* 属 OpenAI 官方语音型号族')

  // —— qwen 命名空间逐型号分治（旧 /^qwen\// 通配把 3.0 的目录错配给全部 qwen/*，已按在线事实拆开）——
  check(gw.gatewayVoiceProfile('qwen/qwen3-tts-flash')?.kind === 'text' && gw.gatewayVoiceCandidates('qwen/qwen3-tts-flash')?.length === 0 && gw.gatewayVoiceDefault('qwen/qwen3-tts-flash') === null, 'qwen/qwen3-tts-flash：在线目录未声明音色 → text 型，无枚举无默认（不跨型号借 3.0 的 12 令牌）')
  check(gw.gatewayVoiceProfile('qwen/qwen-audio-3.1-tts-flash')?.kind === 'text' && gw.gatewayVoiceCandidates('qwen/qwen-audio-3.1-tts-flash')?.length === 0 && gw.gatewayVoiceDefault('qwen/qwen-audio-3.1-tts-flash') === null, 'qwen/qwen-audio-3.1-tts-flash：另立精确键 text 型（2026-12-12 复核目录未声明音色，不借 3.0 枚举、不配默认）')
  const q31Info = ve.voiceCandidatesInfo('openai_audio', 'qwen/qwen-audio-3.1-tts-flash')
  check(q31Info.modelScoped && q31Info.candidates.length === 0, '网关 3.1 形态候选 = 目录空集且 modelScoped——kit provider 级 OpenAI 六音色不冒充候选，集外 qwen 令牌不被预检误拒')
  const q31 = resolveTtsVoice('openai_audio', 'qwen/qwen-audio-3.1-tts-flash', 'longanhuan_v3.1')
  check(q31.voice === 'longanhuan_v3.1' && q31.issue === null, '网关 3.1 形态 + 显式 v3.1 令牌：如实保留、issue 为空（text 型不判集外，A/B 新逻辑不误拒）')
  check(gw.gatewayVoiceProfile('qwen/other-voice-model') === null, 'qwen 命名空间下未登记型号：目录不干预（通配已拆，命名空间不再等价于目录命中）')
  // 百炼侧无斜杠真型号（音色库 id=32 女声链在用的形态）：命名空间闸要求 '/'，天然不在网关叠加作用面
  check(gw.gatewayVoiceProfile('qwen-audio-3.1-tts-flash') === null, '无斜杠 qwen-audio-3.1-tts-flash（百炼在用）：不命中网关目录，退场/枚举新逻辑对其零影响')
  const id32 = resolveTtsVoice('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash', 'longanhuan_v3.1')
  check(id32.voice === 'longanhuan_v3.1' && id32.issue === null, '百炼键 + 无斜杠型号 + 现配 v3.1：显式值如实保留、issue 为空（网关侧改动不误拒该链）')

  // —— resolveTtsVoice 三态（宿主覆写后）——
  check(resolveTtsVoice('openai_audio', COSY, undefined).voice === `${COSY}:alex`, '未配置 + CosyVoice2 → 目录默认，不是 alloy')
  check(resolveTtsVoice('openai_audio', QWEN30, undefined).voice === 'longanhuan_v3.6', '未配置 + qwen-audio-3.0 → 目录默认，不是 alloy')
  check(resolveTtsVoice('openai_audio', 'tts-1', undefined).voice === 'alloy', 'OpenAI 官方型号族仍走 kit provider 级 alloy（合法域，不误伤）')
  check(resolveTtsVoice('openai_audio', 'probe/unknown-tts', undefined).voice === undefined, '未知命名空间型号 → 空（交预检 missing_voice 响亮报缺，不补 alloy）')
  check(resolveTtsVoice('openai_audio', 'weird-voice-model', undefined).voice === undefined, 'openai_audio 下非 OpenAI 音系的无斜杠未知型号 → 同样返回空（能力事实不足不猜）')
  const qAlloy = resolveTtsVoice('openai_audio', QWEN30, 'alloy')
  check(qAlloy.voice === 'alloy' && !!qAlloy.issue && qAlloy.issue.includes('不在型号'), '显式 alloy 不被目录替换（值优先），但给响亮目录外判定 issue（预检 voice_incompatible 素材）')
  const crossForm = resolveTtsVoice('openai_audio', QWEN30, `${COSY}:alex`)
  check(crossForm.voice === `${COSY}:alex` && !!crossForm.issue && crossForm.issue.includes('Invalid voice'), 'qwen-audio-3.0 收「模型:音色」拼接形态 → issue 点明网关 400 Invalid voice（SiliconFlow 风前缀按体系分治）')
  const cloneCfg = resolveTtsVoice('openai_audio', QWEN30, 'clone:7')
  check(cloneCfg.voice === 'clone:7' && cloneCfg.issue === null, 'clone: 引用不经目录枚举语义（执行链克隆档换真实 voiceId），目录不判兼容也不顶值')

  // —— 候选出处标记（启动闸收紧的依据）——
  const qInfo = ve.voiceCandidatesInfo('openai_audio', QWEN30)
  check(qInfo.modelScoped && qInfo.candidates.length === 12 && qInfo.candidates.every((c) => c.gender === null), 'qwen-audio-3.0 候选 modelScoped=true 且性别全空——性别注入对该族天然关闭（禁按名字猜）')
  const cosyInfo = ve.voiceCandidatesInfo('openai_audio', COSY)
  check(cosyInfo.modelScoped && cosyInfo.candidates.some((c) => c.value === `${COSY}:alex` && c.gender === 'male'), 'CosyVoice2 候选 modelScoped=true，8 音色带官方男/女标注')

  // —— 退场派生机制钉（建删同源：向导域表注入合成条目，断言完即删；目录侧只剩调用时派生）——
  const RETIRE_PROBE = 'probe/retired-tts'
  const { MODEL_RETIREMENTS } = await import('../../../src/adapters/model-retirement')
  MODEL_RETIREMENTS[RETIRE_PROBE] = { kind: 'retired', serviceEnd: '2027-06-30', newPurchaseUntil: '2027-01-31' }
  try {
    check(gw.gatewayVoiceRetirement(RETIRE_PROBE)?.serviceEnd === '2027-06-30', '全域表命中派生：结构化事实（停服日/停新购日）可从目录出口单点读出')
    check(!('GATEWAY_VOICE_RETIREMENTS' in gw), '目录模块不再导出退场名单/投影数组——不存在第二份日期事实（唯一真源在 model-retirement）')
    check(gw.gatewayVoiceCandidates(RETIRE_PROBE)?.length === 0 && gw.gatewayVoiceDefault(RETIRE_PROBE) === null, '退场型号候选为空、无默认——「静默列出」不成立')
    const rIssue = gw.gatewayVoiceConfigIssue(RETIRE_PROBE, 'Cherry')
    check(!!rIssue && rIssue.includes('停止服务') && rIssue.includes('2027-06-30'), '退场型号任何已配音色 → configIssue 给「已停服务+日期」响亮拒绝（先于集外判定）')
    const rEmpty = resolveTtsVoice('openai_audio', RETIRE_PROBE, undefined)
    check(rEmpty.voice === undefined && !!rEmpty.issue && rEmpty.issue.includes('停止服务'), '退场型号未配置音色：解析空值且带停服 issue（预检按 voice_incompatible 给换型号出路）')
    const rOverlay = gw.overlayGatewayVoiceSchema([], RETIRE_PROBE).find((f: { key: string }) => f.key === 'voice')
    check(rOverlay?.type === 'text' && !(rOverlay as { options?: unknown[] })?.options?.length && String((rOverlay as { help?: string })?.help ?? '').includes('停止服务'), '退场型号设置页出口：无候选可选，help 显式标注停服事实')
  } finally {
    delete MODEL_RETIREMENTS[RETIRE_PROBE]
  }
  check(gw.gatewayVoiceProfile(RETIRE_PROBE) === null && gw.gatewayVoiceRetirementMessage(RETIRE_PROBE) === null, '全域表复原后同型号回到未登记形态（注入不外泄）')

  // —— 执行链末级：resolveVoiceChain 带端点上下文 ——
  check(resolveVoiceChain({ providerKey: 'openai_audio', model: QWEN30 }).voice === 'longanhuan_v3.6', 'resolveVoiceChain 末级 + qwen-audio-3.0 → 目录默认（不再合金 to alloy）')
  check(resolveVoiceChain({ providerKey: 'openai_audio', model: COSY }).voice === `${COSY}:alex`, 'resolveVoiceChain 末级 + CosyVoice2 → 「模型:alex」')
  let threw = ''
  try {
    resolveVoiceChain({ providerKey: 'openai_audio', model: 'probe/unknown-tts' })
  } catch (e) {
    threw = (e as Error).message
  }
  check(threw.includes('配音被拒绝') && threw.includes('probe/unknown-tts'), 'resolveVoiceChain 末级命中无核实默认的非 OpenAI 音系型号 → 抛可读拒绝（alloy 静默位已堵死）')
  check(resolveVoiceChain({ instanceVoice: 'I' }).voice === 'I' && resolveVoiceChain({ lineVoice: 'L' }).voice === 'L', '带端点上下文改造后既有档位优先级逐字不变')

  // —— synthSpeech 末级：合成请求体实证（本地桩 fetch，零真实调用）——
  const realFetch = globalThis.fetch
  const bodies: Array<Record<string, unknown>> = []
  globalThis.fetch = async (_input: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } })
  }
  try {
    const mkEp = (model: string) => ({ providerKey: 'openai_audio', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-probe', model, extra: {} as Record<string, unknown> })
    await synthSpeech('测试文本', mkEp(COSY))
    check(bodies.length === 1 && bodies[0]?.voice === `${COSY}:alex`, 'synthSpeech 无显式 voice + CosyVoice2 → 请求体携带目录默认（alloy 位不再发生）')
    bodies.length = 0
    await synthSpeech('测试文本', mkEp(QWEN30))
    check(bodies.length === 1 && bodies[0]?.voice === 'longanhuan_v3.6', 'synthSpeech 无显式 voice + qwen-audio-3.0 → 裸令牌目录默认入请求体')
    bodies.length = 0
    let synthThrew = ''
    try {
      await synthSpeech('测试文本', mkEp('probe/unknown-tts'))
    } catch (e) {
      synthThrew = (e as Error).message
    }
    check(synthThrew.includes('配音被拒绝') && bodies.length === 0, 'synthSpeech 对无核实默认的非 OpenAI 音系型号 → 出网前即拒（零付费提交），拒绝文案给配置指引')
    bodies.length = 0
    await synthSpeech('测试文本', mkEp('tts-1'), { voice: 'tts-1' })
    check(bodies.length === 1 && bodies[0]?.voice === 'tts-1', 'opts.voice 显式值直用（末级兜底只在全链无值时触发）')
  } finally {
    globalThis.fetch = realFetch
  }
}
