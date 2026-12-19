/**
 * 探针（扩展参数逐模型能力下沉：audio.voice / image.size profile + model 参数贯穿）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m39.ts [--section=registry|route|preflight]
 *
 * 隔离策略：isolatedEnv('m39', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零付费模型调用、零计费：resolveExtraSchema/defaultVoice/
 * defaultImageSize 为纯函数；route 节 app.request 内存执行且 extra-schema 端点只读；preflightPlan 只读计算。
 *
 * 分节：
 *   - registry：逐模型命中（aliyun qwen3-tts 系专属枚举/默认；未注册模型回落 provider 级 4 音色；
 *     openai 两代音色差异；网关声线目录退场后真源迁至宿主 adapters/gateway-voice-catalog——
 *     只按 model 命中：CosyVoice2 候选=合成后「模型:音色」完整串、qwen-audio-3.0 裸令牌枚举 /
 *     qwen3-tts-flash 与 elevenlabs text 无假默认；执行链末级 resolveTtsVoice 对未核实型号返回空、不补 alloy；
 *     image 命中族→select 档位或 text 核实约束、未命中→provider 级）；
 *     defaultVoice / defaultImageSize 回落链（profile→provider 级→空/'1024x1024'）；
 *   - route：extra-schema 带/不带 model 双形态（不带 = 网关目录不干预、出 kit provider 级 OpenAI 真事实；
 *     缺参 400）；
 *   - preflight：音色兜底升级为模型级（openai_audio 网关行选中 CosyVoice2 未配 voice → ready 且取模型级默认）；
 *     未核实音色集（elevenlabs 型号）无默认 → 仍 missing_voice（不猜）；
 *     图像未配 size → 逐模型默认（qwen-image-max 不再注入非法 1024x1024）；[1-4]K 档位透传（wan2.7 系）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m39', { bridge: ['templates', 'prompts'] })
process.env.PROBE_M39_KEY = 'probe-m39-offline-secret-key-9c3a'

const SECTIONS = ['registry', 'route', 'preflight'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m39')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  // ================= registry：逐模型 profile 解析（纯函数，不触库） =================
  const registry = async (): Promise<void> => {
    const { resolveExtraSchema, defaultVoice, defaultImageSize, ttsVoiceIssue } = await import('@agencys/ai-provider-kit')
    const voiceField = (p: string, m?: string) => resolveExtraSchema(p, 'audio', m).find((f) => f.key === 'voice')
    const sizeField = (p: string, m?: string) => resolveExtraSchema(p, 'image', m).find((f) => f.key === 'size')

    // 阿里云千问 TTS：kit v2.6.1 目录已摘除 qwen3-tts-instruct 专属 profile（instruct 档停用），
    // 该型号回落 provider 级 4 音色枚举；qwen3-tts-flash 仍逐模型专属枚举；老 qwen-tts 不变。
    // 「profile 确已摘除」由枚举形态那条承担（回到 provider 级 4 项 + instruct 独有 Eldric Sage 缺席）；
    // default/help 那条只钉回落后拿到的 provider 级默认形态，本身不构成移除证据。
    const removedInstruct = voiceField('aliyun_bailian_tts', 'qwen3-tts-instruct-flash')
    check(!!removedInstruct && removedInstruct.type === 'select' && (removedInstruct.options ?? []).length === 4 && (removedInstruct.options ?? []).some((o) => o.value === 'Chelsie') && !(removedInstruct.options ?? []).some((o) => o.value === 'Eldric Sage'), 'aliyun qwen3-tts-instruct-flash：v2.6.1 摘除专属 profile 后回落 provider 级 4 音色（不再含 instruct 独有 Eldric Sage）')
    check(!!removedInstruct && removedInstruct.default === 'Cherry' && !(removedInstruct.help ?? '').includes('instruct'), 'instruct 档回落后取 provider 级默认：default 回落 Cherry、help 不再标注情绪指令能力（本条只钉回落形态，不单独证明 profile 移除）')
    const flash = voiceField('aliyun_bailian_tts', 'qwen3-tts-flash-2025-11-17')
    check(!!flash && flash.type === 'select' && (flash.options ?? []).some((o) => o.value === 'Jennifer') && (flash.options ?? []).some((o) => o.value === 'Roy'), 'qwen3-tts-flash（含快照版）：36 音色集含美语/方言音色')
    const legacy = voiceField('aliyun_bailian_tts', 'qwen-tts')
    check(!!legacy && legacy.type === 'select' && (legacy.options ?? []).length === 4 && (legacy.options ?? []).some((o) => o.value === 'Chelsie'), '未注册 profile 的 qwen-tts：回落 provider 级 4 音色（行为不劣于 M38）')

    // v2.6.1 音色目录按型号族拆分后的不变量（值取自已装 kit src/catalog/extra-params.ts，非手抄旧值）：
    // ① 默认音色按型号分族正确（3.1 / 3.0-plus / 3.0-flash 各自的目录默认）
    check(defaultVoice('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash') === 'longanhuan_v3.1', '分族默认音色：qwen-audio-3.1 → longanhuan_v3.1')
    check(defaultVoice('aliyun_bailian_tts', 'qwen-audio-3.0-tts-plus') === 'longanlingxin', '分族默认音色：qwen-audio-3.0-tts-plus → longanlingxin')
    check(defaultVoice('aliyun_bailian_tts', 'qwen-audio-3.0-tts-flash') === 'longanhuan_v3.6', '分族默认音色：qwen-audio-3.0-tts-flash → longanhuan_v3.6')
    // ② 跨型号族混用音色仍被拒（族隔离未因目录重构而放宽）
    const crossIssue = ttsVoiceIssue('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash', 'Cherry')
    check(!!crossIssue && crossIssue.includes('qwen3-tts'), '跨族混用仍被拒：qwen-audio-3.1 配 qwen3 专属音色 Cherry → 指明音色族')
    check(ttsVoiceIssue('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash', 'longanhuan_v3.1') === null, '同族音色不被拒：qwen-audio-3.1 配本族默认 longanhuan_v3.1')

    // OpenAI：gpt-4o-mini-tts 11 音色 vs tts-1 系 9 音色（ballad/verse 仅前者）
    const oai4o = voiceField('openai_audio', 'gpt-4o-mini-tts')
    check(!!oai4o && (oai4o.options ?? []).some((o) => o.value === 'ballad') && (oai4o.options ?? []).some((o) => o.value === 'verse') && oai4o.default === 'alloy', 'gpt-4o-mini-tts：11 音色含 ballad/verse')
    const oaiTts1 = voiceField('openai_audio', 'tts-1-hd')
    check(!!oaiTts1 && (oaiTts1.options ?? []).length === 9 && !(oaiTts1.options ?? []).some((o) => o.value === 'ballad'), 'tts-1/tts-1-hd：9 音色不含 ballad')

    // 网关逐型号声线（宿主目录真源，只按 model 命中——openai_audio 归一行与历史网关键同判）：
    // CosyVoice2 官方 8 预置音色，候选/默认合成「模型:音色」完整串（编辑器零新语义）
    const { gatewayVoiceCandidates, gatewayVoiceDefault, gatewayVoiceProfile, isNonOpenAiVoiceModel } =
      await import('../src/adapters/gateway-voice-catalog')
    const cosy = gatewayVoiceCandidates('FunAudioLLM/CosyVoice2-0.5B')
    check(!!cosy && cosy.length === 8 && cosy.every((o) => o.value.startsWith('FunAudioLLM/CosyVoice2-0.5B:')) && cosy.some((o) => o.value === 'FunAudioLLM/CosyVoice2-0.5B:alex'), 'CosyVoice2：候选为合成后「模型:音色」完整串（宿主网关目录）')
    check(gatewayVoiceDefault('FunAudioLLM/CosyVoice2-0.5B') === 'FunAudioLLM/CosyVoice2-0.5B:alex', 'CosyVoice2：模型级默认 alex（官方预置，存库含前缀）')
    check(gatewayVoiceProfile(undefined) === null, '不传 model：网关目录按型号命中、无型号不干预（出口回落 kit openai_audio provider 级 OpenAI 真事实）')
    check(gatewayVoiceProfile('fnlp/MOSS-TTSD-v0.5') === null && isNonOpenAiVoiceModel('fnlp/MOSS-TTSD-v0.5'), '未登记型号（MOSS-TTSD）：不在核实目录，但命名空间形态被识别为非 OpenAI 体系（末级不补 alloy）')

    // 网关 qwen 系逐型号枚举（2026-12-12 在线 models 目录复核；裸令牌，「模型:音色」前缀会被 400）；
    // elevenlabs/kokoro 与 qwen3-tts-flash（在线目录未声明音色）→ text 无假默认
    const polQwen = gatewayVoiceCandidates('qwen/qwen-audio-3.0-tts-flash')
    check(!!polQwen && polQwen.some((o) => o.value === 'longanhuan_v3.6') && !polQwen.some((o) => o.value === 'Cherry') && polQwen.every((o) => !o.value.includes(':')), 'qwen/qwen-audio-3.0-tts-flash：候选取自网关模型目录 voices 的 CosyVoice 音色 12 项裸令牌（Cherry 不在该目录内，不混入）')
    check(gatewayVoiceDefault('qwen/qwen-audio-3.0-tts-flash') === 'longanhuan_v3.6', 'qwen/qwen-audio-3.0-tts-flash：模型级默认 longanhuan_v3.6')
    check(gatewayVoiceProfile('qwen/qwen3-tts-flash')?.kind === 'text' && gatewayVoiceCandidates('qwen/qwen3-tts-flash')?.length === 0 && gatewayVoiceDefault('qwen/qwen3-tts-flash') === null, 'qwen/qwen3-tts-flash：在线目录未声明音色 → text 型（旧 qwen/* 通配的跨型号错配已拆，归属不互借）')
    check(gatewayVoiceProfile('qwen-audio-3.1-tts-flash') === null, '百炼在用 qwen-audio-3.1-tts-flash（无斜杠）：不在网关目录作用面，音色库 id=32 女声链不受本目录影响')
    const polElv = gatewayVoiceProfile('elevenlabs/eleven-flash-v2.5')
    check(polElv?.kind === 'text' && gatewayVoiceCandidates('elevenlabs/eleven-flash-v2.5')?.length === 0 && gatewayVoiceDefault('elevenlabs/eleven-flash-v2.5') === null, 'elevenlabs/：text 且无默认（枚举未核实，不猜 alloy 假默认）')

    // 图像：命中族 → select 官方档位 / text 核实约束；未命中 → provider 级通用文本框
    const wanPro = sizeField('aliyun_bailian_image', 'wan2.7-image-pro')
    check(!!wanPro && wanPro.type === 'select' && (wanPro.options ?? []).some((o) => o.value === '4K') && wanPro.default === '2K', 'wan2.7-image-pro：1K/2K/4K 档位（默认 2K）')
    const wan = sizeField('aliyun_bailian_image', 'wan2.7-image')
    check(!!wan && wan.type === 'select' && !(wan.options ?? []).some((o) => o.value === '4K'), 'wan2.7-image：仅 1K/2K（不含 4K）')
    const wan22 = sizeField('aliyun_bailian_image', 'wan2.2-t2i-flash')
    check(!!wan22 && wan22.type === 'text' && !!wan22.help && wan22.help.includes('512'), 'wan2.2：text + 官方宽高 [512,1440] 约束 help（非通用文案）')
    const qmax = sizeField('aliyun_bailian_image', 'qwen-image-max')
    check(!!qmax && qmax.type === 'select' && (qmax.options ?? []).every((o) => /^[0-9]{3,4}x[0-9]{3,4}$/.test(o.value)) && qmax.default === '1664x928', 'qwen-image-max：官方固定 5 档 WxH（默认 1664x928）')
    const q3 = sizeField('aliyun_bailian_image', 'qwen-image-3.0-pro')
    check(!!q3 && q3.type === 'text' && !!q3.help && q3.help.includes('2048'), 'qwen-image-3.0：text + [512,2048] 自定义范围 help')
    const genericSize = sizeField('openai_image', 'probe-img')
    check(!!genericSize && genericSize.type === 'text' && genericSize.default === '1024x1024', '未注册尺寸族（openai_image）：provider 级通用 1024x1024 文本框')

    // defaultVoice / defaultImageSize 回落链；网关段的 kit 目录已退场，执行链末级改钉宿主 resolveTtsVoice
    check(defaultVoice('aliyun_bailian_tts', 'qwen3-tts-flash') === 'Cherry' && defaultVoice('openai_audio', 'gpt-4o-mini-tts') === 'alloy', 'defaultVoice：命中 profile 用模型级默认')
    const { resolveTtsVoice } = await import('../src/services/tts')
    check(resolveTtsVoice('openai_audio', 'FunAudioLLM/CosyVoice2-0.5B', undefined).voice === 'FunAudioLLM/CosyVoice2-0.5B:alex', '音色解析：CosyVoice2 未配 voice → 宿主目录模型级完整串（非 kit provider 级 alloy）')
    check(resolveTtsVoice('openai_audio', 'fnlp/MOSS-TTSD-v0.5', undefined).voice === undefined, '音色解析：openai_audio 下非 OpenAI 体系未核实型号 → 空（响亮 missing_voice，不猜）')
    check(resolveTtsVoice('openai_audio', 'elevenlabs/eleven-flash-v2.5', undefined).voice === undefined, '音色解析：网关 text 型音色集未核实 → 空（交由显式配置）')
    check(defaultVoice('aliyun_bailian_tts') === 'Cherry' && defaultVoice('unknown_audio') === '', 'defaultVoice：不传 model/未知供应商 = M38 现行为')
    check(defaultImageSize('aliyun_bailian_image', 'qwen-image-plus') === '1664x928', 'defaultImageSize：max/plus → 官方默认档（避开非法 1024x1024）')
    check(defaultImageSize('aliyun_bailian_image', 'wan2.7-image') === '2K' && defaultImageSize('aliyun_bailian_image', 'wan2.6-t2i') === '1024x1024', 'defaultImageSize：2.7 档 2K / 2.6 系 1024x1024')
    check(defaultImageSize('openai_image', 'probe-img') === '1024x1024', 'defaultImageSize：未注册族 → 1024x1024 通用兜底')
  }

  // ================= route：extra-schema 带/不带 model 双形态 =================
  const route = async (): Promise<void> => {
    const { initDb } = await import('../src/db')
    await initDb()
    const jget = async (path: string): Promise<{ status: number; body: any }> => {
      const { app } = await import('../src/app')
      const res = await app.request(path)
      let json: any = null
      try { json = await res.json() } catch { /* non-json */ }
      return { status: res.status, body: json }
    }

    const base = 'http://localhost/api/v1/api-configs/extra-schema'
    // 网关行归一后实例键为 openai_audio；宿主叠加只按 model 命中，不传 model 时出口即 kit provider 级 OpenAI 真事实
    const without = await jget(`${base}?provider_key=openai_audio&service_type=audio`)
    const voice0 = without.body?.fields?.find((f: any) => f.key === 'voice')
    check(without.status === 200 && voice0?.type === 'select' && voice0?.default === 'alloy' && (voice0?.options ?? []).some((o: any) => o.value === 'nova'), '不传 model：网关目录不干预，出 kit openai_audio provider 级 OpenAI 枚举（alloy 默认）')
    const withModel = await jget(`${base}?provider_key=openai_audio&service_type=audio&model=${encodeURIComponent('FunAudioLLM/CosyVoice2-0.5B')}`)
    const voice = withModel.body?.fields?.find((f: any) => f.key === 'voice')
    check(withModel.status === 200 && voice?.type === 'select' && (voice?.options ?? []).every((o: any) => String(o.value).includes(':')) && voice?.default === 'FunAudioLLM/CosyVoice2-0.5B:alex', '带 model：命中宿主网关目录 → 候选/默认为合成后「模型:音色」完整串（alloy 假默认被替换）')
    const bad = await jget(`${base}?service_type=audio`)
    check(bad.status === 400, '缺 provider_key → 400（现行为不变）')
  }

  // ================= preflight：逐模型兜底 / 未核实仍显式配置 / 尺寸模型级默认 =================
  const preflight = async (): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')

    const t = Date.now()
    const mkProject = async (name: string): Promise<number> =>
      (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'active', settings: '{}', tags: '[]', createdAt: t, updatedAt: t } as never).returning())[0]!.id

    const seed = async (audio: { providerKey: string; model: string; voice?: string }, image: { providerKey: string; model: string; size?: string }): Promise<void> => {
      for (const s of ['llm', 'audio', 'image']) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, s))
      const ins = (v: Record<string, unknown>) => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M39_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: v.pricing ?? '{}', isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
      await ins({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
      await ins({ name: 'audio', providerKey: audio.providerKey, serviceType: 'audio', model: audio.model, extra: audio.voice ? { voice: audio.voice } : {}, pricing: '{"char":0.1}' })
      await ins({ name: 'image', providerKey: image.providerKey, serviceType: 'image', model: image.model, extra: image.size ? { size: image.size } : {}, pricing: '{"image":0.1}' })
    }
    const plan = creationPlanSchema.parse({
      title: 'M39 探针方案', summary: '三镜', genre: 'science', duration: 30, aspectRatio: '9:16',
      language: 'zh-CN', mode: 'slideshow', style: '轻松科普', script: '一。\n二。\n三。',
      lines: [{ id: 'l1', text: '一' }, { id: 'l2', text: '二' }, { id: 'l3', text: '三' }],
      shots: [
        { id: 's1', duration: 10, image_prompt: 'A', motion_prompt: '推近', lines: ['l1'] },
        { id: 's2', duration: 10, image_prompt: 'B', motion_prompt: '环绕', lines: ['l2'] },
        { id: 's3', duration: 10, image_prompt: 'C', motion_prompt: '下移', lines: ['l3'] },
      ],
      refs: [],
    })
    const run = async (audio: { providerKey: string; model: string; voice?: string }, image: { providerKey: string; model: string; size?: string }, name: string) => {
      await seed(audio, image)
      return preflightPlan(await mkProject(name), plan as never)
    }
    const oaiImg = { providerKey: 'openai_image', model: 'probe-img' }

    // 逐模型音色兜底：网关行归一后为 openai_audio（宿主目录只按 model 命中），实例选中 CosyVoice2 → 模型级默认补上
    const pfCosy = await run({ providerKey: 'openai_audio', model: 'FunAudioLLM/CosyVoice2-0.5B' }, oaiImg, 'm39-pf-cosy')
    check(pfCosy.ready, `openai_audio+CosyVoice2 未配 voice：预检就绪（逐模型官方默认兜底）${pfCosy.issues.length ? ' 实际 issues=' + JSON.stringify(pfCosy.issues) : ''}`)
    check(pfCosy.execution?.voice === 'FunAudioLLM/CosyVoice2-0.5B:alex', '执行音色 = 模型级默认（含「模型:音色」前缀，适配器可直发）')

    // 未核实音色集仍不猜：elevenlabs 型号（宿主目录 text 型，kit provider 级 alloy 被宿主覆写拒绝补位）→ missing_voice
    const pfElv = await run({ providerKey: 'openai_audio', model: 'elevenlabs/eleven-flash-v2.5' }, oaiImg, 'm39-pf-elevenlabs')
    check(pfElv.issues.some((i) => i.code === 'missing_voice'), 'elevenlabs 实例无 voice 且音色集未核实 → 仍 missing_voice（不注入假默认）')

    // provider 级回落不变：未注册、非退场裸名沿用 kit provider 级默认（目录/全域都不命中才回落）
    const pfLegacy = await run({ providerKey: 'aliyun_bailian_tts', model: 'MOSS-TTSD' }, oaiImg, 'm39-pf-legacy')
    check(pfLegacy.ready && pfLegacy.execution?.voice === 'Cherry', `未注册非退场裸名（MOSS-TTSD）：回落 provider 级默认 Cherry${pfLegacy.ready ? '' : ' 实际 issues=' + JSON.stringify(pfLegacy.issues)}`)
    // 退场收紧（缝③全域派生）：qwen-tts 裸名命中 model-retirement，声线解析给「无默认+已停服务」，
    // 预检响亮拒绝 voice_incompatible——不再静默注入 Cherry 让 retired 型号从执行链复活
    const pfRetired = await run({ providerKey: 'aliyun_bailian_tts', model: 'qwen-tts' }, oaiImg, 'm39-pf-retired')
    check(!pfRetired.ready && pfRetired.issues.some((i) => i.code === 'voice_incompatible' && i.message.includes('停止服务')), `qwen-tts 已退场 → 不回落 provider 默认，预检报「停止服务」响亮拒绝（实际 ready=${pfRetired.ready} issues=${JSON.stringify(pfRetired.issues.map((i) => i.code))}）`)
    const pfExplicit = await run({ providerKey: 'aliyun_bailian_tts', model: 'qwen3-tts-flash', voice: 'Serena' }, oaiImg, 'm39-pf-explicit')
    check(pfExplicit.ready && pfExplicit.execution?.voice === 'Serena', '显式配置 voice=Serena：覆盖逐模型默认')

    // 尺寸：未配置 → 逐模型默认（qwen-image-max 官方默认档，1024x1024 对其非法不再注入）
    const pfMax = await run({ providerKey: 'openai_audio', model: 'qwen/qwen3-tts-flash', voice: 'freeform-probe-voice' }, { providerKey: 'aliyun_bailian_image', model: 'qwen-image-max' }, 'm39-pf-imagemax')
    check(pfMax.ready && pfMax.execution?.imageSize === '1664x928', `qwen-image-max 未配 size：兜底官方默认 1664x928${pfMax.execution ? '（实际 ' + pfMax.execution.imageSize + '）' : ''}`)
    // [1-4]K 档位合法透传（wan2.7 系，正则不认致静默回落）
    const pfWan2k = await run({ providerKey: 'openai_audio', model: 'qwen/qwen3-tts-flash', voice: 'freeform-probe-voice' }, { providerKey: 'aliyun_bailian_image', model: 'wan2.7-image', size: '2K' }, 'm39-pf-wan2k')
    check(pfWan2k.ready && pfWan2k.execution?.imageSize === '2K', 'wan2.7 显式 size=2K：官方档位合法透传（正则扩展 [1-4]K）')
    // 未注册族兜底仍 1024x1024（行为不劣于）
    const pfGeneric = await run({ providerKey: 'openai_audio', model: 'qwen/qwen3-tts-flash', voice: 'freeform-probe-voice' }, oaiImg, 'm39-pf-generic')
    check(pfGeneric.ready && pfGeneric.execution?.imageSize === '1024x1024', '未注册尺寸族未配 size：通用兜底 1024x1024 不变')
  }

  const runners: Record<string, () => Promise<void>> = { registry, route, preflight }
  await runSections({ log, title: 'M39', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
