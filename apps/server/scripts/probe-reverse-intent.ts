/**
 * 反推意图分流行为探针（只反推提示词不投产 / 明确要同款成片仍生产 / 否定式只提示词 / 专业反推模板仍只产文本）。
 * 手动执行：cd apps/server && npx tsx scripts/probe-reverse-intent.ts
 * 隔离策略：isolatedEnv 先于任何 src 动态导入；全局 fetch 仅放行离线桩，零网络零付费（图片/视频夹具用本地 ffmpeg 生成）。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup, tmp } = isolatedEnv('reverse-intent', { bridge: ['prompts', 'templates'] })
process.env.PROBE_REVERSE_KEY = 'probe-offline-secret-key-reverse'
process.env.CREATION_AGENT_MODE = '1'
const OFFLINE = 'http://localhost:0/offline'

const SECTIONS = ['classifier', 'p0-intent', 'p0-behavior', 'legacy', 'prompt-image', 'prompt-video', 'recreate', 'montage-positive', 'templates'] as const

type OuterToolCall = { id: string; name: string; args?: unknown }
type OuterReply = { content?: string | null; tool_calls?: OuterToolCall[] }
type OuterMessage = { role: string; content?: unknown }

const stub: {
  requests: Array<{ url: string; body: Record<string, unknown> }>
  innerChatCalls: Array<Record<string, unknown>>
  outerHandler: (messages: OuterMessage[]) => OuterReply
  innerResponder: (body: Record<string, unknown>) => string
  imageCalls: number
  speechCalls: number
  asrCalls: number
} = {
  requests: [],
  innerChatCalls: [],
  outerHandler: () => {
    throw new Error('未设置脚本化外层模型回复')
  },
  innerResponder: (body) => {
    const system = String((body.messages as Array<{ content?: unknown }> | undefined)?.[0]?.content ?? '')
    if (system.includes('图片内容反推')) {
      return JSON.stringify({
        images: [
          {
            index: 1,
            file: 'ref.png',
            subject: '窗边橘猫',
            style: '写实摄影',
            image_prompt: 'a cinematic orange cat sitting by a rainy window, soft rim light',
            negative_prompt: 'blurry, lowres',
            palette: ['#2b2b2b', '#f0a860'],
          },
        ],
      })
    }
    if (system.includes('视频内容解析')) {
      return JSON.stringify({
        duration: 1,
        scenes: [{ t0: 0, t1: 1, visual: '海边日落与浪花', shot_type: '远景', speech: '海浪声' }],
        transcript: [],
      })
    }
    return '成片口播稿文本。'
  },
  imageCalls: 0,
  speechCalls: 0,
  asrCalls: 0,
}

let pngBytes = Buffer.alloc(0)

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(OFFLINE)) throw new Error(`探针禁止外部网络：${url}`)
  const raw = typeof init?.body === 'string' ? init.body : ''
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
  stub.requests.push({ url, body })
  if (url.endsWith('/audio/transcriptions')) {
    stub.asrCalls += 1
    return Response.json({ text: '' })
  }
  if (url.endsWith('/chat/completions')) {
    if (Array.isArray(body.tools)) {
      const reply = stub.outerHandler((body.messages ?? []) as OuterMessage[])
      const toolCalls = (reply.tool_calls ?? []).map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
      }))
      return Response.json({
        choices: [{ message: { content: reply.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
      })
    }
    stub.innerChatCalls.push(body)
    return Response.json({
      choices: [{ message: { content: stub.innerResponder(body) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    })
  }
  if (url.endsWith('/images/generations')) {
    stub.imageCalls += 1
    return Response.json({ data: [{ b64_json: pngBytes.toString('base64') }] })
  }
  if (url.endsWith('/audio/speech')) {
    stub.speechCalls += 1
    return new Response('{}', { status: 500 })
  }
  throw new Error(`未预期离线端点：${url}`)
}) as typeof fetch

const resetStub = (): void => {
  stub.requests = []
  stub.innerChatCalls = []
  stub.imageCalls = 0
  stub.speechCalls = 0
  stub.asrCalls = 0
  stub.outerHandler = () => {
    throw new Error('未设置脚本化外层模型回复')
  }
}

let sequence = 0

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-reverse-intent')
const checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'REVERSE-INTENT',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { db, initDb } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    await db.delete(apiConfigs)
    const t = Date.now()
    const insert = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: unknown; pricing?: string; isDefault?: number; priority?: number }): Promise<void> => {
      await db.insert(apiConfigs).values({
        name: v.name,
        providerKey: v.providerKey,
        serviceType: v.serviceType,
        apiKeyRef: 'env:PROBE_REVERSE_KEY',
        baseUrl: OFFLINE,
        model: v.model,
        extra: JSON.stringify(v.extra ?? {}),
        pricing: v.pricing ?? '{}',
        isActive: 1,
        isDefault: v.isDefault ?? 0,
        priority: v.priority ?? 0,
        createdAt: t,
        updatedAt: t,
      })
    }
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-vlm', extra: { vision: true }, pricing: '{"tokens_in":2,"tokens_out":8}', isDefault: 1 })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}', isDefault: 1 })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}', isDefault: 1 })
    await insert({
      name: 'video',
      providerKey: 'siliconflow_video',
      serviceType: 'video',
      model: 'Wan2.2-I2V-A14B',
      extra: { creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } },
      pricing: '{"second":0.1}',
      isDefault: 1,
    })
    const { resolveFfmpeg } = await import('../src/services/ffmpeg')
    const ffmpeg = resolveFfmpeg()
    if (!ffmpeg) {
      checker.skip('缺少 ffmpeg，跳过反推分流行为实测')
      return
    }
    const pngPath = join(tmp, 'ref-fixture.png')
    const pngGen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=orange:s=96x64', '-frames:v', '1', '-update', '1', pngPath], { timeout: 120_000, windowsHide: true })
    if (pngGen.status !== 0) throw new Error(`生成 PNG 夹具失败：${String(pngGen.stderr ?? '').slice(-120)}`)
    pngBytes = readFileSync(pngPath)
  },
  runners: {
    classifier: async () => {
      const { classifyReverseIntent, classifyTextOnlyIntent, deriveRouteHint } = await import('../src/services/creation-chat/route-hint')
      const { buildVideoReversePlanNudge } = await import('../src/services/creation-chat/planning')
      const image = { hasImageRef: true, hasVideoContentRef: false }
      const video = { hasImageRef: false, hasVideoContentRef: true }
      const none = { hasImageRef: false, hasVideoContentRef: false }
      check(classifyReverseIntent('反推这张图片生成提示词', none) === 'none', '无反推参考 → none（不起反推解析）')
      check(classifyReverseIntent('做一条 30 秒科普短片', image) === 'none', '有参考但无反推/文本交付诉求 → none（不误触发）')
      check(classifyReverseIntent('反推这张图片生成提示词', image) === 'prompt_only', '图片参考 +「生成提示词」→ prompt_only（生成+提示词不误判为出片）')
      check(classifyReverseIntent('反推这个视频，给我分镜提示词', video) === 'prompt_only', '视频参考 + 只要分镜提示词 → prompt_only')
      check(classifyReverseIntent('反推这张图片，不用出片，别做成视频，只要提示词', image) === 'prompt_only', '否定式「不用出片/别做成视频/只要提示词」→ prompt_only')
      check(classifyReverseIntent('反推这张图片', image) === 'prompt_only', '拿不准的裸「反推这张图片」→ prompt_only（不默默出片）')
      check(classifyReverseIntent('反推这张图片并做成同款视频', image) === 'recreate', '图片参考 + 明确做成同款视频 → recreate')
      check(classifyReverseIntent('帮我反推这个视频的分镜，做同款视频', video) === 'recreate', '视频参考 + 明确同款视频 → recreate')
      check(classifyReverseIntent('反推这张图，生成一张同款图片', image) === 'prompt_only', '只生成同款图而非视频 → prompt_only（不默默跑成片）')
      const base = { plan: null, hasVision: true, hasImageRef: false, hasVideoContentRef: false }
      check(deriveRouteHint({ ...base, userText: '反推这张图片生成提示词', hasImageRef: true }) === null, 'route-hint 反推提醒只在成片档发：只提示词不发 image-reverse 建议')
      check(deriveRouteHint({ ...base, userText: '反推这张图片并做成同款视频', hasImageRef: true })?.target === 'image-reverse', 'route-hint 反推提醒在成片档照发：image-reverse')
      check(deriveRouteHint({ ...base, userText: '反推这个视频的分镜，做同款视频', hasVideoContentRef: true })?.target === 'video-reverse', 'route-hint 反推提醒在成片档照发：video-reverse')
      check(buildVideoReversePlanNudge('帮我反推这个视频', 1).length === 0 && buildVideoReversePlanNudge('帮我反推这个视频并做成同款视频', 1).length === 1, '视频反推出片指令只给明确成片档，只反推语义不注入投产指令')

      // 要成片 + 附作品词：上下文承担宾语的成片动作要识别（有参考才可达），附带化文本词只算组成件
      const hintOf = (text: string, refs: typeof image) => deriveRouteHint({ ...base, userText: text, ...refs })?.target ?? null
      check(classifyReverseIntent('照这个视频的风格做一条，封面文案写得抓眼一点', video) === 'recreate' && classifyTextOnlyIntent('照这个视频的风格做一条，封面文案写得抓眼一点', video) === 'none', '要成片+附作品词：A1 判 recreate/none，不再被吞成纯文本交付')
      check(classifyReverseIntent('按这个视频来一条，标题和简介记得写好', video) === 'recreate' && classifyTextOnlyIntent('按这个视频来一条，标题和简介记得写好', video) === 'none', '要成片+附作品词：A3 判 recreate/none（「记得」邻近作品词只算组成件提及）')
      check(classifyReverseIntent('照这个视频来一条，字幕直接烧进去', video) === 'recreate' && classifyTextOnlyIntent('照这个视频来一条，字幕直接烧进去', video) === 'none', '要成片+附作品词：照这个视频来一条+字幕烧录 → recreate/none')
      check(classifyReverseIntent('按这张图做条视频，文案抓人一点', image) === 'none' && classifyTextOnlyIntent('按这张图做条视频，文案抓人一点', image) === 'none', '要成片+附作品词：显式做条视频 + 文案 → 不落 prompt_only/text_only')
      check(hintOf('照这个视频的风格做一条，封面文案写得抓眼一点', video) === null && hintOf('按这个视频来一条，标题和简介记得写好', video) === null, '要出片句不被建议去走专业反推链（A1/A3 route-hint 不回推 video-reverse）')
      check(buildVideoReversePlanNudge('照这个视频的风格做一条，封面文案写得抓眼一点', 1).length === 1 && buildVideoReversePlanNudge('按这个视频来一条，标题和简介记得写好', 1).length === 1, '要出片句进入规划侧直接执行指令（不走 video-reverse，按反推初稿直接制作）')
      check(classifyReverseIntent('帮我把这条视频的脚本和分镜写出来，我要拍', video) === 'prompt_only' && classifyTextOnlyIntent('帮我把这条视频的脚本和分镜写出来，我要拍', video) === 'text_only', 'A2 型显式写脚本/分镜仍落免费侧（判定不改）')
      check(classifyReverseIntent('给这张图写个封面文案', image) === 'prompt_only' && classifyTextOnlyIntent('给这张图写个封面文案', image) === 'text_only', '负例：给这张图写个封面文案（无成片动作）仍 prompt_only/text_only')
      check(classifyReverseIntent('标题和简介帮我写一下', none) === 'none' && classifyTextOnlyIntent('标题和简介帮我写一下', none) === 'text_only', '负例：标题和简介帮我写一下 → none/text_only')
      check(classifyReverseIntent('这个视频的文案重写一版就行', video) === 'prompt_only' && classifyTextOnlyIntent('这个视频的文案重写一版就行', video) === 'text_only', '负例：这个视频的文案重写一版就行 → prompt_only/text_only')
      check(classifyReverseIntent('只要提示词', video) === 'prompt_only' && classifyTextOnlyIntent('只要提示词', video) === 'text_only', '负例：只要提示词 → prompt_only/text_only')
      check(classifyReverseIntent('先别出片，把分镜脚本给我', video) !== 'recreate' && classifyTextOnlyIntent('先别出片，把分镜脚本给我', video) === 'text_only', '负例：先别出片+分镜脚本 → 仍落免费侧')
      check(classifyReverseIntent('做一条，文案写抓人一点', none) === 'none' && classifyTextOnlyIntent('做一条，文案写抓人一点', none) === 'text_only', '上下文边界：无参考说「做一条」不认定成片动作，仍走文本闸')
      check(classifyReverseIntent('照这个视频的风格做一条，封面文案写得抓眼一点', none) === 'none' && classifyTextOnlyIntent('照这个视频的风格做一条，封面文案写得抓眼一点', none) === 'text_only', '上下文边界：无参考附作品词回落到文本交付')
      check(classifyReverseIntent('照这个视频做一条，只要文案', video) === 'prompt_only', '上下文边界：有参考但显式「只要文案」仍 prompt_only')

      // 失败条件：无 vision 时只提示词档不得投产，可见报错留在会话
      const { db } = await import('../src/db')
      const { apiConfigs, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const llm = (await db.select().from(apiConfigs).where(eq(apiConfigs.serviceType, 'llm')))[0]
      if (llm)
        await db
          .update(apiConfigs)
          .set({ extra: JSON.stringify({ vision: false }) })
          .where(eq(apiConfigs.id, llm.id))
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      resetStub()
      const noVision = await createSession({ content: '反推这张图片生成提示词', requestKey: `rev_novision_${++sequence}_${Date.now()}`, deferPlanning: true })
      const noVisionId = noVision.session.id
      const noVisionAsset = await addAttachment(noVisionId, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
      const noVisionDetail = await sendCreationMessage(noVisionId, { content: '反推这张图片生成提示词', requestKey: `first_novision_${Date.now()}`, attachments: [noVisionAsset.assetId] })
      const noVisionRuns = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, noVision.session.projectId))
      check(noVisionDetail.session.status === 'draft' && noVisionRuns.length === 0 && noVisionDetail.session.runId === null && String(noVisionDetail.session.error ?? '').includes('视觉'), '无视觉模型 + 只提示词诉求：不建 run、会话回 draft 并可见说明缺少视觉能力')
      // 负例：本轮没有交付物时零 run 标记必须为空，徽标照实留在「草稿」，不得冒充已出提示词包
      check(noVisionDetail.session.zeroRunDelivery === null, '无视觉模型反推失败：零 run 交付标记为 null（无产物不抬升徽标）')
      if (llm)
        await db
          .update(apiConfigs)
          .set({ extra: JSON.stringify({ vision: true }) })
          .where(eq(apiConfigs.id, llm.id))
    },

    'p0-intent': async () => {
      const { classifyReverseIntent, classifyTextOnlyIntent, wantsPhotoMontage, deriveRouteHint } = await import('../src/services/creation-chat/route-hint')
      const { buildMontageRouteNudge } = await import('../src/services/creation-chat/planning')
      const image = { hasImageRef: true, hasVideoContentRef: false }
      const video = { hasImageRef: false, hasVideoContentRef: true }
      const none = { hasImageRef: false, hasVideoContentRef: false }
      const rows: Array<{ text: string; refs: typeof image; mont: boolean; cls: string; hint: string | null }> = [
        { text: '别把这些照片做成相册视频', refs: none, mont: false, cls: 'none', hint: null },
        { text: '别把这些照片做成相册视频，给我文字就行', refs: image, mont: false, cls: 'none', hint: null },
        { text: '这些照片先别拼成视频，只要文案', refs: image, mont: false, cls: 'none', hint: null },
        { text: '这些照片别做成视频，只写文案', refs: image, mont: false, cls: 'none', hint: null },
        { text: '把这些照片做成电子相册', refs: image, mont: true, cls: 'none', hint: 'photo-montage' },
        { text: '把这几张图剪辑成一个视频', refs: image, mont: true, cls: 'none', hint: 'photo-montage' },
        { text: '反推这张图并做成视频，但先别真的生成，给我看提示词', refs: image, mont: false, cls: 'prompt_only', hint: null },
        { text: '帮我把这个视频的字幕提取出来', refs: video, mont: false, cls: 'prompt_only', hint: null },
        { text: '给我写个标题和简介还有话题标签', refs: none, mont: false, cls: 'none', hint: null },
        { text: '反推这张图的提示词', refs: image, mont: false, cls: 'prompt_only', hint: null },
      ]
      rows.forEach((row, idx) => {
        const mont = wantsPhotoMontage(row.text, row.refs.hasImageRef)
        const cls = classifyReverseIntent(row.text, row.refs)
        const hint = deriveRouteHint({ userText: row.text, plan: null, hasVision: true, hasImageRef: row.refs.hasImageRef, hasVideoContentRef: row.refs.hasVideoContentRef })?.target ?? null
        log.info('INTENT10 ' + JSON.stringify({ i: idx + 1, text: row.text, mont, cls, hint }))
        check(mont === row.mont && cls === row.cls && hint === row.hint, `十句#${idx + 1}「${row.text}」→ mont=${String(row.mont)} / cls=${row.cls} / hint=${String(row.hint)}`)
      })
      // 拼片否定/纯文本自身判定，不靠反推分类器兜
      check(!wantsPhotoMontage('别把这些照片做成相册视频', false) && !wantsPhotoMontage('别把这些照片做成相册视频，给我文字就行', true) && !wantsPhotoMontage('这些照片先别拼成视频，只要文案', true) && buildMontageRouteNudge('别把这些照片做成相册视频，给我文字就行', [1]).length === 0, '拼片否定式/只要文案：wantsPhotoMontage 与 buildMontageRouteNudge 均不命中（自身判定）')
      check(wantsPhotoMontage('把这些照片做成电子相册', true) && buildMontageRouteNudge('把这几张图剪辑成一个视频', [1]).length === 1, '合法拼片正例仍命中（电子相册/剪辑成一个视频）')
      check(classifyTextOnlyIntent('别把这些照片做成相册视频，给我文字就行', image) === 'text_only' && classifyTextOnlyIntent('别把这些照片做成相册视频', none) === 'declined_media', '否定式拼片无参考/有文本诉求分别落 declined_media / text_only')
      // 文本交付词表补项（字幕稿/SRT/口播稿/标题/简介/话题标签/推文）
      check(classifyReverseIntent('给这张图写个字幕稿', image) === 'prompt_only' && classifyReverseIntent('给这张图写个口播稿', image) === 'prompt_only' && classifyReverseIntent('给这张图起标题和简介', image) === 'prompt_only' && classifyReverseIntent('给这张图配一段推文', image) === 'prompt_only' && classifyReverseIntent('把这张图转成 SRT 字幕', image) === 'prompt_only' && classifyReverseIntent('只写口播稿，不要视频', image) === 'prompt_only' && classifyReverseIntent('给这张图写个封面文案', image) === 'prompt_only' && classifyReverseIntent('给这些照片的口播文案模板', image) === 'prompt_only', '文本交付词族（字幕稿/口播稿/标题简介/推文/SRT/只写口播稿）全部落 prompt_only，既有封面文案/口播文案模板不回退')
      check(classifyReverseIntent('把这些照片做成电子相册，再配一段文案', image) === 'none' && wantsPhotoMontage('把这些照片做成电子相册，再配一段文案', true), '明确拼片动作 + 顺带文案：不误吞为 prompt_only（仍走拼片判定）')
      // 无参考文本诉求走免费文本交付判定
      check(classifyTextOnlyIntent('给我写个标题和简介还有话题标签', none) === 'text_only' && classifyTextOnlyIntent('只写口播稿，不要视频', none) === 'text_only' && classifyTextOnlyIntent('帮我把这个视频的字幕提取出来', video) === 'text_only', '无参考纯文本诉求（标题简介话题标签/只写口播稿）落 text_only；字幕提取同样识别为文本交付')
      check(classifyTextOnlyIntent('做成视频，先别真的生成，给我提示词', image) === 'text_only', '句后段撤回动作（先别真的生成＋看提示词）在纯文本判定侧落 text_only')
      check(classifyTextOnlyIntent('帮我做一条关于手工皂的视频', none) === 'none' && classifyTextOnlyIntent('照着这个思路做条短片', none) === 'none' && classifyTextOnlyIntent('旧文字直达', none) === 'none' && classifyTextOnlyIntent('只生成一段文本并交付', none) === 'none', '无参考成片诉求与旧文字/文本生成主流程不被纯文本闸误拦（分界落在成片动作判别）')

      // 分类器中段否定盲区
      check(classifyReverseIntent('反推这张图并做成视频，但先别真的生成，给我看提示词', image) === 'prompt_only' && classifyReverseIntent('做成同款视频，但先不要生成，先给我提示词', image) === 'prompt_only' && classifyReverseIntent('反推这个视频并做成同款视频，但先别生成', video) === 'prompt_only', '中段否定/撤回（先别真的生成/先不要生成/先给我提示词）全部落 prompt_only')
      check(classifyReverseIntent('反推这张图片并做成同款视频', image) === 'recreate' && classifyReverseIntent('反推这个视频并做成同款视频', video) === 'recreate', '真做同款成片正例仍为 recreate（阳例保留）')
    },

    'p0-behavior': async () => {
      const { db } = await import('../src/db')
      const { genTasks, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const { resolveFfmpeg } = await import('../src/services/ffmpeg')
      const msgOf = (detail: { messages: unknown }): Record<string, unknown> => {
        const msgs = detail.messages as Array<{ role: string; payload?: unknown }>
        return ([...msgs].reverse().find((m) => m.role === 'assistant')?.payload ?? {}) as Record<string, unknown>
      }
      const counts = async (pid: number): Promise<{ runs: number; tasks: number }> => {
        const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
        const tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, pid))
        return { runs: runs.length, tasks: tasks.length }
      }
      const runCase = async (content: string, withImage: boolean): Promise<{ status: string; runId: number | null; zeroRun: string | null; runs: number; tasks: number; desc: unknown; outerTools: number; imageCalls: number; speechCalls: number; requests: number; mediaRequests: number }> => {
        resetStub()
        const created = await createSession({ content, requestKey: `p0_${++sequence}_${Date.now()}`, deferPlanning: true })
        const sid = created.session.id
        const pid = created.session.projectId
        let attachments: number[] = []
        if (withImage) {
          const att = await addAttachment(sid, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
          attachments = [att.assetId]
        }
        const detail = await sendCreationMessage(sid, { content, requestKey: `p0m_${Date.now()}_${sequence}`, attachments })
        const c = await counts(pid)
        const payload = msgOf(detail)
        return {
          status: detail.session.status,
          runId: detail.session.runId,
          zeroRun: detail.session.zeroRunDelivery,
          runs: c.runs,
          tasks: c.tasks,
          desc: payload.textDelivery,
          outerTools: stub.requests.filter((r) => Array.isArray(r.body.tools)).length,
          imageCalls: stub.imageCalls,
          speechCalls: stub.speechCalls,
          requests: stub.requests.length,
          mediaRequests: stub.requests.filter((r) => !r.url.endsWith('/chat/completions') && !r.url.endsWith('/audio/transcriptions')).length,
        }
      }

      // 无参考纯文本：免费文本交付，不进入模型/工具循环
      const noRefText = await runCase('给我写个标题和简介还有话题标签', false)
      check(noRefText.status === 'draft' && noRefText.runId === null && noRefText.runs === 0 && noRefText.tasks === 0 && noRefText.outerTools === 0 && noRefText.imageCalls === 0 && noRefText.speechCalls === 0 && noRefText.requests === 0 && noRefText.mediaRequests === 0 && noRefText.desc === 'text_only', '无参考文本诉求（标题简介话题标签）：draft / 无 run / 无 gen_tasks / 零模型与媒体请求')
      // 否定式拼片（无参考 / 有参考 + 只要文案）
      const negNoRef = await runCase('别把这些照片做成相册视频', false)
      check(negNoRef.status === 'draft' && negNoRef.runs === 0 && negNoRef.tasks === 0 && negNoRef.requests === 0 && negNoRef.mediaRequests === 0 && negNoRef.desc === 'declined_media', '无参考否定式拼片：draft 无 run 无任务零模型/媒体请求（declined_media）')
      // 零 run 交付标记与控制态分列：状态列仍是 draft（未立项），徽标改由本字段说明「本轮只回文字、等你补料」
      check(noRefText.zeroRun === 'text_only' && negNoRef.zeroRun === 'declined_media', '纯文本诉求与否定式拼片：零 run 交付标记分别透出 text_only / declined_media')
      const negText = await runCase('别把这些照片做成相册视频，给我文字就行', true)
      check(negText.status === 'draft' && negText.runs === 0 && negText.tasks === 0 && negText.requests === 0 && negText.mediaRequests === 0 && negText.desc === 'text_only', '有参考「别做成相册视频，给我文字就行」：draft 无 run 无任务零模型/媒体请求（text_only）')
      const negOnlyCopy = await runCase('这些照片先别拼成视频，只要文案', true)
      check(negOnlyCopy.status === 'draft' && negOnlyCopy.runs === 0 && negOnlyCopy.tasks === 0 && negOnlyCopy.requests === 0 && negOnlyCopy.mediaRequests === 0 && negOnlyCopy.desc === 'text_only', '有参考「先别拼成视频，只要文案」：draft 无 run 无任务零模型/媒体请求')
      const negOnlyCopy2 = await runCase('这些照片别做成视频，只写文案', true)
      check(negOnlyCopy2.status === 'draft' && negOnlyCopy2.runs === 0 && negOnlyCopy2.tasks === 0 && negOnlyCopy2.requests === 0 && negOnlyCopy2.mediaRequests === 0 && negOnlyCopy2.desc === 'text_only', '有参考「别做成视频，只写文案」：draft 无 run 无任务零模型/媒体请求')
      // 有参考文本诉求（词表新增项）→ prompt_only 路径，不建 run/不排媒体任务/不调媒体端点
      const refSubtitle = await runCase('给这张图写个字幕稿', true)
      check(refSubtitle.status === 'draft' && refSubtitle.runs === 0 && refSubtitle.tasks === 0 && refSubtitle.outerTools === 0 && refSubtitle.imageCalls === 0 && refSubtitle.speechCalls === 0 && refSubtitle.mediaRequests === 0, '有参考「写个字幕稿」：不建 run、不排任务、不调媒体端点')
      // 句后段撤回（有图）
      const heldRef = await runCase('反推这张图并做成视频，但先别真的生成，给我看提示词', true)
      check(heldRef.status === 'draft' && heldRef.runs === 0 && heldRef.tasks === 0 && heldRef.outerTools === 0 && heldRef.imageCalls === 0 && heldRef.speechCalls === 0 && heldRef.mediaRequests === 0, '有图「做成视频但先别真的生成，给我看提示词」：不建 run、不排任务、不调媒体端点')
      // 句后段撤回（无参考纯文本）
      const heldNoRef = await runCase('做成同款视频，但先不要生成，先给我提示词', false)
      check(heldNoRef.status === 'draft' && heldNoRef.runs === 0 && heldNoRef.tasks === 0 && heldNoRef.requests === 0 && heldNoRef.mediaRequests === 0 && heldNoRef.desc === 'text_only', '无参考「先不要生成，先给我提示词」：draft 无 run 无任务零模型/媒体请求')
      // 句后段撤回（视频参考）
      const ffmpeg = resolveFfmpeg()
      if (ffmpeg) {
        const mp4Path = join(tmp, 'p0-ref.mp4')
        const gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=96x64:rate=10:duration=1', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', mp4Path], { timeout: 120_000, windowsHide: true })
        if (gen.status === 0) {
          resetStub()
          const created = await createSession({ content: '反推这个视频并做成同款视频，但先别生成', requestKey: `p0_vid_${++sequence}_${Date.now()}`, deferPlanning: true })
          const sid = created.session.id
          const pid = created.session.projectId
          const att = await addAttachment(sid, { name: 'ref.mp4', data: new Uint8Array(readFileSync(mp4Path)) }, 'content')
          const detail = await sendCreationMessage(sid, { content: '反推这个视频并做成同款视频，但先别生成', requestKey: `p0v_${Date.now()}`, attachments: [att.assetId] })
          const c = await counts(pid)
          check(detail.session.status === 'draft' && c.runs === 0 && c.tasks === 0 && stub.requests.filter((r) => Array.isArray(r.body.tools)).length === 0 && stub.imageCalls === 0 && stub.speechCalls === 0, '视频参考「做成同款但先别生成」：不建 run、不排任务、零媒体生成调用')
        }
      }
    },

    'montage-positive': async () => {
      const { db } = await import('../src/db')
      const { pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const { confirmRoute } = await import('../src/services/creation-chat/route-execution')
      const engine = await import('../src/pipeline/engine')
      resetStub()
      const created = await createSession({ content: '把这几张图剪辑成一个视频', requestKey: `mon_${++sequence}_${Date.now()}`, deferPlanning: true })
      const sid = created.session.id
      const pid = created.session.projectId
      const att = await addAttachment(sid, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
      stub.outerHandler = () => ({
        content: JSON.stringify({
          kind: 'route',
          mode: 'template',
          roleKey: 'storyboard',
          confidence: 0.95,
          message: '按你上传的图片直接拼成成片',
          rationale: '用户要求把已上传素材剪成视频',
          templateRun: {
            templateKey: 'photo-montage',
            inputSpec: { photos: { kind: 'assets', assetIds: [att.assetId], source: '用户上传的图片' } },
          },
        }),
      })
      const detail = await sendCreationMessage(sid, { content: '把这几张图剪辑成一个视频', requestKey: `monm_${Date.now()}`, attachments: [att.assetId] })
      const decision = detail.session.decision as { mode?: string; templateRun?: { templateKey?: string } } | null
      check(detail.session.status === 'ready' && decision?.mode === 'template' && decision?.templateRun?.templateKey === 'photo-montage', '合法拼片正例「把这几张图剪辑成一个视频」仍 route photo-montage（未误落文本交付/prompt_only）')
      const origStart = engine.engine.startRun.bind(engine.engine)
      engine.engine.startRun = ((runId: number): 'started' => {
        void runId
        return 'started'
      }) as typeof engine.engine.startRun
      try {
        const res = await confirmRoute(sid, {
          decisionRevision: detail.session.planRevision,
          decisionHash: String(detail.session.decisionHash),
          idempotencyKey: `monrun_${Date.now()}`,
          acceptUnpriced: false,
        })
        const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
        check(res.runId > 0 && runs.length === 1 && runs[0]!.templateKey === 'photo-montage' && detail.session.status === 'ready', '拼片正例确认后仍建 photo-montage run（能力未回退）')
      } finally {
        engine.engine.startRun = origStart
      }
    },

    legacy: async () => {
      const { db } = await import('../src/db')
      const { assets, genTasks, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const prevMode = process.env.CREATION_AGENT_MODE
      process.env.CREATION_AGENT_MODE = '0'
      try {
        resetStub()
        const created = await createSession({ content: '反推这张图的提示词，不要做成视频', requestKey: `leg_${++sequence}_${Date.now()}`, deferPlanning: true })
        const sid = created.session.id
        const pid = created.session.projectId
        const att = await addAttachment(sid, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
        const detail = await sendCreationMessage(sid, { content: '反推这张图的提示词，不要做成视频', requestKey: `legm_${Date.now()}`, attachments: [att.assetId] })
        const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
        const tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, pid))
        const assetRows = await db.select().from(assets).where(eq(assets.projectId, pid))
        const msgs = detail.messages as unknown as Array<{ role: string; payload?: unknown }>
        const assistant = [...msgs].reverse().find((m) => m.role === 'assistant')
        const payload = (assistant?.payload ?? {}) as Record<string, unknown>
        check(detail.session.status === 'draft' && runs.length === 0 && tasks.length === 0 && Array.isArray(payload.imageAnalysis) && (payload.imageAnalysis as unknown[]).length === 1 && assetRows.some((a) => a.purpose === 'prompt_pack'), 'legacy 会话 prompt_only：同源分类器早退落 prompt_pack，不落 legacy_retired、不建 run 不排任务')
        check(stub.innerChatCalls.length === 1 && stub.requests.filter((r) => Array.isArray(r.body.tools)).length === 0, 'legacy prompt_only：只发生一次参考解析，无分镜初稿/legacy 规划额外 LLM 调用')
      } finally {
        if (prevMode === undefined) delete process.env.CREATION_AGENT_MODE
        else process.env.CREATION_AGENT_MODE = prevMode
      }
    },

    'prompt-image': async () => {
      const { db } = await import('../src/db')
      const { assets, genTasks, pipelineRuns, pipelineSteps, usageRecords } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const { readTextAsset } = await import('../src/services/storage')
      const { listCreationSessions } = await import('../src/services/creation-chat/store')
      resetStub()
      const created = await createSession({ content: '反推这张图片生成提示词', requestKey: `rev_img_${++sequence}_${Date.now()}`, deferPlanning: true })
      const sid = created.session.id
      const pid = created.session.projectId
      const att = await addAttachment(sid, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
      const detail = await sendCreationMessage(sid, { content: '反推这张图片生成提示词', requestKey: `first_img_${Date.now()}`, attachments: [att.assetId] })
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
      const steps = await db
        .select()
        .from(pipelineSteps)
        .where(eq(pipelineSteps.runId, runs[0]?.id ?? -1))
      const tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, pid))
      const assetRows = await db.select().from(assets).where(eq(assets.projectId, pid))
      const usages = await db.select().from(usageRecords).where(eq(usageRecords.projectId, pid))
      const messages = detail.messages as unknown as Array<{ role: string; payload?: unknown }>
      const last = [...messages].reverse().find((m) => m.role === 'assistant')
      const payload = (last?.payload ?? {}) as Record<string, unknown>
      const pack = assetRows.find((a) => a.purpose === 'prompt_pack')
      const packContent = pack ? ((await readTextAsset(pack.id)) ?? '') : ''
      check(detail.session.status === 'draft' && detail.session.runId === null && runs.length === 0 && steps.length === 0, '只提示词（图片）：会话回 draft、不建 run 不落步骤')
      check(tasks.length === 0 && assetRows.filter((a) => a.kind === 'video' || a.kind === 'audio').length === 0, '只提示词（图片）：零 image/video/audio 任务、零媒体产物')
      check(usages.every((u) => !['image', 'video', 'audio'].includes(u.kind)) && stub.imageCalls === 0 && stub.speechCalls === 0 && stub.requests.filter((r) => Array.isArray(r.body.tools)).length === 0, '只提示词（图片）：零媒体调用、未进入工具循环模型请求')
      const imgEntries = payload.imageAnalysis as Array<{ imagePrompt?: string }> | undefined
      check(Array.isArray(imgEntries) && imgEntries.length === 1 && String(imgEntries[0]?.imagePrompt).includes('orange cat'), '只提示词（图片）：payload.imageAnalysis 携带反推产物')
      check(Number(payload.promptPackAssetId) === pack?.id && !!pack && pack.kind === 'text' && pack.runId === null, '只提示词（图片）：提示词包文本资产已交付且不挂 run')
      check(packContent.includes('orange cat') && packContent.includes('blurry, lowres') && packContent.includes('不生成视频'), '只提示词（图片）：提示词包内容确定性包含反推提示词与负向词并声明不出片')
      check(detail.sideCards.map((c) => c.key).join(',') === 'reverseAnalysis', '只提示词（图片）：右侧下发 reverseAnalysis 成果卡（不是成片结果卡）')
      check(detail.session.zeroRunDelivery === 'reverse', '只提示词（图片）：详情透出零 run 交付标记 reverse（控制态仍 draft 未被改写）')
      // 列表页与详情页共用同一判定：不同值会让两页徽标各说一套
      const listed = (await listCreationSessions()).find((x) => x.id === sid)
      check(listed?.zeroRunDelivery === 'reverse' && listed?.status === 'draft' && listed?.runId === null, '只提示词（图片）：列表项同源透出 reverse，控制态与 run 归属未变')
    },

    'prompt-video': async () => {
      const { db } = await import('../src/db')
      const { assets, genTasks, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { resolveFfmpeg } = await import('../src/services/ffmpeg')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const { readTextAsset } = await import('../src/services/storage')
      const { saveReversePack } = await import('../src/services/creation-chat/reverse-pack-store')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        checker.skip('缺少 ffmpeg，跳过视频反推只提示词实测')
        return
      }
      const mp4Path = join(tmp, 'ref-fixture.mp4')
      const gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=96x64:rate=10:duration=1', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', mp4Path], { timeout: 120_000, windowsHide: true })
      if (gen.status !== 0) {
        checker.skip(`生成 MP4 夹具失败：${String(gen.stderr ?? '').slice(-120)}`)
        return
      }
      resetStub()
      const created = await createSession({ content: '反推这个视频生成提示词', requestKey: `rev_vid_${++sequence}_${Date.now()}`, deferPlanning: true })
      const sid = created.session.id
      const pid = created.session.projectId
      const att = await addAttachment(sid, { name: 'ref.mp4', data: new Uint8Array(readFileSync(mp4Path)) }, 'content')
      const detail = await sendCreationMessage(sid, { content: '反推这个视频生成提示词', requestKey: `first_vid_${Date.now()}`, attachments: [att.assetId] })
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
      const tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, pid))
      const assetRows = await db.select().from(assets).where(eq(assets.projectId, pid))
      const messages = detail.messages as unknown as Array<{ role: string; payload?: unknown }>
      const last = [...messages].reverse().find((m) => m.role === 'assistant')
      const payload = (last?.payload ?? {}) as Record<string, unknown>
      const pack = assetRows.find((a) => a.purpose === 'prompt_pack')
      const packContent = pack ? ((await readTextAsset(pack.id)) ?? '') : ''
      const refs = payload.refsAnalysis as Array<{ scenes?: Array<{ desc?: string }> }> | undefined
      check(detail.session.status === 'draft' && detail.session.runId === null && runs.length === 0 && tasks.length === 0, '只提示词（视频）：会话回 draft、不建 run、零生成任务')
      check(stub.imageCalls === 0 && stub.speechCalls === 0 && stub.requests.filter((r) => Array.isArray(r.body.tools)).length === 0, '只提示词（视频）：零生图/配音调用、未进入工具循环模型请求')
      check(Array.isArray(refs) && refs.length === 1 && String(refs[0]?.scenes?.[0]?.desc ?? '').includes('海边日落'), '只提示词（视频）：payload.refsAnalysis 携带视频反推产物')
      check(Number(payload.promptPackAssetId) === pack?.id && !!pack && pack.kind === 'text' && pack.runId === null && packContent.includes('海边日落'), '只提示词（视频）：提示词包资产落盘并包含时间轴反推结果')
      check(detail.sideCards.map((c) => c.key).join(',') === 'reverseAnalysis', '只提示词（视频）：右侧下发 reverseAnalysis 成果卡')
      const savedPack = await saveReversePack(sid)
      check(savedPack.assetId > 0 && savedPack.kind === 'video', '只提示词（视频）：反推结果可保存为视频参考包（无方案时读消息 payload.refsAnalysis）')
      // 否定式「只要提示词」同样不投产
      resetStub()
      const created2 = await createSession({ content: '只要提示词，不要视频，别做成片', requestKey: `rev_neg_${++sequence}_${Date.now()}`, deferPlanning: true })
      const sid2 = created2.session.id
      const pid2 = created2.session.projectId
      const att2 = await addAttachment(sid2, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
      const detail2 = await sendCreationMessage(sid2, { content: '反推这张图片，只要提示词，不要视频，别做成片', requestKey: `first_neg_${Date.now()}`, attachments: [att2.assetId] })
      const runs2 = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid2))
      const tasks2 = await db.select().from(genTasks).where(eq(genTasks.projectId, pid2))
      check(detail2.session.status === 'draft' && detail2.session.runId === null && runs2.length === 0 && tasks2.length === 0, '否定式「只要提示词/不要视频」→ 不投产（draft、无 run、无任务）')
      const msgs2 = detail2.messages as unknown as Array<{ role: string; content?: unknown; payload?: unknown }>
      const last2 = [...msgs2].reverse().find((m) => m.role === 'assistant')
      const payload2 = (last2?.payload ?? {}) as Record<string, unknown>
      check(Array.isArray(payload2.imageAnalysis) && (payload2.imageAnalysis as unknown[]).length === 1, '否定式「只要提示词」→ payload 仍带反推产物')
      // A2 型：显式索要脚本/分镜并说「我要拍」仍落免费侧，但交付时必须留下可见追问，不许静默停在文本
      resetStub()
      const a2Content = '帮我把这条视频的脚本和分镜写出来，我要拍'
      const a2Created = await createSession({ content: a2Content, requestKey: `rev_a2_${++sequence}_${Date.now()}`, deferPlanning: true })
      const a2Att = await addAttachment(a2Created.session.id, { name: 'ref.mp4', data: new Uint8Array(readFileSync(mp4Path)) }, 'content')
      const a2Detail = await sendCreationMessage(a2Created.session.id, { content: a2Content, requestKey: `first_a2_${Date.now()}`, attachments: [a2Att.assetId] })
      const a2Runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, a2Created.session.projectId))
      const a2Tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, a2Created.session.projectId))
      const a2Msgs = a2Detail.messages as unknown as Array<{ role: string; content?: unknown; payload?: unknown }>
      const a2Last = [...a2Msgs].reverse().find((m) => m.role === 'assistant')
      const a2Payload = (a2Last?.payload ?? {}) as Record<string, unknown>
      check(a2Detail.session.status === 'draft' && a2Detail.session.runId === null && a2Runs.length === 0 && a2Tasks.length === 0 && stub.imageCalls === 0 && stub.speechCalls === 0, 'A2 型落免费侧：draft、不建 run、不排任务、零媒体生成调用')
      check(typeof a2Last?.content === 'string' && a2Last.content.includes('还是调整风格/主体后重新反推') && Array.isArray(a2Payload.questions) && (a2Payload.questions as unknown[]).length === 2, 'A2 型交付留可见追问（正文含下一步问句 + 两个追问 chip，不静默停在文本）')
    },

    recreate: async () => {
      const { db } = await import('../src/db')
      const { genTasks, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      resetStub()
      let outerCalls = 0
      stub.outerHandler = (messages) => {
        outerCalls += 1
        const tools = messages.filter((m) => m.role === 'tool')
        if (tools.length === 0) {
          return { tool_calls: [{ id: 'ri-img', name: 'generate_image', args: { shots: [{ id: 's1', image_prompt: '反推出的一只猫' }], idempotency_key: 'reverse-recreate-img' } }] }
        }
        const last = tools[tools.length - 1]!
        let assetIds: number[] = []
        try {
          const parsed = JSON.parse(String(last.content ?? '{}')) as { asset_ids?: unknown[] }
          assetIds = (parsed.asset_ids ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0)
        } catch {
          assetIds = []
        }
        return { content: JSON.stringify({ delivery: { asset_ids: assetIds, summary: '已按反推结果开始制作并交付' } }) }
      }
      const created = await createSession({ content: '反推这张图片并做成同款视频', requestKey: `rev_rec_${++sequence}_${Date.now()}`, deferPlanning: true })
      const sid = created.session.id
      const pid = created.session.projectId
      const att = await addAttachment(sid, { name: 'ref.png', data: new Uint8Array(pngBytes) }, 'subject')
      const detail = await sendCreationMessage(sid, { content: '反推这张图片并做成同款视频', requestKey: `first_rec_${Date.now()}`, attachments: [att.assetId] })
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
      const tasks = await db.select().from(genTasks).where(eq(genTasks.projectId, pid))
      const msgsR = detail.messages as unknown as Array<{ role: string; payload?: unknown }>
      const last = [...msgsR].reverse().find((m) => m.role === 'assistant')
      const payloadR = (last?.payload ?? {}) as Record<string, unknown>
      check(detail.session.status === 'started' && Number(detail.session.runId) > 0 && runs.length === 1 && runs[0]!.templateKey === 'agent-loop', '明确「反推并做成同款视频」→ 仍进入自主生产循环并建 run')
      // 负例：一旦建了 run，零 run 标记必须归零，徽标继续按 run 真实态派生（不被上一轮反推产物顶掉）
      check(detail.session.zeroRunDelivery === null, '明确成片档已建 run：零 run 交付标记为 null（run 态独占徽标）')
      check(outerCalls >= 2 && stub.imageCalls === 1 && tasks.some((t) => t.kind === 'image'), '明确成片档仍调用图像工具产出媒体任务（未被只反推分支截走）')
      check(payloadR.kind === 'run' && Number(payloadR.runId) === runs[0]?.id, '明确成片档交付消息仍为 kind=run 的成片交付')
    },

    templates: async () => {
      const { loadTemplate } = await import('../src/pipeline/loader')
      const imageTpl = loadTemplate('image-reverse')
      const videoTpl = loadTemplate('video-reverse')
      const actionsOf = (t: { steps?: Array<{ action?: string }> } | null | undefined): string[] => (t?.steps ?? []).map((s) => String(s.action ?? ''))
      const mediaActions = new Set(['ai_image', 'ai_video', 'tts', 'ffmpeg_merge'])
      const imageActions = actionsOf(imageTpl)
      const videoActions = actionsOf(videoTpl)
      check(!!imageTpl && imageActions.includes('image_analyze') && imageActions.includes('ai_text') && imageActions.every((a) => !mediaActions.has(a)), '专业 image-reverse 模板仍只有解析+文案动作、不产媒体')
      check(!!videoTpl && videoActions.includes('video_analyze') && videoActions.includes('ai_text') && videoActions.every((a) => !mediaActions.has(a)), '专业 video-reverse 模板仍只有解析+分镜/文案动作、不产媒体')
    },
  },
})
