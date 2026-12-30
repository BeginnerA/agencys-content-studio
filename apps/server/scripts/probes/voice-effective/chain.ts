/**
 * chain 节：执行链请求体级实证（引擎真实起跑 + 供应商出口全部桩拦截）。
 * 女声人设直启/编排链实际下发推导女声；模板钉死优先；目录外显式声线零出网拒绝；
 * 幽灵克隆三态拒 / ready 克隆真实生效；ack 如实沿用；连续性预闸豁免不外溢；推进阻塞可消解。
 */
import type { Checker } from '../../probe-lib'
import { CHAIN_PIN_STEP, CHAIN_TTS_STEP, VOICE_TPL, chainEchoPayload, chainTplPayload, removeGhostCloneRows, seedGhostCloneRows } from '../../voice-chain-fixtures'
import { makeJreq } from './lib'

export const runChain = async (checker: Checker): Promise<void> => {
  const check = checker.check
  const { initDb } = await import('../../../src/db')
  const { app } = await import('../../../src/app')
  const { engine, onRunSettled } = await import('../../../src/pipeline/engine')
  const { advanceWorkflow } = await import('../../../src/services/workflow')
  await initDb()
  await (await import('../channel-seed')).ensureProbeChannelConfigs({ image: true })
  // 复刻生产装配（src/index.ts 启动接线）：run 落定 → 编排链推进钩子。
  // 探针经 app.request + engine 真跑，若不接此钩子编排级联（含声线闸的推进路径）永不触发。
  onRunSettled((runId: number) => {
    void advanceWorkflow(runId).catch(() => undefined)
  })

  const jreq = makeJreq(app)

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
      jreq('POST', '/api/v1/templates', chainTplPayload(VOICE_TPL.chain, CHAIN_TTS_STEP)),
      jreq('POST', '/api/v1/templates', chainTplPayload(VOICE_TPL.pin, CHAIN_PIN_STEP)),
      jreq('POST', '/api/v1/templates', chainEchoPayload(VOICE_TPL.echo)),
    ])
    // 模板注册落在桥接的真实模板目录（退场由 cleanup 显式删除）：同键重复注册 409=已在场，等价可用
    const tplOk = (r: { status: number }) => r.status === 201 || r.status === 409
    check(tplOk(tplPlain) && tplOk(tplPin) && tplOk(tplEcho), `仅配音 / 步骤钉死声线 / 空段三个模板经真实入口注册可用（plain=${tplPlain.status}:${tplPlain.body?.error?.message ?? ''} pin=${tplPin.status}:${tplPin.body?.error?.message ?? ''} echo=${tplEcho.status}:${tplEcho.body?.error?.message ?? ''}）`)

    // —— ① 直启 + 女声人设：实际下发的合成请求体是推导女声（此前只能证明落库，现钉到供应商请求体）——
    let mark = speech.length
    const r1 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain,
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
      segments: [{ templateKey: VOICE_TPL.chain, inputSpec: { persona: '主播姑娘', lines: String(assetId) } }],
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
      template_key: VOICE_TPL.pin,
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
      template_key: VOICE_TPL.chain,
      input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: 'verify-not-a-real-voice' } } },
    })
    check(r4.status === 400 && r4.body?.error?.code === 'voice_required', `目录枚举候选外的显式声线被拒（${r4.status}）`)
    check(typeof r4.body?.error?.message === 'string' && r4.body.error.message.includes('不在配音端点') && r4.body.error.message.includes('FunAudioLLM/CosyVoice2-0.5B:anna'), '拒绝信息列出端点与候选（可读、可操作）')
    check(speech.length === mark, '被拒启动未向供应商发出任何合成请求（不发生付费提交）')

    // —— ⑤⑥ 数字与非 ASCII 显式声线：写入侧即拒（数字强转/静默回落两个洞的回归锁）——
    const r5 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain,
      input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: 123 } } },
    })
    check(r5.status === 400 && r5.body?.error?.code === 'bad_params', `数字声线不再被静默强转为字符串接受（${r5.status}）`)
    const r6 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain,
      input: { persona: '主播姑娘', lines: [assetId], _params: { audio: { voice: '女声anna' } } },
    })
    check(r6.status === 400 && r6.body?.error?.code === 'bad_params', `非 ASCII 声线在参数白名单被拒（${r6.status}）`)

    // —— ⑦ 项目设置档非 ASCII：静默回落改可读拒绝（run-params 管不到的层由核验函数兜住）——
    const setBad = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: '女声anna' } } })
    check(setBad.status === 200, '项目设置写入非 ASCII 声线（设置层无形态白名单，属现状）')
    const r7 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain,
      input: { persona: '与角色无关', lines: [assetId] },
    })
    check(r7.status === 400 && r7.body?.error?.code === 'voice_required' && String(r7.body?.error?.message ?? '').includes('非 ASCII'), `设置档非 ASCII 显式声线启动被拒并说明（${r7.status}）`)
    await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })

    // —— ⑦b 设置档克隆引用已破：启动前可读拒绝，不允许执行链静默换成实例默认声线 ——
    const ghostMark = speech.length
    const setGhost = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: 'clone:999999' } } })
    check(setGhost.status === 200, `项目设置写入未注册的克隆引用（设置写入层不做音色库核验，属现状，启动闸兜住）（${setGhost.status}）`)
    const rGhost = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain,
      input: { persona: '与角色无关', lines: [assetId] },
    })
    check(rGhost.status === 400 && rGhost.body?.error?.code === 'voice_required' && String(rGhost.body?.error?.message ?? '').includes('音色库'), `破克隆引用启动被拒并指向音色库真源（${rGhost.status}/${rGhost.body?.error?.code ?? ''}）`)
    check(speech.length === ghostMark, '破克隆引用拒绝期间供应商侧零请求（不发生付费提交）')
    await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })

    // —— ⑦d 设置轴空值（null / 空串）：启动闸与执行链必须读到同一个生效声线 ——
    // 修复前形态：叠加层把设置档的空值当实值写进合并结果，执行链视同「没填」直落全局实例（男声 alex），
    // 而启动闸按模板默认放行并报「本集生效 = bella」——成片与面板对不上，正是本探针族要堵的静默回落。
    const tplLayer = await jreq('POST', '/api/v1/templates', chainTplPayload(VOICE_TPL.layer, CHAIN_TTS_STEP, ['defaults:', '  audio:', '    voice: "FunAudioLLM/CosyVoice2-0.5B:bella"']))
    check(tplOk(tplLayer), `带 defaults.audio.voice 的对照模板经真实入口注册可用（${tplLayer.status}:${tplLayer.body?.error?.message ?? ''}）`)
    for (const blank of [null, ''] as Array<string | null>) {
      const setBlank = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: blank } } })
      const readBack = await jreq('GET', `/api/v1/projects/${pid}`)
      check(
        setBlank.status === 200 && readBack.body?.project?.settings?.audio?.voice === blank,
        `设置档确实持久化了 ${JSON.stringify(blank)}（分叉前提成立，不是写侧已把空值抹掉）（写入=${setBlank.status}/${setBlank.body?.error?.code ?? ''}，回读=${JSON.stringify(readBack.body?.project?.settings?.audio)}）`,
      )
      const pf = await jreq('GET', `/api/v1/templates/${VOICE_TPL.layer}/prefill?project_id=${pid}`)
      const v = pf.body?.overrides?.voice
      check(v?.voice === 'FunAudioLLM/CosyVoice2-0.5B:bella' && v?.source === 'template', `闸：设置档 ${JSON.stringify(blank)} 时生效声线取模板默认 bella（实得 ${v?.voice ?? '无'}/${v?.source ?? '无'}）`)
      const layerMark = speech.length
      const rLayer = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: VOICE_TPL.layer, input: { persona: '与角色无关', lines: [assetId] } })
      const runLayer = await settleRun(rLayer.body?.run?.id)
      const segLayer = speech.slice(layerMark)
      check(
        runLayer?.status === 'completed' && segLayer.length > 0 && segLayer.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:bella'),
        `执行链同读 bella，不被设置档 ${JSON.stringify(blank)} 遮蔽成实例男声（completed=${runLayer?.status}，音色=${segLayer[0]?.voice ?? '无'}）`,
      )
      await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })
    }
    // 反证：设置档写合法声线时它必须压过模板默认（判据不是「一律忽略项目设置」）
    await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: { voice: 'FunAudioLLM/CosyVoice2-0.5B:anna' } } })
    const pfAnna = await jreq('GET', `/api/v1/templates/${VOICE_TPL.layer}/prefill?project_id=${pid}`)
    const annaMark = speech.length
    const rAnna = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: VOICE_TPL.layer, input: { persona: '与角色无关', lines: [assetId] } })
    const runAnna = await settleRun(rAnna.body?.run?.id)
    const segAnna = speech.slice(annaMark)
    check(
      pfAnna.body?.overrides?.voice?.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna' &&
        runAnna?.status === 'completed' &&
        segAnna.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:anna'),
      `设置档写合法声线时两读法都取项目设置（实得闸=${pfAnna.body?.overrides?.voice?.voice ?? '无'}、请求体=${segAnna[0]?.voice ?? '无'}）`,
    )
    await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { audio: {} } })
    // 修复前形态：needsAck 勾选 ack_default → 202 建 run → 执行链跳过 instance 档、
    // 静默改用供应商默认声线还报成功——确认对象无效时确认通道必须一并堵死。
    const instId = Number(inst.body?.config?.id)
    const setInstVoice = (voice: string) => jreq('PUT', `/api/v1/api-configs/${instId}`, { extra: { voice } })
    const ackRun = () => jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: VOICE_TPL.chain, input: { persona: '与角色无关', lines: [assetId], _params: { audio: { ack_default: true } } } })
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
      template_key: VOICE_TPL.chain,
      input: { persona: '与角色无关的选题', lines: [assetId], _params: { audio: { ack_default: true } } },
    })
    check(r8.status === 202, `ack 凭证放行（${r8.status}）`)
    const run8 = await settleRun(r8.body?.run?.id)
    const seg8 = speech.slice(mark)
    check(run8?.status === 'completed' && seg8.length > 0 && seg8.every((s) => s.voice === 'FunAudioLLM/CosyVoice2-0.5B:alex'), 'ack 后请求体如实携带实例现配音色（确认≠注入，用户自选默认男声是其显式决定）')

    // —— ⑨ 轻松创作批准链已下线：直启 easy 模板在建 run 入口即被退场拒绝，声线闸未抢位 ——
    const r9 = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'easy-video', input: { idea: '探针', style_pack: 1 } })
    check(r9.status === 400 && r9.body?.error?.code === 'bad_input' && String(r9.body?.error?.message ?? '').includes('轻松创作批准链已下线') && String(r9.body?.error?.message ?? '').includes('该模板不可启动'), `直启已退场 easy 模板被退场守卫先挡（${r9.status}/${r9.body?.error?.code}:${r9.body?.error?.message ?? ''}），声线闸未抢位`)

    // —— ⑪ 跨集连续性形态：预闸豁免与公共咽喉对齐（冻结散列不被注入污染，且豁免不外溢）——
    const { prepareRunInput } = await import('../../../src/services/run-create')
    const { loadTemplate } = await import('../../../src/pipeline/loader')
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
      template_key: VOICE_TPL.chain, input: { persona: '主播姑娘', lines: [assetId], _params: 'oops' },
    })
    check(s1a.status === 400 && s1a.body?.error?.code === 'bad_params', `_params 为字符串容器 → bad_params 拒绝而非被重建顶掉（${s1a.status}/${s1a.body?.error?.code ?? ''}）`)
    const s1b = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain, input: { persona: '主播姑娘', lines: [assetId], _params: [] },
    })
    check(s1b.status === 400 && s1b.body?.error?.code === 'bad_params', `_params 为数组容器 → 同口径拒绝（${s1b.status}/${s1b.body?.error?.code ?? ''}）`)
    const s1c = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
      template_key: VOICE_TPL.chain, input: { persona: '主播姑娘', lines: [assetId], _params: { audio: 'oops' } },
    })
    check(s1c.status === 400 && s1c.body?.error?.code === 'bad_params', `分组容器 audio 非法 → 同族洞一并让位白名单（${s1c.status}/${s1c.body?.error?.code ?? ''}）`)

    // —— ⑩ 编排段推进命中声线闸：链暂停而非崩溃；声线补齐后 resume 恢复且如实下发 ——
    const wf2 = await jreq('POST', `/api/v1/projects/${pid}/workflows`, {
      name: '链探针-推进阻塞',
      segments: [
        { templateKey: VOICE_TPL.echo },
        { templateKey: VOICE_TPL.chain, inputSpec: { persona: '与角色无关', lines: String(assetId) } },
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
}
