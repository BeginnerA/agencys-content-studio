/**
 * 配音声线显式化探针（生效值解析 + 启动闸 + run 级来源标注 + 直启/批量双入口 + 执行链请求体实证）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-voice-effective.ts [--section=pure|http|batch|chain]
 *
 * 各节钉住的契约：
 *   pure ：声线来源裁决与执行链同序（步骤参数 > run 覆盖 > 项目设置 > 模板默认 > 实例）；
 *          候选枚举按「型号级 profile 优先」跨语音键解析（OpenAI 兼容网关挂 CosyVoice2
 *          的性别标注不被 provider 键遮蔽）；_params 白名单 audio.voice 可空（null=热调
 *          清除信号，readRunParams 剥除，不遮蔽项目设置）且不收数字强转与非 ASCII 令牌；
 *          显式声线核验纯函数（候选比对/克隆引用按音色库真实就绪态核验/自由文本供应商放行）；
 *          resolveVoiceChain 新增 run 级且不改变既有档位优先级、旧调用签名逐字兼容。
 *   http ：真实入口面——非配音模板 prefill 零声线块；无显式声线时启动被 400 voice_required
 *          拦截；ack 凭证与显式声线放行且如实落库；run 级覆盖可用 null 热调清除；
 *          模板钉死 audio.provider 时展示与闸绝不回落到其它供应商的「平台默认」实例（虚值）；
 *          性别推导仅在候选集与端点实际一致（可用性闸，含同词干版本对齐）时注入，未核实令牌宁可走确认；
 *          历史别名 provider 键与执行侧归一同实例；角色新建端对非法性别报 400（与编辑端同口径）。
 *   batch：批量入口与直启同闸——无凭证批次整单 400 带组号且零落库；ack/性别注入逐组固化。
 *   chain：执行链请求体级实证（引擎真实起跑 + 供应商出口全部桩拦截）——经公共咽喉建 run 的
 *          直启与编排链，女声人设实际下发的合成请求体携带推导女声而非实例男声；模板钉死
 *          声线的节点不被闸拦死且优先于性别推导；目录外/数字/非 ASCII 显式声线被拒时
 *          供应商侧零请求（不发生付费提交）；平台默认实例现配音色为已破克隆引用时
 *          确认凭证同样被拒（幽灵克隆不允许「确认后换声还报成功」），ready 克隆不误伤且真实生效；确认凭证放行后如实沿用实例声线；
 *          编排段推进命中声线闸 → 链暂停，声线补齐后 resume 恢复推进；
 *          启用跨集连续性的启动预闸整体让位（不注入、不误拦，冻结散列逐字保持），豁免不外溢
 *          到普通形态；_params 非法容器由参数白名单精确拒绝（注入不得重建容器吞掉非法写法）。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录（独立 studio.db，模板目录桥接且自建模板收尾清扫；
 * 自建模板 key 走 probe-lib 的 PID 哨兵命名，探针入口只回收已死进程遗留的同款残渣，
 * 并行互删与用户同名件误删两个方向都有钉，钉段本体在 voice-sweep-pins）；
 * 项目/实例/角色全部走真实 POST 端点建立。零网络零计费：http/batch 断言只查 HTTP 状态与落库 input；
 * chain 节把 globalThis.fetch 换成录制桩（合成请求体入册、其余域名的出网一律抛错），
 * 引擎在隔离库内真实执行配音步骤。
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { CHAIN_PIN_STEP, CHAIN_TTS_STEP, REAL_TEMPLATES_DIR, VOICE_TPL, chainEchoPayload, chainTplPayload, removeGhostCloneRows, seedGhostCloneRows } from './voice-chain-fixtures'
import { pinSweepBehaviour } from './voice-sweep-pins'

const { cleanup: envCleanup } = isolatedEnv('voice-effective', { bridge: ['templates'] })
// chain 节经真实入口把自建模板写进 junction 桥接的真实模板目录；隔离目录的清理只删 junction
// 本身不会带走这些文件，必须在退场时显式删除（key 集与存活语义见 VOICE_TPL 注释）。
const K_CHAIN = VOICE_TPL.chain
const K_PIN = VOICE_TPL.pin
const K_ECHO = VOICE_TPL.echo
const PROBE_TEMPLATE_KEYS = [K_CHAIN, K_PIN, K_ECHO, VOICE_TPL.sweepLive, VOICE_TPL.sweepUser]
const cleanup = (): void => {
  for (const key of PROBE_TEMPLATE_KEYS) {
    for (const ext of ['yaml', 'yml']) {
      // 句柄占用/已不存在都不该让退场清理抛穿：force 吞缺件，占用抛错由 runSections 的清理保护接住
      rmSync(join(REAL_TEMPLATES_DIR, `${key}.${ext}`), { force: true })
    }
  }
  envCleanup()
}

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-voice-effective')
const checker: Checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'VOICE-EFFECTIVE',
  checker,
  cleanup,
  sections: ['pure', 'http', 'batch', 'chain'],
  runners: {
    pure: async () => {
      const ve = await import('../src/services/voice-effective')
      const { validateRunParams, readRunParams } = await import('../src/services/run-params')
      const { resolveVoiceChain } = await import('../src/pipeline/actions/tts')
      const { normalizeProviderKey } = await import('../src/adapters/provider')

      // —— 性别标注识别：只认明确事实，不给无标注声线猜 ——
      check(ve.parseVoiceGender('Vivi 2.0 · 女声', 'zh_female_vv_uranus_bigtts') === 'female', '标签含「女声」→ female')
      check(ve.parseVoiceGender('云舟 2.0 · 男声', 'zh_male_m191_uranus_bigtts') === 'male', '标签含「男声」→ male')
      check(ve.parseVoiceGender('女声伪装', 'male-qn-qingse') === 'female', '标签女声优先于 token 前缀（标签为目录核实事实）')
      check(ve.parseVoiceGender('Cherry', 'Cherry') === null, '无性别标注 → null（不猜）')
      check(ve.parseVoiceGender('某音色', 'female-star') === 'female', '无标注标签 + female- 前缀 → female')

      // —— 候选来自供应商目录真源 ——
      const volc = ve.voiceCandidates('volcengine_audio', undefined)
      check(volc.length === 4 && volc.filter((c) => c.gender === 'female').length === 2, 'volcengine_audio：4 候选，2 女 2 男（目录核实标注）')
      check(ve.voiceCandidates('siliconflow_audio', undefined).length === 0, 'siliconflow_audio：voice 为自由文本无枚举 → 空候选（消费方回退手填）')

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
      check(qwen.modelScoped && qwen.candidates.length === 1 && qwen.candidates[0]?.value === 'longanhuan_v3.6' && qwen.candidates[0]?.gender === 'female', 'qwen-audio 族：目录只登记 longanhuan_v3.6（女声），不含 v3/v3.1')
      // 目录真源不含 v3.1：实例候选侧靠同词干族对齐补入（见 services/voice-effective 的族谱对齐），目录本身不改
      check(!qwen.candidates.some((c) => c.value === 'longanhuan_v3.1'), 'longanhuan_v3.1 ∉ 目录候选（直连官方未列 v3.6 的对偶事实）')
      check(ve.deriveGenderVoice(cosy.candidates, 'female', 'FunAudioLLM/CosyVoice2-0.5B:alex') === 'FunAudioLLM/CosyVoice2-0.5B:anna', 'CosyVoice2 实例男声 + 人设女 → 候选首个女声 anna')

      // —— 来源裁决与执行链同序 ——
      const pick = ve.pickEffectiveVoice
      check(pick({ stepVoice: 'A', runVoice: 'B', projectVoice: 'C', defaultsVoice: 'D', instanceVoice: 'E' }).source === 'template', '步骤参数最先（模板作者意图）')
      check(pick({ runVoice: 'B', projectVoice: 'C', defaultsVoice: 'D', instanceVoice: 'E' }).source === 'run', 'run 覆盖优先于项目设置')
      check(pick({ projectVoice: 'C', defaultsVoice: 'D', instanceVoice: 'E' }).source === 'settings', '项目设置优先于模板默认')
      check(pick({ defaultsVoice: 'D', instanceVoice: 'E' }).source === 'template', '模板默认优先于实例')
      const instOnly = pick({ instanceVoice: 'E' })
      check(instOnly.source === 'instance' && instOnly.voice === 'E', '仅实例声线 → instance（静默回落点）')
      check(pick({}).source === 'unset' && pick({}).voice === null, '全空 → unset')
      check(pick({ runVoice: '  ', instanceVoice: 'E' }).source === 'instance', '空白 run 覆盖视同未设')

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
      check(providerNull.errors.length === 0 && providerNull.params.audio?.provider === undefined, '非可空字段的 null 视同未设（可空是逐字段显式声明）')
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
        ({ hasTts: true, providerKey: null, model: null, instanceVoice: null, candidates: [], voice: null, source: 'run' as const, gender: null, genderCharacter: null, genderVoice: null, needsAck: false, cloneIssue: null, audioBlocked: null, genderBlocked: null, ...over }) as import('../src/services/voice-effective').VoiceInfo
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
    },

    http: async () => {
      const { initDb } = await import('../src/db')
      const { app } = await import('../src/app')
      await initDb()

      const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
        const init: RequestInit = { method }
        if (body !== undefined) {
          init.headers = { 'content-type': 'application/json' }
          init.body = JSON.stringify(body)
        }
        const res = await app.request(path, init)
        let json: any = null
        try {
          json = await res.json()
        } catch {
          /* 非 JSON */
        }
        return { status: res.status, body: json }
      }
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
      const pfPin = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
      const vPin = pfPin.body?.overrides?.voice
      check(vPin?.source === 'unset' && vPin?.voice === null, 'quick-video 钉死 openai_audio → 火山默认实例不呈现为「本集生效」（虚值回归）')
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

      // —— 同族对齐：实例现配 v3.1 与目录 v3.6 同词干 → 以族谱性别入候选并沿用 v3.1，不换成未核实令牌 ——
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
      check((vGate?.candidates ?? []).some((c: any) => c.value === 'longanhuan_v3.6') && (vGate?.candidates ?? []).some((c: any) => c.value === 'longanhuan_v3.1' && c.gender === 'female'), `目录只列 v3.6、实例现配 v3.1 → 同词干族对齐以族谱性别并入候选（不改目录真源；实得 ${(vGate?.candidates ?? []).map((c: any) => c.value).join(',')}）`)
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
    },

    batch: async () => {
      const { initDb } = await import('../src/db')
      const { app } = await import('../src/app')
      await initDb()

      const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
        const init: RequestInit = { method }
        if (body !== undefined) {
          init.headers = { 'content-type': 'application/json' }
          init.body = JSON.stringify(body)
        }
        const res = await app.request(path, init)
        let json: any = null
        try {
          json = await res.json()
        } catch {
          /* 非 JSON */
        }
        return { status: res.status, body: json }
      }

      // —— 独立项目/环境：批量入口的闸与注入不依赖 http 节的设置残留 ——
      const proj = await jreq('POST', '/api/v1/projects', { name: '批量声线探针', template_key: 'quick-video' })
      const pid = Number(proj.body?.project?.id)
      const ent = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '小雅', project_id: pid, meta: { gender: 'female' } })
      check(ent.status === 201 || ent.status === 200, `批量探针角色经真实入口建立（${ent.status}）`)
      const cfg = await jreq('POST', '/api/v1/api-configs', {
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: '批量探针网关实例',
        model: 'FunAudioLLM/CosyVoice2-0.5B',
        is_default: true,
        extra: { voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
      })
      check(cfg.status === 201, `批量探针音频实例经真实入口建立（${cfg.status}）`)

      // —— 无凭证批量：与直启同闸（同 input 直启 400，批量不得 201 静默）——
      const noGate = await jreq('POST', `/api/v1/projects/${pid}/batches`, {
        template_key: 'quick-video',
        inputs: [{ idea: '批量甲' }, { idea: '批量乙' }],
      })
      check(noGate.status === 400 && noGate.body?.error?.code === 'voice_required', `无声线凭证的批次整单 400 voice_required（${noGate.status}）`)
      check(typeof noGate.body?.error?.message === 'string' && noGate.body.error.message.includes('第 1 组输入'), '批量报错带组号（批次契约的可定位性）')
      const bs = await jreq('GET', `/api/v1/batches?project_id=${pid}`)
      check((bs.body?.items ?? []).length === 0, '声线闸在落库前拦截：批次零残留')
      const rs = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
      check((rs.body?.items ?? []).length === 0, '被拦批次未留下任何 run 行')

      // —— ack 逐组凭证：放行且如实固化 ——
      const acked = await jreq('POST', `/api/v1/projects/${pid}/batches`, {
        template_key: 'quick-video',
        inputs: [
          { idea: '批量甲', _params: { audio: { ack_default: true } } },
          { idea: '批量乙', _params: { audio: { ack_default: true } } },
        ],
      })
      check(acked.status === 201 && (acked.body?.runIds ?? []).length === 2, `逐组 ack → 批次放行（${acked.status}）`)
      const detail1 = await jreq('GET', `/api/v1/batches/${acked.body?.batch?.id}`)
      const runs1 = detail1.body?.runs ?? []
      check(
        runs1.length === 2 && runs1.every((r: any) => r.input?._params?.audio?.ack_default === true && r.input?._params?.audio?.voice === undefined),
        'ack 凭证逐 run 固化，未伪造声线值',
      )
      await jreq('POST', `/api/v1/batches/${acked.body?.batch?.id}/cancel`)

      // —— 人设性别注入：逐组按命中角色注入同性别声线并固化 ——
      const gendered = await jreq('POST', `/api/v1/projects/${pid}/batches`, {
        template_key: 'quick-video',
        inputs: [{ idea: '小雅' }, { idea: '小雅' }],
      })
      check(gendered.status === 201, `人设命中的批量行放行（${gendered.status}）`)
      const detail2 = await jreq('GET', `/api/v1/batches/${gendered.body?.batch?.id}`)
      const runs2 = detail2.body?.runs ?? []
      check(
        runs2.length === 2 && runs2.every((r: any) => r.input?._params?.audio?.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna'),
        '性别推导注入逐 run 固化（批量与直启同闸同注入）',
      )
      await jreq('POST', `/api/v1/batches/${gendered.body?.batch?.id}/cancel`)

      // —— 混合批次：一组有凭证一组没有 → 仍整单拦（阶段 A 全量校验语义）——
      const mixed = await jreq('POST', `/api/v1/projects/${pid}/batches`, {
        template_key: 'quick-video',
        inputs: [{ idea: '小雅' }, { idea: '批量丙' }],
      })
      check(mixed.status === 400 && typeof mixed.body?.error?.message === 'string' && mixed.body.error.message.includes('第 2 组输入'), `第 2 组无凭证 → 整单 400 且指明组号（${mixed.status}）`)
    },

    chain: async () => {
      const { initDb } = await import('../src/db')
      const { app } = await import('../src/app')
      const { engine, onRunSettled } = await import('../src/pipeline/engine')
      const { advanceWorkflow } = await import('../src/services/workflow')
      await initDb()
      // 复刻生产装配（src/index.ts 启动接线）：run 落定 → 编排链推进钩子。
      // 探针经 app.request + engine 真跑，若不接此钩子编排级联（含声线闸的推进路径）永不触发。
      onRunSettled((runId: number) => {
        void advanceWorkflow(runId).catch(() => undefined)
      })

      const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
        const init: RequestInit = { method }
        if (body !== undefined) {
          init.headers = { 'content-type': 'application/json' }
          init.body = JSON.stringify(body)
        }
        const res = await app.request(path, init)
        let json: any = null
        try {
          json = await res.json()
        } catch {
          /* 非 JSON */
        }
        return { status: res.status, body: json }
      }

      // —— 供应商出口桩：录音合成请求体逐次入册；其余域名出网一律抛错（零联网零计费红线）——
      const realFetch = globalThis.fetch
      const speech: Array<{ voice?: unknown; model?: unknown }> = []
      globalThis.fetch = async (input: unknown, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
        if (url.includes('/audio/speech')) {
          speech.push(JSON.parse(String(init?.body ?? '{}')) as { voice?: unknown })
          return new Response(new Uint8Array(Array.from({ length: 256 }, (_, i) => i)), {
            status: 200,
            headers: { 'content-type': 'audio/mpeg' },
          })
        }
        throw new Error(`链探针禁止出网：${url}`)
      }

      try {
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
        const settleRun = async (id?: number): Promise<any> => {
          for (let i = 0; i < 400; i++) {
            const r = await jreq('GET', `/api/v1/runs/${id}`)
            const st = r.body?.run?.status
            if (st === 'completed' || st === 'failed' || st === 'cancelled') return r.body?.run
            if (st === 'waiting_input') return r.body?.run
            await sleep(25)
          }
          throw new Error(`chain：run ${id} 未在时限内落定`)
        }
        const waitWfStatus = async (id?: number, wanted = ['paused', 'done']): Promise<any> => {
          for (let i = 0; i < 400; i++) {
            const r = await jreq('GET', `/api/v1/workflows/${id}`)
            const st = r.body?.workflow?.status
            if (wanted.includes(st)) return r.body?.workflow
            await sleep(25)
          }
          return (await jreq('GET', `/api/v1/workflows/${id}`)).body?.workflow
        }
        const wfRuns = async (wfId?: number): Promise<any[]> => {
          const all = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
          return (all.body?.items ?? []).filter((r: any) => r.workflowId === wfId)
        }

        // —— 种子（全部真实入口）：网关实例（男声 alex 默认）+ 女声人设 + 台词资产 + 三个探针模板 ——
        const proj = await jreq('POST', '/api/v1/projects', { name: '链级声线探针', template_key: 'quick-video' })
        const pid = Number(proj.body?.project?.id)
        const inst = await jreq('POST', '/api/v1/api-configs', {
          provider_key: 'openai_audio',
          service_type: 'audio',
          name: '链探针网关实例',
          model: 'FunAudioLLM/CosyVoice2-0.5B',
          base_url: 'http://127.0.0.1:1/v1',
          api_key: 'sk-probe-not-a-real-key',
          is_default: true,
          extra: { voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
        })
        check(inst.status === 201, `链探针音频实例经真实入口建立（${inst.status}）`)
        const ent = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '主播姑娘', project_id: pid, meta: { gender: 'female' } })
        check(ent.status === 201 || ent.status === 200, '女声人设角色经真实入口建立')
        const form = new FormData()
        form.append('purpose', 'source')
        form.append('lines.txt', new File(['今天是一条探针台词'], 'lines.txt', { type: 'text/plain' }))
        const imp = await app.request(`/api/v1/projects/${pid}/imports`, { method: 'POST', body: form })
        const impBody: any = await imp.json().catch(() => null)
        const assetId = Number(impBody?.items?.[0]?.id)
        check(imp.status === 201 && assetId > 0, `台词文本资产经真实上传入口建立（${imp.status}）`)

        const [tplPlain, tplPin, tplEcho] = await Promise.all([
          jreq('POST', '/api/v1/templates', chainTplPayload(K_CHAIN, CHAIN_TTS_STEP)),
          jreq('POST', '/api/v1/templates', chainTplPayload(K_PIN, CHAIN_PIN_STEP)),
          jreq('POST', '/api/v1/templates', chainEchoPayload(K_ECHO)),
        ])
        // 模板注册落在桥接的真实模板目录（退场由 cleanup 显式删除）：同键重复注册 409=已在场，等价可用
        const tplOk = (r: { status: number }) => r.status === 201 || r.status === 409
        check(tplOk(tplPlain) && tplOk(tplPin) && tplOk(tplEcho), `仅配音 / 步骤钉死声线 / 空段三个模板经真实入口注册可用（plain=${tplPlain.status}:${tplPlain.body?.error?.message ?? ''} pin=${tplPin.status}:${tplPin.body?.error?.message ?? ''} echo=${tplEcho.status}:${tplEcho.body?.error?.message ?? ''}）`)

        // —— ① 直启 + 女声人设：实际下发的合成请求体是推导女声（此前只能证明落库，现钉到供应商请求体）——
        let mark = speech.length
        const r1 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '主播姑娘', lines: [assetId] },
        })
        check(r1.status === 202, `直启女声人设放行（${r1.status}）`)
        const run1 = await settleRun(r1.body?.run?.id)
        check(run1?.status === 'completed', `配音步骤经真实引擎执行完成（status=${run1?.status}）`)
        const seg1 = speech.slice(mark)
        check(seg1.length > 0 && seg1.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna'), '出网请求体声线 = 按人设推导的女声候选（实例男声 alex 不再静默播出，请求体级证据）')
        check(run1?.input?._params?.audio?.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna', '咽喉注入随 run 快照固化')

        // —— ② 编排链首段启动：同闸同注入（修复「女声人设走编排仍静默下发实例男声」）——
        const wf1 = await jreq('POST', `/api/v1/projects/${pid}/workflows`, {
          name: '链探针-编排直启',
          segments: [{ templateKey: K_CHAIN, inputSpec: { persona: '主播姑娘', lines: String(assetId) } }],
          auto_advance: true,
        })
        check(wf1.status === 201, `编排链经真实入口建立（${wf1.status}）`)
        mark = speech.length
        const started = await jreq('POST', `/api/v1/workflows/${wf1.body?.workflow?.id}/start`)
        check(started.status === 200, `编排启动经公共咽喉放行并按性别注入（${started.status}）`)
        const run2 = await settleRun(started.body?.runId)
        check(run2?.status === 'completed' && run2?.workflowId === wf1.body?.workflow?.id, '编排首段 run 真实执行完成且归属链')
        const seg2 = speech.slice(mark)
        check(seg2.length > 0 && seg2.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna'), '编排链出网请求体同样是女声候选——女主人设走编排不再下发实例男声（本条即修复前的事故现场）')

        // —— ③ 模板步骤钉死声线 = 已显式设定：不要求确认、不被性别推导覆盖 ——
        const r3 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_PIN,
          input: { persona: '与角色无关的选题', lines: [assetId] },
        })
        check(r3.status === 202, `钉死声线的模板直接放行，闸不二次确认（${r3.status}）`)
        mark = speech.length
        const run3 = await settleRun(r3.body?.run?.id)
        check(run3?.status === 'completed', '钉死声线步骤真实执行完成')
        const seg3 = speech.slice(mark)
        check(seg3.length > 0 && seg3.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:bella'), '请求体沿用步骤钉死值（显式模板档优先，注入不越权）')
        check(run3?.input?._params?.audio?.voice === undefined, '模板档命中时不写 run 级覆盖（快照零污染）')

        // —— ④ 目录外显式声线：可读拒绝且供应商侧零请求 ——
        mark = speech.length
        const r4 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: 'verify-not-a-real-voice' } } },
        })
        check(r4.status === 400 && r4.body?.error?.code === 'voice_required', `目录枚举候选外的显式声线被拒（${r4.status}）`)
        check(typeof r4.body?.error?.message === 'string' && r4.body.error.message.includes('不在配音端点') && r4.body.error.message.includes('FunAudioLLM/CosyVoice2-0.5B:anna'), '拒绝信息列出端点与候选（可读、可操作）')
        check(speech.length === mark, '被拒启动未向供应商发出任何合成请求（不发生付费提交）')

        // —— ⑤⑥ 数字与非 ASCII 显式声线：写入侧即拒（数字强转/静默回落两个洞的回归锁）——
        const r5 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: 123 } } },
        })
        check(r5.status === 400 && r5.body?.error?.code === 'bad_params', `数字声线不再被静默强转为字符串接受（${r5.status}）`)
        const r6 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: '女声anna' } } },
        })
        check(r6.status === 400 && r6.body?.error?.code === 'bad_params', `非 ASCII 声线在参数白名单被拒（${r6.status}）`)

        // —— ⑦ 项目设置档非 ASCII：静默回落改可读拒绝（run-params 管不到的层由核验函数兜住）——
        const setBad = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: '女声anna' } } })
        check(setBad.status === 200, '项目设置写入非 ASCII 声线（设置层无形态白名单，属现状）')
        const r7 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '与角色无关', lines: [assetId] },
        })
        check(r7.status === 400 && r7.body?.error?.code === 'voice_required' && String(r7.body?.error?.message ?? '').includes('非 ASCII'), `设置档非 ASCII 显式声线启动被拒并说明（${r7.status}）`)
        await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })

        // —— ⑦b 设置档克隆引用已破：启动前可读拒绝，不允许执行链静默换成实例默认声线 ——
        const ghostMark = speech.length
        const setGhost = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: 'clone:999999' } } })
        check(setGhost.status === 200, `项目设置写入未注册的克隆引用（设置写入层不做音色库核验，属现状，启动闸兜住）（${setGhost.status}）`)
        const rGhost = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '与角色无关', lines: [assetId] },
        })
        check(rGhost.status === 400 && rGhost.body?.error?.code === 'voice_required' && String(rGhost.body?.error?.message ?? '').includes('音色库'), `破克隆引用启动被拒并指向音色库真源（${rGhost.status}/${rGhost.body?.error?.code ?? ''}）`)
        check(speech.length === ghostMark, '破克隆引用拒绝期间供应商侧零请求（不发生付费提交）')
        await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })

        // —— ⑦c 实例档幽灵克隆：平台默认实例 extra.voice 为已破克隆引用时，确认凭证也不得放行 ——
        // 修复前形态：needsAck 勾选 ack_default → 202 建 run → 执行链跳过 instance 档、
        // 静默改用供应商默认声线还报成功——确认对象无效时确认通道必须一并堵死。
        const instId = Number(inst.body?.config?.id)
        const setInstVoice = (voice: string) => jreq('PUT', `/api/v1/api-configs/${instId}`, { extra: { voice } })
        const ackRun = () => jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: K_CHAIN, input: { persona: '与角色无关', lines: [assetId], _params: { audio: { ack_default: true } } } })
        const ghost2Mark = speech.length
        const setMissing = await setInstVoice('clone:999999')
        check(setMissing.status === 200, `实例声线改为未注册克隆引用经真实配置端点（${setMissing.status}）`)
        const gMissing = await ackRun()
        check(gMissing.status === 400 && gMissing.body?.error?.code === 'voice_required' && String(gMissing.body?.error?.message ?? '').includes('API 实例'), `实例档幽灵克隆（missing）确认后仍被拒并指向 API 实例修正（${gMissing.status}/${gMissing.body?.error?.code ?? ''}）`)
        const setBadForm = await setInstVoice('clone:abc')
        check(setBadForm.status === 200, `实例声线改为无法解析的克隆写法经真实配置端点（${setBadForm.status}）`)
        const gBad = await ackRun()
        check(gBad.status === 400 && String(gBad.body?.error?.message ?? '').includes('无法解析'), `实例档 malformed 克隆写法 → 拒绝且点明语法（${gBad.status}）`)
        // not_ready / ready 两态需要音色库行：v1 克隆端点同步打供应商（零出网红线），夹具按库表真源直插（见 voice-chain-fixtures）
        const [pendingRow, readyRow] = await seedGhostCloneRows()
        await setInstVoice(`clone:${pendingRow!.id}`)
        const gPending = await ackRun()
        check(gPending.status === 400 && String(gPending.body?.error?.message ?? '').includes('尚未完成'), `实例档 not_ready 克隆引用 → 确认也被拒并说明就绪前置（${gPending.status}）`)
        // ready 不得误拒：确认放行后执行链真实换成该克隆的 voiceId（幽灵三态拒、合法克隆用）
        await setInstVoice(`clone:${readyRow!.id}`)
        const gOk = await ackRun()
        check(gOk.status === 202, `实例档 ready 克隆引用确认放行，不误伤合法克隆（${gOk.status}/${gOk.body?.error?.message ?? ''}）`)
        const runG = await settleRun(gOk.body?.run?.id)
        const segG = speech.slice(ghost2Mark)
        check(runG?.status === 'completed' && segG.length > 0 && segG.every((s) => s.voice === 'probe-clone-voice-ready'), `ready 克隆真实生效：请求体携带克隆 voiceId 而非令牌或供应商默认（completed=${runG?.status}，音色=${segG[0]?.voice ?? '无'}）`)
        await setInstVoice('FunAudioLLM/CosyVoice2-0.5B:alex')
        await removeGhostCloneRows([pendingRow!.id, readyRow!.id])

        // —— ⑧ 确认凭证放行的链级语义：如实沿用实例男声（ack = 明知而选，不伪造值）——
        mark = speech.length
        const r8 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN,
          input: { persona: '与角色无关的选题', lines: [assetId], _params: { audio: { ack_default: true } } },
        })
        check(r8.status === 202, `ack 凭证放行（${r8.status}）`)
        const run8 = await settleRun(r8.body?.run?.id)
        const seg8 = speech.slice(mark)
        check(run8?.status === 'completed' && seg8.length > 0 && seg8.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:alex'), 'ack 后请求体如实携带实例现配音色（确认≠注入，用户自选默认男声是其显式决定）')

        // —— ⑨ 轻松创作批准链契约优先：确认闸先于声线闸，声线注入不劫持批准链 ——
        const r9 = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'easy-video', input: { idea: '探针', style_pack: 1 } })
        check(r9.status === 400 && r9.body?.error?.code === 'bad_input' && String(r9.body?.error?.message ?? '').includes('请从轻松创作确认方案后启动制作'), `直启 easy 模板被方案确认契约先挡（${r9.status}/${r9.body?.error?.code}:${r9.body?.error?.message ?? ''}），声线闸未抢位`)

        // —— ⑪ 跨集连续性形态：预闸豁免与公共咽喉对齐（冻结散列不被注入污染，且豁免不外溢）——
        const { prepareRunInput } = await import('../src/services/run-create')
        const { loadTemplate } = await import('../src/pipeline/loader')
        const { randomUUID } = await import('node:crypto')
        // 承接包冻结走真实预览/冻结端点；占位 LLM 配置只满足端点解析，零模型调用零计费
        const llmCfg = await jreq('POST', '/api/v1/api-configs', {
          provider_key: 'openai_llm',
          service_type: 'llm',
          name: '链探针占位LLM实例',
          base_url: 'http://127.0.0.1:1/v1',
          api_key: 'sk-probe-not-a-real-key',
          model: 'probe-llm',
          is_default: true,
        })
        check(llmCfg.status === 201, `占位 LLM 配置经真实入口建立（供承接包端点解析，不发调用）（${llmCfg.status}）`)
        const ser = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '链探针-承接剧', total_episodes: 1 })
        const episodeId = Number(ser.body?.episodes?.[0]?.id)
        check(ser.status === 201 && episodeId > 0, `剧与第 1 集行经真实入口建立（${ser.status}）`)
        // 冻结侧契约：以 prepareRunInput 归一化输入冻结；brief 命中女声人设——
        // 修复前预闸会对该 input 注入 _params → 认领时规范散列漂移 → 误报 continuity_context_changed
        const frozenInput = prepareRunInput(loadTemplate('mengbao-episode'), { brief: '主播姑娘', episode_number: 1, with_continuity: true }) as Record<string, unknown>
        const pv = await jreq('POST', `/api/v1/projects/${pid}/continuity/preview`, {
          target: { kind: 'manual', episodeId, templateKey: 'mengbao-episode', input: frozenInput },
          includePlans: false,
        })
        check(pv.status === 200 && pv.body?.preview?.canFreeze === true, `manual 目标预览经真实入口可冻结（${pv.status}:${pv.body?.error?.message ?? ''}）`)
        const fz = await jreq('POST', `/api/v1/projects/${pid}/continuity/contexts`, {
          kind: 'manual', episodeId, templateKey: 'mengbao-episode', input: frozenInput,
          includePlans: false, previewHash: pv.body?.preview?.doc?.previewHash,
          acceptedGaps: ((pv.body?.preview?.doc?.gaps ?? []) as any[]).map((g) => ({ key: g.key, fingerprint: g.fingerprint, reason: '已核对' })),
          operationKey: randomUUID(),
        })
        const approval = fz.body?.approval as { contextId: number; document: { assetId: number } } | undefined
        check(fz.status === 200 && typeof approval?.contextId === 'number' && Number(approval?.document?.assetId) > 0, `承接包冻结批准经真实入口完成（${fz.status}:${fz.body?.error?.message ?? ''}）`)
        // 本块钉「建 run 是否被误拦 / 快照是否被污染」，不跑流水线：引擎启动临时桩住（真实执行在其它断言已覆盖）
        const realStart = engine.startRun.bind(engine)
        ;(engine as unknown as { startRun: (id: number) => string }).startRun = () => 'deferred'
        try {
          const cRun = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
            template_key: 'mengbao-episode',
            input: { brief: '主播姑娘', episode_number: 1, with_continuity: true, continuity_context: [approval!.document.assetId] },
            continuity_approval: approval,
          })
          check(cRun.status === 202, `性别命中 + 无声线凭证的连续性 run 放行，无散列漂移误报（${cRun.status}/${cRun.body?.error?.code ?? ''} ${cRun.body?.error?.message ?? ''}）`)
          check(cRun.body?.run?.input?._params === undefined, '连续性 run 快照不含 _params——预闸未注入，与冻结时刻逐字一致')
          // 宽松形态同钉：'1' 写法在入口预闸（rawContinuityEnabled）与公共咽喉（归一化后布尔）必须判同一形态，
          // 任一层把它读成未启用都会让该豁免名存实亡（预闸注入 → 认领时散列漂移误报）
          const cRunStr = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
            template_key: 'mengbao-episode',
            input: { brief: '主播姑娘', episode_number: 1, with_continuity: '1', continuity_context: [approval!.document.assetId] },
            continuity_approval: approval,
          })
          check(cRunStr.status === 202 && cRunStr.body?.run?.input?._params === undefined, `'1' 字符串形态与布尔 true 同获豁免、无注入无漂移误报（${cRunStr.status}/${cRunStr.body?.error?.code ?? ''} ${cRunStr.body?.error?.message ?? ''}）`)
          // 对照 1：同 input 未启用连续性 → 预闸注入照常发生（豁免范围仅 with_continuity=true，不是把闸放宽）
          const nRun = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
            template_key: 'mengbao-episode', input: { brief: '主播姑娘', episode_number: 1 },
          })
          check(nRun.status === 202 && nRun.body?.run?.input?._params?.audio?.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna', `未启用连续性的同输入仍按性别注入（${nRun.status}）`)
          // 对照 2：普通形态无人设无凭证 → 仍 400 voice_required（判定仍在，未因新增豁免漏闸）
          const bRun = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
            template_key: 'mengbao-episode', input: { brief: '无人设简报', episode_number: 1 },
          })
          check(bRun.status === 400 && bRun.body?.error?.code === 'voice_required', `普通 run 无声线凭证仍被拦（${bRun.status}）`)
        } finally {
          ;(engine as unknown as { startRun: unknown }).startRun = realStart
        }

        // —— ⑫ _params 非法容器：闸让位白名单精确拒绝，注入不得重建容器把非法吞成隐形成功 ——
        const s1a = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN, input: { persona: '主播姑娘', lines: [assetId], _params: 'oops' },
        })
        check(s1a.status === 400 && s1a.body?.error?.code === 'bad_params', `_params 为字符串容器 → bad_params 拒绝而非被重建顶掉（${s1a.status}/${s1a.body?.error?.code ?? ''}）`)
        const s1b = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN, input: { persona: '主播姑娘', lines: [assetId], _params: [] },
        })
        check(s1b.status === 400 && s1b.body?.error?.code === 'bad_params', `_params 为数组容器 → 同口径拒绝（${s1b.status}/${s1b.body?.error?.code ?? ''}）`)
        const s1c = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: K_CHAIN, input: { persona: '主播姑娘', lines: [assetId], _params: { audio: 'oops' } },
        })
        check(s1c.status === 400 && s1c.body?.error?.code === 'bad_params', `分组容器 audio 非法 → 同族洞一并让位白名单（${s1c.status}/${s1c.body?.error?.code ?? ''}）`)

        // —— ⑩ 编排段推进命中声线闸：链暂停而非崩溃；声线补齐后 resume 恢复且如实下发 ——
        const wf2 = await jreq('POST', `/api/v1/projects/${pid}/workflows`, {
          name: '链探针-推进阻塞',
          segments: [
            { templateKey: K_ECHO },
            { templateKey: K_CHAIN, inputSpec: { persona: '与角色无关', lines: String(assetId) } },
          ],
          auto_advance: true,
        })
        mark = speech.length
        const started2 = await jreq('POST', `/api/v1/workflows/${wf2.body?.workflow?.id}/start`)
        check(started2.status === 200, `空段首段启动（${started2.status}）`)
        await settleRun(started2.body?.runId)
        const pausedWf = await waitWfStatus(wf2.body?.workflow?.id)
        check(pausedWf?.status === 'paused', `第二段无声线凭证 → 推进命中闸，链暂停等待消解（status=${pausedWf?.status}）`)
        const blockedRuns = await wfRuns(wf2.body?.workflow?.id)
        check(blockedRuns.length === 1 && !blockedRuns.some((r: any) => (r.workflowSeq ?? 0) === 1), '被暂停的段未建 run（链上仅首段一条，零半成品零扣费）')
        check(speech.length === mark, '推进阻塞期间供应商侧零请求')
        await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: 'FunAudioLLM/CosyVoice2-0.5B:diana' } } })
        const resumed = await jreq('POST', `/api/v1/workflows/${wf2.body?.workflow?.id}/resume`)
        check(resumed.status === 200 && resumed.body?.workflow?.status === 'active', `项目设置补显式声线后 resume 恢复（${resumed.status}）`)
        const segRun = (await wfRuns(wf2.body?.workflow?.id)).find((r: any) => (r.workflowSeq ?? 0) === 1)
        check(segRun !== undefined, 'resume 后第二段 run 建立')
        const runSeg = await settleRun(segRun?.id)
        const seg10 = speech.slice(mark)
        check(runSeg?.status === 'completed' && seg10.length > 0 && seg10.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:diana'), '恢复推进后请求体携带补齐的项目声线（阻塞可消解，不是死闸）')
      } finally {
        globalThis.fetch = realFetch
      }
    },
  },
})
