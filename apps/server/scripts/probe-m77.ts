/**
 * 「一句话任务」解析探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-m77.ts [--section=match|missing|empty|llm|gate|panel]
 *
 * 锁住这一刀的验收承诺（自然语言 → 结构化 run 输入，只解析不执行，闸一律不绕）：
 *   - match：一句话同时像几套模板 → clarify/multi_match 带候选清单；人选一次后按人选继续，不再问第二次
 *   - missing：唯一匹配但必填缺 → clarify/missing_required 带字段清单；补答 → ready；澄清额度用尽 → manual
 *   - empty：谁都像不上 → no_match（200 信封里的业务态，不伪装成 ready）；不合法请求才走 4xx
 *   - llm：模型层只补必填缺口 —— 回复非结构契约 → failed（仍带已抽到的值与仍缺字段），回复合契约 → ready
 *     且该字段来源标 model、用量入账；本轮零缺口时一次模型都不调（省成本，也不给编造面）
 *   - gate：解析产物不含声线决策（无 _params / 无 voice 键），拿它直启仍被既有启动闸拦下（400 voice_required）；
 *     同一输入按既有口径补 ack → 202 → 证明拦的是「闸」而不是坏输入，闸面未被本入口改写
 *   - panel：前端面板死角钉——澄清提交行与素材提示不挂在待补字段块下（缺口全是素材类时人选完候选仍有处提交）；
 *     invalid 清单有消费端；两个声线面板共用 voice-echo 单一真源、不各自抄「性别自动选用 / 无效引用」措辞
 *
 * 隔离与红线：isolatedEnv 一次性临时库 + 模板/提示词只读桥接（零新夹具、零新模板）；
 * 项目与配置夹具一律经产品写咽喉生成（POST /projects、POST /api-configs）；
 * fetch 只放行 127.0.0.1 假端点，任何非本机地址一律抛错并记账（零供应商出网、零真实计费）。
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup, tmp } = isolatedEnv('m77', { bridge: ['templates', 'prompts'] })

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m77')
const checker: Checker = makeChecker(log)
const check = checker.check

const { app } = await import('../src/app')
const { initDb } = await import('../src/db')
await initDb()
await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true, video: true })

type JRes = { status: number; body: any }
async function jreq(method: string, path: string, body?: unknown): Promise<JRes> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const res = await app.request(path, init)
  let json: any = null
  try { json = await res.json() } catch { /* 无 JSON 体 */ }
  return { status: res.status, body: json }
}
const ONE = (pid: number, text: string, clarify?: Record<string, unknown>): Promise<JRes> =>
  jreq('POST', `/api/v1/projects/${pid}/one-liner`, clarify === undefined ? { text } : { text, clarify })

/** 大模型桩：只认本机假端点；/chat/completions 回给定文本，其余本机端点按连接失败处理 */
function installStub() {
  const real = globalThis.fetch
  const calls: string[] = []
  const blocked: string[] = []
  let reply = '{}'
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url)
    if (!/^https?:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?\//.test(url)) {
      blocked.push(url)
      throw new Error(`m77 禁止出网：${url}`)
    }
    calls.push(url)
    if (url.includes('/chat/completions')) {
      return Response.json({
        choices: [{ message: { content: reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      })
    }
    throw new Error(`m77 本机假端点不返回数据：${url}`)
  }) as typeof fetch
  return { calls, blocked, setReply: (s: string) => { reply = s }, restore: () => { globalThis.fetch = real } }
}

/** 确定性分节关掉模型层（本地无 embedding 模型 + 无 LLM 实例）：抽取只走句式/继承层 */
const llmOff = (): void => { process.env.ONE_LINER_LLM = '0' }
const llmOn = (): void => { delete process.env.ONE_LINER_LLM }

async function newProject(name: string, brief?: string): Promise<number> {
  const r = await jreq('POST', '/api/v1/projects', { name, template_key: 'mengbao-episode', ...(brief ? { brief } : {}) })
  check(r.status === 201, `项目「${name}」经真实写入口建立（${r.status}）`)
  return Number(r.body?.project?.id)
}

await runSections({
  log,
  title: 'M77',
  checker,
  cleanup,
  sections: ['match', 'missing', 'empty', 'llm', 'gate', 'panel'],
  runners: {
    // ============ 多匹配 → 一次澄清按人选收敛 ============
    match: async () => {
      llmOff()
      const stub = installStub()
      try {
        const pid = await newProject('M77 多匹配')
        // 「长文」命中 article-clip，「口播」命中 talking-clip，两边各 1/4 同分 → 平手必须问人
        const r = await ONE(pid, '把这条长文改成口播')
        const b = r.body
        log.info(`  事实  同分输入 → ${r.status}/${b?.outcome}/${b?.reason} source=${b?.source} 候选=${JSON.stringify((b?.candidates ?? []).map((x: any) => [x.key, x.score]))}`)
        check(r.status === 200 && b?.outcome === 'clarify' && b?.reason === 'multi_match', `多匹配转等输入（${r.status}/${b?.outcome}/${b?.reason}）`)
        check(b?.source === 'keyword', `选型来源如实标注（source=${b?.source}：本机无 embedding 模型 → 关键词回退）`)
        const keys = (b?.candidates ?? []).map((x: any) => x.key)
        check(keys.includes('article-clip') && keys.includes('talking-clip'), `候选清单含两条真实模板（${keys.join('/')}）`)
        check((b?.candidates ?? []).every((x: any) => typeof x.name === 'string' && x.name === x.name?.trim()), '候选带可读模板名（不是裸 key）')
        check(b?.parsed === null && b?.clarify_used === false, '多匹配轮不产出可用输入（parsed=null）')

        // 人选 talking-clip 并同轮补答 → 不再问第二次，直接出可用输入
        const r2 = await ONE(pid, '把这条长文改成口播', { template_key: 'talking-clip', answers: { topic: '雨天巷口的修伞老人' } })
        const b2 = r2.body
        log.info(`  事实  澄清轮 → ${r2.status}/${b2?.outcome} 模板=${b2?.parsed?.templateKey} input=${JSON.stringify(b2?.parsed?.input ?? null)} 来源=${JSON.stringify(b2?.parsed?.sources ?? null)}`)
        check(r2.status === 200 && b2?.outcome === 'ready', `人选 + 补答一轮收敛到 ready（${r2.status}/${b2?.outcome}）`)
        check(b2?.reason === undefined || b2?.reason !== 'multi_match', `同一句话第二轮不再重复问选型（reason=${b2?.reason ?? '无'}）`)
        check(b2?.clarify_used === true && b2?.parsed?.templateKey === 'talking-clip', '澄清按人选项收敛，模型不改选')
        check(b2?.parsed?.input?.topic === '雨天巷口的修伞老人' && b2?.parsed?.sources?.topic === 'user', '人补的必填如实进输入并标来源 user')
        check((b2?.parsed?.unmapped ?? []).some((s: string) => /素材|手选/.test(s)), `附件类字段明确标注不代填：${JSON.stringify(b2?.parsed?.unmapped)}`)
        check((b2?.parsed?.unmapped ?? []).some((s: string) => /声线/.test(s)), `含配音模板显式留痕「声线不由这句话决定」`)
        check(b2?.llm?.used === false && stub.calls.length === 0, `本轮零模型调用（llm.used=${b2?.llm?.used}，桩被调 ${stub.calls.length} 次）`)
        check(stub.blocked.length === 0, `多匹配节零非预期出网（blocked=${stub.blocked.length}）`)
      } finally {
        stub.restore()
      }
    },

    // ============ 缺必填 → 一次澄清补答闭环 ============
    missing: async () => {
      llmOff()
      const stub = installStub()
      try {
        const pid = await newProject('M77 缺必填', '一只会做饭的柴犬')
        // mengbao-episode 必填 = brief（项目简介承接）+ episode_number（这句话没说）
        const r = await ONE(pid, '萌宝短剧成片第')
        const b = r.body
        log.info(`  事实  缺必填 → ${r.status}/${b?.outcome}/${b?.reason} fields=${JSON.stringify((b?.fields ?? []).map((f: any) => [f.key, f.kind, f.required, f.label]))}`)
        check(r.status === 200 && b?.outcome === 'clarify' && b?.reason === 'missing_required', `缺必填转等输入（${r.status}/${b?.outcome}/${b?.reason}）`)
        const f = (b?.fields ?? []).find((x: any) => x.key === 'episode_number')
        check(!!f && f.required === true && f.kind === 'int', `字段清单点出真正缺的那项（${JSON.stringify(f ?? null)}）`)
        check(/必填/.test(String(b?.question ?? '')), `追问文案可操作：${String(b?.question ?? '').slice(0, 60)}`)
        check(b?.parsed === null, '缺必填轮不产出可用输入')

        // 只选人、不补值：唯一一次澄清已用掉 → 转人工（表单补齐），不许二次追问
        const r2 = await ONE(pid, '萌宝短剧成片第', { template_key: 'mengbao-episode', answers: {} })
        const b2 = r2.body
        log.info(`  事实  空补答轮 → ${r2.status}/${b2?.outcome} 仍缺=${JSON.stringify((b2?.fields ?? []).map((x: any) => x.key))} input=${JSON.stringify(b2?.parsed?.input ?? null)}`)
        check(r2.status === 200 && b2?.outcome === 'manual', `澄清只用一次，补不上转人工（${r2.status}/${b2?.outcome}）`)
        check((b2?.fields ?? []).some((x: any) => x.key === 'episode_number'), '转人工仍带缺口清单（表单知道要补哪几项）')
        check(typeof b2?.parsed?.input?.brief === 'string' && b2.parsed.input.brief.length > 0, '已抽到的继承值随 manual 一并带回（不清空）')

        // 补答到位 → ready，且来源标 user
        const r3 = await ONE(pid, '萌宝短剧成片第', { template_key: 'mengbao-episode', answers: { episode_number: 9 } })
        const b3 = r3.body
        log.info(`  事实  补答轮 → ${r3.status}/${b3?.outcome} input=${JSON.stringify(b3?.parsed?.input ?? null)} 来源=${JSON.stringify(b3?.parsed?.sources ?? null)}`)
        check(r3.status === 200 && b3?.outcome === 'ready', `补答后 ready（${r3.status}/${b3?.outcome}）`)
        check(b3?.parsed?.input?.episode_number === 9 && b3?.parsed?.sources?.episode_number === 'user', '补的整数按声明类型落值并标来源 user')
        check(b3?.parsed?.templateKey === 'mengbao-episode', '解析结果只指向既有模板（未新增模板）')

        // 句式层：说了「第 12 集」就不该再问，也不该调模型
        const r4 = await ONE(pid, '做一条萌宝短剧成片，第 12 集')
        const b4 = r4.body
        log.info(`  事实  句式抽取 → ${r4.status}/${b4?.outcome} episode=${JSON.stringify(b4?.parsed?.input?.episode_number)} 来源=${b4?.parsed?.sources?.episode_number}`)
        check(r4.status === 200 && b4?.outcome === 'ready' && b4?.parsed?.input?.episode_number === 12 && b4?.parsed?.sources?.episode_number === 'derived', `「第 12 集」由句式层确定性抽出（${b4?.outcome}）`)
        check(b4?.llm?.used === false && stub.calls.length === 0, `零缺口时一次模型都不调（桩被调 ${stub.calls.length} 次）`)
        check(stub.blocked.length === 0, `缺必填节零非预期出网（blocked=${stub.blocked.length}）`)
      } finally {
        stub.restore()
      }
    },

    // ============ 零匹配 + 请求契约面 ============
    empty: async () => {
      llmOff()
      const stub = installStub()
      try {
        const pid = await newProject('M77 零匹配')
        const r = await ONE(pid, '咕噜咕噜 咔哒咔哒 唔呀')
        const b = r.body
        log.info(`  事实  零匹配 → ${r.status}/${b?.outcome} source=${b?.source} candidates=${JSON.stringify(b?.candidates ?? null)}`)
        check(r.status === 200 && b?.outcome === 'no_match', `零匹配返回业务态而非错误（${r.status}/${b?.outcome}）`)
        check(b?.parsed === null && (b?.candidates ?? []).length === 0, '零匹配不产出输入也不给假候选')
        check(/模板/.test(String(b?.question ?? '')), `零匹配给出下一步指引：${String(b?.question ?? '').slice(0, 60)}`)
        check(b?.llm?.used === false && stub.calls.length === 0, `零匹配不调模型（桩被调 ${stub.calls.length} 次）`)

        const bad = await jreq('POST', `/api/v1/projects/${pid}/one-liner`, {})
        const long = await ONE(pid, '哈'.repeat(501))
        const noProj = await ONE(999999, '做一条口播')
        const badClarify = await jreq('POST', `/api/v1/projects/${pid}/one-liner`, { text: '做一条口播', clarify: 'x' })
        const badTpl = await ONE(pid, '做一条口播', { template_key: 'not-a-template' })
        log.info(`  事实  契约面 → 缺 text=${bad.status}/${bad.body?.error?.code} 超长=${long.status}/${long.body?.error?.code} 无项目=${noProj.status}/${noProj.body?.error?.code} clarify 非对象=${badClarify.status}/${badClarify.body?.error?.code} 目录外模板=${badTpl.status}/${badTpl.body?.error?.code}`)
        check(bad.status === 400 && bad.body?.error?.code === 'bad_text', `缺 text → 400 bad_text（${bad.status}/${bad.body?.error?.code}）`)
        check(long.status === 400 && long.body?.error?.code === 'bad_text', `超长文本按上限拒（${long.status}/${long.body?.error?.code}）`)
        check(noProj.status === 404, `项目不存在 → 404（${noProj.status}/${noProj.body?.error?.code}）`)
        check(badClarify.status === 400 && badClarify.body?.error?.code === 'bad_clarify', `clarify 非对象 → 400 bad_clarify（${badClarify.status}）`)
        check(badTpl.status === 400 && badTpl.body?.error?.code === 'bad_clarify', `目录外模板 → 400 bad_clarify（${badTpl.status}）`)
        check(stub.blocked.length === 0, `零匹配节零非预期出网（blocked=${stub.blocked.length}）`)
      } finally {
        stub.restore()
      }
    },

    // ============ 模型层：解析失败 / 解析成功 ============
    llm: async () => {
      llmOn()
      const stub = installStub()
      try {
        const pid = await newProject('M77 模型层', '一只会做饭的柴犬')
        const cfg = await jreq('POST', '/api/v1/api-configs', {
          provider_key: 'openai_llm', service_type: 'llm', name: 'M77 桩 LLM',
          model: 'm77-stub', base_url: 'http://127.0.0.1:9/v1', api_key: 'sk-m77-not-real', is_default: true, extra: {},
        })
        check(cfg.status === 201, `桩 LLM 实例经真实写入口设为默认（${cfg.status}/${cfg.body?.error?.code ?? 'ok'}）`)
        const { db } = await import('../src/db')
        const { usageRecords } = await import('../src/db/schema')
        const { eq } = await import('drizzle-orm')
        const usageRows = async (): Promise<number> => (await db.select().from(usageRecords).where(eq(usageRecords.projectId, pid))).length
        const chatCalls = (): number => stub.calls.filter((u) => u.includes('/chat/completions')).length

        // ① 回复非结构契约（散文）→ failed，且不得伪装成「再问一次」
        const usage0 = await usageRows()
        stub.setReply('这段话我建议直接开做，不必填表，内容我都想好了。')
        const r = await ONE(pid, '萌宝短剧成片')
        const b = r.body
        log.info(`  事实  散文回复 → ${r.status}/${b?.outcome} llm=${JSON.stringify(b?.llm)} 仍缺=${JSON.stringify((b?.fields ?? []).map((x: any) => x.key))} input=${JSON.stringify(b?.parsed?.input ?? null)} 用量行 ${usage0}→${await usageRows()}`)
        check(r.status === 200 && b?.outcome === 'failed', `解析失败是独立终态，不被澄清掩盖（${r.status}/${b?.outcome}）`)
        check(b?.llm?.used === true && typeof b?.llm?.error === 'string' && b.llm.error.length > 0, `失败原因可见（llm.error=${String(b?.llm?.error ?? '').slice(0, 60)}）`)
        check((b?.fields ?? []).some((x: any) => x.key === 'episode_number'), `失败仍点出仍缺的必填（${JSON.stringify((b?.fields ?? []).map((x: any) => x.key))}）`)
        check(typeof b?.parsed?.input?.brief === 'string', '失败仍带回已抽到的值（best-effort，不白读一遍）')
        check(b?.parsed?.input?.episode_number === undefined, '失败不把没抽到的字段当成已抽到')
        check(!!b?.question && !/^\s*$/.test(String(b.question)), '失败有可读文案')
        const usage1 = await usageRows()
        check(chatCalls() === 1 && usage1 > usage0, `失败那次照样入账用量（chat ${chatCalls()} 次，用量行 +${usage1 - usage0}）→ 成本不藏`)

        // ② 回复合契约 → ready，字段来源标 model，本轮只调一次补全
        stub.setReply(JSON.stringify({
          kind: 'route',
          mode: 'template',
          message: '按「短剧·单集」起一条。',
          rationale: '用户要单集成片。',
          templateRun: { templateKey: 'mengbao-episode', inputSpec: { episode_number: { kind: 'number', value: 7 } } },
        }))
        const callsBefore = chatCalls()
        const r2 = await ONE(pid, '萌宝短剧成片')
        const b2 = r2.body
        const usage2 = await usageRows()
        log.info(`  事实  契约回复 → ${r2.status}/${b2?.outcome} input=${JSON.stringify(b2?.parsed?.input ?? null)} 来源=${JSON.stringify(b2?.parsed?.sources ?? null)} chat 调用 ${callsBefore}→${chatCalls()} 用量行 ${usage1}→${usage2}`)
        check(r2.status === 200 && b2?.outcome === 'ready', `模型补齐缺口后 ready（${r2.status}/${b2?.outcome}）`)
        check(b2?.parsed?.input?.episode_number === 7 && b2?.parsed?.sources?.episode_number === 'model', '模型补的值标来源 model（可与句式层区分）')
        check(chatCalls() - callsBefore === 1, `本轮只调一次补全（chat ${chatCalls() - callsBefore} 次）`)
        check(usage2 > usage1, `模型用量入账到项目（+${usage2 - usage1} 行）`)

        // ③ 零缺口的一句话不该动模型
        stub.setReply(JSON.stringify({
          kind: 'route', mode: 'template', message: '不该被调用。', rationale: '测试。',
          templateRun: { templateKey: 'mengbao-episode', inputSpec: { episode_number: { kind: 'number', value: 99 } } },
        }))
        const callsIdle = chatCalls()
        const r4 = await ONE(pid, '做一条萌宝短剧成片，第 21 集')
        check(r4.body?.outcome === 'ready' && r4.body?.parsed?.input?.episode_number === 21 && chatCalls() === callsIdle, `句式层已补齐时不动模型（${r4.body?.outcome}，chat +${chatCalls() - callsIdle}）`)

        // ③ 模型改选目录外模板 → 按解析失败处理，不静默换模板
        stub.setReply(JSON.stringify({
          kind: 'route', mode: 'template', message: '换个更合适的。', rationale: '测试。',
          templateRun: { templateKey: 'quick-video', inputSpec: { episode_number: { kind: 'number', value: 3 } } },
        }))
        const r3 = await ONE(pid, '萌宝短剧成片')
        log.info(`  事实  模型改选 → ${r3.status}/${r3.body?.outcome} 模板=${r3.body?.parsed?.templateKey} llm.error=${String(r3.body?.llm?.error ?? '').slice(0, 70)}`)
        check(r3.body?.outcome === 'failed' && r3.body?.parsed?.templateKey === 'mengbao-episode', `模型不许改选：目录外人选模板胜出（${r3.body?.outcome}/${r3.body?.parsed?.templateKey}）`)
        check(stub.blocked.length === 0, `模型层节零非预期出网（blocked=${stub.blocked.length}）`)
      } finally {
        stub.restore()
        llmOff()
      }
    },

    // ============ 既有启动闸未被绕开（最关键） ============
    gate: async () => {
      llmOff()
      const stub = installStub()
      try {
        const pid = await newProject('M77 闸面', '雨夜巷口的短剧片段')
        const audio = await jreq('POST', '/api/v1/api-configs', {
          provider_key: 'openai_audio', service_type: 'audio', name: 'M77 男声实例',
          model: 'FunAudioLLM/CosyVoice2.0-0.5B', base_url: 'http://127.0.0.1:1/v1',
          api_key: 'sk-m77-not-real', is_default: true, extra: { voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
        })
        check(audio.status === 201, `含默认男声的配音实例经真实写入口建立（${audio.status}/${audio.body?.error?.code ?? 'ok'}）`)
        const runCount = async (): Promise<number> => (await jreq('GET', `/api/v1/runs?project_id=${pid}`)).body?.items?.length ?? -1
        const runsBefore = await runCount()

        const r = await ONE(pid, '做一条萌宝短剧成片，第 5 集')
        const b = r.body
        const input = b?.parsed?.input ?? {}
        log.info(`  事实  解析产物 → ${r.status}/${b?.outcome} input=${JSON.stringify(input)} voice=${JSON.stringify(b?.voice ?? null)}`)
        check(r.status === 200 && b?.outcome === 'ready', `一句话解析出可用输入（${r.status}/${b?.outcome}）`)
        check((await runCount()) === runsBefore, `解析本身零建 run（项目 run 数 ${runsBefore}→${await runCount()}）`)
        check(input['_params'] === undefined, '解析产物不含 _params（不新增声线/参数决策路径）')
        const voiceKeys = Object.keys(input).filter((k) => /voice/i.test(k) && k !== 'with_voice')
        check(voiceKeys.length === 0, `解析产物不新增声线取值字段（keys=${Object.keys(input).join('/')}；with_voice 是模板既有开关）`)
        check(!JSON.stringify(input).includes('CosyVoice') && !JSON.stringify(input).includes('alex'), '不把配音实例的默认声线写进输入（本入口不复用静默男声通道）')
        check(b?.voice === null || typeof b?.voice === 'object', `声线只作只读回显（voice=${JSON.stringify(b?.voice ?? null)}）`)
        const hasAck = JSON.stringify(input).includes('ack_default')
        check(!hasAck, '解析产物不预置 ack_default（确认必须由人做）')

        // 拿解析产物直启 → 既有闸拦下
        const bare = await jreq('POST', `/api/v1/projects/${pid}/runs`, { template_key: 'mengbao-episode', input })
        log.info(`  事实  直启解析产物 → ${bare.status}/${bare.body?.error?.code} msg=${String(bare.body?.error?.message ?? '').slice(0, 90)}`)
        check(bare.status === 400 && bare.body?.error?.code === 'voice_required', `解析产物直启仍被既有声线闸拦下（${bare.status}/${bare.body?.error?.code}）`)
        check(/声线|配音/.test(String(bare.body?.error?.message ?? '')), `拦下原因可读：${String(bare.body?.error?.message ?? '').slice(0, 60)}`)
        check((await runCount()) === runsBefore, `被闸拦下时不留半成品 run（项目 run 数仍为 ${await runCount()}）`)

        // 同输入按既有口径人工确认 → 受理（证明上面拦的是闸，不是坏输入）
        const acked = await jreq('POST', `/api/v1/projects/${pid}/runs`, {
          template_key: 'mengbao-episode', input: { ...input, _params: { audio: { ack_default: true } } },
        })
        log.info(`  事实  补 ack 后直启 → ${acked.status}/${acked.body?.error?.code ?? ''} run=${acked.body?.run?.id ?? '无'}`)
        check(acked.status === 202, `同一输入经既有确认口径可受理（${acked.status}/${acked.body?.error?.code ?? ''}）→ 400 归因于闸`)
        const rid = Number(acked.body?.run?.id)
        if (rid) {
          const detail = await jreq('GET', `/api/v1/runs/${rid}`)
          const snapVoice = detail.body?.run?.input?._params?.audio
          log.info(`  事实  run ${rid} 快照 _params.audio=${JSON.stringify(snapVoice ?? null)}`)
          check(snapVoice?.ack_default === true, `人给的 ack 随 run 快照固化（${JSON.stringify(snapVoice ?? null)}）`)
          await jreq('POST', `/api/v1/runs/${rid}/cancel`)
        }
        const runs = await runCount()
        check(runs === runsBefore + 1, `只有人工确认后那条才落库（项目 run 数 ${runsBefore}→${runs}）`)
        check(stub.blocked.length === 0, `闸面节零非预期出网（blocked=${stub.blocked.length}）`)
        log.info(`m77 临时目录 ${tmp}`)
      } finally {
        stub.restore()
      }
    },

    // ============ 面板侧：澄清入口恒在 + 声线回显与闸同源 ============
    panel: async () => {
      const read = (rel: string[]): string => readFileSync(join(REPO_ROOT, ...rel), 'utf8')
      const olSrc = read(['apps', 'web', 'src', 'components', 'project', 'OneLinerPanel.vue'])
      const runVoiceSrc = read(['apps', 'web', 'src', 'components', 'run', 'RunVoicePanel.vue'])
      const echoSrc = read(['apps', 'web', 'src', 'lib', 'voice-echo.ts'])
      /** 按 div 配对深度取出包含锚点的完整 div 块（SFC 模板内 div 无自闭合、锚点不在属性字符串里） */
      const divBlock = (src: string, anchor: string): string => {
        const at = src.indexOf(anchor)
        if (at < 0) return ''
        const start = src.lastIndexOf('<div', at)
        let depth = 0
        let i = start
        for (;;) {
          const open = src.indexOf('<div', i)
          const close = src.indexOf('</div>', i)
          if (close < 0) return ''
          if (open >= 0 && open < close) {
            depth++
            i = open + 4
          } else {
            depth--
            i = close + 6
            if (depth === 0) return src.slice(start, i)
          }
        }
      }

      const fieldsBlock = divBlock(olSrc, 'v-if="askFields.length"')
      check(fieldsBlock.includes('class="fld"'), `待补字段块仍在位逐条渲染字段（div 块抽取${fieldsBlock.length ? '成功' : '失败'}）`)
      check(!fieldsBlock.includes('@click="reparse"'), '澄清提交行不在待补字段块内：缺口全是素材类（askFields 为空）时人选完候选仍有处提交，不再「有入口但不通」')
      check(!fieldsBlock.includes('mediaFields.map'), '素材类提示同样移出待补字段块，不随 askFields 为空而消失')
      const submitBlock = divBlock(olSrc, `v-if="outcome === 'clarify'" class="ol-row"`)
      check(submitBlock.includes('@click="reparse"') && submitBlock.includes('最后一次澄清'), '澄清态独立渲染提交行（outcome=clarify 即出现，含最后一次澄清文案）')
      check(/res\.value\?\.invalid/.test(olSrc) && olSrc.includes('...invalidRows'), 'invalid 清单有面板消费端：并入留痕列表逐条显示（服务端原样带出的承诺不再零消费）')
      check(echoSrc.includes('性别自动选用）') && echoSrc.includes('无效引用（'), '性别注入与幽灵引用的措辞真源在 voice-echo')
      check(olSrc.includes("from '../../lib/voice-echo'") && runVoiceSrc.includes("from '../../lib/voice-echo'"), '两个声线面板都改为消费 voice-echo 单一真源')
      check(!olSrc.includes('性别自动选用）') && !runVoiceSrc.includes('性别自动选用）'), '面板两侧都不再自抄「性别自动选用」话术（防两处漂移）')
    },
  },
})
