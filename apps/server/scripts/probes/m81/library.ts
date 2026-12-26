/** 资产库聚合读模型：7 类统一列表、分面计数互不串扰、按集过滤、批量导出 zip 与清单、导出异常条目与入参拒 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { unzipSync } from 'fflate'
import type { M81ProbeCtx } from './ctx'

export async function runLibrary(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, app, db, pidOf, mkFileAsset, T0, getEgress } = ctx
  const { assets, characters, genTasks, pipelineRuns } = await import('../../../src/db/schema')
  const { eq, inArray, isNull } = await import('drizzle-orm')
  const { absPathOf } = await import('../../../src/services/storage')

  const pid = await pidOf('资产库探针')
  const pid2 = await pidOf('资产库探针-他项目')

  // 整跑时前序节可能留下全局实体（无归属项目，对任意项目资产库可见）；先临时迁出并在节末恢复，保证本节断言与跑单节一致
  const baselineGlobalIds = (await db.select({ id: characters.id }).from(characters).where(isNull(characters.projectId))).map((r) => r.id)
  if (baselineGlobalIds.length > 0) await db.update(characters).set({ projectId: pid2 }).where(inArray(characters.id, baselineGlobalIds))
  const ser = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '资产库短剧', total_episodes: 2 })
  const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
  const ep1 = Number(eps.find((e) => e.number === 1)?.id)
  const ep2 = Number(eps.find((e) => e.number === 2)?.id)
  check(ser.status === 201 && Number.isInteger(ep1) && ep1 > 0 && Number.isInteger(ep2) && ep2 > 0, `资产库剧集夹具建立（实得 ${ser.status}/${eps.length}）`)

  const mkEnt = async (body: Record<string, unknown>): Promise<number> => {
    const r = await jreq('POST', '/api/v1/entities', body)
    if (r.status !== 201 || !r.body?.entity?.id) throw new Error(`资产库实体创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.entity.id)
  }
  const linkTo = async (episodeId: number, targetKind: 'asset' | 'entity', targetId: number): Promise<void> => {
    const r = await jreq('POST', '/api/v1/episode-links', { episode_id: episodeId, target_kind: targetKind, target_id: targetId })
    if (r.status !== 201 && r.status !== 200) throw new Error(`资产库集关联失败：${JSON.stringify(r.body)}`)
  }

  const char1 = await mkEnt({ kind: 'character', name: '林小满', project_id: pid, summary: '女主角设定', aliases: ['小满', '满满'], states: ['微笑'] })
  const scene1 = await mkEnt({ kind: 'scene', name: '旧码头', project_id: pid })
  const prop1 = await mkEnt({ kind: 'prop', name: '青铜罗盘', project_id: pid })
  const globalEntity = await mkEnt({ kind: 'character', name: '全局路人' })

  // 参考图登记到全局素材池（项目实体可挂全局池资产，且不会进入本项目资产库列表）
  const imgC1 = await mkFileAsset(0, '小满基准图')
  const imgC2 = await mkFileAsset(0, '小满微笑图')
  const refC1R = await jreq('POST', `/api/v1/entities/${char1}/references`, { assetId: imgC1.id, role: 'base' })
  const refC2R = await jreq('POST', `/api/v1/entities/${char1}/references`, { assetId: imgC2.id, role: 'state', stateKey: '微笑' })
  check(refC1R.status === 201 && refC2R.status === 201, `资产库实体形象登记（实得 ${refC1R.status}/${refC2R.status}）`)

  const [txt1] = await db.insert(assets).values({ projectId: pid, kind: 'text', name: '旁白稿', purpose: 'script', createdAt: T0, updatedAt: T0 }).returning()
  const [vid1] = await db.insert(assets).values({ projectId: pid, kind: 'video', name: '码头空镜', purpose: 'creation_video', prompt: 'Harbor Mist', createdAt: T0, updatedAt: T0 }).returning()
  const [aud1] = await db.insert(assets).values({ projectId: pid, kind: 'audio', name: '氛围配乐', purpose: 'creation', createdAt: T0, updatedAt: T0 }).returning()
  await db.insert(assets).values({ projectId: pid, kind: 'text', name: '连续性条目', purpose: 'continuity_entry', createdAt: T0, updatedAt: T0 })
  await db.insert(assets).values({ projectId: pid, kind: 'archive', name: '旧导出包', purpose: 'asset_library_export', createdAt: T0, updatedAt: T0 })
  const img1 = await mkFileAsset(pid, '林小满定妆照')
  await db.update(assets).set({ prompt: '角色定妆' }).where(eq(assets.id, img1.id))
  const deletedImg = await mkFileAsset(pid, '已删图')
  await db.update(assets).set({ deletedAt: T0 }).where(eq(assets.id, deletedImg.id))
  const [otherAsset] = await db.insert(assets).values({ projectId: pid2, kind: 'image', name: '他项目图', purpose: 'reference', createdAt: T0, updatedAt: T0 }).returning()

  await linkTo(ep1, 'entity', char1)
  await linkTo(ep2, 'entity', prop1)
  await linkTo(ep1, 'asset', txt1!.id)
  await linkTo(ep1, 'asset', img1.id)
  await linkTo(ep2, 'asset', vid1!.id)

  // 统一更新 updatedAt 以固定列表顺序（两张表 id 各自独立，按表分别盖章避免同号互盖）
  const stampEnt = async (id: number, updatedAt: number): Promise<void> => {
    await db.update(characters).set({ updatedAt }).where(eq(characters.id, id))
  }
  const stampAsset = async (id: number, updatedAt: number): Promise<void> => {
    await db.update(assets).set({ updatedAt }).where(eq(assets.id, id))
  }
  await stampEnt(prop1, T0 + 3000)
  await stampEnt(scene1, T0 + 2000)
  await stampEnt(char1, T0 + 1000)
  await stampAsset(aud1!.id, T0 + 800)
  await stampAsset(vid1!.id, T0 + 700)
  await stampAsset(img1.id, T0 + 600)
  await stampEnt(globalEntity, T0 + 500)
  await stampAsset(txt1!.id, T0 + 400)

  const lib = async (query = ''): Promise<{ status: number; body: any }> => jreq('GET', `/api/v1/projects/${pid}/assets-library${query}`)
  const catCounts = (d: any): Record<string, number> => Object.fromEntries(((d?.categories ?? []) as Array<{ key: string; count: number }>).map((c) => [c.key, c.count]))
  const epCounts = (d: any): number[] => ((d?.episodes ?? []) as Array<{ episodeId: number; count: number }>).map((e) => e.count)
  const idsOf = (d: any): string[] => ((d?.items ?? []) as Array<{ kind: string; id: number }>).map((it) => `${it.kind}:${it.id}`)
  const itemOf = (d: any, kind: string, id: number): any => ((d?.items ?? []) as Array<{ kind: string; id: number }>).find((it) => it.kind === kind && it.id === id)
  const expectCats = (d: any, expected: Record<string, number>): boolean => {
    const got = catCounts(d)
    return Object.keys(expected).every((k) => got[k] === expected[k])
  }

  const fullR = await lib()
  const full = fullR.body
  check(fullR.status === 200 && full != null, `资产库无过滤读取（实得 ${fullR.status}）`)
  const expectedCats = [
    { key: 'character', label: '角色', count: 2 },
    { key: 'scene', label: '场景', count: 1 },
    { key: 'prop', label: '道具', count: 1 },
    { key: 'text', label: '文本', count: 1 },
    { key: 'image', label: '图片', count: 1 },
    { key: 'video', label: '视频', count: 1 },
    { key: 'audio', label: '音频', count: 1 },
  ]
  check(JSON.stringify(full?.categories) === JSON.stringify(expectedCats), `7 类分面固定顺序与标签、计数正确（实得 ${JSON.stringify(full?.categories)}）`)
  check(Array.isArray(full?.episodes) && full.episodes.length === 2 && full.episodes[0]?.episodeId === ep1 && full.episodes[0]?.number === 1 && full.episodes[0]?.count === 3 && full.episodes[1]?.episodeId === ep2 && full.episodes[1]?.number === 2 && full.episodes[1]?.count === 2, `出现集数按集序回传关联计数（实得 ${JSON.stringify(full?.episodes)}）`)
  const expectedOrder = [`entity:${prop1}`, `entity:${scene1}`, `entity:${char1}`, `asset:${aud1!.id}`, `asset:${vid1!.id}`, `asset:${img1.id}`, `entity:${globalEntity}`, `asset:${txt1!.id}`]
  check(full?.total === 8 && full?.page === 1 && full?.pageSize === 50 && JSON.stringify(idsOf(full)) === JSON.stringify(expectedOrder), `条目按更新时间降序排列且排除保留/归档/已删/他项目（实得 total=${full?.total} order=${JSON.stringify(idsOf(full))}）`)

  const c1Item = itemOf(full, 'entity', char1)
  check(c1Item?.category === 'character' && c1Item?.name === '林小满' && c1Item?.summary === '女主角设定' && JSON.stringify(c1Item?.aliases) === JSON.stringify(['小满', '满满']) && c1Item?.asset?.id === imgC1.id && c1Item?.variantCount === 2 && JSON.stringify(c1Item?.episodes) === JSON.stringify([{ episodeId: ep1, number: 1, title: null }]), `实体条目回传摘要/别名/首图缩略/形象数/出现集（实得 ${JSON.stringify(c1Item)}）`)
  const s1Item = itemOf(full, 'entity', scene1)
  check(s1Item?.category === 'scene' && s1Item?.asset === null && s1Item?.variantCount === 0 && Array.isArray(s1Item?.episodes) && s1Item.episodes.length === 0, `无形象无关联的实体条目字段归空（实得 ${JSON.stringify(s1Item)}）`)
  const imgItem = itemOf(full, 'asset', img1.id)
  check(imgItem?.category === 'image' && imgItem?.summary === '角色定妆' && Array.isArray(imgItem?.aliases) && imgItem.aliases.length === 0 && imgItem?.variantCount === null && imgItem?.asset?.id === img1.id && JSON.stringify(imgItem?.episodes) === JSON.stringify([{ episodeId: ep1, number: 1, title: null }]), `资产条目回传提示词摘要与自身资产（实得 ${JSON.stringify(imgItem)}）`)

  // ---- 过滤与分面互不串扰 ----
  const f1 = await lib(`?category=image&episode=${ep1}`)
  check(f1.status === 200 && JSON.stringify(idsOf(f1.body)) === JSON.stringify([`asset:${img1.id}`]) && f1.body?.total === 1 && expectCats(f1.body, { character: 1, scene: 0, prop: 0, text: 1, image: 1, video: 0, audio: 0 }) && JSON.stringify(epCounts(f1.body)) === JSON.stringify([1, 0]), `类别+集联合过滤：列表收窄，类别分面忽略类别只看集+q，集分面忽略集只看类别+q（实得 ${JSON.stringify({ ids: idsOf(f1.body), cats: catCounts(f1.body), eps: epCounts(f1.body) })}）`)
  const f2 = await lib(`?episode=${ep1}`)
  check(f2.status === 200 && JSON.stringify(idsOf(f2.body)) === JSON.stringify([`entity:${char1}`, `asset:${img1.id}`, `asset:${txt1!.id}`]) && f2.body?.total === 3 && expectCats(f2.body, { character: 1, scene: 0, prop: 0, text: 1, image: 1, video: 0, audio: 0 }) && JSON.stringify(epCounts(f2.body)) === JSON.stringify([3, 2]), `按集过滤：仅列该集条目，集分面仍展示全量计数（实得 ${JSON.stringify({ ids: idsOf(f2.body), cats: catCounts(f2.body), eps: epCounts(f2.body) })}）`)
  const f3 = await lib(`?q=${encodeURIComponent('满满')}`)
  check(f3.status === 200 && JSON.stringify(idsOf(f3.body)) === JSON.stringify([`entity:${char1}`]) && f3.body?.total === 1 && expectCats(f3.body, { character: 1, scene: 0, prop: 0, text: 0, image: 0, video: 0, audio: 0 }) && JSON.stringify(epCounts(f3.body)) === JSON.stringify([1, 0]), `关键词命中别名（实得 ${JSON.stringify({ ids: idsOf(f3.body), cats: catCounts(f3.body), eps: epCounts(f3.body) })}）`)
  const f4 = await lib('?category=image')
  check(f4.status === 200 && JSON.stringify(idsOf(f4.body)) === JSON.stringify([`asset:${img1.id}`]) && f4.body?.total === 1 && expectCats(f4.body, { character: 2, scene: 1, prop: 1, text: 1, image: 1, video: 1, audio: 1 }) && JSON.stringify(epCounts(f4.body)) === JSON.stringify([1, 0]), `单类别过滤：类别分面仍为全量计数，集分面随类别收窄（实得 ${JSON.stringify({ ids: idsOf(f4.body), cats: catCounts(f4.body), eps: epCounts(f4.body) })}）`)
  const f5 = await lib(`?q=${encodeURIComponent('全局')}`)
  check(f5.status === 200 && JSON.stringify(idsOf(f5.body)) === JSON.stringify([`entity:${globalEntity}`]) && f5.body?.total === 1 && expectCats(f5.body, { character: 1, scene: 0, prop: 0, text: 0, image: 0, video: 0, audio: 0 }) && JSON.stringify(epCounts(f5.body)) === JSON.stringify([0, 0]), `关键词命中全局实体名（实得 ${JSON.stringify({ ids: idsOf(f5.body), cats: catCounts(f5.body), eps: epCounts(f5.body) })}）`)
  const f6 = await lib('?q=mist')
  check(f6.status === 200 && JSON.stringify(idsOf(f6.body)) === JSON.stringify([`asset:${vid1!.id}`]) && f6.body?.total === 1 && expectCats(f6.body, { character: 0, scene: 0, prop: 0, text: 0, image: 0, video: 1, audio: 0 }) && JSON.stringify(epCounts(f6.body)) === JSON.stringify([0, 1]), `关键词忽略大小写命中提示词摘要（实得 ${JSON.stringify({ ids: idsOf(f6.body), cats: catCounts(f6.body), eps: epCounts(f6.body) })}）`)
  const f7 = await lib(`?q=${encodeURIComponent('  青铜  ')}`)
  check(f7.status === 200 && JSON.stringify(idsOf(f7.body)) === JSON.stringify([`entity:${prop1}`]) && f7.body?.total === 1 && expectCats(f7.body, { character: 0, scene: 0, prop: 1, text: 0, image: 0, video: 0, audio: 0 }) && JSON.stringify(epCounts(f7.body)) === JSON.stringify([0, 1]), `关键词首尾空白裁剪后命中实体名（实得 ${JSON.stringify({ ids: idsOf(f7.body), cats: catCounts(f7.body), eps: epCounts(f7.body) })}）`)
  const f8 = await lib(`?episode=${ep2}`)
  check(f8.status === 200 && JSON.stringify(idsOf(f8.body)) === JSON.stringify([`entity:${prop1}`, `asset:${vid1!.id}`]) && f8.body?.total === 2 && expectCats(f8.body, { character: 0, scene: 0, prop: 1, text: 0, image: 0, video: 1, audio: 0 }) && JSON.stringify(epCounts(f8.body)) === JSON.stringify([3, 2]), `按第二集过滤（实得 ${JSON.stringify({ ids: idsOf(f8.body), cats: catCounts(f8.body), eps: epCounts(f8.body) })}）`)
  const f9 = await lib('?episode=999999')
  check(f9.status === 200 && Array.isArray(f9.body?.items) && f9.body.items.length === 0 && f9.body?.total === 0 && expectCats(f9.body, { character: 0, scene: 0, prop: 0, text: 0, image: 0, video: 0, audio: 0 }) && JSON.stringify(epCounts(f9.body)) === JSON.stringify([3, 2]), `无关联集过滤返回空列表且类别计数归零、集计数保持全量（实得 ${JSON.stringify({ cats: catCounts(f9.body), eps: epCounts(f9.body) })}）`)
  const f10 = await lib('?category=&episode=&page=&q=')
  check(f10.status === 200 && f10.body?.total === 8 && f10.body?.page === 1 && idsOf(f10.body).length === 8, `空串查询参数等同未传（实得 total=${f10.body?.total} page=${f10.body?.page}）`)
  const f11 = await lib('?page=2')
  check(f11.status === 200 && Array.isArray(f11.body?.items) && f11.body.items.length === 0 && f11.body?.total === 8 && f11.body?.page === 2 && f11.body?.pageSize === 50, `超出页范围返回空页且总数不变（实得 total=${f11.body?.total} page=${f11.body?.page}）`)

  const badCat = await lib('?category=foo')
  check(badCat.status === 400 && badCat.body?.error?.code === 'bad_category', `非法 category 拒 400 bad_category（实得 ${badCat.status}/${badCat.body?.error?.code ?? ''}）`)
  const badEp0 = await lib('?episode=0')
  const badEpA = await lib('?episode=abc')
  check(badEp0.status === 400 && badEp0.body?.error?.code === 'bad_episode' && badEpA.status === 400 && badEpA.body?.error?.code === 'bad_episode', `非正整数 episode 拒 400 bad_episode（实得 ${badEp0.status}/${badEpA.status}）`)
  const badPg0 = await lib('?page=0')
  const badPgA = await lib('?page=abc')
  check(badPg0.status === 400 && badPg0.body?.error?.code === 'bad_page' && badPgA.status === 400 && badPgA.body?.error?.code === 'bad_page', `非正整数 page 拒 400 bad_page（实得 ${badPg0.status}/${badPgA.status}）`)
  const missingProj = await jreq('GET', '/api/v1/projects/999999/assets-library')
  check(missingProj.status === 404 && missingProj.body?.error?.code === 'not_found', `不存在的项目资产库 → 404 not_found（实得 ${missingProj.status}/${missingProj.body?.error?.code ?? ''}）`)

  // ---- 批量导出：去重、打包、清单与跳过原因、归档登记、无副作用 ----
  const runCountBefore = (await db.select().from(pipelineRuns)).length
  const taskCountBefore = (await db.select().from(genTasks)).length
  const expR = await jreq('POST', `/api/v1/projects/${pid}/assets-library/export`, {
    items: [
      { kind: 'entity', id: char1 },
      { kind: 'asset', id: img1.id },
      { kind: 'entity', id: char1 },
      { kind: 'asset', id: 999999 },
      { kind: 'asset', id: otherAsset!.id },
      { kind: 'asset', id: deletedImg.id },
      { kind: 'entity', id: scene1 },
    ],
  })
  const exp = expR.body
  check(expR.status === 201 && Number.isInteger(Number(exp?.asset?.id)) && String(exp?.asset?.name ?? '').endsWith('.zip') && Number(exp?.asset?.size) > 0 && exp?.stats?.packed === 3 && exp?.stats?.skipped === 4, `批量导出返回归档资产与打包计数（实得 ${expR.status}/${JSON.stringify(exp?.stats)}）`)
  const archRow = (
    await db
      .select()
      .from(assets)
      .where(eq(assets.id, Number(exp?.asset?.id)))
  )[0]
  const archAbs = archRow?.relPath ? absPathOf(archRow.relPath) : ''
  check(archRow?.kind === 'archive' && archRow?.purpose === 'asset_library_export' && archRow?.projectId === pid && !!archRow?.relPath && existsSync(archAbs) && archRow?.fileSize === statSync(archAbs).size && JSON.stringify(JSON.parse(String(archRow?.params ?? 'null'))) === JSON.stringify({ itemCount: 6, fileCount: 3, skipped: 4 }), `导出归档登记为 archive 资产且参数字数一致（实得 kind=${archRow?.kind} purpose=${archRow?.purpose} params=${archRow?.params}）`)
  const zipEntries = existsSync(archAbs) ? unzipSync(readFileSync(archAbs)) : {}
  const zipNames = Object.keys(zipEntries)
  const nameImg = `asset-${img1.id}-林小满定妆照.png`
  const nameC1 = `entity-${char1}-林小满-${imgC1.id}-小满基准图.png`
  const nameC2 = `entity-${char1}-林小满-${imgC2.id}-小满微笑图.png`
  check(zipNames.length === 4 && zipNames.includes('manifest.json') && zipNames.includes(nameImg) && zipNames.includes(nameC1) && zipNames.includes(nameC2), `zip 条目含清单与三个打包文件（实得 ${JSON.stringify(zipNames)}）`)
  let manifest: any = null
  try {
    manifest = JSON.parse(new TextDecoder().decode(zipEntries['manifest.json']))
  } catch {
    manifest = null
  }
  check(manifest?.version === 1 && manifest?.project?.id === pid && Array.isArray(manifest?.files) && manifest.files.length === 3 && Array.isArray(manifest?.skipped) && manifest.skipped.length === 4, `manifest 版本/项目与条目计数正确（实得 ${JSON.stringify({ v: manifest?.version, p: manifest?.project, f: manifest?.files?.length, s: manifest?.skipped?.length })}）`)
  const fileEntries = (manifest?.files ?? []) as Array<Record<string, any>>
  const fileByName = (n: string): any => fileEntries.find((f) => f['name'] === n)
  const imgEntry = fileByName(nameImg)
  const c1Entry = fileByName(nameC1)
  const c2Entry = fileByName(nameC2)
  check(imgEntry?.kind === 'asset' && imgEntry?.id === img1.id && imgEntry?.assetId === img1.id && imgEntry?.prompt === '角色定妆' && Number(imgEntry?.size) > 0 && c1Entry?.kind === 'entity' && c1Entry?.id === char1 && c1Entry?.assetId === imgC1.id && c1Entry?.prompt === null && c2Entry?.kind === 'entity' && c2Entry?.id === char1 && c2Entry?.assetId === imgC2.id && c2Entry?.prompt === null, `manifest.files 逐条记入类型/来源 id/资产 id/提示词摘要/字节数（实得 ${JSON.stringify(fileEntries)}）`)
  const assetById = new Map<number, string>([
    [img1.id, img1.relPath ?? ''],
    [imgC1.id, imgC1.relPath ?? ''],
    [imgC2.id, imgC2.relPath ?? ''],
  ] as Array<[number, string]>)
  let bytesMatch = fileEntries.length === 3
  for (const f of fileEntries) {
    const rel = assetById.get(Number(f['assetId'])) ?? ''
    const src = rel ? readFileSync(absPathOf(rel)) : Buffer.alloc(0)
    const entry = zipEntries[String(f['name'])]
    if (!entry || !src.equals(Buffer.from(entry))) bytesMatch = false
  }
  check(bytesMatch && fileEntries.every((f) => Number(f['size']) > 0), 'zip 内文件字节与源资产文件逐字节一致')
  const skippedEntries = (manifest?.skipped ?? []) as Array<Record<string, any>>
  const findSkip = (pred: (s: Record<string, any>) => boolean): any => skippedEntries.find(pred)
  check(!!findSkip((s) => s['kind'] === 'asset' && s['id'] === 999999 && s['reason'] === '资产不存在或不属于该项目' && !('name' in s)) && !!findSkip((s) => s['kind'] === 'asset' && s['id'] === otherAsset!.id && s['reason'] === '资产不存在或不属于该项目' && !('name' in s)), `不存在的资产与他项目资产均按归属跳过且不带显示名（实得 ${JSON.stringify(skippedEntries)}）`)
  const skipDeleted = findSkip((s) => s['kind'] === 'asset' && s['id'] === deletedImg.id)
  check(skipDeleted?.assetId === deletedImg.id && skipDeleted?.name === `asset-${deletedImg.id}-已删图` && skipDeleted?.reason === '资产已删除', `已删资产按显示名登记跳过原因（实得 ${JSON.stringify(skipDeleted)}）`)
  const skipScene = findSkip((s) => s['kind'] === 'entity' && s['id'] === scene1)
  check(skipScene?.name === '旧码头' && skipScene?.reason === '实体无参考资产' && !('assetId' in skipScene), `无参考资产实体按实体名登记跳过原因（实得 ${JSON.stringify(skipScene)}）`)
  const runCountAfter = (await db.select().from(pipelineRuns)).length
  const taskCountAfter = (await db.select().from(genTasks)).length
  check(runCountAfter === runCountBefore && taskCountAfter === taskCountBefore, `导出不产生流水线运行或生成任务（运行 ${runCountBefore}→${runCountAfter} / 任务 ${taskCountBefore}→${taskCountAfter}）`)
  const afterArch = await lib()
  check(afterArch.status === 200 && afterArch.body?.total === 8, `导出归档资产不进入资产库列表（实得 total=${afterArch.body?.total}）`)

  // ---- 边界项目：扁平回退、全禁用、无本地文件 ----
  const imgF1 = await mkFileAsset(pid2, '回退参考图')
  const imgLoose = await ctx.mkLooseAsset(pid2, '无文件图')
  const entFallback = await ctx.mkEntity('回退参考实体', pid2)
  const refFbR = await jreq('POST', `/api/v1/entities/${entFallback}/references`, { assetId: imgF1.id, role: 'base' })
  const refFb = Number(refFbR.body?.id)
  const disFbR = await jreq('PATCH', `/api/v1/entity-references/${refFb}`, { enabled: false })
  check(refFbR.status === 201 && disFbR.status === 200, `回退实体形象登记与停用（实得 ${refFbR.status}/${disFbR.status}）`)
  await db
    .update(characters)
    .set({ refAssetIds: JSON.stringify([imgF1.id]), updatedAt: T0 })
    .where(eq(characters.id, entFallback))

  const entAllDisabled = await ctx.mkEntity('全禁用实体', pid2)
  const refDisR = await jreq('POST', `/api/v1/entities/${entAllDisabled}/references`, { assetId: imgF1.id, role: 'base' })
  const disAllR = await jreq('PATCH', `/api/v1/entity-references/${Number(refDisR.body?.id)}`, { enabled: false })
  check(refDisR.status === 201 && disAllR.status === 200, `全禁用实体形象登记与停用（实得 ${refDisR.status}/${disAllR.status}）`)

  const entNoFile = await ctx.mkEntity('无文件实体', pid2)
  const refNoFileR = await jreq('POST', `/api/v1/entities/${entNoFile}/references`, { assetId: imgLoose.id, role: 'base' })
  check(refNoFileR.status === 201, `无文件实体形象登记（实得 ${refNoFileR.status}）`)

  const exp2R = await jreq('POST', `/api/v1/projects/${pid2}/assets-library/export`, {
    items: [
      { kind: 'entity', id: entFallback },
      { kind: 'entity', id: entAllDisabled },
      { kind: 'entity', id: entNoFile },
    ],
  })
  const exp2 = exp2R.body
  check(exp2R.status === 201 && exp2?.stats?.packed === 1 && exp2?.stats?.skipped === 2, `边界导出：仅扁平回退实体打包（实得 ${exp2R.status}/${JSON.stringify(exp2?.stats)}）`)
  const arch2Row = (
    await db
      .select()
      .from(assets)
      .where(eq(assets.id, Number(exp2?.asset?.id)))
  )[0]
  const arch2Abs = arch2Row?.relPath ? absPathOf(arch2Row.relPath) : ''
  const zip2Entries = existsSync(arch2Abs) ? unzipSync(readFileSync(arch2Abs)) : {}
  let manifest2: any = null
  try {
    manifest2 = JSON.parse(new TextDecoder().decode(zip2Entries['manifest.json']))
  } catch {
    manifest2 = null
  }
  const m2Skipped = (manifest2?.skipped ?? []) as Array<Record<string, any>>
  const skipAllDis = m2Skipped.find((s) => s['kind'] === 'entity' && s['id'] === entAllDisabled)
  const skipNoFile = m2Skipped.find((s) => s['kind'] === 'entity' && s['id'] === entNoFile)
  check(manifest2?.files?.length === 1 && manifest2.files[0]?.kind === 'entity' && manifest2.files[0]?.id === entFallback && manifest2.files[0]?.assetId === imgF1.id && manifest2.files[0]?.name === `entity-${entFallback}-回退参考实体-${imgF1.id}-回退参考图.png`, `停用形象后回退扁平参考资产完成打包（实得 ${JSON.stringify(manifest2?.files)}）`)
  check(skipAllDis?.name === '全禁用实体' && skipAllDis?.reason === '实体无参考资产' && !('assetId' in skipAllDis), `形象全部停用且无回退时跳过为实体无参考资产（实得 ${JSON.stringify(skipAllDis)}）`)
  check(skipNoFile?.assetId === imgLoose.id && skipNoFile?.name === `entity-${entNoFile}-无文件实体-${imgLoose.id}-无文件图` && skipNoFile?.reason === '资产无本地文件', `参考资产无本地文件时按显示名登记跳过原因（实得 ${JSON.stringify(skipNoFile)}）`)

  // ---- 导出入参拒 ----
  const badBodies: Array<[Record<string, unknown>, string]> = [
    [{}, '缺 items'],
    [{ items: [] }, '空 items'],
    [{ items: [{ kind: 'foo', id: 1 }] }, '非法 kind'],
    [{ items: [{ kind: 'asset', id: 0 }] }, '非正整数 id'],
  ]
  for (const [body, tip] of badBodies) {
    const r = await jreq('POST', `/api/v1/projects/${pid}/assets-library/export`, body)
    check(r.status === 400 && r.body?.error?.code === 'bad_items', `${tip} → 400 bad_items（实得 ${r.status}/${r.body?.error?.code ?? ''}）`)
  }
  const rawBad = await app.request(`/api/v1/projects/${pid}/assets-library/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not-json',
  })
  const rawBadBody: any = await rawBad.json().catch(() => null)
  check(rawBad.status === 400 && rawBadBody?.error?.code === 'bad_json', `请求体非合法 JSON → 400 bad_json（实得 ${rawBad.status}/${rawBadBody?.error?.code ?? ''}）`)
  const missingExp = await jreq('POST', '/api/v1/projects/999999/assets-library/export', { items: [{ kind: 'asset', id: img1.id }] })
  check(missingExp.status === 404 && missingExp.body?.error?.code === 'not_found', `不存在的项目导出 → 404 not_found（实得 ${missingExp.status}/${missingExp.body?.error?.code ?? ''}）`)

  if (baselineGlobalIds.length > 0) await db.update(characters).set({ projectId: null }).where(inArray(characters.id, baselineGlobalIds))
  check(getEgress() === 0, 'library 节全程零出网')
}
