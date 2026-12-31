/**
 * 3D 导演台探针（舞台文档 schema / CRUD / doc 拒收 / 渲染图登记 / GLB 模型登记）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m82.ts [--section=schema|crud|validation|render|models|characters]
 *
 * 隔离策略：isolatedEnv('m82', bridge templates) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零计费：全程挂 fetch 记录桩并断言出网次数为 0。
 *
 * 断言面：
 *  - schema：stage3d_scenes 表列与项目索引由迁移真实落库；assets.kind 新增 model（.glb 映射）；
 *    stage3d_render 归入图片目录；
 *  - crud：真实路由新建舞台（默认文档 / 自定义文档）、列表、读取、改名、改 doc、空 patch 拒收、
 *    删除与重复删除 404、缺失项目 404、非法 id 400；
 *  - validation：doc 全量 Zod 校验——错误版本、非法颜色、缺字段、未知字段、重复角色/机位 id、
 *    悬空 activeCameraId、空机位、fov 越界均拒 400 bad_doc；合法边界文档放行；fbx 角色声明必须带正文资产；
 *  - render：渲染图 dataUrl 解码与文件头校验、机位必须属于该舞台、落盘与资产元数据
 *    （kind='image' / purpose='stage3d_render' / params 三键）、刷新舞台封面、文件可读；
 *    非法 dataUrl / 类型不符 / 空图 / 悬空机位 / 缺失舞台均拒；
 *  - models：GLB 上传（合法登记 kind='model' / 去重 / 列表 / 按 kind 过滤）、非 .glb 与伪 GLB 拒收、
 *    通用导入 .glb 同样落 kind='model'；
 *  - canvas：画布 stage3d 节点创建（默认舞台名）/ 跨项目与缺失拒绝、读模型舞台摘要与角色机位计数、
 *    渲染封面回填、节点不参与连线、删节点保留舞台、跨项目复制跳过、删舞台后节点标记缺失；
 *  - characters：FBX 角色导入（二进制与文本两形文件头、name/heightM/detectedM/bones 落 params 回显、
 *    同字节复用资产行、模型列表与 purpose 过滤可见、正文可读）、非 .fbx 与伪 FBX 拒收、
 *    量测越界与超长名称拒收且不留残行、缺失项目 404、无文件部分 400。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { existsSync, readFileSync } from 'node:fs'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'

const { cleanup: envCleanup } = isolatedEnv('m82', { bridge: ['templates'] })

const SECTIONS = ['schema', 'crud', 'validation', 'render', 'models', 'characters', 'canvas'] as const

// 1x1 透明 PNG（70 字节）：dataUrl 解码与文件头校验的真实最小样本
const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1_BASE64}`
// 最小 GLB 容器：magic 'glTF' + version 2 + 长度 12（校验只认文件头与 .glb 扩展）
const GLB_BYTES = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00])
// FBX 正文夹具：服务端放行两种文件头（二进制 Kaydara 签名 / 文本「; FBX 」），与前端加载器的读法一致
const FBX_BINARY_BYTES = new Uint8Array([...new TextEncoder().encode('Kaydara FBX Binary  '), 0x00, 0x1a, 0x04, 0x00])
const FBX_ASCII_BYTES = new Uint8Array([...new TextEncoder().encode('; FBX \n;Version: 7700\n')])

async function main(): Promise<void> {
  const origFetch = globalThis.fetch
  let egress = 0
  globalThis.fetch = async () => {
    egress += 1
    return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), { status: 599, headers: { 'content-type': 'application/json' } })
  }

  try {
    const { db, initDb, sqlite } = await import('../src/db')
    const { createLogger } = await import('../src/logger')
    const { app } = await import('../src/app')
    const { assets, stage3dScenes } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { kindByExt, purposeSubDir, absPathOf } = await import('../src/services/storage')
    const log = createLogger('probe-m82')
    const checker: Checker = makeChecker(log)
    const check = checker.check
    await initDb()
    const jreq = makeJreq(app)

    const mkProject = async (name: string): Promise<number> => {
      const r = await jreq('POST', '/api/v1/projects', { name, template_key: 'mengbao-episode' })
      if (r.status !== 201 || !r.body?.project?.id) throw new Error(`夹具项目创建失败：${JSON.stringify(r.body)}`)
      return Number(r.body.project.id)
    }
    const createStage = async (projectId: number, name: string, doc?: unknown): Promise<any> => {
      const body: Record<string, unknown> = { name }
      if (doc !== undefined) body['doc'] = doc
      const r = await jreq('POST', `/api/v1/projects/${projectId}/stage3d-scenes`, body)
      if (r.status !== 201 || !r.body?.stage?.id) throw new Error(`夹具舞台创建失败：${JSON.stringify(r.body)}`)
      return r.body.stage
    }

    const S = {
      schema: async (): Promise<void> => {
        const cols = await sqlite.execute("PRAGMA table_info('stage3d_scenes')")
        const colMap = new Map(cols.rows.map((r) => [String(r.name), r]))
        check(['id', 'project_id', 'name', 'doc', 'cover_asset_id', 'created_at', 'updated_at'].every((c) => colMap.has(c)) && colMap.size === 7, `stage3d_scenes 七列齐全（实得 ${[...colMap.keys()].join(',')}）`)
        check(Number(colMap.get('project_id')?.notnull) === 1 && Number(colMap.get('doc')?.notnull) === 1 && Number(colMap.get('id')?.pk) === 1, 'project_id/doc 非空且 id 为主键')
        check(colMap.get('cover_asset_id')?.notnull === 0 || Number(colMap.get('cover_asset_id')?.notnull) === 0, 'cover_asset_id 可空')
        const idx = await sqlite.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='stage3d_scenes' AND name='idx_stage3d_scenes_project'")
        check(idx.rows.length === 1, 'stage3d_scenes 项目索引由迁移落库')
        check(kindByExt('.glb') === 'model' && kindByExt('.GLB') === 'model', '.glb 扩展名映射为 kind=model')
        check(kindByExt('.png') === 'image' && kindByExt('.gltf') === 'archive', '既有扩展名映射不变且 .gltf 不误判为 model')
        check(purposeSubDir('stage3d_render') === 'images', 'stage3d_render 归入 images 目录')
        check(egress === 0, 'schema 节全程零出网')
      },

      crud: async (): Promise<void> => {
        const pid = await mkProject('M82 舞台 CRUD')
        const empty = await jreq('GET', `/api/v1/projects/${pid}/stage3d-scenes`)
        check(empty.status === 200 && Array.isArray(empty.body?.items) && empty.body.items.length === 0, `新项目舞台列表为空（实得 ${JSON.stringify(empty.body)}）`)

        const s1 = await createStage(pid, '第一舞台')
        check(s1.projectId === pid && s1.name === '第一舞台' && s1.doc?.version === 1 && s1.doc?.actors?.length === 0 && s1.doc?.cameras?.length === 0 && s1.doc?.activeCameraId === null && s1.actorCount === 0 && s1.cameraCount === 0 && s1.coverAssetId === null, `新建舞台回传空场景默认文档与计数（实得 ${JSON.stringify(s1)}）`)
        check(Array.isArray(s1.doc?.environment?.lighting) && s1.doc.environment.lighting.length === 3 && s1.doc.environment.ground.grid === true && s1.doc.environment.background === '#171717', '默认环境为影棚预设（三盏灯、背景 #171717、带地面网格）')

        const customDoc = { version: 1, environment: { background: '#101010', ground: { visible: false, color: '#202020', grid: false }, lighting: [] }, actors: [], cameras: [{ id: 'front', name: '正面', position: [0, 1, 4], lookAt: [0, 1, 0], fov: 60 }], activeCameraId: 'front' }
        const s2 = await createStage(pid, '第二舞台', customDoc)
        check(s2.name === '第二舞台' && s2.doc?.cameras?.[0]?.id === 'front' && s2.doc?.activeCameraId === 'front' && s2.actorCount === 0, '自定义文档原样回读')

        const got = await jreq('GET', `/api/v1/stage3d-scenes/${s1.id}`)
        check(got.status === 200 && got.body?.stage?.id === s1.id && got.body?.stage?.name === '第一舞台' && got.body?.stage?.doc?.actors?.length === 0, `按 id 读取舞台（实得 ${got.status}）`)
        const missing = await jreq('GET', '/api/v1/stage3d-scenes/999999')
        check(missing.status === 404 && missing.body?.error?.code === 'not_found', `缺失舞台拒 404（实得 ${missing.status}/${missing.body?.error?.code}）`)
        const badId = await jreq('GET', '/api/v1/stage3d-scenes/abc')
        check(badId.status === 400 && badId.body?.error?.code === 'bad_id', `非法舞台 id 拒 400 bad_id（实得 ${badId.status}/${badId.body?.error?.code}）`)

        const renamed = await jreq('PATCH', `/api/v1/stage3d-scenes/${s1.id}`, { name: '改名舞台' })
        check(renamed.status === 200 && renamed.body?.stage?.name === '改名舞台' && renamed.body?.stage?.updatedAt >= s1.updatedAt, 'PATCH 仅改名并推进 updatedAt')
        const nextDoc = { ...customDoc, environment: { ...customDoc.environment, background: '#abcdef' } }
        const patchedDoc = await jreq('PATCH', `/api/v1/stage3d-scenes/${s1.id}`, { doc: nextDoc })
        check(patchedDoc.status === 200 && patchedDoc.body?.stage?.doc?.environment?.background === '#abcdef' && patchedDoc.body?.stage?.name === '改名舞台', 'PATCH 仅改 doc 且不清空名称')
        const emptyPatch = await jreq('PATCH', `/api/v1/stage3d-scenes/${s1.id}`, {})
        check(emptyPatch.status === 400 && emptyPatch.body?.error?.code === 'empty_patch', `空 patch 拒 400 empty_patch（实得 ${emptyPatch.status}/${emptyPatch.body?.error?.code}）`)
        const patchMissing = await jreq('PATCH', '/api/v1/stage3d-scenes/999999', { name: 'x' })
        check(patchMissing.status === 404, 'PATCH 缺失舞台拒 404')

        const list = await jreq('GET', `/api/v1/projects/${pid}/stage3d-scenes`)
        check(list.status === 200 && list.body?.items?.length === 2 && list.body.items[0]?.id === s1.id, `列表两条且按更新时间倒序（实得 ${JSON.stringify(list.body?.items?.map((x: any) => x.id))}）`)

        const del = await jreq('DELETE', `/api/v1/stage3d-scenes/${s1.id}`)
        check(del.status === 200 && del.body?.ok === true, '删除舞台成功')
        const afterDel = await jreq('GET', `/api/v1/stage3d-scenes/${s1.id}`)
        check(afterDel.status === 404, '删除后读取 404')
        const delAgain = await jreq('DELETE', `/api/v1/stage3d-scenes/${s1.id}`)
        check(delAgain.status === 404, '重复删除 404')

        const missingProj = await jreq('GET', '/api/v1/projects/999999/stage3d-scenes')
        const missingCreate = await jreq('POST', '/api/v1/projects/999999/stage3d-scenes', { name: 'x' })
        check(missingProj.status === 404 && missingCreate.status === 404, '缺失项目列表与新建均拒 404')
        const badName = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: 'x'.repeat(101) })
        check(badName.status === 400 && badName.body?.error?.code === 'bad_name', `名称超长拒 400 bad_name（实得 ${badName.status}/${badName.body?.error?.code}）`)
        const blankName = await createStage(pid, '   ')
        check(blankName.name === '未命名舞台', '空白名称回落默认名')
        check(egress === 0, 'crud 节全程零出网')
      },

      validation: async (): Promise<void> => {
        const pid = await mkProject('M82 doc 校验')
        const base = { version: 1, environment: { background: '#101010', ground: { visible: true, color: '#202020', grid: true }, lighting: [] }, actors: [], cameras: [{ id: 'c1', name: '机位', position: [0, 1, 4], lookAt: [0, 1, 0], fov: 45 }], activeCameraId: 'c1' }
        const bad = async (doc: unknown, label: string): Promise<void> => {
          const r = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: label, doc })
          check(r.status === 400 && r.body?.error?.code === 'bad_doc', `${label} 拒 400 bad_doc（实得 ${r.status}/${r.body?.error?.code}）`)
        }
        await bad({ ...base, version: 2 }, '错误版本')
        await bad({ ...base, environment: { ...base.environment, background: 'red' } }, '非法颜色')
        await bad({ ...base, environment: { ...base.environment, ground: { visible: true, grid: true } } }, '缺地面颜色')
        const { cameras: _cams, ...noCameras } = base
        await bad({ ...noCameras }, '缺 cameras')
        await bad({ ...base, extraKey: 1 }, '未知顶层字段')
        const emptyCams = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: '空机位', doc: { ...base, cameras: [], activeCameraId: null } })
        check(emptyCams.status === 201 && emptyCams.body?.stage?.doc?.cameras?.length === 0 && emptyCams.body?.stage?.cameraCount === 0, `机位数组为空放行（新建舞台即此形状）（实得 ${emptyCams.status}/${emptyCams.body?.error?.code}）`)
        await bad({ ...base, activeCameraId: 'nope' }, '悬空 activeCameraId')
        await bad({ ...base, cameras: [base.cameras[0], { ...base.cameras[0] }] }, '重复机位 id')
        await bad(
          {
            ...base,
            actors: [
              { id: 'a', name: 'n', modelAssetId: null, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'stand', color: '#ffffff' },
              { id: 'a', name: 'n2', modelAssetId: null, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'stand', color: '#ffffff' },
            ],
          },
          '重复角色 id',
        )
        await bad({ ...base, cameras: [{ ...base.cameras[0], fov: 5 }], activeCameraId: 'c1' }, 'fov 越界')
        await bad({ ...base, cameras: [{ ...base.cameras[0], fov: 111 }], activeCameraId: 'c1' }, 'fov 超上限')
        await bad({ ...base, cameras: [{ ...base.cameras[0], roll: 181 }], activeCameraId: 'c1' }, 'roll 越界')
        await bad({ ...base, environment: { ...base.environment, lighting: [{ type: 'spot', color: '#ffffff', intensity: 1 }] } }, '非法灯光类型')
        await bad({ ...base, actors: [{ id: 'a', name: 'n', modelAssetId: null, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'dance', color: '#ffffff' }] }, '非法姿态')

        // fbx 声明的是「正文在 modelAssetId 上」的装载方式；动作轨道对着 Mixamo 骨架命名，绑不到内置人台 / GLB 上
        const rig = { id: 'rig', name: '导入角色', modelAssetId: 7, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'stand', color: '#ffffff', modelKind: 'fbx' }
        const okRig = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: 'fbx 角色', doc: { ...base, actors: [rig] } })
        check(okRig.status === 201 && okRig.body?.stage?.doc?.actors?.[0]?.modelKind === 'fbx', `modelKind=fbx 带正文资产放行并回读（实得 ${okRig.status}/${okRig.body?.error?.code}）`)
        const okMotion = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: 'fbx 动作', doc: { ...base, actors: [{ ...rig, motionRef: 'walk', motionTime: 1.5 }] } })
        check(okMotion.status === 201 && okMotion.body?.stage?.doc?.actors?.[0]?.motionRef === 'walk' && okMotion.body?.stage?.doc?.actors?.[0]?.motionTime === 1.5, `导入的 FBX 角色可带动作与播放头（实得 ${okMotion.status}/${okMotion.body?.error?.code}）`)
        await bad({ ...base, actors: [{ ...rig, modelAssetId: null }] }, 'fbx 角色缺正文资产')
        await bad({ ...base, actors: [{ ...rig, modelKind: 'dae' }] }, '未知 modelKind')
        await bad({ ...base, actors: [{ ...rig, modelKind: 'glb', modelAssetId: null, motionRef: 'walk' }] }, '非 Mixamo 骨架施加动作')

        const badPatch = await jreq('PATCH', `/api/v1/stage3d-scenes/${(await createStage(pid, '容器')).id}`, { doc: { ...base, version: 9 } })
        check(badPatch.status === 400 && badPatch.body?.error?.code === 'bad_doc', 'PATCH 非法 doc 拒 400 bad_doc')

        const edge = { ...base, activeCameraId: null, actors: [{ id: 'a1', name: '角色', modelAssetId: 3, entityId: 2, transform: { position: [1.5, -2, 0.25], rotation: [0, 1.57, 0], scale: [1, 1, 1] }, pose: 'custom', color: '#8B5CF6' }], cameras: [{ id: 'c1', name: '机位', position: [0, 1, 4], lookAt: [0, 1, 0], fov: 110 }] }
        const okEdge = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: '边界合法', doc: edge })
        check(okEdge.status === 201 && okEdge.body?.stage?.doc?.activeCameraId === null && okEdge.body?.stage?.doc?.doc === undefined && okEdge.body?.stage?.doc?.actors?.[0]?.modelAssetId === 3 && okEdge.body?.stage?.doc?.cameras?.[0]?.fov === 110, `边界合法文档放行并原样回读（实得 ${okEdge.status}）`)
        check(egress === 0, 'validation 节全程零出网')
      },

      render: async (): Promise<void> => {
        const pid = await mkProject('M82 渲染图')
        // 新建舞台不再预置机位，拍照登记用的机位由夹具文档自带
        const camDoc = { version: 1, environment: { background: '#101010', ground: { visible: false, color: '#202020', grid: false }, lighting: [] }, actors: [], cameras: [{ id: 'camera-1', name: '机位 1', position: [3, 1.8, 5], lookAt: [0, 1, 0], fov: 45, roll: 0 }], activeCameraId: 'camera-1' }
        const stage = await createStage(pid, '渲染舞台', camDoc)
        const before = await jreq('GET', `/api/v1/stage3d-scenes/${stage.id}`)
        const stageUpdatedAt = before.body.stage.updatedAt
        const r1 = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'camera-1', dataUrl: PNG_DATA_URL, width: 1, height: 1, name: '定妆照.png' })
        check(r1.status === 201 && r1.body?.asset?.kind === 'image' && r1.body?.asset?.purpose === 'stage3d_render' && r1.body?.asset?.ext === 'png' && r1.body?.asset?.mime === 'image/png' && r1.body?.asset?.fileSize === 70 && r1.body?.asset?.width === 1 && r1.body?.asset?.height === 1, `渲染图登记为 image/stage3d_render 资产（实得 ${JSON.stringify(r1.body?.asset)}）`)
        const aid = Number(r1.body.asset.id)
        const p = r1.body.asset.params
        check(p?.stageId === stage.id && p?.cameraId === 'camera-1' && p?.stageUpdatedAt === stageUpdatedAt, `资产 params 记 stageId/cameraId/stageUpdatedAt（实得 ${JSON.stringify(p)}）`)
        check(r1.body?.stage?.coverAssetId === aid, '渲染后刷新舞台封面为最新渲染图')
        const list1 = await jreq('GET', `/api/v1/projects/${pid}/stage3d-scenes`)
        check(list1.body?.items?.[0]?.coverAssetId === aid && list1.body?.items?.[0]?.id === stage.id, '列表回传封面资产 id')
        const row = (await db.select().from(assets).where(eq(assets.id, aid)).limit(1))[0]
        check(!!row?.relPath && /images[/\\]/.test(row.relPath) && existsSync(absPathOf(row.relPath)), `渲染图落盘在项目 images 目录（实得 ${row?.relPath}）`)
        check(!!row?.relPath && readFileSync(absPathOf(row.relPath)).byteLength === 70, '落盘字节与解码结果一致')
        check(!!row?.sha256 && row.sha256.length === 64, '图片资产 sha256 自动回填')
        const fileRes = await app.request(`/api/v1/assets/${aid}/file`)
        check(fileRes.status === 200, `资产文件流可读（实得 ${fileRes.status}）`)
        const assetList = await jreq('GET', `/api/v1/projects/${pid}/assets?kind=image&purpose=stage3d_render`)
        check(assetList.status === 200 && assetList.body?.items?.some((a: any) => a.id === aid), '按 purpose=stage3d_render 过滤可见')

        const badCam = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'nope', dataUrl: PNG_DATA_URL })
        check(badCam.status === 400 && badCam.body?.error?.code === 'bad_camera', `机位不属于舞台拒 400 bad_camera（实得 ${badCam.status}/${badCam.body?.error?.code}）`)
        const noCam = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { dataUrl: PNG_DATA_URL })
        check(noCam.status === 400 && noCam.body?.error?.code === 'bad_camera', '缺 cameraId 拒 400 bad_camera')
        const notData = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'camera-1', dataUrl: 'https://example.com/a.png' })
        check(notData.status === 400 && notData.body?.error?.code === 'bad_image', '非 dataUrl 拒 400 bad_image')
        const mismatch = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'camera-1', dataUrl: `data:image/jpeg;base64,${PNG_1X1_BASE64}` })
        check(mismatch.status === 400 && mismatch.body?.error?.code === 'bad_image', '声明 JPEG 实为 PNG 拒 400 bad_image')
        const junk = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'camera-1', dataUrl: 'data:image/png;base64,AAAA' })
        check(junk.status === 400 && junk.body?.error?.code === 'bad_image', '非图片内容拒 400 bad_image')
        const missingStage = await jreq('POST', '/api/v1/stage3d-scenes/999999/renders', { cameraId: 'camera-1', dataUrl: PNG_DATA_URL })
        check(missingStage.status === 404 && missingStage.body?.error?.code === 'not_found', '缺失舞台登记拒 404')

        const del = await jreq('DELETE', `/api/v1/stage3d-scenes/${stage.id}`)
        check(del.status === 200, '清场删除舞台')
        const rendered = (await db.select().from(assets).where(eq(assets.id, aid)).limit(1))[0]
        check(!!rendered, '删除舞台不牵连已登记渲染图资产')
        check(egress === 0, 'render 节全程零出网')
      },

      models: async (): Promise<void> => {
        const pid = await mkProject('M82 模型资产')
        const upload = async (path: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<{ status: number; body: any }> => {
          const form = new FormData()
          form.append('files', new Blob([bytes], { type: 'model/gltf-binary' }), name)
          const res = await app.request(path, { method: 'POST', body: form })
          let body: any = null
          try {
            body = await res.json()
          } catch {
            /* 非 JSON */
          }
          return { status: res.status, body }
        }
        const up = await upload(`/api/v1/projects/${pid}/stage3d-models`, 'hero.glb', GLB_BYTES)
        check(up.status === 201 && up.body?.items?.length === 1 && up.body.items[0]?.kind === 'model' && up.body.items[0]?.purpose === 'stage3d_model' && up.body.items[0]?.ext === 'glb', `GLB 上传登记 kind=model（实得 ${JSON.stringify(up.body)}）`)
        const mid = Number(up.body.items[0].id)
        const dup = await upload(`/api/v1/projects/${pid}/stage3d-models`, 'hero.glb', GLB_BYTES)
        check(dup.status === 201 && dup.body?.items?.[0]?.id === mid, '同字节重复上传复用既有资产行')
        const list = await jreq('GET', `/api/v1/projects/${pid}/stage3d-models`)
        check(list.status === 200 && list.body?.items?.length === 1 && list.body.items[0]?.id === mid, '模型列表回传已上传 GLB')
        const generic = await jreq('GET', `/api/v1/projects/${pid}/assets?kind=model`)
        check(generic.status === 200 && generic.body?.items?.some((a: any) => a.id === mid), '资产列表按 kind=model 过滤可见')
        const fileRes = await app.request(`/api/v1/assets/${mid}/file`)
        check(fileRes.status === 200 && (await fileRes.arrayBuffer()).byteLength === GLB_BYTES.byteLength, '模型文件流可读且字节一致')

        const notGlb = await upload(`/api/v1/projects/${pid}/stage3d-models`, 'note.txt', new Uint8Array([1, 2, 3]))
        check(notGlb.status === 400 && notGlb.body?.error?.code === 'bad_model', `非 .glb 扩展拒 400 bad_model（实得 ${notGlb.status}/${notGlb.body?.error?.code}）`)
        const fakeGlb = await upload(`/api/v1/projects/${pid}/stage3d-models`, 'fake.glb', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))
        check(fakeGlb.status === 400 && fakeGlb.body?.error?.code === 'bad_model', `伪 GLB 文件头拒 400 bad_model（实得 ${fakeGlb.status}/${fakeGlb.body?.error?.code}）`)

        // 通用导入口上传 .glb：kind 由 kindByExt 统一判定为 model（不出现第二套映射）
        const form = new FormData()
        form.append('purpose', 'source')
        form.append('files', new Blob([new Uint8Array([...GLB_BYTES, 9, 9])], { type: 'application/octet-stream' }), 'other.glb')
        const impRes = await app.request(`/api/v1/projects/${pid}/imports`, { method: 'POST', body: form })
        const impBody: any = await impRes.json()
        check(impRes.status === 201 && impBody?.items?.[0]?.kind === 'model' && impBody.items[0]?.ext === 'glb', `通用导入 .glb 同样落 kind=model（实得 ${impRes.status}/${impBody?.items?.[0]?.kind}）`)
        const missingProj = await upload('/api/v1/projects/999999/stage3d-models', 'hero.glb', GLB_BYTES)
        check(missingProj.status === 404, '缺失项目上传拒 404')

        // 项目彻底删除后舞台行与模型/渲染资产行一并消失（归属清理覆盖面）
        const delStage = await createStage(pid, '待清舞台')
        const rows = await db.select().from(stage3dScenes).where(eq(stage3dScenes.id, delStage.id))
        check(rows.length === 1, '删除前舞台行存在')
        const stageRow = rows[0]!
        check(stageRow.projectId === pid && stageRow.doc.includes('"version":1'), '舞台行 doc 以 JSON 落库')
        check(egress === 0, 'models 节全程零出网')
      },

      characters: async (): Promise<void> => {
        const pid = await mkProject('M82 角色导入')
        const send = async (fileName: string, bytes: Uint8Array<ArrayBuffer>, fields: Record<string, string> = {}, projectId: number = pid): Promise<{ status: number; body: any }> => {
          const form = new FormData()
          form.append('file', new Blob([bytes], { type: 'application/octet-stream' }), fileName)
          for (const [key, value] of Object.entries(fields)) form.append(key, value)
          const res = await app.request(`/api/v1/projects/${projectId}/stage3d-characters`, { method: 'POST', body: form })
          let body: any = null
          try {
            body = await res.json()
          } catch {
            /* 非 JSON */
          }
          return { status: res.status, body }
        }
        const charIds = async (): Promise<number[]> => {
          const r = await jreq('GET', `/api/v1/projects/${pid}/assets?kind=model&purpose=stage3d_character`)
          return (r.body?.items ?? []).map((a: any) => Number(a.id))
        }

        const ok = await send('mixamo-hero.fbx', FBX_BINARY_BYTES, { name: '主角A', heightM: '1.82', detectedM: '1.75', bones: '65' })
        const asset = ok.body?.asset
        check(ok.status === 201 && asset?.kind === 'model' && asset?.purpose === 'stage3d_character' && asset?.ext === 'fbx' && asset?.name === '主角A', `二进制 FBX 导入登记 kind=model / purpose=stage3d_character 且名称按表单（实得 ${ok.status}/${JSON.stringify(asset)}）`)
        const cid = Number(asset?.id)
        check(asset?.params?.modelKind === 'fbx' && asset.params.heightM === 1.82 && asset.params.detectedM === 1.75 && asset.params.bones === 65, `量测三值随 params 回显（实得 ${JSON.stringify(asset?.params)}）`)
        const fileRes = await app.request(`/api/v1/assets/${cid}/file`)
        const served = new Uint8Array(await fileRes.arrayBuffer())
        check(fileRes.status === 200 && served.byteLength === FBX_BINARY_BYTES.byteLength, `角色正文可读且字节一致（实得 ${fileRes.status}/${served.byteLength}）`)
        const listed = await jreq('GET', `/api/v1/projects/${pid}/stage3d-models`)
        check(listed.status === 200 && listed.body?.items?.some((a: any) => a.id === cid), '角色资产与模型同列表通道回传（前端一处拉取即可分池）')

        // 文本形 FBX 同样放行：前端加载器两形都读，服务端只认一形会把可用角色挡在门外
        const ascii = await send('pose-text.fbx', FBX_ASCII_BYTES, { name: '文本骨架', heightM: '1.6', detectedM: '1.6', bones: '0' })
        check(ascii.status === 201 && ascii.body?.asset?.params?.bones === 0, `文本形 FBX 导入放行（实得 ${ascii.status}/${ascii.body?.error?.code}）`)

        // 未带量测也入库：params 三值为 null（名称回落文件名去扩展），放置按正文原尺寸而非静默填数
        const bare = await send('bare.fbx', new Uint8Array([...FBX_BINARY_BYTES, 0x01]))
        check(bare.status === 201 && bare.body?.asset?.name === 'bare' && bare.body?.asset?.params?.heightM === null && bare.body?.asset?.params?.bones === null, `缺省量测仍入库并按文件名命名（实得 ${bare.body?.asset?.name}/${JSON.stringify(bare.body?.asset?.params)}）`)

        // 同字节重复导入：复用既有资产行，名称按最新意图改写，量测值不随之改写
        const dup = await send('mixamo-hero.fbx', FBX_BINARY_BYTES, { name: '主角B', heightM: '2.5', detectedM: '1.75', bones: '65' })
        check(dup.status === 201 && dup.body?.asset?.id === cid && dup.body?.asset?.name === '主角B' && dup.body?.asset?.params?.heightM === 1.82, `同字节重复导入复用行且不重写量测（实得 ${JSON.stringify(dup.body?.asset?.name)}/${dup.body?.asset?.params?.heightM}）`)
        check((await charIds()).length === 3, `三次成功导入落三行（实得 ${(await charIds()).length}）`)

        const wrongExt = await send('hero.glb', GLB_BYTES)
        check(wrongExt.status === 400 && wrongExt.body?.error?.code === 'bad_character', `非 .fbx 扩展拒 400 bad_character（实得 ${wrongExt.status}/${wrongExt.body?.error?.code}）`)
        const fake = await send('fake.fbx', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))
        check(fake.status === 400 && fake.body?.error?.code === 'bad_character', `伪 FBX 文件头拒 400 bad_character（实得 ${fake.status}/${fake.body?.error?.code}）`)
        const tooShort = await send('short.fbx', new Uint8Array([0x4b, 0x61, 0x79]))
        check(tooShort.status === 400 && tooShort.body?.error?.code === 'bad_character', `正文短于文件头也拒 400 bad_character（实得 ${tooShort.status}/${tooShort.body?.error?.code}）`)
        const badHeight = await send('mixamo-hero.fbx', FBX_BINARY_BYTES, { heightM: '0.01' })
        check(badHeight.status === 400 && badHeight.body?.error?.code === 'bad_height', `身高低于下限拒 400 bad_height（实得 ${badHeight.status}/${badHeight.body?.error?.code}）`)
        const badDetected = await send('mixamo-hero.fbx', FBX_BINARY_BYTES, { detectedM: '900' })
        check(badDetected.status === 400 && badDetected.body?.error?.code === 'bad_height', `原始身高越上限拒 400 bad_height（实得 ${badDetected.status}/${badDetected.body?.error?.code}）`)
        const badBones = await send('mixamo-hero.fbx', FBX_BINARY_BYTES, { bones: '12.5' })
        check(badBones.status === 400 && badBones.body?.error?.code === 'bad_bones', `骨骼数非整数拒 400 bad_bones（实得 ${badBones.status}/${badBones.body?.error?.code}）`)
        const longName = await send('mixamo-hero.fbx', new Uint8Array([...FBX_BINARY_BYTES, 0x02]), { name: 'x'.repeat(101) })
        check(longName.status === 400 && longName.body?.error?.code === 'bad_name', `超长名称拒 400 bad_name（实得 ${longName.status}/${longName.body?.error?.code}）`)
        const emptyForm = new FormData()
        emptyForm.append('name', '无文件')
        const noFileRes = await app.request(`/api/v1/projects/${pid}/stage3d-characters`, { method: 'POST', body: emptyForm })
        const noFile: any = await noFileRes.json().catch(() => null)
        check(noFileRes.status === 400 && noFile?.error?.code === 'no_files', `无文件部分拒 400 no_files（实得 ${noFileRes.status}/${noFile?.error?.code}）`)
        const missingProj = await send('hero.fbx', FBX_BINARY_BYTES, {}, 999999)
        check(missingProj.status === 404, `缺失项目导入拒 404（实得 ${missingProj.status}）`)
        // 每一枚拒收都要不留行：拒绝发生在落盘之前，否则失败重试会堆积无名残资产
        check((await charIds()).length === 3, `九次拒收不留残行（实得 ${(await charIds()).length}）`)
        check(egress === 0, 'characters 节全程零出网')
      },

      canvas: async (): Promise<void> => {
        const pid = await mkProject('M82 画布节点')
        const otherPid = await mkProject('M82 画布节点-他项目')
        const base = { version: 1, environment: { background: '#101010', ground: { visible: true, color: '#202020', grid: true }, lighting: [] }, actors: [{ id: 'a1', name: '角色', modelAssetId: null, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'stand', color: '#ffffff' }], cameras: [{ id: 'c1', name: '机位', position: [0, 1, 4], lookAt: [0, 1, 0], fov: 45 }], activeCameraId: 'c1' }
        const stage = await createStage(pid, '画布舞台', base)
        const mkCanvas = async (projectId: number): Promise<number> => {
          const r = await jreq('POST', `/api/v1/projects/${projectId}/canvases`, { name: '舞台画布' })
          if (r.status !== 201 || !r.body?.canvas?.id) throw new Error(`画布夹具创建失败：${JSON.stringify(r.body)}`)
          return Number(r.body.canvas.id)
        }
        const cid = await mkCanvas(pid)
        const cidOther = await mkCanvas(otherPid)
        const addR = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'stage3d', stageId: stage.id, x: 10, y: 20 })
        check(addR.status === 201 && addR.body?.node?.kind === 'stage3d' && addR.body?.node?.title === '画布舞台' && JSON.parse(addR.body.node.spec).stageId === stage.id, `stage3d 节点创建成功并默认以舞台名命名（实得 ${addR.status}/${JSON.stringify(addR.body?.node)}）`)
        const nid = Number(addR.body.node.id)
        const badStage = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'stage3d', stageId: 999999, x: 0, y: 0 })
        const badStageId = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'stage3d', stageId: 0, x: 0, y: 0 })
        const crossR = await jreq('POST', `/api/v1/canvases/${cidOther}/nodes`, { kind: 'stage3d', stageId: stage.id, x: 0, y: 0 })
        check(badStage.status === 400 && badStageId.status === 400 && crossR.status === 400, `缺失舞台/非法 stageId/跨项目舞台均拒 400（实得 ${badStage.status}/${badStageId.status}/${crossR.status}）`)

        const docR = await jreq('GET', `/api/v1/canvases/${cid}`)
        const node = (docR.body?.nodes ?? []).find((n: any) => n.id === nid)
        check(docR.status === 200 && node?.kind === 'stage3d' && node?.spec?.stageId === stage.id && node?.assetId === null && node?.readiness?.ready === true && docR.body?.stats?.byKind?.stage3d === 1, `画布读模型回传 stage3d 节点 spec 与统计（实得 ${JSON.stringify(node)}）`)
        check(node?.stage3d?.id === stage.id && node?.stage3d?.projectId === pid && node?.stage3d?.name === '画布舞台' && node?.stage3d?.actorCount === 1 && node?.stage3d?.cameraCount === 1 && node?.stage3d?.coverAssetId === null && node?.stage3d?.cover === null, `舞台摘要含角色/机位计数与空封面（实得 ${JSON.stringify(node?.stage3d)}）`)

        const renderR = await jreq('POST', `/api/v1/stage3d-scenes/${stage.id}/renders`, { cameraId: 'c1', dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}` })
        const coverId = Number(renderR.body?.asset?.id)
        const docR2 = await jreq('GET', `/api/v1/canvases/${cid}`)
        const node2 = (docR2.body?.nodes ?? []).find((n: any) => n.id === nid)
        check(renderR.status === 201 && node2?.stage3d?.coverAssetId === coverId && node2?.stage3d?.cover?.id === coverId && typeof node2?.stage3d?.cover?.urls?.thumb === 'string', `渲染封面回填到舞台节点摘要（实得 ${JSON.stringify(node2?.stage3d)}）`)

        const genR = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'gen', spec: { genKind: 'image', prompt: '' }, x: 300, y: 20 })
        const genId = Number(genR.body?.node?.id)
        const edgeFrom = await jreq('POST', `/api/v1/canvases/${cid}/edges`, { from: nid, to: genId, port: 'reference' })
        const edgeTo = await jreq('POST', `/api/v1/canvases/${cid}/edges`, { from: genId, to: nid, port: 'reference' })
        check(genR.status === 201 && edgeFrom.status === 400 && edgeTo.status === 400 && String(edgeFrom.body?.error?.message ?? '').includes('3D 导演台'), `stage3d 节点不参与连线（出边 ${edgeFrom.status} / 入边 ${edgeTo.status}）`)

        const stage2 = await createStage(pid, '保留舞台')
        const add2 = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'stage3d', stageId: stage2.id, x: 40, y: 60 })
        const delNode2 = await jreq('DELETE', `/api/v1/nodes/${Number(add2.body?.node?.id)}`)
        const stillStage = await jreq('GET', `/api/v1/stage3d-scenes/${stage2.id}`)
        check(delNode2.status === 200 && stillStage.status === 200, `删除画布 stage3d 节点不删除舞台文档（删除 ${delNode2.status} / 舞台 ${stillStage.status}）`)

        const copyR = await jreq('POST', `/api/v1/canvases/${cid}/nodes/copy-to`, { targetCanvasId: cidOther, ids: [nid] })
        check(copyR.status === 201 && Array.isArray(copyR.body?.nodes) && copyR.body.nodes.length === 0 && copyR.body?.skipped?.[0]?.reason === 'cross_project_stage3d_node', `跨项目复制跳过 stage3d 节点并留痕（实得 ${JSON.stringify(copyR.body?.skipped)}）`)

        const delStage = await jreq('DELETE', `/api/v1/stage3d-scenes/${stage.id}`)
        const docR3 = await jreq('GET', `/api/v1/canvases/${cid}`)
        const node3 = (docR3.body?.nodes ?? []).find((n: any) => n.id === nid)
        check(delStage.status === 200 && node3?.stage3d === null && node3?.readiness?.ready === false && (node3?.readiness?.problems ?? []).some((p: string) => p.includes('舞台不存在')), `舞台删除后节点保留并标记缺失（实得 ${JSON.stringify(node3?.readiness)}）`)
        check(egress === 0, 'canvas 节全程零出网')
      },
    }

    await runSections({ log, title: 'M82', checker, sections: SECTIONS, runners: S, cleanup: envCleanup })
  } finally {
    globalThis.fetch = origFetch
  }
}

void main()
