/**
 * 画布重构数据面探针（关联表 / 形象节点 / 项目钉住写闸 / 读模型 / 资产库 / 集计数 / 画幅继承 / 分镜阶段读模型 / 剪辑阶段合成与导出）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m81.ts [--section=schema|links|variant|settings|execute|readmodel|library|episodes|aspect|storyboard|edit]
 *
 * 隔离策略：isolatedEnv('m81', bridge templates) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零计费：全程挂 fetch 记录桩并断言出网次数为 0。
 *
 * 断言面：
 *  - schema：episode_links 表列与两条索引（唯一约束 + 项目集索引）由迁移真实落库；
 *    画幅单一真源枚举被合成配置 / 创作契约共用；multi_aspect 与派生入口按新枚举校验；
 *  - links ：真实路由 POST/DELETE /api/v1/episode-links——实体 / 资产关联、重复幂等、
 *    全局实体放行、跨项目与已删资产拒绝、非法形态 400、解除关联计数；
 *  - variant：真实路由创建 variant 节点（合法 / 跨项目 / 缺失 / 错配拒）、默认标题、
 *    全局实体放行；读模型回填 variant 信息与资产、实体卡与形象卡无自动边、资产删除后 readiness 降级；
 *    跨画布复制（同项目原样引用 / 跨项目实体与形象级联重映射）；
 *  - settings：项目创建与 PATCH 对所有画幅枚举放行并回读；非法画幅 / 非正整数风格 id 拒 400 bad_settings；
 *    模板 defaults 只共享分组字段闸门、不误收项目顶层键；
 *  - execute：画布执行经 run 基座、动态模板与步骤映射、变体与依赖边、端口矩阵、跳过与失败收敛；
 *  - readmodel：画布读模型新字段（项目钉住 / 节点统计 / 实体形象分层 / 采纳优先产物 / 运行摘要 /
 *    集统计与集过滤含分组祖先链裁剪、空集与非法集参数）；
 *  - library：资产库聚合读（7 类固定分面、类别与集分面互不串扰、关键词大小写与首尾空白、
 *    分页与非法参数、批量导出 zip 清单与跳过原因、归档登记、导出无执行副作用）；
 *  - episodes：项目集列表节点计数（引用目标推导归属集、采纳优先产物、形象指向资产、
 *    跨画布累计、回收站画布不计、无剧空列表与项目缺失）；
 *  - aspect：画幅继承（节点显式优先于项目钉住、项目钉住变更传导到任务准备参数、不落任务、
 *    视频执行实际下发 ratio 与节点画幅一致）；
 *  - storyboard：分镜阶段读模型（集最新运行优先、缺分镜工作台步骤时回退本集最新可用运行、
 *    无运行集；工作台步骤筛选与镜头板版本 / 选中 / 失败任务 / 不可返修步骤；角色与场景缩略真源；
 *    结构编辑写回后产出步骤指向与镜头板读回同步）；
 *  - edit ：剪辑阶段合成能力（集 → 含合成步骤的 run 定位、合成配置读写与校验与清除、
 *    镜头板新鲜度与结构编辑、剪辑工程交换探测与导出、重新合成安全门被拒不落写）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { writeFileSync } from 'node:fs'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'
import type { M81ProbeCtx } from './probes/m81/ctx'

const { cleanup: envCleanup } = isolatedEnv('m81', { bridge: ['templates'] })

const SECTIONS = ['schema', 'links', 'variant', 'settings', 'execute', 'readmodel', 'library', 'episodes', 'aspect', 'storyboard', 'edit'] as const

async function main(): Promise<void> {
  const origFetch = globalThis.fetch
  let egress = 0
  globalThis.fetch = async () => {
    egress += 1
    return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), {
      status: 599,
      headers: { 'content-type': 'application/json' },
    })
  }

  try {
    const { db, initDb, sqlite } = await import('../src/db')
    const { createLogger } = await import('../src/logger')
    const { app } = await import('../src/app')
    const { assets, characters, episodeLinks } = await import('../src/db/schema')
    const { and, eq } = await import('drizzle-orm')
    const { ensureProjectDirs, registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
    const log = createLogger('probe-m81')
    const checker: Checker = makeChecker(log)
    const check = checker.check
    await initDb()
    const jreq = makeJreq(app)
    const T0 = 1_700_000_000_000

    const mkProject = async (name: string, settings?: Record<string, unknown>) => {
      const body: Record<string, unknown> = { name, template_key: 'mengbao-episode' }
      if (settings !== undefined) body['settings'] = settings
      return jreq('POST', '/api/v1/projects', body)
    }
    const pidOf = async (name: string): Promise<number> => {
      const r = await mkProject(name)
      if (r.status !== 201 || !r.body?.project?.id) throw new Error(`夹具项目创建失败：${JSON.stringify(r.body)}`)
      return Number(r.body.project.id)
    }
    const mkEntity = async (name: string, projectId: number | null) => {
      const body: Record<string, unknown> = { kind: 'character', name }
      if (projectId !== null) body['project_id'] = projectId
      const r = await jreq('POST', '/api/v1/entities', body)
      if (r.status !== 201 || !r.body?.entity?.id) throw new Error(`夹具实体创建失败：${JSON.stringify(r.body)}`)
      return Number(r.body.entity.id)
    }
    const mkFileAsset = async (projectId: number, name: string) => {
      ensureProjectDirs(projectId)
      const relPath = relPathOf(projectId, 'reference', `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.png`)
      writeFileSync(absPathOf(relPath), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      return registerAsset(projectId, {
        name,
        kind: 'image',
        purpose: 'reference',
        relPath,
        mime: 'image/png',
        ext: 'png',
      })
    }
    const mkLooseAsset = async (projectId: number, name: string) => (await db.insert(assets).values({ projectId, kind: 'image', name, purpose: 'reference', createdAt: T0, updatedAt: T0 }).returning())[0]!
    const errOf = async (fn: () => Promise<unknown>): Promise<unknown> => {
      try {
        await fn()
        return null
      } catch (err) {
        return err
      }
    }

    // ================= schema：迁移与单一真源 =================
    const schema = async (): Promise<void> => {
      const cols = ((await sqlite.execute("PRAGMA table_info('episode_links')")).rows as unknown as Array<{ name: string }>).map((r) => r.name)
      for (const c of ['id', 'project_id', 'episode_id', 'target_kind', 'target_id', 'created_at']) {
        check(cols.includes(c), `episode_links 迁移已落库含列 ${c}（实得 ${cols.join(',')}）`)
      }
      const indexes = (await sqlite.execute("PRAGMA index_list('episode_links')")).rows as unknown as Array<{ name: string; unique: number }>
      const uniq = indexes.find((r) => r.name === 'idx_episode_links_target')
      const proj = indexes.find((r) => r.name === 'idx_episode_links_project_episode')
      check(!!uniq && uniq.unique === 1, 'episode_links 三元组唯一索引存在（unique=1）')
      check(!!proj && proj.unique === 0, 'episode_links (project_id, episode_id) 普通索引存在')

      const ar = await import('../src/services/aspect-ratios')
      const cc = await import('../src/services/compose-config')
      const contract = await import('../src/services/creation-chat/contract')
      check(ar.ASPECT_RATIOS.length === 7 && ar.ASPECT_RATIOS.includes('21:9') && ar.ASPECT_RATIOS.includes('4:3') && ar.ASPECT_RATIOS.includes('3:4'), '画幅单一真源含 7 项并覆盖合并后的新增比例')
      check(cc.ASPECTS === ar.ASPECT_RATIOS, '合成配置 ASPECTS 与画幅单一真源同一常量（非第二份枚举）')
      check(contract.CREATION_ASPECTS === ar.ASPECT_RATIOS, '创作契约 CREATION_ASPECTS 与画幅单一真源同一常量')
      check(ar.isAspectRatio('21:9') && ar.isAspectRatio('4:3') && ar.isAspectRatio('3:4') && !ar.isAspectRatio('2:1') && !ar.isAspectRatio(16), '画幅判定按单一真源收放（2:1 与数字均非法）')

      const merged = cc.normalizeMultiAspect({ enabled: true, aspects: ['21:9', '4:3', '3:4', '4:3'] })
      check(JSON.stringify(merged.aspects) === JSON.stringify(['21:9', '4:3', '3:4']), 'multi_aspect 接受合并后的新增枚举并去重保序')
      const badMulti = await errOf(async () => cc.normalizeMultiAspect({ enabled: true, aspects: ['2:1'] }))
      check(badMulti instanceof Error && /非法画幅/.test(String(badMulti)), 'multi_aspect 仍拒绝枚举外画幅')
      const read = cc.readMultiAspect({ multi_aspect: { enabled: true, aspects: ['21:9', 'bad', '4:3'], strategy: 'pad' } } as never)
      check(JSON.stringify(read?.aspects) === JSON.stringify(['21:9', '4:3']) && read?.strategy === 'pad', 'readMultiAspect 脏数据过滤按新枚举放行合法项')

      const { deriveAspect } = await import('../src/services/aspect-derive')
      const badDerive = await errOf(() => deriveAspect(999999, '2:1'))
      check(badDerive instanceof Error && (badDerive as { code?: string }).code === 'bad_aspect', 'deriveAspect 拒绝枚举外画幅（bad_aspect）')
      const passDerive = await errOf(() => deriveAspect(999999, '21:9'))
      check(passDerive instanceof Error && (passDerive as { code?: string }).code === 'not_found', 'deriveAspect 对新枚举放行到运行存在性检查（不为 bad_aspect）')
      check(egress === 0, 'schema 节全程零出网')
    }

    // ================= links：真实路由的关联写读 =================
    const links = async (): Promise<void> => {
      const pidA = await pidOf('画布关联探针A')
      const pidB = await pidOf('画布关联探针B')
      const ser = await jreq('POST', `/api/v1/projects/${pidA}/series`, { name: '关联短剧', total_episodes: 2 })
      const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
      check(ser.status === 201 && eps.length === 2, `夹具剧集建立（实得 ${ser.status}/${eps.length}）`)
      const ep1 = Number(eps.find((e) => e.number === 1)?.id)
      const ep2 = Number(eps.find((e) => e.number === 2)?.id)

      const entA = await mkEntity('关联角色甲', pidA)
      const entB = await mkEntity('关联角色乙', pidB)
      const entGlobal = await mkEntity('关联全局角色', null)
      const assetA = await mkLooseAsset(pidA, '关联资产甲')
      const assetB = await mkLooseAsset(pidB, '关联资产乙')
      const assetDeleted = await mkLooseAsset(pidA, '关联已删资产')
      await db.update(assets).set({ deletedAt: T0 }).where(eq(assets.id, assetDeleted.id))

      const linkEntity = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: entA })
      check(linkEntity.status === 201 && linkEntity.body?.link?.projectId === pidA && linkEntity.body?.link?.episodeId === ep1 && linkEntity.body?.link?.targetKind === 'entity' && linkEntity.body?.link?.targetId === entA, `实体关联集 1 → 201 且 projectId 由集派生（实得 ${linkEntity.status}）`)
      const linkEntityAgain = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: entA })
      check(linkEntityAgain.status === 200 && linkEntityAgain.body?.link?.id === linkEntity.body?.link?.id, '重复关联幂等：200 返回同一行')
      let dupErr: unknown = null
      try {
        await db.insert(episodeLinks).values({ projectId: pidA, episodeId: ep1, targetKind: 'entity', targetId: entA, createdAt: T0 })
      } catch (e) {
        dupErr = e
      }
      check(dupErr !== null, 'episode_links 严格三元组唯一约束生效（直插重复被拒）')

      const linkGlobal = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: entGlobal })
      check(linkGlobal.status === 201 && linkGlobal.body?.link?.projectId === pidA, '全局实体（project_id NULL）可关联任意项目的集')
      const linkAsset = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'asset', target_id: assetA.id })
      check(linkAsset.status === 201 && linkAsset.body?.link?.targetKind === 'asset' && linkAsset.body?.link?.targetId === assetA.id, '同项目资产关联集 1 → 201')
      const linkOtherEp = await jreq('POST', '/api/v1/episode-links', { episode_id: ep2, target_kind: 'entity', target_id: entA })
      check(linkOtherEp.status === 201 && linkOtherEp.body?.link?.episodeId === ep2 && linkOtherEp.body?.link?.id !== linkEntity.body?.link?.id, '同一实体可出现在另一集（三元组不同新建一行）')

      const crossEntity = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: entB })
      check(crossEntity.status === 400 && crossEntity.body?.error?.code === 'bad_target', `跨项目实体关联 → 400 bad_target（实得 ${crossEntity.status}/${crossEntity.body?.error?.code ?? ''}）`)
      const crossAsset = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'asset', target_id: assetB.id })
      check(crossAsset.status === 400 && crossAsset.body?.error?.code === 'bad_target', '跨项目资产关联 → 400 bad_target')
      const deletedAsset = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'asset', target_id: assetDeleted.id })
      check(deletedAsset.status === 404 && deletedAsset.body?.error?.code === 'not_found', '软删资产不视为可关联目标 → 404 not_found')
      const missingEntity = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: 999999 })
      check(missingEntity.status === 404 && missingEntity.body?.error?.code === 'not_found', '不存在的实体 → 404 not_found')
      const badKind = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'shot', target_id: entA })
      check(badKind.status === 400 && badKind.body?.error?.code === 'bad_kind', '非法 target_kind → 400 bad_kind')
      const badEpisode = await jreq('POST', '/api/v1/episode-links', { episode_id: 999999, target_kind: 'entity', target_id: entA })
      check(badEpisode.status === 404 && badEpisode.body?.error?.code === 'not_found', '不存在的集 → 404 not_found')
      const badId = await jreq('POST', '/api/v1/episode-links', { episode_id: ep1, target_kind: 'entity', target_id: 0 })
      check(badId.status === 400 && badId.body?.error?.code === 'bad_id', '非法 target_id（0）→ 400 bad_id')

      const del = await jreq('DELETE', `/api/v1/episode-links?episode_id=${ep1}&target_kind=entity&target_id=${entA}`)
      check(del.status === 200 && del.body?.ok === true && del.body?.removed === 1, 'DELETE 精确解除三元组 → removed=1')
      const gone = await db
        .select()
        .from(episodeLinks)
        .where(and(eq(episodeLinks.episodeId, ep1), eq(episodeLinks.targetKind, 'entity'), eq(episodeLinks.targetId, entA)))
      check(gone.length === 0, '解除后三元组行已从库中移除')
      const delAgain = await jreq('DELETE', `/api/v1/episode-links?episode_id=${ep1}&target_kind=entity&target_id=${entA}`)
      check(delAgain.status === 200 && delAgain.body?.removed === 0, '重复解除幂等 → removed=0')
      const delBadKind = await jreq('DELETE', `/api/v1/episode-links?episode_id=${ep1}&target_kind=shot&target_id=${entA}`)
      check(delBadKind.status === 400 && delBadKind.body?.error?.code === 'bad_kind', 'DELETE 非法 kind → 400 bad_kind')

      // 未触碰的其它关联行仍在（ep2 实体 + 资产 + 全局实体）
      const remain = await db.select().from(episodeLinks).where(eq(episodeLinks.episodeId, ep1))
      check(remain.some((l) => l.targetKind === 'asset' && l.targetId === assetA.id) && remain.some((l) => l.targetKind === 'entity' && l.targetId === entGlobal), '解除只按精确三元组生效，其它关联行保留')
      check(egress === 0, 'links 节全程零出网')
    }

    // ================= variant：节点创建、读模型与跨项目复制 =================
    const variant = async (): Promise<void> => {
      const pid = await pidOf('画布形象探针')
      const pidOther = await pidOf('画布形象探针其它项目')
      const canvasRes = await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '形象画布' })
      check(canvasRes.status === 201 && Boolean(canvasRes.body?.canvas?.id), '夹具画布建立')
      const cid = Number(canvasRes.body.canvas.id)
      const cidOther = Number((await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '同项目目标画布' })).body.canvas.id)

      const ent = await mkEntity('形象探针角色', pid)
      const entOther = await mkEntity('形象探针他项目角色', pidOther)
      const entGlobal = await mkEntity('形象探针全局角色', null)
      const img1 = await mkFileAsset(pid, '形象一参考图')
      const img2 = await mkFileAsset(pid, '形象二参考图')
      const imgOther = await mkFileAsset(pidOther, '他项目参考图')
      const globalAsset = await mkLooseAsset(0, '全局池参考图')

      const ref1Res = await jreq('POST', `/api/v1/entities/${ent}/references`, { assetId: img1.id, role: 'base' })
      check(ref1Res.status === 201 && Number.isInteger(ref1Res.body?.id), `实体基准参考登记成功（实得 ${ref1Res.status}）`)
      const ref1Id = Number(ref1Res.body.id)
      const ref2Id = Number((await jreq('POST', `/api/v1/entities/${ent}/references`, { assetId: img2.id, role: 'base' })).body.id)
      const refOtherId = Number((await jreq('POST', `/api/v1/entities/${entOther}/references`, { assetId: imgOther.id, role: 'base' })).body.id)
      const refGlobalId = Number((await jreq('POST', `/api/v1/entities/${entGlobal}/references`, { assetId: globalAsset.id, role: 'base' })).body.id)
      check(Number.isInteger(ref2Id) && Number.isInteger(refOtherId) && Number.isInteger(refGlobalId), '夹具形象登记行就位（同实体第二张 / 他项目 / 全局）')

      const vRes = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: ent, referenceId: ref1Id, x: 12, y: 34 })
      check(vRes.status === 201 && vRes.body?.node?.kind === 'variant', `真实路由创建 variant 节点 → 201（实得 ${vRes.status}）`)
      const variantId = Number(vRes.body.node.id)
      const vSpec = JSON.parse(String(vRes.body.node.spec ?? '{}')) as { entityId?: number; referenceId?: number }
      check(vSpec.entityId === ent && vSpec.referenceId === ref1Id, 'variant 节点 spec 落库为 { entityId, referenceId }')
      check(vRes.body.node.title === `形象探针角色 形象 #${ref1Id}`, `缺省标题为实体名 + 形象登记号（实得「${String(vRes.body.node.title)}」）`)
      const vTitled = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: ent, referenceId: ref2Id, x: 80, y: 34, title: '自定义形象' })
      check(vTitled.status === 201 && vTitled.body?.node?.title === '自定义形象', '显式标题覆盖缺省标题')
      const vGlobal = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: entGlobal, referenceId: refGlobalId, x: 150, y: 34 })
      check(vGlobal.status === 201 && vGlobal.body?.node?.kind === 'variant', '全局实体 + 全局素材池形象的 variant 节点放行')

      const rejCross = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: entOther, referenceId: refOtherId, x: 0, y: 0 })
      check(rejCross.status === 400 && String(rejCross.body?.error?.message ?? '').includes('实体不属于该项目'), '跨项目实体建 variant → 400（拒绝消息点明项目归属）')
      const rejMissingEnt = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: 999999, referenceId: ref1Id, x: 0, y: 0 })
      check(rejMissingEnt.status === 400 && String(rejMissingEnt.body?.error?.message ?? '').includes('不存在'), '实体不存在 → 400')
      const rejMissingRef = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: ent, referenceId: 999999, x: 0, y: 0 })
      check(rejMissingRef.status === 400 && String(rejMissingRef.body?.error?.message ?? '').includes('不存在'), '形象登记不存在 → 400')
      const rejMismatch = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: ent, referenceId: refOtherId, x: 0, y: 0 })
      check(rejMismatch.status === 400 && String(rejMismatch.body?.error?.message ?? '').includes('形象不属于该实体'), '形象不属于指定实体 → 400')
      const rejBadShape = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'variant', entityId: 0, referenceId: ref1Id, x: 0, y: 0 })
      check(rejBadShape.status === 400, 'entityId 非正整数 → 400（spec 形态校验）')

      const entNodeRes = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'entity', entityId: ent, x: 0, y: 0 })
      check(entNodeRes.status === 201 && entNodeRes.body?.node?.kind === 'entity', '同实体 entity 聚合卡可同时存在')
      const entNodeId = Number(entNodeRes.body.node.id)

      const docRes = await jreq('GET', `/api/v1/canvases/${cid}`)
      const doc = docRes.body as { nodes: Array<Record<string, any>>; edges: Array<{ from: number; to: number; port: string }> }
      const vNode = doc.nodes.find((n) => n['id'] === variantId)
      check(docRes.status === 200 && !!vNode, 'GET 画布文档含 variant 节点')
      check(vNode?.['variant']?.entityId === ent && vNode?.['variant']?.referenceId === ref1Id && vNode?.['variant']?.role === 'base' && vNode?.['variant']?.enabled === true, 'variant 读模型回填实体 id / 登记 id / role / enabled')
      check(vNode?.['variant']?.asset?.id === img1.id && vNode?.['assetId'] === img1.id && vNode?.['asset']?.id === img1.id, 'variant 读模型回填形象资产（asset 与 assetId 一致）')
      check(vNode?.['readiness']?.ready === true && Array.isArray(vNode?.['readiness']?.problems) && vNode['readiness'].problems.length === 0, '完整 variant 节点 readiness.ready=true 且无问题项')
      check(vNode?.['specError'] === null, 'variant 节点 specError 为空')
      const linked = doc.edges.some((e) => (e.from === entNodeId && e.to === variantId) || (e.from === variantId && e.to === entNodeId))
      check(!linked, '实体卡与形象卡之间不落自动边（从属关系由 entity_references 派生）')

      // 资产软删后读模型降级
      await db.update(assets).set({ deletedAt: Date.now() }).where(eq(assets.id, img1.id))
      const docDeleted = (await jreq('GET', `/api/v1/canvases/${cid}`)).body as { nodes: Array<Record<string, any>> }
      const vDel = docDeleted.nodes.find((n) => n['id'] === variantId)
      check(vDel?.['readiness']?.ready === false && (vDel?.['readiness']?.problems ?? []).some((p: string) => p.includes('形象资产不存在或已删除')), '形象资产被删后 variant 节点 readiness 降级并给出问题项')
      check(vDel?.['variant']?.asset === null && vDel?.['assetId'] === null, '资产被删后 variant 读模型不再回填资产')
      await db.update(assets).set({ deletedAt: null }).where(eq(assets.id, img1.id))

      // 同项目复制：原样引用
      const copySame = await jreq('POST', `/api/v1/canvases/${cid}/nodes/copy-to`, { targetCanvasId: cidOther, ids: [variantId] })
      const sameNode = (copySame.body?.nodes ?? [])[0] as Record<string, any> | undefined
      const sameSpec = JSON.parse(String(sameNode?.spec ?? '{}')) as { entityId?: number; referenceId?: number }
      check(copySame.status === 201 && sameNode?.kind === 'variant' && sameSpec.entityId === ent && sameSpec.referenceId === ref1Id && (copySame.body?.skipped ?? []).length === 0, '同项目复制 variant：spec 原样引用（零级联）')

      // 跨项目复制：实体 + 形象登记 + 资产级联重映射
      const pid3 = await pidOf('画布形象探针目标项目')
      const cid3 = Number((await jreq('POST', `/api/v1/projects/${pid3}/canvases`, { name: '跨项目目标画布' })).body.canvas.id)
      const copyCross = await jreq('POST', `/api/v1/canvases/${cid}/nodes/copy-to`, { targetCanvasId: cid3, ids: [variantId] })
      const crossNode = (copyCross.body?.nodes ?? [])[0] as Record<string, any> | undefined
      const crossSpec = JSON.parse(String(crossNode?.spec ?? '{}')) as { entityId?: number; referenceId?: number }
      check(copyCross.status === 201 && crossNode?.kind === 'variant' && (copyCross.body?.skipped ?? []).length === 0, `跨项目复制 variant 未跳过（实得 ${copyCross.status}）`)
      check(!!crossSpec.entityId && crossSpec.entityId !== ent && !!crossSpec.referenceId && crossSpec.referenceId !== ref1Id, '跨项目复制重写 spec：实体 id 与形象登记 id 均换为目标域新行')
      check(Number(copyCross.body?.assetsCopied) >= 1, '跨项目复制实体级联拷贝参考资产')

      const doc3 = (await jreq('GET', `/api/v1/canvases/${cid3}`)).body as { nodes: Array<Record<string, any>> }
      const v3 = doc3.nodes.find((n) => n['id'] === Number(crossNode?.id))
      check(v3?.['readiness']?.ready === true && v3?.['variant']?.entityId === crossSpec.entityId && v3?.['variant']?.referenceId === crossSpec.referenceId, '跨项目副本 variant 读模型自洽（readiness 通过且映射同行）')
      check(v3?.['variant']?.asset?.id != null && v3?.['variant']?.asset?.id !== img1.id, '跨项目副本 variant 指向新拷贝资产（非源项目资产）')
      const newEntId = Number(crossSpec.entityId)
      const newRefs = (await jreq('GET', `/api/v1/entities/${newEntId}/references`)).body as { refs?: Array<{ id: number }> }
      check(
        (newRefs.refs ?? []).some((r) => r.id === crossSpec.referenceId),
        '副本实体名下确实登记了映射后的新形象行',
      )
      const newEntRow = (await db.select().from(characters).where(eq(characters.id, newEntId)))[0]
      check(newEntRow?.projectId === pid3, '副本实体归属目标项目')
      check(egress === 0, 'variant 节全程零出网')
    }

    // ================= settings：项目钉住写侧闸门 =================
    const settings = async (): Promise<void> => {
      const badCreate = await mkProject('画幅闸探针-创建拒', { video: { aspect_ratio: '2:1' } })
      check(badCreate.status === 400 && badCreate.body?.error?.code === 'bad_settings' && String(badCreate.body?.error?.message ?? '').includes('settings.video.aspect_ratio'), `创建项目非法画幅 → 400 bad_settings 指名字段（实得 ${badCreate.status}/${badCreate.body?.error?.code ?? ''}）`)
      const goodCreate = await mkProject('画幅闸探针', { video: { aspect_ratio: '21:9' }, style_preset_ids: [1, 2] })
      check(goodCreate.status === 201, '创建项目携带新增画幅与风格多选 id 数组放行')
      const pid = Number(goodCreate.body.project.id)
      const readSettings = async (): Promise<Record<string, any>> => {
        const r = await jreq('GET', `/api/v1/projects/${pid}`)
        return (r.body?.project?.settings ?? {}) as Record<string, any>
      }
      const s0 = await readSettings()
      check(s0['video']?.aspect_ratio === '21:9' && JSON.stringify(s0['style_preset_ids']) === JSON.stringify([1, 2]), 'GET 项目读回钉住值（21:9 + 风格数组）')

      const { ASPECT_RATIOS } = await import('../src/services/aspect-ratios')
      let allAccepted = true
      for (const a of ASPECT_RATIOS) {
        const r = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { video: { aspect_ratio: a } } })
        const s = await readSettings()
        if (r.status !== 200 || s['video']?.aspect_ratio !== a) allAccepted = false
      }
      check(allAccepted, `PATCH 对全部 ${ASPECT_RATIOS.length} 个画幅枚举逐一放行并原样回读`)

      const badCases: Array<[Record<string, unknown>, string]> = [
        [{ video: { aspect_ratio: '2:1' } }, '枚举外画幅 2:1'],
        [{ video: { aspect_ratio: 16 } }, '画幅非字符串'],
        [{ style_preset_ids: '1' }, '风格 id 非数组'],
        [{ style_preset_ids: [0] }, '风格 id 含 0'],
        [{ style_preset_ids: [1.5] }, '风格 id 含小数'],
        [{ style_preset_ids: ['1'] }, '风格 id 含字符串'],
        [{ style_preset_id: 0 }, '旧单值风格 id 为 0'],
        [{ style_preset_id: '3' }, '旧单值风格 id 为字符串'],
      ]
      for (const [bad, tip] of badCases) {
        const r = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: bad })
        check(r.status === 400 && r.body?.error?.code === 'bad_settings', `${tip} → 400 bad_settings（实得 ${r.status}/${r.body?.error?.code ?? ''}）`)
      }
      const untouched = await readSettings()
      check(untouched['video']?.aspect_ratio === ASPECT_RATIOS[ASPECT_RATIOS.length - 1], '被拒写入不改动既有 settings（仍保持上一合法值）')

      const patchIds = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { style_preset_ids: [3, 1] } })
      const sIds = await readSettings()
      check(patchIds.status === 200 && JSON.stringify(sIds['style_preset_ids']) === JSON.stringify([3, 1]), '风格多选 id 数组 PATCH 放行并回读')
      const patchSingle = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { style_preset_id: 3 } })
      check(patchSingle.status === 200, '旧单值 style_preset_id 正整数仍兼容放行')
      const patchBlank = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { video: { aspect_ratio: '  ' } } })
      check(patchBlank.status === 200, '空字符串画幅按未设置放行（向后兼容既有 settings 空字段）')
      const patchNullIds = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { style_preset_ids: null } })
      check(patchNullIds.status === 200, 'style_preset_ids 显式 null 放行（清除语义）')

      const { validateSettingsBlock, validateProjectSettings } = await import('../src/services/project-settings')
      const tmplErrs = validateSettingsBlock({ style_preset_ids: 'bad', video: { aspect_ratio: '2:1' } }, 'defaults')
      check(tmplErrs.some((e) => e.includes('defaults.video.aspect_ratio')) && !tmplErrs.some((e) => e.includes('style_preset_ids')), '模板 defaults 共享画幅闸门，但项目顶层风格键不误收')
      const projErrs = validateProjectSettings({ style_preset_ids: 'bad' })
      check(
        projErrs.some((e) => e.includes('settings.style_preset_ids')),
        '项目设置校验器单独拦项目顶层风格 id 形态',
      )
      check(egress === 0, 'settings 节全程零出网')
    }

    // ================= execute：画布执行经 run 基座 =================
    const execute = async (): Promise<void> => {
      const { runExecute } = await import('./probes/m81/execute')
      await runExecute({ check, jreq, db, pidOf, mkLooseAsset, T0, getEgress: () => egress })
    }

    const runners: Record<string, () => Promise<void>> = { schema, links, variant, settings, execute }
    const probeCtx: M81ProbeCtx = { check, jreq, app, db, pidOf, mkProject, mkEntity, mkFileAsset, mkLooseAsset, T0, getEgress: () => egress }
    const readmodel = async (): Promise<void> => {
      const { runReadmodel } = await import('./probes/m81/readmodel')
      await runReadmodel(probeCtx)
    }
    const library = async (): Promise<void> => {
      const { runLibrary } = await import('./probes/m81/library')
      await runLibrary(probeCtx)
    }
    const episodes = async (): Promise<void> => {
      const { runEpisodes } = await import('./probes/m81/episodes')
      await runEpisodes(probeCtx)
    }
    const aspect = async (): Promise<void> => {
      const { runAspect } = await import('./probes/m81/aspect')
      await runAspect(probeCtx)
    }
    const storyboard = async (): Promise<void> => {
      const { runStoryboard } = await import('./probes/m81/storyboard')
      await runStoryboard(probeCtx)
    }
    const edit = async (): Promise<void> => {
      const { runEdit } = await import('./probes/m81/edit')
      await runEdit(probeCtx)
    }
    Object.assign(runners, { readmodel, library, episodes, aspect, storyboard, edit })
    await runSections({ log, title: 'M81', checker, sections: SECTIONS, runners, cleanup: envCleanup })
  } finally {
    globalThis.fetch = origFetch
  }
}

void main()
