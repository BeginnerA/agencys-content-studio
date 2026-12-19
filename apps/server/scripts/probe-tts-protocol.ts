/**
 * 探针（语音协议接线：宿主 ⇄ @agencys/ai-provider-kit）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-tts-protocol.ts [--section=family|schema|protocol|error]
 *
 * 隔离策略：isolatedEnv('tts-protocol', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零付费调用：协议节用全局 fetch 桩拦截请求。
 *
 * 分节：
 *   - family：模型族识别与跨族音色闸门经宿主转出口生效（宿主不再自定义判定）；
 *   - schema：逐模型扩展参数与默认音色由 kit 目录直供（qwen-audio 与 qwen3 分族，老 qwen-tts 不变）；
 *   - protocol：宿主供应商路由保持 + kit 按模型族分流端点/请求体/跨族拒绝；
 *   - error：固定失败文案保留供应商 code/message，但不回显凭证。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('tts-protocol', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['family', 'schema', 'protocol', 'error'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-tts-protocol')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const family = async (): Promise<void> => {
    const { isQwenAudioModel, ttsVoiceIssue } = await import('@agencys/ai-provider-kit')
    const { resolveTtsVoice } = await import('../src/services/tts')

    check(isQwenAudioModel('qwen-audio-3.0-tts-flash') && isQwenAudioModel('QWEN-AUDIO-3.0-TTS-FLASH'), 'qwen-audio 模型族识别（含大小写）')
    check(!isQwenAudioModel('qwen3-tts-flash') && !isQwenAudioModel('qwen-tts') && !isQwenAudioModel('') && !isQwenAudioModel(undefined), 'qwen3-tts / qwen-tts / 空模型不误判为 qwen-audio 族')

    const bad = ttsVoiceIssue('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash', 'Cherry')
    check(!!bad && bad.includes('qwen3-tts') && bad.includes('longanhuan_v3.6'), 'qwen-audio 配 qwen3 音色 Cherry：给出可行动文案（指明音色族与改用音色）')
    check(ttsVoiceIssue('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash', 'longanhuan_v3.6') === null, 'qwen-audio 配核实音色：无兼容性问题')
    check(ttsVoiceIssue('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash', 'custom_clone_voice') === null, 'qwen-audio 配目录外自定义音色：不臆断为不兼容（允许手输）')
    check(ttsVoiceIssue('aliyun_bailian_tts', 'qwen3-tts-flash', 'Cherry') === null, 'qwen3 模型配 Cherry：不受 qwen-audio 闸门影响')
    check(ttsVoiceIssue('openai_audio', 'tts-1', 'alloy') === null, '其它供应商音色：不受闸门影响')

    const pick = resolveTtsVoice('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash', '')
    check(pick.voice === 'longanhuan_v3.6' && pick.issue === null, '宿主转出的音色解析：未配置 → qwen-audio 核实默认')
    const cross = resolveTtsVoice('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash', 'Cherry')
    check(cross.voice === 'Cherry' && !!cross.issue, '宿主转出的音色解析：显式跨族音色 → 保留用户值并返回不兼容说明（不静默替换）')
  }

  const schema = async (): Promise<void> => {
    const { resolveExtraSchema, defaultVoice } = await import('@agencys/ai-provider-kit')
    const voiceField = (p: string, m?: string) => resolveExtraSchema(p, 'audio', m).find((f) => f.key === 'voice')

    const qa = voiceField('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash')
    check(!!qa && qa.type === 'select' && (qa.options ?? []).some((o) => o.value === 'longanhuan_v3.6'), 'qwen-audio：音色为 select 且含实测核实音色 longanhuan_v3.6')
    check(!!qa && qa.default === 'longanhuan_v3.6' && qa.allowCustom === true, 'qwen-audio：默认音色 longanhuan_v3.6 + 允许手输目录外音色')
    check(!!qa && !(qa.options ?? []).some((o) => o.value === 'Cherry') && !!qa.help && qa.help.includes('qwen3-tts'), 'qwen-audio：候选不混入 qwen3 音色，help 说明音色族归属')
    check(defaultVoice('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash') === 'longanhuan_v3.6', 'defaultVoice：qwen-audio → longanhuan_v3.6')

    const q3 = voiceField('aliyun_bailian_tts', 'qwen3-tts-flash')
    check(!!q3 && q3.type === 'select' && q3.default === 'Cherry' && (q3.options ?? []).some((o) => o.value === 'Jennifer'), 'qwen3-tts-flash：沿用多模态协议音色集（默认 Cherry、含 Jennifer）')
    check(defaultVoice('aliyun_bailian_tts', 'qwen3-tts-flash') === 'Cherry', 'defaultVoice：qwen3 → Cherry（不变）')

    const legacy = voiceField('aliyun_bailian_tts', 'qwen-tts')
    check(!!legacy && (legacy.options ?? []).length === 4 && defaultVoice('aliyun_bailian_tts') === 'Cherry', '老 qwen-tts / 未传模型：仍回落供应商级 4 音色（不变）')

    const oai = voiceField('openai_audio')
    check(!!oai && oai.default === 'alloy', '其它语音供应商目录：不受影响')
  }

  const protocol = async (): Promise<void> => {
    const { synthAliyunQwenSpeech } = await import('@agencys/ai-provider-kit')
    const { resolveTtsProtocol } = await import('../src/services/tts')

    check(resolveTtsProtocol('aliyun_bailian_tts') === 'aliyun_qwen', '宿主路由：aliyun → kit 语音协议（模型族分流由 kit 负责）')
    check(resolveTtsProtocol('volcengine_audio') === 'volcengine' && resolveTtsProtocol('minimax_audio') === 'minimax' && resolveTtsProtocol('google_audio') === 'gemini' && resolveTtsProtocol('openai_audio') === 'openai_compatible', '宿主路由：其它供应商分支保持不变')

    type Captured = { url: string; body: any }
    let calls: Captured[] = []
    let reply: () => Response = () => jsonResponse({ output: { audio: { data: b64('fake-mp3') } } })
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: any) => {
      calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null })
      return reply()
    }) as typeof fetch

    try {
      const endpoint = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
      const qwenAudioEp = { providerKey: 'aliyun_bailian_tts', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', apiKey: 'sk-test', model: 'qwen-audio-3.0-tts-flash' }

      calls = []
      const audio = await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'longanhuan_v3.6' })
      const first = calls[0]
      check(Buffer.from(audio).toString() === 'fake-mp3' && calls.length === 1, 'qwen-audio：一次请求、base64 音频按字节返回')
      check(!!first && first.url === endpoint, 'qwen-audio：baseUrl 含 /api/v1 时不重复追加，命中专用 SpeechSynthesizer 端点')
      check(!!first && first.body?.model === 'qwen-audio-3.0-tts-flash' && first.body?.input?.text === '你好' && first.body?.input?.voice === 'longanhuan_v3.6' && first.body?.input?.format === 'mp3', 'qwen-audio：请求体为专用协议（model + input.text/voice/format）')

      calls = []
      await synthAliyunQwenSpeech('你好', { ...qwenAudioEp, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, { voice: 'longanhuan_v3.6' })
      check(calls[0]?.url === endpoint, 'qwen-audio：compatible-mode 与原生端点路径互斥，仅取 origin')

      calls = []
      await synthAliyunQwenSpeech('你好', { ...qwenAudioEp, baseUrl: 'https://dashscope.aliyuncs.com' }, { voice: 'longanhuan_v3.6' })
      check(calls[0]?.url === endpoint, 'qwen-audio：根域名补全 /api/v1 路径')

      calls = []
      const legacyEp = { ...qwenAudioEp, model: 'qwen3-tts-flash' }
      await synthAliyunQwenSpeech('你好', legacyEp, { voice: 'Cherry' })
      check(calls[0]?.url === 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', 'qwen3-tts：仍走多模态生成端点（协议未混用）')
      check(calls[0]?.body?.input?.voice === 'Cherry' && calls[0]?.body?.input?.text === '你好', 'qwen3-tts：请求体保持多模态协议（input.text/voice）')

      calls = []
      let guardError = ''
      try {
        await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'Cherry' })
      } catch (error) {
        guardError = error instanceof Error ? error.message : String(error)
      }
      check(guardError.includes('Cherry') && guardError.includes('CosyVoice') && calls.length === 0, 'qwen-audio 配跨族音色：本地拒绝且不发请求（不产生付费调用）')

      // 语速：qwen-audio 协议区间 [0.5,2]，越界须在发请求前显式拒绝并给出合法区间（零付费）；界内落 input.rate；非 qwen-audio 族不受此闸牵连
      reply = () => jsonResponse({ output: { audio: { data: b64('fake-mp3') } } })

      calls = []
      let rateHighErr = ''
      try {
        await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'longanhuan_v3.6', speed: 3.5 })
      } catch (error) {
        rateHighErr = error instanceof Error ? error.message : String(error)
      }
      check(calls.length === 0 && rateHighErr.includes('语速') && rateHighErr.includes('超出') && rateHighErr.includes('0.5') && rateHighErr.includes('2'), 'qwen-audio 语速 3.5（画布允许域内、协议域外）：发请求前拒绝、零出网、文案带合法区间')

      calls = []
      let rateLowErr = ''
      try {
        await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'longanhuan_v3.6', speed: 0.3 })
      } catch (error) {
        rateLowErr = error instanceof Error ? error.message : String(error)
      }
      check(calls.length === 0 && rateLowErr.includes('语速') && rateLowErr.includes('0.3'), 'qwen-audio 语速 0.3（差集下段）：同样发请求前拒绝、零出网')

      calls = []
      await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'longanhuan_v3.6', speed: 1.5 })
      check(calls.length === 1 && calls[0]?.body?.input?.rate === 1.5, 'qwen-audio 语速界内 1.5：正常落 input.rate 并发一次请求（区间未被误收紧）')

      calls = []
      let famErr: string | null = null
      try {
        await synthAliyunQwenSpeech('你好', { ...qwenAudioEp, model: 'qwen3-tts-flash' }, { voice: 'Cherry', speed: 3.5 })
      } catch (error) {
        famErr = error instanceof Error ? error.message : String(error)
      }
      check(calls.length === 1 && !famErr && calls[0]?.body?.input?.rate === undefined, 'qwen3-tts 收到越界语速：不受 qwen-audio 区间闸牵连（族隔离，仍走多模态协议、不写 rate）')

      reply = () => new Response(JSON.stringify({ code: 'InvalidParameter', message: 'voice not supported', request_id: 'req-123' }), { status: 400 })
      calls = []
      let httpError = ''
      try {
        await synthAliyunQwenSpeech('你好', qwenAudioEp, { voice: 'longanhuan_v3.6' })
      } catch (error) {
        httpError = error instanceof Error ? error.message : String(error)
      }
      check(httpError.includes('HTTP 400') && httpError.includes('[InvalidParameter]') && httpError.includes('voice not supported') && httpError.includes('req-123'), '供应商 HTTP 400：错误细节保留 code/message/request_id')
    } finally {
      globalThis.fetch = realFetch
    }
  }

  const error = async (): Promise<void> => {
    const { mediaFailure } = await import('../src/services/provider-error')

    const detail = mediaFailure(new Error('语音合成失败 HTTP 400: [cosyvoice:]Engine error [411] (request_id: abc-123)'), true)
    check(detail.includes('HTTP 400') && detail.includes('[cosyvoice:]Engine error [411]') && detail.includes('可能已计费'), '失败文案：保留供应商 code/message 与计费提示')
    check(detail.includes('媒体请求未完成') && detail.includes('显式恢复'), '失败文案：保持原有固定骨架（可核验后恢复）')

    const leaked = mediaFailure(new Error('语音合成失败 HTTP 401: Authorization: Bearer sk-secret123456'), true)
    check(!leaked.includes('sk-secret123456') && !/Bearer\s+sk-/i.test(leaked) && leaked.includes('HTTP 401'), '失败文案：不回显 Bearer 凭证，保留状态码')

    const urlLeak = mediaFailure(new Error('语音合成失败 HTTP 403: GET https://gw.example/tts?api_key=abc123456 failed'), true)
    check(!urlLeak.includes('abc123456') && urlLeak.includes('HTTP 403'), '失败文案：URL 查询串凭证被剥离')

    const plain = mediaFailure(new Error('boom'), true)
    check(plain.startsWith('媒体请求未完成') && !plain.includes('boom'), '失败文案：无供应商细节时保持原固定文本（不回显任意异常）')

    // 余额不足属于账户级硬失败：保留 code/message，并直接指向充值（不再让用户去供应商侧核验任务）
    const taskBilling = mediaFailure(new Error('[1008] insufficient balance'), true)
    check(taskBilling.includes('[1008]') && taskBilling.includes('insufficient balance') && taskBilling.includes('余额不足'), '失败文案：任务级余额不足识别为账户级失败并保留 code')
    check(taskBilling.includes('充值') && !taskBilling.includes('可能已计费') && !taskBilling.includes('核验'), '失败文案：余额不足直接指向充值，不再提示核验任务状态/可能已计费')

    const httpBilling = mediaFailure(new Error('语音合成失败 HTTP 402: {"error":{"message":"Payment Required"}}'), true)
    check(httpBilling.includes('HTTP 402') && httpBilling.includes('余额不足'), '失败文案：HTTP 402 同样归入余额不足')

    const rateLimited = mediaFailure(new Error('语音合成失败 HTTP 429: rate limit exceeded'), true)
    check(rateLimited.startsWith('媒体请求未完成') && !rateLimited.includes('余额不足'), '失败文案：限速不误判为余额不足')

    const taskLeak = mediaFailure(new Error('[1008] insufficient balance sk-secret123456'), true)
    check(taskLeak.includes('[1008]') && !taskLeak.includes('sk-secret123456'), '失败文案：保留任务错误 code 的同时仍剥离凭证')

    check(mediaFailure(new Error('boom'), false) === 'boom', '未锁实例错误：原样透出（行为不变）')
  }

  const runners = { family, schema, protocol, error }
  await runSections({
    log,
    title: 'qwen-audio 语音协议',
    checker,
    sections: [...SECTIONS],
    runners,
    cleanup: envCleanup,
  })
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function b64(text: string): string {
  return Buffer.from(text).toString('base64')
}

void main()
