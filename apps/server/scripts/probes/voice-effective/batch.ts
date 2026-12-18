/**
 * batch 节：批量入口与直启同闸——无凭证整单 400 带组号且零落库；ack/性别注入逐组固化。
 */
import type { Checker } from '../../probe-lib'
import { makeJreq } from './lib'

export const runBatch = async (checker: Checker): Promise<void> => {
  const check = checker.check
  const { initDb } = await import('../../../src/db')
  const { app } = await import('../../../src/app')
  await initDb()
  await (await import('../channel-seed')).ensureProbeChannelConfigs({ image: true })

  const jreq = makeJreq(app)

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
}
