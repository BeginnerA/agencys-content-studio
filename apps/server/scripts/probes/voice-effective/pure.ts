/**
 * pure 节：声线来源裁决、候选真源、_params 白名单、显式声线核验与执行链纯函数断言（零库表零网络）。
 */
import type { Checker } from '../../probe-lib'
import { pinSweepBehaviour } from '../../voice-sweep-pins'

export const runPure = async (checker: Checker): Promise<void> => {
  const check = checker.check
  const ve = await import('../../../src/services/voice-effective')
  const { validateRunParams, readRunParams } = await import('../../../src/services/run-params')
  const { resolveVoiceChain } = await import('../../../src/pipeline/actions/tts')
  const { normalizeProviderKey } = await import('../../../src/adapters/provider')

  // —— 性别标注识别：只认明确事实，不给无标注声线猜 ——
  check(ve.parseVoiceGender('Vivi 2.0 · 女声', 'zh_female_vv_uranus_bigtts') === 'female', '标签含「女声」→ female')
  check(ve.parseVoiceGender('云舟 2.0 · 男声', 'zh_male_m191_uranus_bigtts') === 'male', '标签含「男声」→ male')
  check(ve.parseVoiceGender('女声伪装', 'male-qn-qingse') === 'female', '标签女声优先于 token 前缀（标签为目录核实事实）')
  check(ve.parseVoiceGender('Cherry', 'Cherry') === null, '无性别标注 → null（不猜）')
  check(ve.parseVoiceGender('某音色', 'female-star') === 'female', '无标注标签 + female- 前缀 → female')

  // —— 候选来自供应商目录真源 ——
  const volc = ve.voiceCandidates('volcengine_audio', undefined)
  check(volc.length === 4 && volc.filter((c) => c.gender === 'female').length === 2, 'volcengine_audio：4 候选，2 女 2 男（目录核实标注）')
  check(ve.voiceCandidates('siliconflow_audio', undefined).length === 0, 'siliconflow_audio 按目录键本身：kit 2.x 已注销该 provider 级枚举 → 空候选（网关逐型号音色改由宿主目录按 model 命中）')
  check(normalizeProviderKey('siliconflow_audio') === 'openai_audio', '别名兼容面：旧网关声线键在端点解析入口归一为 openai_audio（m38 各针断言的是旧键目录形态本身，本针断言归一通道）')

  // —— 型号优先：实例 provider 键未登记该型号时跨语音键找已核实目录 ——
  const cosy = ve.voiceCandidatesInfo('openai_audio', 'FunAudioLLM/CosyVoice2-0.5B')
  check(
    cosy.modelScoped &&
      cosy.candidates.length === 8 &&
      cosy.candidates.every((c) => c.gender !== null) &&
      cosy.candidates.filter((c) => c.gender === 'female').length === 4,
    'openai_audio + CosyVoice2：跨键命中硅基流动 8 音色 profile（性别标注不被 provider 键遮蔽）',
  )
  check(
    cosy.candidates.some((c) => c.value === 'FunAudioLLM/CosyVoice2-0.5B:alex' && c.gender === 'male') &&
      cosy.candidates.some((c) => c.value === 'FunAudioLLM/CosyVoice2-0.5B:anna' && c.gender === 'female'),
    '候选值按实选型号拼「模型:音色」（与端点实际取值同形）',
  )
  const openaiNoModel = ve.voiceCandidatesInfo('openai_audio', undefined)
  check(openaiNoModel.candidates.length === 6 && openaiNoModel.candidates.every((c) => c.gender === null) && !openaiNoModel.modelScoped, '不带型号 → provider 级 6 音色无性别（旧遮蔽形态只在无型号事实时出现）')
  const qwen = ve.voiceCandidatesInfo('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash')
  const qwenVals = qwen.candidates.map((c) => c.value)
  check(qwen.modelScoped && qwen.candidates.length === 4 && qwenVals.includes('longanhuan_v3.1') && qwenVals.includes('xunanchuan_v3.1') && !qwenVals.includes('longanhuan_v3.6'),
    `qwen-audio-3.1 族：v2.6.1 目录登记 4 个本族 v3.1 音色（含男声 xunanchuan_v3.1），跨族 v3.6 不在册（实得 ${qwenVals.join('/')}）`)
  // 目录族谱性别直供：kit v2.6.1 起按型号族登记音色，同族男声在册 → 男声人设可直接拿到本族候选
  check(qwen.candidates.some((c) => c.value === 'longanhuan_v3.1' && c.gender === 'female') && qwen.candidates.some((c) => c.value === 'xunanchuan_v3.1' && c.gender === 'male'),
    '目录族谱性别：longanhuan_v3.1=女声、xunanchuan_v3.1=男声（判定域仍限型号自身族，未放宽）')
  check(ve.deriveGenderVoice(cosy.candidates, 'female', 'FunAudioLLM/CosyVoice2-0.5B:alex') === 'FunAudioLLM/CosyVoice2-0.5B:anna', 'CosyVoice2 实例男声 + 人设女 → 候选首个女声 anna')

  // —— 来源裁决与执行链同序：逐档只比相邻两层，层序被换即有一针判红 ——
  const pick = ve.pickEffectiveVoice
  const providerOf = ve.pickEffectiveProvider
  /** 设置轴三层夹具：键缺席 = 该层没写这条；键为空白/null = 写了但不算填（两种降级形态分开钉） */
  const audioLayers = (
    field: 'voice' | 'provider',
    l: { run?: unknown; settings?: unknown; defaults?: unknown },
  ): import('../../../src/pipeline/run-settings').SettingsLayers => ({
    defaults: { audio: 'defaults' in l ? { [field]: l.defaults } : {} },
    settings: { audio: 'settings' in l ? { [field]: l.settings } : {} },
    run: { audio: 'run' in l ? { [field]: l.run } : {} },
  })
  const voice = (l: { step?: unknown; run?: unknown; settings?: unknown; defaults?: unknown }, instanceVoice?: unknown) =>
    pick({ stepVoice: l.step, layers: audioLayers('voice', l), instanceVoice })
  const prov = (l: { run?: unknown; settings?: unknown; defaults?: unknown }) => providerOf(audioLayers('provider', l))

  const full = { step: 'A', run: 'B', settings: 'C', defaults: 'D' }
  check(voice(full, 'E').source === 'template' && voice(full, 'E').voice === 'A', '步骤参数最先（模板作者意图）')
  check(voice({ run: 'B', settings: 'C', defaults: 'D' }, 'E').source === 'run', 'run 覆盖优先于项目设置')
  check(voice({ settings: 'C', defaults: 'D' }, 'E').source === 'settings', '项目设置优先于模板默认')
  check(voice({ defaults: 'D' }, 'E').source === 'template', '模板默认优先于实例')
  const instOnly = voice({}, 'E')
  check(instOnly.source === 'instance' && instOnly.voice === 'E', '仅实例声线 → instance（静默回落点）')
  check(voice({}).source === 'unset' && voice({}).voice === null, '全空 → unset')
  check(voice({ step: '  ', run: 'B' }, 'E').source === 'run', '步骤参数空白视同未写（继续向下）')
  check(voice({ run: '  ', settings: 'C' }, 'E').source === 'settings', '空白 run 覆盖视同未设')
  check(voice({ run: '', settings: 'C', defaults: 'D' }, 'E').voice === 'C', '空串 run 覆盖落到项目设置（不落实例、不写空）')
  check(voice({ run: null, settings: 'C', defaults: 'D' }, 'E').voice === 'C', 'null run 覆盖 = 热调清除信号 → 回落项目设置')
  check(voice({ settings: '  ', defaults: 'D' }, 'E').voice === 'D', '项目设置空白声线不遮蔽模板默认')
  check(voice({ defaults: '', settings: 'C' }, 'E').voice === 'C', '模板默认写空串时项目设置照旧生效')
  check(voice({ run: 123, settings: 'C' }, 'E').voice === 'C', '非字符串 run 覆盖（数字令牌）不生效（写侧已拒，读侧第二道）')
  check(voice({ step: 'A', run: '  ', settings: '  ', defaults: '  ' }, '  ').voice === 'A', '步骤参数命中时下层全空白无害')
  check(voice({ run: '  ', settings: '  ', defaults: '  ' }, '  ').source === 'unset', '三层空白 + 实例空白 → unset（不伪装成 instance）')

  // —— 供应商偏好同一条层序（此前无覆盖：模板钉死 provider 时绝不回落平台默认实例）——
  check(prov({ run: 'P1', settings: 'P2', defaults: 'P3' }) === 'P1', 'provider：run 覆盖优先')
  check(prov({ settings: 'P2', defaults: 'P3' }) === 'P2', 'provider：项目设置优先于模板默认')
  check(prov({ defaults: 'P3' }) === 'P3', 'provider：模板 defaults 参与偏好（此前只读原始值，引用位会静默回落）')
  check(prov({}) === null, 'provider 三层皆无 → null（不限定供应商）')
  check(prov({ run: null, settings: 'P2' }) === 'P2', 'provider：null run 覆盖回落项目设置')
  check(prov({ run: '', settings: '', defaults: 'P3' }) === 'P3', 'provider：空白不遮蔽，仍取到模板默认')

  // —— 逐值读法与三层叠加分文不分叉：同一份层序上二者必须给出同一个生效值 ——
  const { mergeRunSettings } = await import('../../../src/pipeline/run-settings')
  for (const [label, l, want] of [
    ['run 命中', { run: 'B', settings: 'C', defaults: 'D' }, 'B'],
    ['run 空白落项目设置', { run: '', settings: 'C', defaults: 'D' }, 'C'],
    ['run null 清除落项目设置', { run: null, settings: 'C', defaults: 'D' }, 'C'],
    ['项目设置空白落模板默认', { settings: '  ', defaults: 'D' }, 'D'],
  ] as const) {
    const layers = audioLayers('voice', l)
    const merged = mergeRunSettings(layers.defaults, layers.settings, layers.run, {})
    check(voice(l).voice === want && merged.audio?.voice === want, `声线裁决与叠加同读「${label}」→ ${want}（闸与执行链不会给出两个答案）`)
  }

  // —— 性别推导：同性别候选；实例已同性别则沿用不漂移 ——
  check(ve.deriveGenderVoice(volc, 'female', 'zh_male_m191_uranus_bigtts') === 'zh_female_vv_uranus_bigtts', '实例男声 + 人设女 → 候选首个女声')
  check(ve.deriveGenderVoice(volc, 'male', 'zh_male_m191_uranus_bigtts') === 'zh_male_m191_uranus_bigtts', '实例与人设同性别 → 沿用现值（不漂移）')
  check(ve.deriveGenderVoice(volc, null, 'x') === null, '无人设性别 → 不推导')
  check(ve.deriveGenderVoice(openaiNoModel.candidates, 'female', 'alloy') === null, '候选无性别标注 → 推导失败（交确认分支，不硬猜）')

  // —— _params 白名单：确认凭证合法、非法值拒、可空字段按声明 ——
  check(validateRunParams({ audio: { ack_default: true } }).errors.length === 0, 'ack_default=true 过白名单')
  check(validateRunParams({ audio: { ack_default: 'yes' } }).errors.length > 0, 'ack_default 非布尔 → 400 口径')
  check(validateRunParams({ audio: { ack: true } }).errors.length > 0, '未登记键仍拒（白名单没被放宽）')
  const voiceNull = validateRunParams({ audio: { voice: null } })
  check(voiceNull.errors.length === 0 && voiceNull.params.audio?.voice === null, 'audio.voice=null 过白名单且保留 null（热调清除信号的载体）')
  const providerNull = validateRunParams({ audio: { provider: null } })
  check(providerNull.errors.length === 0 && providerNull.params.audio?.provider === null, 'audio.provider=null 保留（声明可空 = 热调清除覆盖的信号载体）')
  const ackNull = validateRunParams({ audio: { ack_default: null } })
  check(ackNull.errors.length === 0 && ackNull.params.audio === undefined, '未声明可空的键 null 视同未设（可空仍是逐字段显式声明，不是一刀切）')
  const rr = readRunParams(JSON.stringify({ _params: { audio: { voice: null, ack_default: true }, llm: { temperature: 0.5 } } }))
  check(rr.audio !== undefined && !('voice' in rr.audio) && rr.audio.ack_default === true && rr.llm?.temperature === 0.5, 'readRunParams 剥除 null：清除信号不参与三层合并（不遮蔽项目设置）')

  // —— 显式声线写入侧形态闸（数字强转与非 ASCII 令牌在落库前就拒，杜绝执行链静默回落）——
  const vNum = validateRunParams({ audio: { voice: 123 } })
  check(vNum.errors.length > 0, 'audio.voice 数字 → 拒绝（不再静默强转成 "123" 下发供应商）')
  const vCn = validateRunParams({ audio: { voice: '女声anna' } })
  check(vCn.errors.length > 0 && vCn.errors[0]!.includes('ASCII'), 'audio.voice 非 ASCII → 拒绝并说明执行链会视同无效（与 isProviderVoice 同口径）')
  check(validateRunParams({ audio: { voice: 'FunAudioLLM/CosyVoice2-0.5B:anna', provider: 'openai_audio' } }).errors.length === 0, 'ASCII 令牌与 provider 照常通过（白名单没被放宽也没误伤）')
  check(validateRunParams({ image: { provider: 123 } }).errors.length === 0, '数字强转禁令逐字段声明（image.provider 等其它字符串字段行为不变）')

  // —— 显式档声线核验纯函数（候选比对 / 克隆引用按音色库状态 / 自由文本放行）——
  const mkInfo = (over: Record<string, unknown>) =>
    ({ hasTts: true, providerKey: null, model: null, instanceVoice: null, candidates: [], voice: null, source: 'run' as const, gender: null, genderCharacter: null, genderVoice: null, needsAck: false, cloneIssue: null, audioBlocked: null, genderBlocked: null, modelScoped: false, retirement: null, ...over }) as import('../../../src/services/voice-effective').VoiceInfo
  check(ve.checkExplicitVoice(mkInfo({ voice: 'clone:9', cloneIssue: 'ok', candidates: cosy.candidates })) === null, 'ready 克隆引用豁免候选比对（音色库存在且已完成，执行链克隆专属档必命中）')
  for (const issue of ['missing', 'not_ready', 'malformed'] as const) {
    const ghost = ve.checkExplicitVoice(mkInfo({ voice: 'clone:9', cloneIssue: issue, candidates: cosy.candidates }))
    check(typeof ghost === 'string' && ghost.includes('音色库') && ghost.includes('静默回落'), `克隆引用 ${issue} → 启动前可读拒绝，点明静默回落并给音色库指引（不再按前缀无条件放行）`)
  }

  // —— 真仓桥接模板残渣的入口清扫行为钉：夹具铺设与逐项判据在 voice-sweep-pins（并发瞬态不入基线的口径见该文件头注）——
  pinSweepBehaviour(check)
  const notIn = ve.checkExplicitVoice(mkInfo({ voice: 'verify-not-a-real-voice', candidates: cosy.candidates, providerKey: 'openai_audio', model: 'FunAudioLLM/CosyVoice2-0.5B' }))
  check(typeof notIn === 'string' && notIn.includes('不在配音端点') && notIn.includes('FunAudioLLM/CosyVoice2-0.5B:anna'), '目录枚举非空而显式声线不在其中 → 可读拒绝且列出候选')
  check(ve.checkExplicitVoice(mkInfo({ voice: 'anything-goes', candidates: [] })) === null, '无枚举目录（自由文本音色供应商）→ 放行（无对照真源，不判）')
  // text 型网关目录的空候选同样不构成「集外」证据：modelScoped=true 但候选为空时必须放行（全量误拒回归钉）
  check(ve.checkExplicitVoice(mkInfo({ voice: 'probe-kokoro-voice-x', candidates: [], modelScoped: true, providerKey: 'openai_audio', model: 'hexgrad/Kokoro-82M' })) === null, '型号级命中但候选为空（枚举未核实）→ 显式声线放行，不判「不在核实目录内」')
  check((ve.checkExplicitVoice(mkInfo({ voice: 'Cherry', retirement: '型号「probe/retired-tts」已于 2027-06-30 停止服务，音色配置无效，请改用其它在服型号' })) ?? '').includes('停止服务'), '退场命中 → 显式档核验先于取值形态拒绝（已停服务的端点上任何令牌都不成立）')
  check((ve.checkExplicitVoice(mkInfo({ voice: '女声anna', candidates: cosy.candidates })) ?? '').includes('非 ASCII'), '非 ASCII 显式声线 → 核验拒绝（静默回落事故同形，改前拦截）')
  check(ve.checkExplicitVoice(mkInfo({ voice: 'FunAudioLLM/CosyVoice2-0.5B:alex', candidates: cosy.candidates })) === null, '候选内令牌 → 放行')

  // —— 执行链 run 级：新档位生效且既有顺序逐字不变 ——
  const r1 = resolveVoiceChain({ paramVoice: 'P', runVoice: 'R', settingsVoice: 'S', instanceVoice: 'I' })
  check(r1.voice === 'P' && r1.source === 'params', '步骤参数仍压过 run 覆盖（档位插入不改优先级）')
  const r2 = resolveVoiceChain({ runVoice: 'R', settingsVoice: 'S', instanceVoice: 'I' })
  check(r2.voice === 'R' && r2.source === 'run', 'run 覆盖命中且来源标为 run（不再混标 settings）')
  const r3 = resolveVoiceChain({ settingsVoice: 'S', instanceVoice: 'I' })
  check(r3.voice === 'S' && r3.source === 'settings', '无 run 覆盖 → 项目设置照旧')
  const r4 = resolveVoiceChain({ lineVoice: 'L', charVoice: 'C', langVoice: 'G', paramVoice: 'P' })
  check(r4.voice === 'L' && r4.source === 'line', '旧调用签名逐字兼容')
  const r5 = resolveVoiceChain({ runVoice: 'clone:99', settingsVoice: 'S' })
  check(r5.voice === 'S' && r5.source === 'settings' && r5.cloneSkipped.length === 1, 'run 级非法 clone 令牌 → 记跳过并继续降级')

  // —— 历史别名键归一（展示/闸与执行侧看到同一实例的前提）——
  check(normalizeProviderKey('aliyun_qwen_tts') === 'aliyun_bailian_tts', '宿主别名表：aliyun_qwen_tts → aliyun_bailian_tts')
}
