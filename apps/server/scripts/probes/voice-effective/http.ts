/**
 * http 节：真实入口面断言——prefill 声线块、启动闸、run 级覆盖热调、模板钉死回落、
 * 跨键候选与性别注入、同族对齐、别名归一、角色性别口径、设置页 extra-schema 出口的
 * 宿主网关目录叠加，以及节末的网关目录闸收紧钉
 * （qwen 无性别事实不凑数 / G10 ack 注入目录默认 / G9 ack 不放行未对齐值 / G11 无默认响亮拒绝）。
 */
import type { Checker } from '../../probe-lib'
import { makeJreq } from './lib'

export const runHttp = async (checker: Checker): Promise<void> => {
  const check = checker.check
  const { initDb } = await import('../../../src/db')
  const { app } = await import('../../../src/app')
  await initDb()
  await (await import('../channel-seed')).ensureProbeChannelConfigs({ image: true })

  const jreq = makeJreq(app)
  const cancelRun = async (id?: number) => {
    if (id) await jreq('POST', `/api/v1/runs/${id}/cancel`)
  }

  const proj = await jreq('POST', '/api/v1/projects', { name: '声线探针', template_key: 'quick-video' })
  check(proj.status === 201, `项目经真实入口建立（${proj.status}）`)
  const pid = Number(proj.body?.project?.id)

  // —— 非配音模板：prefill 零声线块，启动链路零触碰 ——
  const pfRadar = await jreq('GET', `/api/v1/templates/topic-radar/prefill?project_id=${pid}`)
  check(pfRadar.status === 200 && pfRadar.body?.overrides?.voice === null, 'topic-radar（无配音步骤）→ 声线块为 null')

  // —— 配音模板、音频实例未配置：unset → 需确认 ——
  const pf0 = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const v0 = pf0.body?.overrides?.voice
  check(v0?.hasTts === true && v0?.source === 'unset' && v0?.needsAck === true, 'quick-video 无实例 → source=unset 且 needsAck')
  check(v0?.lastRunVoice === null && (v0?.candidates ?? []).length === 0, '无实例 → 候选空、无历史声线')

  const blocked = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '测试选题' } })
  check(blocked.status === 400 && blocked.body?.error?.code === 'voice_required', '静默使用平台默认声线被 400 voice_required 拦截')
  check(typeof blocked.body?.error?.message === 'string' && blocked.body.error.message.includes('确认使用平台默认声线'), '拦截信息给出可执行指引（选声线 / 确认 / 项目设置）')

  // —— 确认凭证放行：ack 如实落库、不注入声线 ——
  const acked = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '测试选题', _params: { audio: { ack_default: true } } },
  })
  check(acked.status === 202, `勾选确认（ack_default）→ 放行（${acked.status}）`)
  check(acked.body?.run?.input?._params?.audio?.ack_default === true && acked.body?.run?.input?._params?.audio?.voice === undefined, 'ack 凭证随 run 固化，未伪造声线值')
  await cancelRun(acked.body?.run?.id)

  // —— 显式 run 级覆盖放行、固化，可用 null 热调清除（回落上层而非遮蔽）——
  const explicit = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '测试选题', _params: { audio: { voice: 'zh_female_cancan_uranus_bigtts' } } },
  })
  check(explicit.status === 202 && explicit.body?.run?.input?._params?.audio?.voice === 'zh_female_cancan_uranus_bigtts', '显式声线 → 放行并写入 _params.audio.voice')
  const cleared = await jreq('PATCH', `/api/v1/runs/${explicit.body?.run?.id}/params`, { params: { audio: { voice: null } } })
  check(cleared.status === 200 && (cleared.body?.applied ?? []).some((x: any) => x.group === 'audio' && x.key === 'voice' && x.to === null), `voice=null 热调过白名单并记清除留痕（${cleared.status}）`)
  check(cleared.body?.run?.input?._params?.audio?.voice === undefined, '清除后 _params 不再携带 voice 键（执行链回落项目设置/模板默认）')
  await cancelRun(explicit.body?.run?.id)

  // —— 模板钉死 audio.provider：其它供应商的「平台默认」实例不得冒充本集生效值 ——
  const cfgVolc = await jreq('POST', '/api/v1/api-configs', {
    provider_key: 'volcengine_audio',
    service_type: 'audio',
    name: '探针火山实例',
    model: 'seed-audio-1.0',
    is_default: true,
    extra: { voice: 'zh_male_m191_uranus_bigtts' },
  })
  check(cfgVolc.status === 201, `火山默认音频实例经真实入口建立（${cfgVolc.status}）`)
  // 模板不再钉供应商（defaults.audio.provider 写死已被禁）；等价语义走项目设置显式指定 provider：
  // 其它供应商的默认实例仍不得冒充本集生效值
  const pinSet = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'openai_audio' } } })
  check(pinSet.status === 200, `项目设置钉死 audio.provider=openai_audio（${pinSet.status}）`)
  const pfPin = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const vPin = pfPin.body?.overrides?.voice
  check(vPin?.source === 'unset' && vPin?.voice === null, '项目设置钉死 openai_audio → 火山默认实例不呈现为「本集生效」（虚值回归）')
  check(vPin?.needsAck === true, '被钉死回落场景仍走确认闸（不放行）')
  const pinBlocked = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '测试选题' } })
  check(pinBlocked.status === 400 && pinBlocked.body?.error?.code === 'voice_required', '仅有其它供应商默认实例 → 启动被闸拦下（男声火山不会静默播出）')

  // —— OpenAI 兼容键挂 CosyVoice2 实例：跨键目录候选 + 人设性别注入 ——
  const cfgOpenai = await jreq('POST', '/api/v1/api-configs', {
    provider_key: 'openai_audio',
    service_type: 'audio',
    name: '探针网关实例',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    is_default: true,
    extra: { voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
  })
  check(cfgOpenai.status === 201, `openai_audio 网关实例经真实入口建立（${cfgOpenai.status}）`)
  const pf1 = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const v1 = pf1.body?.overrides?.voice
  check(v1?.source === 'instance' && v1?.voice === 'FunAudioLLM/CosyVoice2-0.5B:alex', '网关实例声线如实呈现为生效值 + 来源 instance')
  check((v1?.candidates ?? []).length === 8 && v1.candidates.every((c: any) => c.gender), '候选带出跨键 8 音色（含性别标注，型号优先枚举不再被 provider 键遮蔽）')
  check(v1?.needsAck === true && v1?.genderVoice === null, 'prefill 无人设输入可判 → 仍需确认（不静默）')

  // —— 设置页扩展参数出口：网关型号命中宿主目录，kit provider 级 OpenAI 六音色/alloy 不得进表单 ——
  const esCosy = await jreq('GET', '/api/v1/api-configs/extra-schema?provider_key=openai_audio&service_type=audio&model=FunAudioLLM%2FCosyVoice2-0.5B')
  const vfCosy = (esCosy.body?.fields ?? []).find((f: any) => f.key === 'voice')
  check(esCosy.status === 200 && vfCosy?.type === 'select' && (vfCosy?.options ?? []).length === 8 && vfCosy?.default === 'FunAudioLLM/CosyVoice2-0.5B:alex', `extra-schema + CosyVoice2 → 8 候选 + 模型级默认 :alex（非 6 音色/alloy；实得 ${(vfCosy?.options ?? []).length} 枚，默认 ${vfCosy?.default ?? '无'}）`)
  const esQwen = await jreq('GET', '/api/v1/api-configs/extra-schema?provider_key=openai_audio&service_type=audio&model=qwen%2Fqwen-audio-3.0-tts-flash')
  const vfQwen = (esQwen.body?.fields ?? []).find((f: any) => f.key === 'voice')
  check(vfQwen?.type === 'select' && (vfQwen?.options ?? []).length === 12 && vfQwen?.default === 'longanhuan_v3.6' && !(vfQwen?.options ?? []).some((o: any) => o.value === 'alloy'), 'extra-schema + qwen-audio-3.0 → 12 裸令牌候选 + 目录默认，选项不含 alloy（UI 不再以「官方默认」姿态放行假值）')
  const esText = await jreq('GET', '/api/v1/api-configs/extra-schema?provider_key=openai_audio&service_type=audio&model=hexgrad%2FKokoro-82M')
  const vfText = (esText.body?.fields ?? []).find((f: any) => f.key === 'voice')
  check(vfText?.type === 'text' && (vfText?.options ?? []).length === 0 && vfText?.default === undefined, 'extra-schema + text 型网关型号 → 显式填写文本框（不给枚举、不预置 alloy）')

  // —— 人设性别推导注入：女主播 → 自动女声（新 run 才生效）——
  const ent = await jreq('POST', '/api/v1/entities', {
    kind: 'character',
    name: '小雅',
    project_id: pid,
    meta: { gender: 'female' },
  })
  check(ent.status === 201 || ent.status === 200, `带性别标注的角色经真实入口建立（${ent.status}）`)
  const gendered = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '小雅' },
  })
  check(gendered.status === 202, `人设命中性别 → 放行（${gendered.status}）`)
  check(gendered.body?.run?.input?._params?.audio?.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna', '按人设性别注入候选中的女声（实例男声不再静默播出）')
  await cancelRun(gendered.body?.run?.id)

  // —— 上次覆盖只作提示：下次启动生效值仍是实例，不被自动改写 ——
  const pf2 = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const v2 = pf2.body?.overrides?.voice
  check(v2?.lastRunVoice === 'FunAudioLLM/CosyVoice2-0.5B:anna', '历史 run 的覆盖声线出现在候选提示位')
  check(v2?.voice === 'FunAudioLLM/CosyVoice2-0.5B:alex' && v2?.source === 'instance', '上次覆盖未自动变成这次生效值（防临时选择污染）')
  const genderedAgain = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '小雅' },
  })
  check(genderedAgain.status === 202, `再次按性别放行（${genderedAgain.status}）`)
  await cancelRun(genderedAgain.body?.run?.id)

  // —— 无性别角色名 + 无候选标注可推的 persona：确认路径依旧拦截 ——
  const plainRun = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '与角色无关的选题' },
  })
  check(plainRun.status === 400 && plainRun.body?.error?.code === 'voice_required', '人设未命中角色 → 回到确认闸门（不放行实例男声默认）')

  // —— v2.6.1 同族候选：目录已直接登记本族 v3.1 → 实例现配 v3.1 精确命中、以族谱性别入候选，不换成跨族 v3.6 ——
  const cfgAliyun = await jreq('POST', '/api/v1/api-configs', {
    provider_key: 'aliyun_bailian_tts',
    service_type: 'audio',
    name: '探针百炼实例',
    model: 'qwen-audio-3.1-tts-flash',
    is_default: true,
    extra: { voice: 'longanhuan_v3.1' },
  })
  check(cfgAliyun.status === 201, `百炼默认音频实例经真实入口建立（${cfgAliyun.status}）`)
  const patchSet = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'aliyun_bailian_tts' } } })
  check(patchSet.status === 200, `项目设置 audio.provider 经真实入口写入（${patchSet.status}）`)
  const pfGate = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const vGate = pfGate.body?.overrides?.voice
  check(vGate?.source === 'instance' && vGate?.instanceVoice === 'longanhuan_v3.1', '设置偏好指向百炼 → 生效实例切换如实呈现')
  const candVals = (vGate?.candidates ?? []).map((c: any) => c.value)
  check(candVals.includes('longanhuan_v3.1') && (vGate?.candidates ?? []).some((c: any) => c.value === 'longanhuan_v3.1' && c.gender === 'female') && candVals.length === 4 && !candVals.includes('longanhuan_v3.6'), `v2.6.1 目录已直接登记本族 v3.1 → 实例现配 v3.1 精确命中候选（含女声标注），跨族 v3.6 不在册（不改目录真源；实得 ${candVals.join(',')}）`)
  check(vGate?.gender === 'female' && vGate?.genderVoice === 'longanhuan_v3.1' && vGate?.needsAck === false, `女声人设 + 同族可用声线 → 沿用实例现配 v3.1，不漂移到未核实的 v3.6（genderVoice=${vGate?.genderVoice ?? 'null'}，needsAck=${vGate?.needsAck}）`)
  const aliyunRun = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '小雅' },
  })
  check(aliyunRun.status === 202 && aliyunRun.body?.run?.input?._params?.audio?.voice === 'longanhuan_v3.1', `同族对齐后零显式零确认放行并注入 v3.1（不把可用声线换成未核实 v3.6；实得 ${aliyunRun.status}/${aliyunRun.body?.run?.input?._params?.audio?.voice ?? '无'}）`)
  await cancelRun(aliyunRun.body?.run?.id)

  // —— 历史别名 provider 键：展示/闸与执行侧归一同实例 ——
  const patchAlias = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'aliyun_qwen_tts' } } })
  check(patchAlias.status === 200, `别名写法写入项目设置（${patchAlias.status}）`)
  const pfAlias = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const vAlias = pfAlias.body?.overrides?.voice
  check(vAlias?.source === 'instance' && vAlias?.providerKey === 'aliyun_bailian_tts' && vAlias?.instanceVoice === 'longanhuan_v3.1', 'settings 写历史别名 aliyun_qwen_tts → 解析到归一同实例（与执行侧同见）')

  // —— 角色新建端 gender 口径与编辑端对齐：非法值 400（静默忽略会让用户以为性别已生效）——
  const badGender = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '性别非法角色', project_id: pid, gender: 'other' })
  check(badGender.status === 400 && badGender.body?.error?.code === 'bad_gender', `create 端非法 gender → 400 bad_gender（与 PUT 同口径，${badGender.status}）`)
  const okGender = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '性别合法角色', project_id: pid, gender: 'male' })
  check((okGender.status === 201 || okGender.status === 200) && okGender.body?.entity?.meta?.gender === 'male', 'create 端合法 gender 并入 meta 落库')
  const nullGender = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '性别置空角色', project_id: pid, gender: null })
  check(nullGender.status === 201 || nullGender.status === 200, 'create 端 gender=null 视同未设定（新行无标注可清，合法放行）')
  const sceneGender = await jreq('POST', '/api/v1/entities', { kind: 'scene', name: '场景性别忽略', project_id: pid, gender: 'female' })
  check(sceneGender.status === 201 || sceneGender.status === 200, '非角色 kind 的 gender 仍按 kind 忽略（与 voice 字段同口径，不新增 400）')

  // —— 宿主网关目录的闸收紧（本轮「静默男声」根治面，真实入口钉）——
  // qwen-audio-3.0 的目录 label 即令牌、无性别事实：女主人设不得靠猜名凑女声（性别诚实），
  // 解释走 genderBlocked；确认通道按 G10 注入目录默认（裸令牌，非「模型:音色」、非 alloy）。
  const cfgQwen = await jreq('POST', '/api/v1/api-configs', {
    provider_key: 'openai_audio',
    service_type: 'audio',
    name: '探针qwen网关实例',
    model: 'qwen/qwen-audio-3.0-tts-flash',
    is_default: true,
  })
  check(cfgQwen.status === 201, `qwen 网关实例（未配声线）经真实入口建立（${cfgQwen.status}）`)
  const qId = Number(cfgQwen.body?.config?.id)
  const patchQwen = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'openai_audio' } } })
  check(patchQwen.status === 200, `项目设置指向 qwen 网关实例（${patchQwen.status}）`)
  const pfQ = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
  const vQ = pfQ.body?.overrides?.voice
  check((vQ?.candidates ?? []).length === 12 && vQ.candidates.every((c: any) => c.gender === null), `qwen 目录 12 音色候选、性别标注全空（不拿「听起来像女声」的令牌凑数据；实得 ${(vQ?.candidates ?? []).length} 枚）`)
  check(vQ?.genderBlocked === 'no_gendered', `女主人设 + 候选无性别事实 → 响亮成因 no_gendered（genderBlocked=${vQ?.genderBlocked ?? 'null'}）`)
  const qNoAck = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '小雅' } })
  check(qNoAck.status === 400 && qNoAck.body?.error?.code === 'voice_required', '性别推不出时回到确认闸（不静默放行）')
  const qAck = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '小雅', _params: { audio: { ack_default: true } } },
  })
  check(qAck.status === 202 && qAck.body?.run?.input?._params?.audio?.voice === 'longanhuan_v3.6', `ack + 实例未配音色 + 型号有目录默认 → 注入 longanhuan_v3.6 而非 alloy（${qAck.status}/${qAck.body?.run?.input?._params?.audio?.voice ?? '无'}）`)
  await cancelRun(qAck.body?.run?.id)

  // G9：实例现配音色是目录外的 alloy——勾选确认不能放行一个必然 400 的假默认
  const setQwenExtra = (voice: string) => jreq('PUT', `/api/v1/api-configs/${qId}`, { extra: { voice } })
  const g9set = await setQwenExtra('alloy')
  check(g9set.status === 200, `qwen 实例写入目录外声线 alloy 经真实配置端点（${g9set.status}）`)
  const g9 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '与角色无关', _params: { audio: { ack_default: true } } },
  })
  check(g9.status === 400 && String(g9.body?.error?.message ?? '').includes('勾选确认不能放行一个不成立的音色'), `ack 不放行型号目录外的实例声线（G9 收紧；${g9.status}/${g9.body?.error?.code ?? ''}）`)

  // G11：text 型网关型号（音色集未核实、无目录默认）+ 未配音色——没有可确认的对象，响亮拒绝而非补 alloy。
  // audio_caps=tts 自述能力让该行入配音池（否则按 unknown 被择优层先挡），G11 钉的是池内无默认可注入的形态。
  const g11set = await jreq('PUT', `/api/v1/api-configs/${qId}`, { model: 'hexgrad/Kokoro-82M', extra: { audio_caps: 'tts' } })
  check(g11set.status === 200, `实例改挂 text 型网关型号（声明配音能力、无核实默认）经真实配置端点（${g11set.status}）`)
  const g11 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '与角色无关', _params: { audio: { ack_default: true } } },
  })
  check(g11.status === 400 && String(g11.body?.error?.message ?? '').includes('没有可确认的对象'), `无目录默认可注入时 ack 被响亮拒绝（G11；${g11.status}/${g11.body?.error?.code ?? ''}）`)

  // G12：text 型网关型号 + 实例已配音色 + ack——候选为空 = 枚举未核实，不构成「集外」证据。
  // 此前 ack 条件缺「候选非空」守卫，把 elevenlabs/hexgrad 等已配音色的实例全量误拒为
  // 「不在核实目录内，候选：（空）」；修复后应如实放行沿用现值（不替换、不拒绝）。
  const g12set = await jreq('PUT', `/api/v1/api-configs/${qId}`, { extra: { audio_caps: 'tts', voice: 'probe-kokoro-voice-x' } })
  check(g12set.status === 200, `text 型实例配置显式音色经真实配置端点（${g12set.status}）`)
  const g12 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '与角色无关', _params: { audio: { ack_default: true } } },
  })
  check(g12.status === 202, `text 型 + 已配音色 + ack → 放行如实沿用（不被空候选误拒；${g12.status}/${g12.body?.error?.code ?? ''}）`)
  await cancelRun(g12.body?.run?.id)

  // G13：退场命中（建删同源：向全域表注入 → 断言 → 删除复原）——真实入口三消费点继承响亮拒绝：
  // 启动闸对 ack 与显式声线都绝对拒绝（确认不能确认已停服务的型号），prefill 块与
  // extra-schema 出口显式标注停服事实。写闸（POST/PUT）与目录退场共用同一张全域表：
  // 改选退场型号必拒，存量「先挂型号、后退场登记」的形态仍按退场消费点处理。
  const { MODEL_RETIREMENTS } = await import('../../../src/adapters/model-retirement')
  const g13set = await jreq('PUT', `/api/v1/api-configs/${qId}`, { model: 'probe/retired-tts', extra: { audio_caps: 'tts', voice: 'longanhuan_v3.6' } })
  check(g13set.status === 200, `实例改挂未登记型号（退场注入前，合法写入）经真实配置端点（${g13set.status}）`)
  MODEL_RETIREMENTS['probe/retired-tts'] = { kind: 'retired', serviceEnd: '2027-06-30', newPurchaseUntil: '2027-01-31' }
  try {
    // 缝②改靶：旧针把「PUT 改挂退场名单型号 200」断言成契约——那是写闸与目录不同源时的洞；
    // 统一走全域表后，改选已下线型号必须 400 model_retired（与 catalog 声明「命中即响亮拒绝、不设可确认通道」对齐）。
    const g13reselect = await jreq('PUT', `/api/v1/api-configs/${qId}`, { model: 'qwen3-tts-vc-2026-01-22' })
    check(g13reselect.status === 400 && g13reselect.body?.error?.code === 'model_retired', `PUT 改选全域表已下线型号 → 400 model_retired（写闸无确认放行通道；${g13reselect.status}/${g13reselect.body?.error?.code ?? ''}）`)
    // 存量同值重写不锁编辑（声明过的设计）：退场拒的是「改选」，不是「读改存量其它字段」
    const g13same = await jreq('PUT', `/api/v1/api-configs/${qId}`, { model: 'probe/retired-tts' })
    check(g13same.status === 200, `存量退场行同值重写不锁编辑（${g13same.status}）`)
    const g13ack = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: 'quick-video',
      input: { idea: '与角色无关', _params: { audio: { ack_default: true } } },
    })
    check(g13ack.status === 400 && String(g13ack.body?.error?.message ?? '').includes('停止服务'), `退场命中 → ack 绝对拒绝且文案给停服日期（无确认放行通道；${g13ack.status}/${g13ack.body?.error?.code ?? ''}）`)
    const g13exp = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: 'quick-video',
      input: { idea: '与角色无关', _params: { audio: { voice: 'longanhuan_v3.6' } } },
    })
    check(g13exp.status === 400 && String(g13exp.body?.error?.message ?? '').includes('停止服务'), `退场命中 → 显式声线档同样拒绝（端点已停，取值形态无意义）`)
    const pfR = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
    check(String(pfR.body?.overrides?.voice?.retirement ?? '').includes('2027-06-30'), 'prefill 声线块带 retirement 标注位（面板可显式呈现停服事实而非静默列候选）')
    const esR = await jreq('GET', '/api/v1/api-configs/extra-schema?provider_key=openai_audio&service_type=audio&model=probe%2Fretired-tts')
    const vfR = (esR.body?.fields ?? []).find((f: any) => f.key === 'voice')
    check((vfR?.options ?? []).length === 0 && String(vfR?.help ?? '').includes('停止服务'), 'extra-schema 出口：退场型号无候选可列，help 显式标注停服事实')
    const tR = await jreq('POST', `/api/v1/api-configs/${qId}/test`)
    check(tR.status === 400 && tR.body?.error?.code === 'model_retired' && String(tR.body?.error?.message ?? '').includes('停止服务'), `连通测试对退场型号本地先拒（全域闸先命中 model_retired，不发外部请求；${tR.status}/${tR.body?.error?.code ?? ''}）`)
  } finally {
    delete MODEL_RETIREMENTS['probe/retired-tts']
  }
  const g13after = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
    template_key: 'quick-video',
    input: { idea: '与角色无关', _params: { audio: { ack_default: true } } },
  })
  check(g13after.status === 202, `全域表复原后同实例不再按退场处理，ack 按现配值放行（注入不外泄；${g13after.status}/${g13after.body?.error?.code ?? ''}）`)
  await cancelRun(g13after.body?.run?.id)
}
