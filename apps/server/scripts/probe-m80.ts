/**
 * 离线探针（型号退场显式化）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m80.ts [--section=source|http|music]
 *
 * 隔离策略：isolatedEnv('m80', bridge templates) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零付费：http/music 节全程挂 fetch 记录桩并断言出网次数
 * （退场命中必须出网前即拒，桩同时兜住任何误配的真实请求）。
 *
 * 断言面（每类退场判定至少一枚，判定全走真实入口路由）：
 *  - source：全域真源精确命中/计划下线/未证实变体三态文案与日期；子串近似不误伤；
 *    原型键名不击穿；audio-select 族名分类与退场判定互不干扰；网关名单投影一致性；
 *  - http：新建/改选拒绝（400 带型号名+日期+影响）、计划下线窗口放行且视图带两日期标注、
 *    存量行可编辑不被锁、命名空间未证实变体全链不误拒（配置→启动 202）、
 *    无斜杠在服型号（qwen-audio-3.1-tts-flash 真实形态）零误拒、
 *    存量已停服行被选为配音 → 启动绝对拒绝（ack 与显式声线同拒）、连通测试本地先拒零出网、
 *    克隆入口置灰带原因、克隆提交与试听出网前即拒；
 *  - music：计划下线生乐照常放行但日志带两日期；已停服型号注入（建删同源）→ 出网前拒绝
 *    并降级库内，零付费提交。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'

const { cleanup: envCleanup } = isolatedEnv('m80', { bridge: ['templates'] })
process.env.PROBE_M80_KEY = 'probe-m80-offline-secret-key-9c3a'

const SECTIONS = ['source', 'http', 'music'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m80')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  // ================= source：全域真源三态判定（纯函数，零库表零网络） =================
  const source = async (): Promise<void> => {
    const mr = await import('../src/adapters/model-retirement')

    const retired = mr.modelRetirementOf('qwen-tts')
    check(retired?.kind === 'retired' && retired.serviceEnd === '2026-10-10', '已下线批：精确命中给 kind=retired + 停服日期')
    const rej = mr.modelRetirementRejection('qwen-tts')
    check(!!rej && rej.includes('qwen-tts') && rej.includes('2026-10-10') && rej.includes('停止服务'), '拒绝文案三要素齐：型号名 + 日期 + 停服事实')
    check(mr.modelRetirementRejection('fun-music-v1') === null, '计划下线不拒绝：停止新购≠停现有服务，闸只在已停服时成立')
    const fm = mr.modelRetirementOf('fun-music-v1')
    const schedNotice = mr.modelRetirementNotice('fun-music-v1') ?? ''
    check(fm?.kind === 'scheduled' && fm.newPurchaseUntil === '2026-12-30' && fm.serviceEnd === '2027-03-01', 'fun-music-v1：两日期分列（停新购 12-30 / 停服 2027-03-01）')
    check(schedNotice.includes('2026-12-30') && schedNotice.includes('2027-03-01') && schedNotice.includes('停服日前现有调用仍有效'), '计划下线文案带两个日期且明说窗口内可用（不得写成停新购即不可用）')

    const unc = mr.modelRetirementStatus('qwen/qwen3-tts-flash')
    check(unc === 'unconfirmed' && mr.modelRetirementRejection('qwen/qwen3-tts-flash') === null, '命名空间变体：仅「未证实」诊断，不拒绝也不背书')
    check((mr.modelRetirementNotice('qwen/qwen3-tts-flash') ?? '').includes('未核实'), '未证实文案点明「是否同一服务未核实」（不得凭名字推断）')

    const m3 = mr.modelRetirementOf('MiniMax-M3')
    check(m3?.kind === 'scheduled' && m3.newPurchaseUntil === '2026-12-28' && m3.serviceEnd === '2027-01-27', 'MiniMax-M3：两日期分列（12-28 起停止新用户接入 / 2027-01-27 停服）')
    check(mr.modelRetirementRejection('MiniMax-M3') === null, 'MiniMax-M3 停新用户接入不构成拒绝：存量订阅到停服日前仍可调用')
    const m3Notice = mr.modelRetirementNotice('MiniMax-M3') ?? ''
    check(m3Notice.includes('MiniMax-M3') && m3Notice.includes('2026-12-28') && m3Notice.includes('2027-01-27'), 'MiniMax-M3 展示文案带型号名与两个日期')

    for (const near of ['qwen-tts-latest', 'cosyvoice-v3.5-plus', 'MiniMax-M2', 'fun-music-v2', 'sensevoice-v2']) {
      check(mr.modelRetirementStatus(near) === null, `子串/版本近似名「${near}」不命中（精确串 only，不放宽匹配）`)
    }
    check(mr.modelRetirementStatus('qwen-audio-3.1-tts-flash') === null && mr.modelRetirementRejection('qwen-audio-3.1-tts-flash') === null, '在服裸名型号（百炼 qwen-audio-3.1-tts-flash）不在名单 → 三态皆 null，任何新逻辑不得波及')
    check(mr.modelRetirementOf('constructor') === null && mr.modelRetirementOf('toString') === null, '原型键名不击穿判定（hasOwn 守卫）')

    // —— 职责边界：族名枚举只做本地能力分类，退场真源在 model-retirement，两者互不干扰 ——
    const as = await import('../src/adapters/audio-select')
    check(as.classifyAudioRow('sensevoice-v1', null, new Set()) === 'transcription' && as.classifyAudioRow('cosyvoice-v3', null, new Set()) === 'dubbing', '已下线型号的分类结果与在服型号同形（分类器不掺可用性判定）')

    // —— 网关目录退场=调用时派生：不持名单，裸名/斜杠同视全域表（缝①③收口后无第二真源） ——
    const gw = await import('../src/adapters/gateway-voice-catalog')
    check(gw.gatewayVoiceProfile('qwen3-tts-flash') === null, '计划下线（scheduled）不构成退场形态：服务未停，目录照常返回未登记/在服（不得因停新购置灰）')
    check(!('GATEWAY_VOICE_RETIREMENTS' in gw), '网关目录不再导出退场名单/投影数组——日期事实只有全域表一处（结构闸：第二真源无法出现）')
    const gwBare = gw.gatewayVoiceRetirement('qwen-tts')
    check(gwBare?.kind === 'retired' && gwBare.serviceEnd === '2026-10-10', '裸名已停服型号在网关出口同样命中（收紧：旧 import 时投影只认斜杠形态，裸名退场从网关消费点漏判）')
  }

  // ================= http：真实路由口的拒绝 / 放行 / 标注 / 防误拒 =================
  const http = async (): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true })
    const { app } = await import('../src/app')
    const { apiConfigs, voiceClones } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const jreq = makeJreq(app)

    // fetch 记录桩：本节内任何真实出网都可见（同时兜住误配请求，零 provider 调用红线由桩守）
    const realFetch = globalThis.fetch
    let egress = 0
    globalThis.fetch = async (input: unknown, init?: RequestInit) => {
      egress += 1
      return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), { status: 599, headers: { 'content-type': 'application/json' } })
    }
    try {
      const proj = await jreq('POST', '/api/v1/projects', { name: '退场探针', template_key: 'quick-video' })
      const pid = Number(proj.body?.project?.id)
      const cancelRun = async (id?: number) => {
        if (id) await jreq('POST', `/api/v1/runs/${id}/cancel`)
      }

      // —— 新建拒绝：已下线精确命中 400，文案含型号名与日期（配音 / 图像各一枚通道样本）——
      const badTts = await jreq('POST', '/api/v1/api-configs', { provider_key: 'aliyun_bailian_tts', service_type: 'audio', name: 'm80-已停服配音', model: 'qwen-tts' })
      check(badTts.status === 400 && badTts.body?.error?.code === 'model_retired' && String(badTts.body?.error?.message ?? '').includes('qwen-tts') && String(badTts.body?.error?.message ?? '').includes('2026-10-10'), `新建配音实例挂已停服型号 → 400 model_retired 带名与日期（实得 ${badTts.status}/${badTts.body?.error?.code ?? ''}）`)
      const badImg = await jreq('POST', '/api/v1/api-configs', { provider_key: 'aliyun_bailian_image', service_type: 'image', name: 'm80-已停服图像', model: 'qwen-image-max' })
      check(badImg.status === 400 && badImg.body?.error?.code === 'model_retired', '图像通道同样拦（退场判定跨 service_type，不止配音）')

      // —— 计划下线窗口放行 + 视图标注两日期；命名空间未证实变体放行且给诊断 ——
      const mus = await jreq('POST', '/api/v1/api-configs', { provider_key: 'aliyun_bailian_music', service_type: 'music', name: 'm80-fun-music', model: 'fun-music-v1', is_default: true, base_url: 'http://127.0.0.1:1/api/v1', api_key: 'probe-m80-offline-secret-key-9c3a' })
      check(mus.status === 201 && mus.body?.config?.retirement?.status === 'scheduled' && String(mus.body?.config?.retirement?.notice ?? '').includes('2026-12-30') && String(mus.body?.config?.retirement?.notice ?? '').includes('2027-03-01'), `停新购窗口内照常新建，返回视图带两日期标注（实得 ${mus.status}/${mus.body?.config?.retirement?.status ?? '无'}）`)
      const musId = Number(mus.body?.config?.id)
      const rename = await jreq('PUT', `/api/v1/api-configs/${musId}`, { name: 'm80-fun-music-改名' })
      check(rename.status === 200 && rename.body?.config?.retirement?.status === 'scheduled', '存量计划下线行改其它字段不被锁（可读可改，标注随视图常驻）')
      const unc = await jreq('POST', '/api/v1/api-configs', { provider_key: 'openai_audio', service_type: 'audio', name: 'm80-网关变体', model: 'qwen/qwen3-tts-flash', extra: { audio_caps: 'tts', voice: 'probe-variant-voice-x' } })
      check(unc.status === 201 && unc.body?.config?.retirement?.status === 'unconfirmed', `网关前缀变体放行 + 诊断态 unconfirmed（不拒绝、不背书；实得 ${unc.status}/${unc.body?.config?.retirement?.status ?? '无'}）`)

      // —— GET 列表出口：存量行逐条带标注（面板可读的载体）——
      const list = await jreq('GET', '/api/v1/api-configs')
      const musRow = (list.body?.items ?? []).find((x: { id: number }) => x.id === musId)
      check(musRow?.retirement?.status === 'scheduled' && String(musRow?.retirement?.notice ?? '').includes('停止新购'), 'GET 列表按行携带退场标注（含「停止新购」措辞）')

      // —— 改选拒绝 + 同值重写放行：只有「改成已停服型号」才拦，存量编辑不锁 ——
      const reselect = await jreq('PUT', `/api/v1/api-configs/${unc.body?.config?.id}`, { model: 'cosyvoice-v3' })
      check(reselect.status === 400 && reselect.body?.error?.code === 'model_retired', '改选到已停服型号 → 400（保存路径同样拦）')
      const sameWrite = await jreq('PUT', `/api/v1/api-configs/${musId}`, { model: 'fun-music-v1', priority: 3 })
      check(sameWrite.status === 200, '同型号重写（表单原值回传 + 改其它字段）放行，不误伤存量编辑')

      // —— id=7 形态全链防误拒：配置→设为项目偏好→启动必须 202（未证实≠退场）——
      const setUnc = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'openai_audio' } } })
      check(setUnc.status === 200, '项目设置指向网关变体实例')
      const runUnc = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '变体防误拒', _params: { audio: { ack_default: true } } } })
      check(runUnc.status === 202, `未证实变体 + 已配音色 + ack → 启动放行 202（新退场逻辑不得拦它；实得 ${runUnc.status}/${runUnc.body?.error?.code ?? ''}）`)
      await cancelRun(runUnc.body?.run?.id)

      // —— id=32 真型号必钉：无斜杠在服形态 CRUD / 启动 / 连通测试零误拒 ——
      const id32 = await jreq('POST', '/api/v1/api-configs', { provider_key: 'aliyun_bailian_tts', service_type: 'audio', name: 'm80-在服百炼', model: 'qwen-audio-3.1-tts-flash', extra: { voice: 'longanhuan_v3.1' }, is_default: true })
      const id32Id = Number(id32.body?.config?.id)
      check(id32.status === 201 && id32.body?.config?.retirement === null, `qwen-audio-3.1-tts-flash 新建放行且无任何退场标注（实得 ${id32.status}/${JSON.stringify(id32.body?.config?.retirement)}）`)
      const set32 = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { provider: 'aliyun_bailian_tts' } } })
      const run32 = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '在服防误拒', _params: { audio: { ack_default: true } } } })
      check(set32.status === 200 && run32.status === 202, `在服百炼实例被选为配音 → 启动照常 202（退场显式化改造后）（实得 ${run32.status}/${run32.body?.error?.code ?? ''}）`)
      await cancelRun(run32.body?.run?.id)
      const test32 = await jreq('POST', `/api/v1/api-configs/${id32Id}/test`)
      check(test32.status !== 400 || !['model_retired', 'voice_retired'].includes(String(test32.body?.error?.code ?? '')), `在服型号连通测试不被退场闸误拒（实得 ${test32.status}/${test32.body?.error?.code ?? ''}）`)

      // —— 存量已停服行（未来形态夹具：入口拒绝建不了，只能复现「名单变更前已存在」）——
      await jreq('DELETE', `/api/v1/api-configs/${id32Id}`)
      const t = Date.now()
      const [deadRow] = await db.insert(apiConfigs).values({
        providerKey: 'aliyun_bailian_tts', serviceType: 'audio', name: 'm80-存量停服', apiKeyRef: 'env:PROBE_M80_KEY',
        baseUrl: 'http://127.0.0.1:1/v1', model: 'qwen-tts', extra: JSON.stringify({ voice: 'Cherry' }), pricing: '{}',
        isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t,
      } as never).returning()
      const egressBefore = egress
      const deadAck = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '停服防注入', _params: { audio: { ack_default: true } } } })
      check(deadAck.status === 400 && String(deadAck.body?.error?.message ?? '').includes('qwen-tts') && String(deadAck.body?.error?.message ?? '').includes('2026-10-10'), `裸名已停服实例被选为配音 + ack → 启动绝对拒绝，文案含型号名与停服日期（实得 ${deadAck.status}/${deadAck.body?.error?.code ?? ''}）`)
      const deadExp = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'quick-video', input: { idea: '停服防注入', _params: { audio: { voice: 'longanhuan_v3.6' } } } })
      check(deadExp.status === 400 && String(deadExp.body?.error?.message ?? '').includes('停止服务'), '显式声线档同拒（端点已停，换任何令牌都不成立）')
      const deadTest = await jreq('POST', `/api/v1/api-configs/${deadRow!.id}/test`)
      check(deadTest.status === 400 && deadTest.body?.error?.code === 'model_retired' && egress === egressBefore, `连通测试对已停服型号本地先拒且零出网（桩计数 ${egress - egressBefore}）`)

      // —— 克隆入口：矩阵置灰带原因；提交与试听出网前即拒（样本不落供应商）——
      const vcGet = await jreq('GET', '/api/v1/voice-clones')
      const aliyunProv = (vcGet.body?.providers ?? []).find((p: { key: string }) => p.key === 'aliyun_bailian_tts')
      check(vcGet.status === 200 && aliyunProv?.available === false && String(aliyunProv?.unavailable_reason ?? '').includes('qwen-voice-enrollment') && String(aliyunProv?.unavailable_reason ?? '').includes('2026-10-10') && String(aliyunProv?.unavailable_reason ?? '').includes('替代克隆协议'), `克隆能力位转灰并给全因（登记模型停服日期 + 未发现替代协议；实得 available=${aliyunProv?.available}）`)
      const egressB2 = egress
      const fd = new FormData()
      fd.append('name', 'm80-幽灵克隆')
      fd.append('provider', 'aliyun_bailian_tts')
      fd.append('file', new Blob([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0])], { type: 'audio/wav' }))
      const vcPost = await jreq2(app, '/api/v1/voice-clones', fd)
      check(vcPost.status === 400 && vcPost.body?.error?.code === 'clone_service_retired' && egress === egressB2, `克隆提交在入口即拒（不等供应商 400），样本零上传（桩计数 ${egress - egressB2}；实得 ${vcPost.status}/${vcPost.body?.error?.code ?? ''}）`)
      const vcUnsupported = await jreq('POST', '/api/v1/voice-clones', { nope: true })
      check(vcUnsupported.status === 400 && vcUnsupported.body?.error?.code === 'bad_form', '非 multipart 的老校验不变（新闸只追加，不顶替）')
      const [ghostClone] = await db.insert(voiceClones).values({
        name: 'm80-存量停服音色', providerKey: 'aliyun_bailian_tts', model: 'qwen3-tts-vc-2026-01-22', voiceId: 'probe-ghost-voice', status: 'ready', meta: '{}', createdAt: t, updatedAt: t,
      } as never).returning()
      const vcTest = await jreq('POST', `/api/v1/voice-clones/${ghostClone!.id}/test`, { text: '试听' })
      check(vcTest.status === 400 && vcTest.body?.error?.code === 'clone_service_retired' && String(vcTest.body?.error?.message ?? '').includes('2026-10-10') && egress === egressB2, `存量克隆行试听：绑定型号已停服 → 出网前即拒并给日期（实得 ${vcTest.status}/${vcTest.body?.error?.code ?? ''}）`)
    } finally {
      globalThis.fetch = realFetch
    }
  }

  // ================= music：生乐路径的退场行为（计划下线提示放行 / 已停服出网前拒绝） =================
  const music = async (): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { generateMusicAsset } = await import('../src/services/music-gen')
    const mr = await import('../src/adapters/model-retirement')

    const mkCtx = (logs: string[]) => ({ log: (s: string) => logs.push(String(s)), run: { id: 1, projectId: 999_999 }, step: { id: 1 } }) as never
    let musicRow = (await db.select().from(apiConfigs).where(eq(apiConfigs.serviceType, 'music')))[0]
    if (!musicRow) {
      // 单节复跑（--section=music）自含夹具：真实库表形态，Key 走探针专用环境变量
      const t = Date.now()
      ;[musicRow] = await db.insert(apiConfigs).values({
        providerKey: 'aliyun_bailian_music', serviceType: 'music', name: 'm80-自含生乐实例', apiKeyRef: 'env:PROBE_M80_KEY',
        baseUrl: 'http://127.0.0.1:1/api/v1', model: 'fun-music-v1', extra: '{}', pricing: '{}',
        isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t,
      } as never).returning()
    }

    const realFetch = globalThis.fetch
    let attempts = 0
    globalThis.fetch = async (input: unknown, init?: RequestInit) => {
      attempts += 1
      return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), { status: 599, headers: { 'content-type': 'application/json' } })
    }
    try {
      check(musicRow?.model === 'fun-music-v1', `生乐默认实例就位（实得 ${musicRow?.model ?? '无'}）`)
      const logs: string[] = []
      const r1 = await generateMusicAsset(mkCtx(logs), '轻快口播垫乐')
      const noticeLine = logs.find((s) => s.includes('退场提示'))
      check(!!noticeLine && noticeLine.includes('2026-12-30') && noticeLine.includes('2027-03-01'), `计划下线生乐照常提交但日志带两日期（可解释降级面；实得行「${noticeLine ?? '无'}」）`)
      check(attempts > 0 && r1 === null, '窗口内照常出网提交（桩拦截按失败降级库内，链路不断——降级契约本身由既有 BGM 探针钉死）')

      // 建删同源：注入合成已停服型号事实 → 断言出网前拒绝 → 立即复原（不外泄给后续断言）
      const INJECTED = 'probe-retired-music-9x'
      mr.MODEL_RETIREMENTS[INJECTED] = { kind: 'retired', serviceEnd: '2027-06-30', newPurchaseUntil: '2027-01-31' }
      try {
        await db.update(apiConfigs).set({ model: INJECTED }).where(eq(apiConfigs.id, musicRow!.id))
        attempts = 0
        const logs2: string[] = []
        const r2 = await generateMusicAsset(mkCtx(logs2), '测试文本')
        const deadLine = logs2.find((s) => s.includes('生乐被拒绝'))
        check(r2 === null && !!deadLine && deadLine.includes('2027-06-30') && deadLine.includes('降级库内'), `已停服音乐型号 → 拒绝且给停服日期与降级去向（实得行「${deadLine ?? '无'}」）`)
        check(attempts === 0, '已停服型号零付费提交（出网前即拒）')
      } finally {
        delete mr.MODEL_RETIREMENTS[INJECTED]
        await db.update(apiConfigs).set({ model: 'fun-music-v1' }).where(eq(apiConfigs.id, musicRow!.id))
      }
      check(mr.modelRetirementOf('probe-retired-music-9x') === null, '注入复原后合成型号回到未登记形态（事实表无外泄）')
    } finally {
      globalThis.fetch = realFetch
    }
  }

  // multipart 专用小助手（JSON 助手不带 body 序列化）
  const jreq2 = async (app: { request: (p: string, i?: RequestInit) => Promise<Response> | Response }, path: string, fd: FormData) => {
    const res = await app.request(path, { method: 'POST', body: fd })
    let json: unknown = null
    try {
      json = await res.json()
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, body: json as any }
  }

  const runners: Record<string, () => Promise<void>> = { source, http, music }
  await runSections({ log, title: 'M80', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
