/**
 * 反推结果复用探针（轻松创作：图片/视频反推结果应用到其它创作）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m76.ts [--section=pack|save|apply|list]
 *
 * 反推结果此前只能手抄提示词（图片）或留在原方案（视频），无法带到新创作。本探针锁定复用闭环：
 *  1) pack：从方案/图片反推产物构建「反推参考包」文档（结构/序列化/解析/资产 id 重映射/种子上下文选择）
 *  2) save：会话反推结果保存为项目内文本资产（purpose=reverse_pack，同内容去重）
 *  3) apply：从参考包建 deferred 会话 → 复制参考素材并登记附件 → 写 reverse_seed 种子消息（不重复解析、零媒体计费）
 *  4) list：反推参考包列表（含草稿项目、排除已删除）
 *
 * 与 probe-m64 同范式：isolatedEnv 起独立库，测试内建 draft 项目/会话（createSession 真实写入口），
 * 方案行按规划产物形状回填（模型输出不在探针内），不触发任何网络/计费。
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m76')

const SECTIONS = ['pack', 'save', 'apply', 'list'] as const
type Section = (typeof SECTIONS)[number]

/** 最小合法方案夹具（两镜/两句台词/总时长=镜头和；slideshow 避开对白契约） */
function planFixture(refs: Array<{ assetId: number; kind: 'image' | 'video' | 'audio'; role: string; hash: string }> = []) {
  return {
    title: '烟雨江南角色短片',
    summary: '按反推的雨巷镜头节奏重拍一条角色短片，保持水墨质感与低饱和雨雾。',
    genre: 'story' as const,
    duration: 30,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'slideshow' as const,
    style: '水墨江南，低饱和雨雾',
    script: '第一镜：雨中的青石巷；第二镜：撑伞回眸。',
    lines: [
      { id: 'l1', text: '雨落青石巷。' },
      { id: 'l2', text: '她回眸一笑。' },
    ],
    shots: [
      { id: 's1', duration: 15, image_prompt: '雨中的青石巷，水墨质感，低饱和', motion_prompt: '缓慢推近', lines: ['l1'], source: 'reverse' as const },
      { id: 's2', duration: 15, image_prompt: '女孩撑伞回眸，雨雾背景，水墨质感', motion_prompt: '轻微摇镜', lines: ['l2'], source: 'reverse' as const },
    ],
    refs,
  }
}

const VIDEO_ANALYSIS = {
  assetId: 0, // 调用方回填
  name: '雨巷打斗参考.mp4',
  duration: 12.5,
  scenes: [
    { t: 0, desc: '雨夜巷口，人物侧身入画' },
    { t: 4.2, desc: '近身错身，镜头快速横移' },
    { t: 8.8, desc: '背影停在雨幕里' },
  ],
  transcript: '别回头。',
  transcribed: true,
}
const IMAGE_ANALYSIS = {
  assetId: 0, // 调用方回填
  name: '角色定妆.png',
  subject: '撑油纸伞的江南女子',
  style: '水墨写意，低饱和雨雾',
  imagePrompt: 'a woman with an oil-paper umbrella in a rainy Jiangnan alley, ink-wash painting, cinematic lighting',
  negativePrompt: 'low quality, extra fingers',
  palette: ['#1a2b3c', '#d8cdbf'],
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m76')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { assets, creationMessages, creationSessions, projects } = await import('../src/db/schema')
  const { and, eq, isNull } = await import('drizzle-orm')
  const { createSession } = await import('../src/services/creation-chat/planning')
  const {
    buildReversePack, parseReversePack, serializeReversePack, remapReversePack,
    seedContext, selectUnseededRefs, planShotsToDraft, reversePackSchema, reverseSeedSchema,
    REVERSE_PACK_PURPOSE,
  } = await import('../src/services/creation-chat/reverse-pack')
  const { saveReversePack, applyReversePack, listReversePacks } = await import('../src/services/creation-chat/reverse-pack-store')
  const { loadReverseSeed } = await import('../src/services/creation-chat/reverse-pack')
  const { readTextAsset, importFiles } = await import('../src/services/storage')
  const { creationPlanSchema, CreationError } = await import('../src/services/creation-chat/contract')

  await initDb()

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
  const rkey = (tag: string) => `m76${tag}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return 'none' } catch (err) { return err && typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'other' }
  }
  const seedDeferred = async (content: string, tag: string) => {
    const d = await createSession({ content, requestKey: rkey(tag), deferPlanning: true })
    return { sessionId: d.session.id as number, projectId: d.session.projectId as number }
  }
  const setPlan = async (sessionId: number, plan: ReturnType<typeof planFixture>) => {
    const parsed = creationPlanSchema.parse(plan)
    await db.update(creationSessions).set({ status: 'ready', plan: JSON.stringify(parsed), planRevision: 1, updatedAt: Date.now() }).where(eq(creationSessions.id, sessionId))
    return parsed
  }

  const runners: Record<Section, () => Promise<void>> = {
    // ================= pack：构建/序列化/解析/重映射/种子上下文（纯函数） =================
    pack: async () => {
      const refs = [
        { assetId: 9001, kind: 'image' as const, role: 'style' as const, name: '角色定妆.png' },
        { assetId: 9002, kind: 'video' as const, role: 'content' as const, name: '雨巷打斗参考.mp4' },
      ]
      const imageAnalysis = [{ ...IMAGE_ANALYSIS, assetId: 9001 }]
      const refsAnalysis = [{ ...VIDEO_ANALYSIS, assetId: 9002 }]
      const shotDraft = planShotsToDraft(planFixture())
      check(shotDraft.length === 2 && shotDraft[0]!.t0 === 0 && shotDraft[0]!.t1 === 15 && shotDraft[1]!.t0 === 15 && shotDraft[1]!.t1 === 30, '方案镜头 → 分镜蓝本（累积时间轴 0–15 / 15–30）')
      check(shotDraft[0]!.visual.includes('青石巷') && shotDraft[0]!.camera === '缓慢推近' && shotDraft[0]!.dialogue === '雨落青石巷。', '分镜蓝本保留画面提示词/运镜/台词（不丢字段）')

      const pack = buildReversePack({ sessionId: 7, projectId: 3, planTitle: '烟雨江南角色短片', refs, imageAnalysis, refsAnalysis, shots: shotDraft })
      check(pack.v === 1 && pack.kind === 'mixed' && pack.title === '烟雨江南角色短片', '参考包结构：v1 + 混合来源 + 标题取方案标题')
      check(pack.refs.length === 2 && pack.imageAnalysis.length === 1 && pack.refsAnalysis.length === 1 && pack.shots.length === 2, '参考包收齐参考素材/图片反推/视频解析/分镜蓝本')
      check(reversePackSchema.safeParse({ ...pack, v: 2 }).success === false, '未知版本参考包被 schema 拒绝（向前不兼容显式失败）')

      const text = serializeReversePack(pack)
      const parsed = parseReversePack(text)
      check(!!parsed && parsed.title === pack.title && parsed.shots[0]!.imagePrompt === undefined && parsed.shots[0]!.visual === pack.shots[0]!.visual, '序列化→解析往返保真（分镜、反推条目原样）')
      check(parseReversePack('{ not json') === null && parseReversePack(JSON.stringify({ v: 1, kind: 'image' })) === null, '坏 JSON / 缺字段 → null（调用方给可见失败，不静默）')

      const idMap = new Map([[9001, 111], [9002, 222]])
      const remapped = remapReversePack(pack, idMap)
      check(remapped.refs.map((r) => r.assetId).join(',') === '111,222' && remapped.imageAnalysis[0]!.assetId === 111 && remapped.refsAnalysis[0]!.assetId === 222, '资产 id 重映射覆盖 refs / 图片反推 / 视频解析')

      // 种子 refs：新会话资产 id（重映射后）+ 源包资产 id（原编号），两者都为正
      const seed = {
        kind: 'reverse_seed' as const, packAssetId: 55, packTitle: pack.title, packKind: pack.kind,
        refs: pack.refs.map((r) => ({ assetId: idMap.get(r.assetId)!, sourceAssetId: r.assetId, kind: r.kind, role: r.role, name: r.name })),
        skipped: 0, doc: remapped,
      }
      check(reverseSeedSchema.safeParse(seed).success, '种子消息 schema 通过（引用包编号 + 重映射后的完整包）')
      // 只带入了图片（视频文件缺失被跳过）：图片提示词仍作为可复用产物注入；视频解析只在视频真正带入时才进方案
      const carried = [{ assetId: 111, kind: 'image' as const, role: 'style' as const, hash: 'a'.repeat(64) }]
      const ctx = seedContext(seed, carried)
      check(ctx.imageAnalyses.length === 1 && ctx.imageAnalyses[0]!.imagePrompt.includes('oil-paper umbrella'), '种子上下文：图片反推提示词全量注入（提示词本身即可复用产物）')
      check(ctx.analyses.length === 0 && ctx.shots.length === 2, '种子上下文：未带入的视频解析不进方案，但分镜蓝本仍保留（视频反推的核心产物）')
      check(ctx.messages.some((m) => String(m.content).includes('反推参考包') && String(m.content).includes('a woman with an oil-paper umbrella')), '种子上下文消息显式标注来源包并附提示词')
      check(ctx.messages.some((m) => String(m.content).includes('反推分镜初稿') && String(m.content).includes('青石巷')), '种子上下文注入分镜蓝本（新会话以其为 shots 蓝本）')
      const unseeded = selectUnseededRefs([
        { assetId: 111, kind: 'image', role: 'style', hash: 'a'.repeat(64) },
        { assetId: 333, kind: 'image', role: 'style', hash: 'b'.repeat(64) },
      ], seed)
      check(unseeded.length === 1 && unseeded[0]!.assetId === 333, '已由参考包覆盖的参考不再重复解析，仅分析新附件')
    },

    // ================= save：会话反推结果 → 项目内参考包资产（去重） =================
    save: async () => {
      const { sessionId, projectId } = await seedDeferred('反推这个雨巷视频用于新片', 'save')
      const plan = await setPlan(sessionId, planFixture([
        { assetId: 4201, kind: 'video', role: 'content', hash: 'c'.repeat(64) },
        { assetId: 4202, kind: 'image', role: 'style', hash: 'd'.repeat(64) },
      ]))
      await db.update(creationSessions).set({ plan: JSON.stringify({ ...plan, refsAnalysis: [{ ...VIDEO_ANALYSIS, assetId: 4201 }], imageAnalysis: [{ ...IMAGE_ANALYSIS, assetId: 4202 }] }) }).where(eq(creationSessions.id, sessionId))

      const saved = await saveReversePack(sessionId)
      check(saved.created === true && saved.assetId > 0 && saved.kind === 'mixed' && saved.title === plan.title, '保存参考包：新资产 + 标题/来源取自方案')
      const [row] = await db.select().from(assets).where(and(eq(assets.id, saved.assetId), isNull(assets.deletedAt)))
      check(!!row && row.projectId === projectId && row.kind === 'text' && row.purpose === REVERSE_PACK_PURPOSE && row.ext === 'json', '参考包资产落在会话项目（text + reverse_pack + json）')
      const params = row?.params ? JSON.parse(row.params) as Record<string, unknown> : {}
      check(params['packKind'] === 'mixed' && params['shotCount'] === 2 && params['imageCount'] === 1 && params['refCount'] === 2, '参考包 params 摘要（列表免读文件即得来源/镜数/图数/参考数）')
      const doc = parseReversePack(await readTextAsset(saved.assetId))
      check(!!doc && doc.source.sessionId === sessionId && doc.source.projectId === projectId && doc.refsAnalysis?.[0]?.name === VIDEO_ANALYSIS.name, '参考包内容可回读（来源会话/项目 + 视频解析）')

      const again = await saveReversePack(sessionId)
      check(again.created === false && again.assetId === saved.assetId, '同内容再次保存 → 复用既有资产（不堆重复包）')

      // 纯图片反推（无方案）：从最新 assistant 消息 payload.imageAnalysis 保存
      const img = await seedDeferred('反推这张角色定妆图', 'saveimg')
      await db.insert(creationMessages).values({ sessionId: img.sessionId, role: 'assistant', content: '已反推出可投产提示词。', payload: JSON.stringify({ kind: 'clarify', questions: ['据此规划成片'], imageAnalysis: [{ ...IMAGE_ANALYSIS, assetId: 4301 }] }), createdAt: Date.now() })
      const imgSaved = await saveReversePack(img.sessionId)
      check(imgSaved.created === true && imgSaved.kind === 'image', '纯图片反推会话 → 保存为图片参考包（不要求已有方案）')
      const imgDoc = parseReversePack(await readTextAsset(imgSaved.assetId))
      check(!!imgDoc && imgDoc.shots.length === 0 && imgDoc.imageAnalysis.length === 1 && imgDoc.imageAnalysis[0]!.assetId === 4301, '图片参考包：仅图片反推提示词，无分镜蓝本')

      const empty = await seedDeferred('还没有反推结果', 'saveempty')
      check(await codeOf(() => saveReversePack(empty.sessionId)) === 'no_reverse_result', '无可保存反推结果 → no_reverse_result（可见拒绝，不产空包）')
    },

    // ================= apply：参考包 → 新 deferred 会话（复制参考 + 种子消息 + 幂等） =================
    apply: async () => {
      const src = await seedDeferred('反推这个雨巷打斗视频', 'applysrc')
      const files = await importFiles(src.projectId, [
        { name: '角色定妆.png', data: pngBytes },
        { name: '雨巷打斗参考.mp4', data: mp4Bytes },
      ], { purpose: 'source' })
      const img = files.find((f) => f.kind === 'image')!
      const vid = files.find((f) => f.kind === 'video')!
      const plan = await setPlan(src.sessionId, planFixture([
        { assetId: vid.id, kind: 'video', role: 'content', hash: vid.sha256! },
        { assetId: img.id, kind: 'image', role: 'style', hash: img.sha256! },
      ]))
      await db.update(creationSessions).set({ plan: JSON.stringify({ ...plan, refsAnalysis: [{ ...VIDEO_ANALYSIS, assetId: vid.id, name: vid.name }], imageAnalysis: [{ ...IMAGE_ANALYSIS, assetId: img.id, name: img.name }] }) }).where(eq(creationSessions.id, src.sessionId))
      const saved = await saveReversePack(src.sessionId)

      const content = '用反推参考包里的雨巷打斗节奏做一条新片'
      const requestKey = rkey('applynew')
      const detail = await applyReversePack({ packAssetId: saved.assetId, content, requestKey })
      const newId = detail.session.id as number
      const newProjectId = detail.session.projectId as number
      check(newId !== src.sessionId && newProjectId !== src.projectId && detail.session.status === 'draft' && detail.session.plan === null, '应用参考包 → 新 deferred 会话（草稿态、无方案、不自动规划）')

      const rows = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, newId))
      const atts = rows.filter((m) => { try { return (JSON.parse(m.payload ?? '') as { kind?: string }).kind === 'attachment' } catch { return false } })
      const attachmentRefs = atts.map((m) => JSON.parse(m.payload!) as { assetId: number; ref: { role: string; kind: string } })
      check(atts.length === 2 && attachmentRefs.some((a) => a.ref.kind === 'image' && a.ref.role === 'style') && attachmentRefs.some((a) => a.ref.kind === 'video' && a.ref.role === 'content'), '应用参考包 → 参考素材复制进新会话并登记附件（图片/视频用途保留）')
      const newIds = new Set(attachmentRefs.map((a) => a.assetId))
      check([...newIds].every((id) => id !== img.id && id !== vid.id), '参考素材按字节复制（新项目新资产 id，不跨项目引用）')

      const seedRow = rows.find((m) => { try { return (JSON.parse(m.payload ?? '') as { kind?: string }).kind === 'reverse_seed' } catch { return false } })
      check(!!seedRow && seedRow.role === 'system' && String(seedRow.content).includes('反推参考包') && String(seedRow.content).includes('生成方案'), '应用参考包 → 写 reverse_seed 种子消息（可见说明 + 指引生成方案）')
      const seed = reverseSeedSchema.parse(JSON.parse(seedRow!.payload!))
      check(seed.packAssetId === saved.assetId && seed.doc.refs.every((r) => newIds.has(r.assetId)), '种子消息记录包编号且引用已重映射到新会话资产')
      check(seed.doc.imageAnalysis[0]!.assetId === attachmentRefs.find((a) => a.ref.kind === 'image')!.assetId && seed.doc.refsAnalysis[0]!.assetId === attachmentRefs.find((a) => a.ref.kind === 'video')!.assetId, '种子包内反推条目同步重映射（新会话直接命中附件，不重复解析）')
      const loaded = await loadReverseSeed(newId)
      check(!!loaded && loaded.packAssetId === saved.assetId, 'loadReverseSeed 回读种子（规划期据此跳过重复解析）')

      const again = await applyReversePack({ packAssetId: saved.assetId, content, requestKey })
      const seedCount = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, newId))).filter((m) => { try { return (JSON.parse(m.payload ?? '') as { kind?: string }).kind === 'reverse_seed' } catch { return false } }).length
      check(again.session.id === newId && seedCount === 1, '同一请求键再次应用 → 幂等命中（不重复建会话/不重复种子）')

      // 源素材缺失：视频被软删后应用 → 只带图片，解析条目随视频丢弃但分镜蓝本仍保留（可见跳过数）
      await db.update(assets).set({ deletedAt: Date.now() }).where(eq(assets.id, vid.id))
      const partial = await applyReversePack({ packAssetId: saved.assetId, content: '部分参考缺失时继续复用', requestKey: rkey('applypartial') })
      const partialRows = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, partial.session.id as number))
      const partialSeedRow = partialRows.find((m) => { try { return (JSON.parse(m.payload ?? '') as { kind?: string }).kind === 'reverse_seed' } catch { return false } })
      const partialSeed = reverseSeedSchema.parse(JSON.parse(partialSeedRow!.payload!))
      check(partialSeed.skipped === 1 && partialSeed.doc.refs.length === 1 && partialSeed.doc.refsAnalysis.length === 0 && partialSeed.doc.shots.length === 2, '源参考缺失 → 可见跳过计数 + 对应解析丢弃 + 分镜蓝本保留（不编造）')
      check(String(partialSeedRow!.content).includes('不可用'), '跳过素材在种子消息里明示（不静默）')

      const bad = await import('../src/services/storage')
      const badPack = await bad.writeTextAsset(src.projectId, { name: '坏参考包.json', content: '{ broken', purpose: REVERSE_PACK_PURPOSE, format: 'reverse-pack-json' })
      check(await codeOf(() => applyReversePack({ packAssetId: badPack.id, content: '坏包', requestKey: rkey('applybad') })) === 'pack_invalid', '损坏参考包 → pack_invalid（可见拒绝）')
      check(await codeOf(() => applyReversePack({ packAssetId: 99999999, content: '不存在', requestKey: rkey('applynone') })) === 'pack_not_found', '不存在的参考包 → pack_not_found')
    },

    // ================= list：参考包列表（含草稿项目、排除已删除） =================
    list: async () => {
      const { sessionId } = await seedDeferred('列表用反推会话', 'list')
      const plan = await setPlan(sessionId, planFixture())
      const saved = await saveReversePack(sessionId)
      const items = await listReversePacks()
      const hit = items.find((i) => i.assetId === saved.assetId)
      check(!!hit && hit.kind === 'video' && hit.title === plan.title && hit.shotCount === 2 && hit.projectId > 0, '列表包含已保存参考包（标题/来源/镜数摘要，草稿项目可见）')
      await db.update(assets).set({ deletedAt: Date.now() }).where(eq(assets.id, saved.assetId))
      const after = await listReversePacks()
      check(!after.some((i) => i.assetId === saved.assetId), '已删除参考包不出现在列表')
      check(after.every((i) => i.purpose === REVERSE_PACK_PURPOSE), '列表只收反推参考包 purpose（不混入普通文本资产）')

      // ===== 列表端点的分页与总数（真实 HTTP）=====
      // limit/offset 的解析与夹取在路由层，直调领域函数测不到；total 是界面区分「一共这些」与
      // 「还有更早的没显示」的唯一依据——旧的硬上限会把第 101 条静默藏掉且计数无从分辨。
      const { app } = await import('../src/app')
      type PagedBody = { items?: { assetId?: number; id?: number; projectId?: number }[]; total?: number }
      const getList = async (url: string): Promise<PagedBody> => {
        const res = await app.request(url)
        check(res.status === 200, `${url} → 200`)
        return ((await res.json().catch(() => null)) ?? {}) as PagedBody
      }
      const keysOf = (b: PagedBody, key: 'assetId' | 'id'): number[] => (b?.items ?? []).map((x) => Number(x[key]))
      // 内容相同的包按 sha256 去重，逐批改 style 才能拿到多行；请求键只允许 ASCII
      const mkPack = async (key: string, label: string): Promise<number> => {
        const { sessionId } = await seedDeferred(`分页参考包 ${label}`, key)
        await setPlan(sessionId, { ...planFixture(), style: `水墨江南，低饱和雨雾 · ${label}` })
        return (await saveReversePack(sessionId)).assetId as number
      }
      const packA = await mkPack('pgA', '甲')
      await mkPack('pgB', '乙')

      const packAll = await getList('/api/v1/creation-sessions/reverse-packs')
      const packPage = await getList('/api/v1/creation-sessions/reverse-packs?limit=1&offset=0')
      const packNext = await getList('/api/v1/creation-sessions/reverse-packs?limit=1&offset=1')
      check((packAll?.total ?? 0) >= 2 && packAll?.total === keysOf(packAll, 'assetId').length, `不带 limit 时 total 与网格实际条数相等（count 与列表同源，「共 N」不会和列表对不上；实得 total=${packAll?.total} / items=${keysOf(packAll, 'assetId').length}）`)
      check(keysOf(packPage, 'assetId').length === 1 && (packPage?.total ?? 0) === packAll?.total && (packPage?.total ?? 0) > keysOf(packPage, 'assetId').length, 'limit 截断后 total 仍是全量——界面据此能区分「一共这些」与「还有更早的」')
      check(keysOf(packPage, 'assetId').every((k) => !keysOf(packNext, 'assetId').includes(k)), 'offset 相邻两段不重叠（分页不错位）')
      // 软删一行后 total 恰好减一：这是 count 与列表共用同一过滤条件的直接证明，比"两者都非空"强得多
      await db.update(assets).set({ deletedAt: Date.now() }).where(eq(assets.id, packA))
      const packAfterDelete = await getList('/api/v1/creation-sessions/reverse-packs')
      check((packAfterDelete?.total ?? 0) === (packAll?.total ?? 0) - 1 && !keysOf(packAfterDelete, 'assetId').includes(packA), `已删参考包既不出现也不计入 total（${packAll?.total} → ${packAfterDelete?.total}）`)
      const sessAll = await getList('/api/v1/creation-sessions')
      const sessPage = await getList('/api/v1/creation-sessions?limit=2&offset=0')
      const sessNext = await getList('/api/v1/creation-sessions?limit=2&offset=2')
      check((sessAll?.total ?? 0) >= 3 && sessAll?.total === keysOf(sessAll, 'id').length, `会话列表不带 limit 时 total 与实际条数相等（实得 total=${sessAll?.total} / items=${keysOf(sessAll, 'id').length}）`)
      check(keysOf(sessPage, 'id').length === 2 && (sessPage?.total ?? 0) === sessAll?.total && (sessPage?.total ?? 0) > keysOf(sessPage, 'id').length, '会话列表 limit 截断后 total 仍是全量')
      check(keysOf(sessPage, 'id').every((k) => !keysOf(sessNext, 'id').includes(k)), '会话列表 offset 相邻两段不重叠（分页不错位）')
      for (let i = 0; i < 51 - (sessAll?.total ?? 0); i++) await seedDeferred(`分页铺量会话 ${i + 1}`, `pgS${i + 1}`)
      const sessBig = await getList('/api/v1/creation-sessions')
      const sessClamp = await getList('/api/v1/creation-sessions?limit=999')
      check((sessBig?.total ?? 0) >= 51 && keysOf(sessBig, 'id').length === sessBig?.total, `补足到 51 条以上后不带参数仍拿到全量（total=${sessBig?.total} / items=${keysOf(sessBig, 'id').length}）`)
      check(keysOf(sessClamp, 'id').length === 50 && sessClamp?.total === sessBig?.total, `limit 超上界被夹到 50 而 total 不受夹取（items=${keysOf(sessClamp, 'id').length} / total=${sessClamp?.total}）`)

      // 界面折叠态吃的正是这条式子：同一次前缀读回来的条数恒等于 min(窗口, 单次响应上界, 总数)，
      // total 独立于本页行数。上界从实测的夹取响应里取，不在探针重抄路由常量——改了上界探针要跟着走。
      const CAP = keysOf(sessClamp, 'id').length
      for (const asked of [9, 18, 50]) {
        const b = await getList(`/api/v1/creation-sessions?limit=${asked}&offset=0`)
        const want = Math.min(asked, CAP, sessBig?.total ?? 0)
        check(keysOf(b, 'id').length === want && b?.total === sessBig?.total, `前缀读 limit=${asked} → items=${keysOf(b, 'id').length}（=min(窗口,${CAP},${sessBig?.total})）而 total=${b?.total} 恒为全量`)
      }
      // 跳到区间外：本页为空但 total 仍是全量——直接证明「共 N」不是数本页行数得来的
      const over = await getList(`/api/v1/creation-sessions?limit=9&offset=${(sessBig?.total ?? 0) + 5}`)
      check(keysOf(over, 'id').length === 0 && over?.total === sessBig?.total, `offset 越过末尾 → items 为空而 total 仍报全量 ${over?.total}（差额不会随翻页缩水成假到底）`)
      // 用户的实际流程：展开到一半删掉一条，界面立刻重读同一段前缀。删除会挪动 updatedAt 排序后的行位，
      // 按上一次的数组长度推 offset 就会永久漏掉被顶进已读区间的那条——重读前缀才对得上。
      const beforeDel = await getList('/api/v1/creation-sessions?limit=18&offset=0')
      const victimProject = Number(beforeDel.items?.[0]?.projectId)
      check(Number.isInteger(victimProject) && victimProject > 0, `取到待删会话的归属项目 ${victimProject}`)
      await db.update(projects).set({ deletedAt: Date.now() }).where(eq(projects.id, victimProject))
      const afterDel = await getList('/api/v1/creation-sessions?limit=18&offset=0')
      const wantAfter = Math.min(18, CAP, afterDel?.total ?? 0)
      check((afterDel?.total ?? 0) === (beforeDel?.total ?? 0) - 1 && keysOf(afterDel, 'id').length === wantAfter && !keysOf(afterDel, 'id').includes(Number(beforeDel.items?.[0]?.id)), `删一条后前缀重读自洽：total ${beforeDel?.total}→${afterDel?.total}、items=${keysOf(afterDel, 'id').length}（界面据此不会留下清不掉的「还有 1 条」）`)
    },
  }

  try {
    await runSections({ log, title: 'M76', checker, sections: SECTIONS, runners })
  } finally {
    envCleanup()
  }
  // 未使用导入的显式引用（保持探针可独立编译；CreationError 用于错误码断言类型）
  void CreationError
}

void main()
