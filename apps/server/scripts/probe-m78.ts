/**
 * 配音实例择优与性别注入链路探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m78.ts [--section=select|family|draft|ui]
 *
 * 各节钉住的契约：
 *   select：service_type=audio 池里配音与转写（ASR）实例同池共存，能力是一等属性——
 *          声明（extra.audio_caps）优先于型号名；未声明按已知型号族与配音登记兜底推断，
 *          推断不出的行不入选（新型号族即使登记为平台默认也绝不作配音实例，判定先于排序）；
 *          并列序是可解释的确定序（is_default 降 → priority 升 → id 升），并列不再靠存储运气；
 *          过滤后池空必须响亮失败——展示给出逐行成因、闸拒绝且确认凭证也不放行、
 *          执行侧解析抛可读指引（宁可不跑，不把配音请求发给转写或未知用途端点）。
 *   family：实例登记声线与目录候选按「同族版本」对齐——同名词干仅版本后缀不同视为该端点
 *          真实可服务（目录只列 v3.6 而实例现配 v3.1 时，v3.1 以目录族谱性别进候选、
 *          可用性闸认可对齐）；不同名词干不认可对齐（不把可用声线换未核实令牌，
 *          可用性闸的本意不因族匹配而放宽）；对齐后女声人设应自动拿到女声（无显式无确认）。
 *   draft ：prefill 接受当前表单草稿值（draft JSON）——手输人设名即可触发性别推荐，
 *          不必先有历史 run；非法 draft 宽容忽略；下划线键与容器值不进草稿合成。
 *   ui    ：被拦成因与池空的说明措辞在 web 单一真源（voice-echo），两个面板只引用不抄写；
 *          手输目录外声线在面板即时给无效预警（与服务端显式档核验同判据）。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录（独立 studio.db，模板目录桥接且自建模板收尾清扫）；
 * 实例/项目/角色全走真实 POST 端点建立，实例 Key 用探针占位串（零出网桩保证不落供应商）；
 * 零出网——globalThis.fetch 全程录制桩，任何出网尝试本身即断言素材。
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { bridgedResidueTemplateKey, REPO_ROOT } from './probe-lib'

const REAL_TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')
const K_NOPIN = bridgedResidueTemplateKey('m78nopin')
const cleanup = (): void => {
  for (const ext of ['yaml', 'yml']) rmSync(join(REAL_TEMPLATES_DIR, `${K_NOPIN}.${ext}`), { force: true })
  envCleanup()
}

const { cleanup: envCleanup } = isolatedEnv('m78', { bridge: ['templates'] })
const egressCalls: string[] = []
globalThis.fetch = (async (input: unknown) => {
  egressCalls.push(String(input))
  throw new Error('probe-m78 零出网桩：不应发生任何供应商请求')
}) as typeof fetch

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m78')
const checker: Checker = makeChecker(log)
const check = checker.check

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
const cfg = (body: Record<string, unknown>) =>
  jreq('POST', '/api/v1/api-configs', { api_key: 'probe-m78-占位key', ...body })
const cfgId = (r: { body: any }): unknown => r.body?.config?.id

runSections({
  log,
  title: 'M78',
  checker,
  cleanup,
  sections: ['select', 'family', 'draft', 'ui'],
  runners: {
    // —— 配音实例择优：能力过滤先于排序；并列按确定序；配音池空响亮失败 ——
    select: async () => {
      const proj = await jreq('POST', '/api/v1/projects', { name: 'm78择优', template_key: 'quick-video' })
      const pid = Number(proj.body?.project?.id)
      // 转写行先建且登记为平台默认（openai_audio 域内唯一的 default）；真库里同形：并列 default 落到 whisper 行
      const asr = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78转写实例',
        model: 'whisper-1',
        is_default: true,
        extra: { voice: 'alloy', asr_model: 'whisper-1', asr_protocol: 'openai_verbose_json' },
      })
      check(asr.status === 201, '转写形态实例经真实入口建立')
      const cosy = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78合成实例',
        model: 'FunAudioLLM/CosyVoice2-0.5B',
        extra: { voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
      })
      check(cosy.status === 201, '非默认配音实例经真实入口建立')
      const pf = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
      const v = pf.body?.overrides?.voice
      check(v?.source === 'instance' && v?.model === 'FunAudioLLM/CosyVoice2-0.5B',
        `转写行即使登记为平台默认也不作配音实例（能力过滤先于排序；实得 ${v?.model}）`)
      // 并列确定序：再补一行同键非默认配音实例，命中仍由 (is_default, priority, id) 决定而非存储抖动
      const cosy2 = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78合成实例2',
        model: 'iic/CosyVoice2-0.5B-alt',
        extra: { voice: 'anna' },
      })
      check(cosy2.status === 201, '并列第二配音实例建立（同 is_default 同 priority）')
      const pf2 = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
      check(pf2.body?.overrides?.voice?.model === 'FunAudioLLM/CosyVoice2-0.5B',
        '并列配音取最早登记行（id 终键，重复解析稳定）')

      // 执行侧与展示侧同一择优：无 pin 的 resolveAudioEndpoint 也不得落转写行
      const { resolveAudioEndpoint } = await import('../src/services/tts')
      let epModel = ''
      let epErr = ''
      try {
        epModel = String((await resolveAudioEndpoint('openai_audio')).model ?? '')
      } catch (e) {
        epErr = (e as Error).message
      }
      check(epModel === 'FunAudioLLM/CosyVoice2-0.5B',
        `执行侧解析同择优命中配音实例（实得 ${epModel || `抛错:${epErr.slice(0, 36)}`}）`)
      check(egressCalls.length === 0, '择优与解析全程零出网')

      // —— 能力判定对抗形态：名称枚举不是能力真源，新型号族不得以配音身份入池 ——
      // is_default 同类型互斥（后设顶掉先设），未知行建完后 PUT 顶为全池唯一默认——
      // 首位命中仍必须跳过它，这才钉住「即使登记为平台默认也不入选」。
      const unk = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78新型号未知行',
        model: 'conformer-tdct-2b-enc',
      })
      check(unk.status === 201, '未知族无声明行经真实入口建立')
      // 配音名但声明 asr：声明赢过名称推断，同样排除
      const declaredAsr = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78声明转写行',
        model: 'speech-generic-v9',
        extra: { audio_caps: ['asr'], voice: 'x' },
      })
      check(declaredAsr.status === 201, '配音名+声明asr 行建立')
      const setDef = await jreq('PUT', `/api/v1/api-configs/${cfgId(unk)}`, { is_default: true })
      check(setDef.status === 200 && setDef.body?.config?.isDefault === true,
        `未知行被顶为同类型唯一默认（首位命中候选）（实得 ${setDef.status}）`)
      const pfU = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
      check(pfU.body?.overrides?.voice?.model === 'FunAudioLLM/CosyVoice2-0.5B',
        `未知族挂平台默认首位与声明asr行都不入选，命中仍为配音行（实得 ${pfU.body?.overrides?.voice?.model}）`)

      // 孤立域单行走择优函数：逐行成因、声明即刻生效、登记声线兜底、声明压登记
      const { pickDubbingInstance, audioBlockedText } = await import('../src/adapters/audio-select')
      const mm = await cfg({
        provider_key: 'minimax_audio',
        service_type: 'audio',
        name: 'm78minimax未知型号',
        model: 'parakeet-tdct-kt',
      })
      check(mm.status === 201, '孤立供应商域建未知族行')
      const pU1 = await pickDubbingInstance('minimax_audio')
      check(
        pU1.inst === null && pU1.blocked?.instances[0]?.reason === 'unknown',
        `未声明且族名判不出 → 排除并逐行标 unknown 成因（实得 ${pU1.inst ? '入选' : pU1.blocked?.instances[0]?.reason}）`,
      )
      check(audioBlockedText(pU1.blocked ?? { provider: null, instances: [] }).includes('audio_caps'),
        '池空成因文案指向声明补救路径')
      await jreq('PUT', `/api/v1/api-configs/${cfgId(mm)}`, { extra: { audio_caps: ['tts'] } })
      const pU2 = await pickDubbingInstance('minimax_audio')
      check(pU2.inst?.id === Number(cfgId(mm)), '声明 audio_caps=tts 后同族名即刻入选（声明优先于名称）')
      await jreq('PUT', `/api/v1/api-configs/${cfgId(mm)}`, { extra: { voice: 'mystery-voice' } })
      const pU3 = await pickDubbingInstance('minimax_audio')
      check(pU3.inst?.id === Number(cfgId(mm)), '无声明但登记配音声线 → 兜底推断按配音处理')
      await jreq('PUT', `/api/v1/api-configs/${cfgId(mm)}`, { extra: { audio_caps: ['asr'], voice: 'mystery-voice' } })
      const pU4 = await pickDubbingInstance('minimax_audio')
      check(pU4.inst === null, '声明 asr 压过配音名与声线登记（声明档最优先）')
      await jreq('DELETE', `/api/v1/api-configs/${cfgId(mm)}`)
      await jreq('DELETE', `/api/v1/api-configs/${cfgId(unk)}`)
      await jreq('DELETE', `/api/v1/api-configs/${cfgId(declaredAsr)}`)
      check(egressCalls.length === 0, '能力判定对抗节零出网')

      // 池空（全转写）：展示结构化成因 + 闸拒绝且确认不放行 + 执行侧抛可读指引
      await jreq('DELETE', `/api/v1/api-configs/${cfgId(cosy)}`)
      await jreq('DELETE', `/api/v1/api-configs/${cfgId(cosy2)}`)
      const proj2 = await jreq('POST', '/api/v1/projects', { name: 'm78池空', template_key: 'quick-video' })
      const pid2 = Number(proj2.body?.project?.id)
      const pf3 = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid2}`)
      const v3 = pf3.body?.overrides?.voice
      check(Array.isArray(v3?.audioBlocked?.instances) && v3.audioBlocked.instances.some((x: any) => x.model === 'whisper-1' && x.reason === 'asr'),
        '过滤后池空 → audioBlocked 给出被排除实例清单与逐行成因（可解释成因）')
      const ackRun = await jreq('POST', `/api/v1/projects/${pid2}/runs`, {
        template_key: 'quick-video',
        input: { idea: '池空测试', _params: { audio: { ack_default: true } } },
      })
      check(ackRun.status === 400 && String(ackRun.body?.error?.message ?? '').includes('转写'),
        `配音池全为转写实例时确认凭证也不放行（实得 ${ackRun.status}）`)
      let execErr = ''
      try {
        await resolveAudioEndpoint('openai_audio')
      } catch (e) {
        execErr = (e as Error).message
      }
      check(execErr.includes('转写'),
        `执行侧池空抛可读指引而非静默落转写端点（实得 ${execErr.slice(0, 40) || '未抛错'}…）`)
      check(egressCalls.length === 0, '池空链路零出网（无供应商请求）')
    },

    // —— 声线族对齐：同族版本入候选、可用性闸仍不放宽；女声人设零显式零确认拿到女声 ——
    family: async () => {
      const { voiceCandidatesInfo } = await import('../src/services/voice-effective')
      // 目录原事实不变：qwen-audio 族仍只登记 v3.6（探针不要求改 kit 目录）
      const raw = voiceCandidatesInfo('aliyun_bailian_tts', 'qwen-audio-3.1-tts-flash')
      check(raw.candidates.length === 1 && raw.candidates[0]?.value === 'longanhuan_v3.6',
        '目录侧候选原样（同族对齐发生在实例候选推导层，不改 kit 真源枚举）')

      // 无 provider 钉死的配音模板（出厂 quick-video 钉 openai_audio，覆盖不到百炼直连形态）
      const tpl = await jreq('POST', '/api/v1/templates', {
        key: K_NOPIN,
        yaml: [
          'name: m78百炼口播',
          'inputs:',
          '  - { key: persona, label: 人设, kind: text, required: false }',
          '  - { key: lines, label: 台词, kind: files, required: false, accept: [text] }',
          'steps:',
          '  - key: voice',
          '    action: tts',
          '    title: 配音',
          '    inputs: { lines: input.lines }',
        ].join('\n'),
      })
      check(tpl.status === 201, `无钉死模板经真实入口建立（${tpl.status}）`)
      const proj = await jreq('POST', '/api/v1/projects', { name: 'm78族对齐', template_key: 'quick-video' })
      const pid = Number(proj.body?.project?.id)
      const ent = await jreq('POST', '/api/v1/entities', {
        kind: 'character', name: '小雅', project_id: pid, meta: { gender: 'female' },
      })
      check(ent.status === 201 || ent.status === 200, '女声角色经真实入口建立')
      const entM = await jreq('POST', '/api/v1/entities', {
        kind: 'character', name: '大壮', project_id: pid, meta: { gender: 'male' },
      })
      check(entM.status === 201 || entM.status === 200, '男声角色经真实入口建立')

      // 上一节遗留的 whisper 转写行仍在 openai_audio 域作默认；百炼行设默认后，无钉死模板的全局回落应取百炼配音行
      const aliyun = await cfg({
        provider_key: 'aliyun_bailian_tts',
        service_type: 'audio',
        name: 'm78百炼直连',
        model: 'qwen-audio-3.1-tts-flash',
        is_default: true,
        extra: { voice: 'longanhuan_v3.1' },
      })
      check(aliyun.status === 201, '百炼直连实例（现配目录外同族声线 v3.1）经真实入口建立')

      // m78 模板无 provider 钉死：生效实例=百炼默认行
      const pf = await jreq('GET', `/api/v1/templates/${K_NOPIN}/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ persona: '小雅' }))}`)
      const v = pf.body?.overrides?.voice
      check(v?.source === 'instance' && v?.instanceVoice === 'longanhuan_v3.1', '回显实例现配 v3.1（不因目录缺列而失真）')
      check((v?.candidates ?? []).some((c: any) => c.value === 'longanhuan_v3.1' && c.gender === 'female'),
        '同族版本声线以目录族谱性别进候选（候选反映实例真实可服务集）')
      check(v?.gender === 'female' && v?.genderVoice === 'longanhuan_v3.1' && v?.needsAck === false,
        '女声人设 + 实例现配即女声同族 → 自动沿用 v3.1（不漂移到未核实的 v3.6，也不需要确认）')

      // 启动闸真实放行：POST run 无显式声线、无确认，注入值为 v3.1
      const run = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
        template_key: K_NOPIN,
        input: { persona: '小雅' },
      })
      check(run.status === 202 && run.body?.run?.input?._params?.audio?.voice === 'longanhuan_v3.1',
        `女主播零显式零确认放行并注入 v3.1（实得 ${run.status}/${run.body?.run?.input?._params?.audio?.voice}）`)
      await jreq('POST', `/api/v1/runs/${run.body?.run?.id}/cancel`)

      // 同性别无候选：男声人设 → 仍走确认（族匹配没有硬造男声）
      const pfM = await jreq('GET', `/api/v1/templates/${K_NOPIN}/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ persona: '大壮' }))}`)
      const vm = pfM.body?.overrides?.voice
      check(vm?.gender === 'male' && vm?.genderVoice === null && vm?.genderBlocked === 'no_gendered',
        `目录无同性别候选 → genderBlocked=no_gendered 可解释（实得 ${vm?.genderBlocked}）`)
      const runM = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: K_NOPIN, input: { persona: '大壮' } })
      check(runM.status === 400 && runM.body?.error?.code === 'voice_required', '无可注入候选时闸仍拦下走确认')

      // 非同族实例声线：不认可对齐（可用性闸的本意不因族匹配而放宽）
      await jreq('PUT', `/api/v1/api-configs/${cfgId(aliyun)}`, { extra: { voice: 'brand-new-voice-888' } })
      const pfG = await jreq('GET', `/api/v1/templates/${K_NOPIN}/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ persona: '小雅' }))}`)
      const vg = pfG.body?.overrides?.voice
      check(vg?.genderBlocked === 'unaligned' && vg?.genderVoice === null && vg?.needsAck === true,
        `目录外非同族声线 → unaligned 说明注入被拦（实得 ${vg?.genderBlocked}）`)
      const runG = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
        template_key: K_NOPIN,
        input: { persona: '小雅', _params: { audio: { ack_default: true } } },
      })
      // 语义更新：确认凭证的含义是「同意使用该端点的有效默认声线」，不是「同意把任何令牌发给任何模型」——
      // 型号级核实目录判定集外的现配音色（提交必 400）经确认也不再放行，堵住「alloy 式假放行」同形通道。
      check(runG.status === 400 && String(JSON.stringify(runG.body ?? '')).includes('核实音色目录'),
        `集外现配音色经确认仍拒（假放行已堵死；实得 ${runG.status}）`)

      // 知情沿用通道对「目录内现值」仍成立：现配精确命中目录（v3.6）+ 男声人设无同性别候选可注入 →
      // 确认即沿用现值放行（闸只拦「注入换声」与「集外假放行」，不拦已核实现值的知情确认）
      await jreq('PUT', `/api/v1/api-configs/${cfgId(aliyun)}`, { extra: { voice: 'longanhuan_v3.6' } })
      const runG2 = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
        template_key: K_NOPIN,
        input: { persona: '大壮', _params: { audio: { ack_default: true } } },
      })
      check(runG2.status === 202, `目录内现配音色经确认沿用现值（实得 ${runG2.status}）`)
      await jreq('POST', `/api/v1/runs/${runG2.body?.run?.id}/cancel`)

      // 族判定对抗面：同前缀但后缀不是纯版本号 = 另一个人设变体，不得按前缀对齐——
      // 对齐若退化成 startsWith，会把未核实新变体顶着旧族性别塞进候选（事故同形）。
      await jreq('PUT', `/api/v1/api-configs/${cfgId(aliyun)}`, { extra: { voice: 'longanhuan_v3.1_plus' } })
      const pfP = await jreq('GET', `/api/v1/templates/${K_NOPIN}/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ persona: '小雅' }))}`)
      const vp = pfP.body?.overrides?.voice
      check(vp?.genderBlocked === 'unaligned' && !(vp?.candidates ?? []).some((c: any) => c.value === 'longanhuan_v3.1_plus'),
        `「_plus」非版本后缀 → unaligned，不按前缀对齐入候选（实得 ${vp?.genderBlocked}）`)

      // 精确命中优先：实例现配就在目录（v3.6）→ 直接按精确值可用；不存在把注入值
      // 换成目录其它版本令牌（上面 v3.1 注入断言已钉「注入=实例令牌」，此处钉「精确=不剥写」）。
      await jreq('PUT', `/api/v1/api-configs/${cfgId(aliyun)}`, { extra: { voice: 'longanhuan_v3.6' } })
      const pfX = await jreq('GET', `/api/v1/templates/${K_NOPIN}/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ persona: '小雅' }))}`)
      const vx = pfX.body?.overrides?.voice
      check(vx?.genderVoice === 'longanhuan_v3.6' && vx?.needsAck === false && vx?.genderBlocked == null,
        `现配精确命中目录 → 注入值即该令牌，无需对齐也无需确认（实得 ${vx?.genderVoice}）`)
      await jreq('PUT', `/api/v1/api-configs/${cfgId(aliyun)}`, { extra: { voice: 'longanhuan_v3.1' } })

      // 自由文本供应商（候选目录无枚举命中）：blocked 成因单列
      const sf = await cfg({
        provider_key: 'openai_audio',
        service_type: 'audio',
        name: 'm78自由文本',
        model: 'qwen/qwen3-tts-flash',
        is_default: true,
        extra: { voice: 'some-unlisted-freeform-voice' },
      })
      check(sf.status === 201, '无枚举命中形态实例建立')
      const pfN = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}&draft=${encodeURIComponent(JSON.stringify({ idea: '小雅' }))}`)
      const vn = pfN.body?.overrides?.voice
      check(vn?.instanceVoice === 'some-unlisted-freeform-voice' && (vn?.genderBlocked === 'unaligned' || vn?.genderBlocked === 'no_catalog') && vn?.needsAck === true,
        `无枚举/非同族形态给出可解释 blocked（实得 ${vn?.genderBlocked}，候选 ${vn?.candidates?.length}）`)

      check(egressCalls.length === 0, '族对齐与闸链路全程零出网')
    },

    // —— 预填草稿：手输人设即触发性别推荐，不等历史 run ——
    draft: async () => {
      const proj = await jreq('POST', '/api/v1/projects', { name: 'm78草稿', template_key: 'quick-video' })
      const pid = Number(proj.body?.project?.id)
      await jreq('POST', '/api/v1/entities', { kind: 'character', name: '小雅', project_id: pid, meta: { gender: 'female' } })
      const d = (o: unknown) => encodeURIComponent(JSON.stringify(o))
      const withDraft = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}&draft=${d({ idea: '小雅' })}`)
      const v1 = withDraft.body?.overrides?.voice
      check(v1?.gender === 'female' && v1?.genderCharacter === '小雅', 'draft 人设值即触发性别判定（无需历史 run）')
      const noDraft = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}`)
      check(noDraft.status === 200 && noDraft.body?.overrides?.voice?.gender === null, '不带 draft 原语义不变（首屏零判定不猜）')
      const bad = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}&draft=${encodeURIComponent('{not json')}`)
      check(bad.status === 200 && bad.body?.overrides?.voice?.gender === null, 'draft 非法 JSON → 宽容忽略（prefill 咨询面不因草稿报错）')
      const hostile = await jreq('GET', `/api/v1/templates/quick-video/prefill?project_id=${pid}&draft=${d({ _params: { audio: { voice: 'x' } }, idea: '小雅', obj: { a: 1 } })}`)
      const vh = hostile.body?.overrides?.voice
      check(vh?.gender === 'female' && vh?.source !== 'run' && vh?.voice !== 'x',
        'draft 只作标量入料：下划线键与容器值不进草稿、不得伪造 run 级覆盖来源')
    },

    // —— 面板措辞：注入被拦/池空成因经 web 单一真源呈现（静态结构钉）——
    ui: async () => {
      const echo = readFileSync(join(REPO_ROOT, 'apps/web/src/lib/voice-echo.ts'), 'utf8')
      const panel = readFileSync(join(REPO_ROOT, 'apps/web/src/components/run/RunVoicePanel.vue'), 'utf8')
      const ol = readFileSync(join(REPO_ROOT, 'apps/web/src/components/project/OneLinerPanel.vue'), 'utf8')
      check(/export function genderBlockedNote/.test(echo) && /export function audioBlockedDesc/.test(echo),
        'voice-echo 导出注入被拦/池空两档成因措辞（单一真源）')
      check(/export function manualVoiceIssue/.test(echo), 'voice-echo 导出手输声线预警（与显式档核验同判据）')
      for (const [name, src] of [['RunVoicePanel', panel], ['OneLinerPanel', ol]] as const) {
        check(src.includes('genderBlockedNote') && src.includes('audioBlockedDesc'), `${name} 经共享措辞真源呈现被拦成因`)
      }
      check(/draft/.test(panel), 'RunVoicePanel 接收当前表单草稿（人设改动即重取声线块）')
      check(panel.includes('manualVoiceIssue'), 'RunVoicePanel 手输目录外声线即时预警')
      // 池空时确认通道无意义：面板不再呈现无效 ack（幽灵克隆同款处理先例）
      check(/audioBlocked/.test(panel), 'RunVoicePanel 呈现池空成因并压制无效确认')
    },
  },
})
