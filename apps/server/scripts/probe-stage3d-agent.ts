/**
 * 导演台 Agent 探针：真库隔离环境 + 注入假模型通道（零网络、零计费）。
 * 覆盖：舞台工具面（读状态 / 检索素材库 / 项目模型 / 增改删角色 / 机位增改删与切换 / 环境与灯光 /
 * 未就绪与坏参数拒绝）、轮次循环与事件序列、多轮上下文（历史轮次与舞台快照进系统消息）、
 * 并发拒绝与请求键幂等、取消收口不重复记事件、读模型回放、HTTP 路由拒绝路径、启动恢复。
 * 手动执行：cd apps/server && npx tsx scripts/probe-stage3d-agent.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('stage3d-agent')

// 预设素材库夹具：隔离环境里放一份临时 catalog，不依赖本机是否跑过素材归一脚本
const LIB_DIR = join(tmp, 'stage3d-library')
mkdirSync(LIB_DIR, { recursive: true })
const LIB_CATALOG = {
  version: 1,
  preparedAt: '2026-01-01T00:00:00.000Z',
  sourceDir: 'fixture',
  counts: { character: 1, motion: 1, primitive: 1, prop: 1 },
  groups: {
    character: [{ key: 'mannequin', label: '人偶体型', count: 1 }],
    motion: [{ key: 'basic', label: '基础动作', count: 1 }],
    primitive: [{ key: 'shape', label: '几何体', count: 1 }],
    prop: [{ key: 'scene', label: '简模道具', count: 1 }],
  },
  items: [
    { id: 'char-fixture', kind: 'character', order: 1, name: '测试角色', nameEn: 'Fixture Character', desc: '探针用角色', group: '人偶体型', groupKey: 'mannequin', model: 'models/char-fixture.fbx', cover: 'covers/char-fixture.webp', bytes: 100, coverBytes: 10, durationSec: null, heightM: 1.75, bones: 65, bonesDriven: 60, bonesUnbound: 5 },
    { id: 'mot-fixture', kind: 'motion', order: 2, name: '测试动作', nameEn: 'Fixture Motion', desc: '探针用动作', group: '基础动作', groupKey: 'basic', model: 'models/mot-fixture.fbx', cover: 'covers/mot-fixture.webp', bytes: 100, coverBytes: 10, durationSec: 2.5, heightM: null, bones: 65, bonesDriven: 60, bonesUnbound: 5 },
    { id: 'prim-fixture', kind: 'primitive', order: 3, name: '测试立方体', nameEn: 'Fixture Cube', desc: '探针用几何体', group: '几何体', groupKey: 'shape', model: null, cover: 'covers/prim-fixture.webp', bytes: null, coverBytes: 10, durationSec: null, heightM: 1, bones: null, bonesDriven: null, bonesUnbound: null },
    { id: 'prop-fixture', kind: 'prop', order: 4, name: '测试道具', nameEn: 'Fixture Prop', desc: '探针用简模道具', group: '简模道具', groupKey: 'scene', model: null, cover: 'covers/prop-fixture.webp', bytes: null, coverBytes: 10, durationSec: null, heightM: null, bones: null, bonesDriven: null, bonesUnbound: null },
  ],
}
writeFileSync(join(LIB_DIR, 'catalog.json'), JSON.stringify(LIB_CATALOG), 'utf8')
process.env.CSTUDIO_STAGE3D_LIBRARY = LIB_DIR

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function main(): Promise<void> {
  let egress = 0
  globalThis.fetch = async () => {
    egress += 1
    return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), { status: 599, headers: { 'content-type': 'application/json' } })
  }

  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-stage3d-agent')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { eq } = await import('drizzle-orm')
  const { assets, projects, stage3dAgentEvents, stage3dAgentTurns } = await import('../src/db/schema')
  const { createStage, getStage } = await import('../src/services/stage3d')
  const actions = await import('../src/services/stage3d-agent/actions')
  const engine = await import('../src/services/stage3d-agent/turn-engine')
  const reader = await import('../src/services/stage3d-agent/read')
  const { Stage3dAgentError } = await import('../src/services/stage3d-agent/contract')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: '导演台 Agent 探针项目', createdAt: now, updatedAt: now }).returning()
  const projectId = project!.id
  const stage = await createStage(projectId, '探针舞台')
  const ctxFor = { stageId: stage.id, projectId }
  const readDoc = async () => (await getStage(stage.id))!.doc

  const [glbAsset] = await db.insert(assets).values({ projectId, kind: 'model', purpose: 'stage3d_model', name: '测试模型.glb', mime: 'model/gltf-binary', ext: 'glb', createdAt: now, updatedAt: now }).returning()
  const [fbxAsset] = await db
    .insert(assets)
    .values({ projectId, kind: 'model', purpose: 'stage3d_character', name: '导入角色.fbx', mime: 'application/octet-stream', ext: 'fbx', params: JSON.stringify({ modelKind: 'fbx', heightM: 1.8, detectedM: 1.2, bones: 65 }), createdAt: now, updatedAt: now })
    .returning()

  type ScriptStep = {
    content?: string
    toolCalls?: Array<{ id: string; name: string; arguments: string }>
  }
  interface ChatCall {
    content: string
    toolCalls: Array<{ id: string; name: string; arguments: string }>
    usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null
    finishReason: string | null
    reasoningContent: string | null
  }
  function scriptedChat(steps: ScriptStep[]) {
    const calls: Array<Array<Record<string, unknown>>> = []
    let index = 0
    const chat = async (_endpoint: unknown, messages: Record<string, unknown>[], _options: unknown, onDelta?: (delta: string) => void): Promise<ChatCall> => {
      calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
      const step = steps[index]
      index += 1
      if (!step) throw new Error('假模型脚本已耗尽')
      if (step.content) onDelta?.(step.content)
      return {
        content: step.content ?? '',
        toolCalls: (step.toolCalls ?? []).map((tc) => ({ ...tc })),
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        finishReason: step.toolCalls?.length ? 'tool_calls' : 'stop',
        reasoningContent: null,
      }
    }
    return { chat, calls }
  }
  const fakeEndpoint = async () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'probe-key', model: 'probe-model', providerKey: 'probe' })
  const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: JSON.stringify(args) })

  let turn1Id = 0
  let presetActorId = ''
  let cameraAId = ''
  let cameraBId = ''

  const sections = ['tools', 'turn', 'history-and-busy', 'cancel', 'routes', 'recover']
  const runners: Record<string, () => Promise<void>> = {
    async tools() {
      const empty = await actions.executeStage3dTool(ctxFor, 'get_stage_state', '{}')
      const emptyDoc = (empty as unknown as { doc?: { actors?: unknown[]; cameras?: unknown[]; environment?: { lighting?: unknown[] } } }).doc
      check(empty.ok === true && Array.isArray(emptyDoc?.actors) && emptyDoc!.actors.length === 0 && Array.isArray(emptyDoc?.cameras) && emptyDoc!.cameras.length === 0, '空舞台 get_stage_state 返回空角色与空机位')
      check(Array.isArray(emptyDoc?.environment?.lighting) && emptyDoc!.environment.lighting.length === 3, '默认舞台环境带影棚三灯')
      const libView = (empty as unknown as { library?: { ready?: boolean } }).library
      check(libView?.ready === true, '快照回执素材库就绪状态')
      const emptyModels = (empty as unknown as { models?: Array<{ id?: number; format?: string }> }).models ?? []
      check(emptyModels.length === 2 && emptyModels.some((m) => m.id === fbxAsset!.id && m.format === 'fbx') && emptyModels.some((m) => m.id === glbAsset!.id && m.format === 'glb'), '快照列出项目模型并区分 fbx 与 glb')

      const libRes = await actions.executeStage3dTool(ctxFor, 'list_library_items', JSON.stringify({ kind: 'character' }))
      const libItems = (libRes as { items?: Array<{ id?: string }> }).items ?? []
      check(libRes.ok === true && (libRes as { ready?: boolean }).ready === true && (libRes as { total?: number }).total === 1 && libItems[0]?.id === 'char-fixture', 'list_library_items 按 kind 命中夹具角色')
      const motionRes = await actions.executeStage3dTool(ctxFor, 'list_library_items', JSON.stringify({ kind: 'motion', group: 'basic', q: '动作' }))
      const motionItems = (motionRes as { items?: Array<{ id?: string }> }).items ?? []
      check(motionRes.ok === true && motionItems.length === 1 && motionItems[0]?.id === 'mot-fixture', 'list_library_items 按分组与关键词过滤动作')
      const badKind = await actions.executeStage3dTool(ctxFor, 'list_library_items', JSON.stringify({ kind: 'bogus' }))
      check(badKind.ok === false && badKind.error.code === 'bad_arguments', 'list_library_items 非法 kind 被参数校验拒绝')

      const modelsRes = await actions.executeStage3dTool(ctxFor, 'list_project_models', '{}')
      const models = (modelsRes as { models?: Array<{ id?: number; format?: string; heightM?: number | null }> }).models ?? []
      const fbxRow = models.find((m) => m.id === fbxAsset!.id)
      const glbRow = models.find((m) => m.id === glbAsset!.id)
      check(modelsRes.ok === true && fbxRow?.format === 'fbx' && fbxRow?.heightM === 1.8 && glbRow?.format === 'glb', 'list_project_models 列出模型与身份/身高信息')

      const mannequinRes = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ name: '人台一号' }))
      check(mannequinRes.ok === true && (mannequinRes as { changed?: boolean }).changed === true && (mannequinRes as { source?: string }).source === 'mannequin', 'add_actor 无来源参数创建内置人台且回执 changed')
      const doc1 = await readDoc()
      const mannequin = doc1.actors.find((a) => a.name === '人台一号')
      check(!!mannequin && mannequin.presetRef === null && mannequin.modelAssetId === null && mannequin.transform.position[0] === 0, '内置人台落库且按角色序自动排位')

      const presetRes = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ preset_id: 'char-fixture', position: [1, 0, -1], motion_ref: 'mot-fixture', motion_time: 1.2 }))
      presetActorId = String((presetRes as { actor_id?: unknown }).actor_id ?? '')
      check(presetRes.ok === true && presetActorId.length > 0 && (presetRes as { source?: string }).source === 'preset', 'add_actor 按预设条目放置角色并回执 actor_id')
      const doc2 = await readDoc()
      const presetActor = doc2.actors.find((a) => a.id === presetActorId)
      check(!!presetActor && presetActor.presetRef === 'char-fixture' && presetActor.presetKind === 'character' && presetActor.name === '测试角色' && presetActor.motionRef === 'mot-fixture' && presetActor.motionTime === 1.2, '预设角色落库预设引用、动作与定格时间')

      const motionAsActor = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ preset_id: 'mot-fixture' }))
      check(motionAsActor.ok === false && motionAsActor.error.code === 'bad_arguments' && /动作/.test(motionAsActor.error.message), '动作条目不能作为角色放置')
      const bothSources = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ preset_id: 'char-fixture', model_asset_id: glbAsset!.id }))
      check(bothSources.ok === false && bothSources.error.code === 'bad_arguments', 'add_actor 同时给 preset_id 与 model_asset_id 被拒')
      const missingPreset = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ preset_id: 'no-such-item' }))
      check(missingPreset.ok === false && missingPreset.error.code === 'bad_arguments', 'add_actor 引用不存在的预设条目被拒')

      const glbRes = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ model_asset_id: glbAsset!.id }))
      const doc3 = await readDoc()
      const glbActor = doc3.actors.find((a) => a.id === String((glbRes as { actor_id?: unknown }).actor_id ?? ''))
      check(glbRes.ok === true && !!glbActor && glbActor.modelAssetId === glbAsset!.id && glbActor.modelKind === 'glb' && glbActor.name === '测试模型', 'add_actor 按 GLB 模型资产放置角色')
      const fbxRes = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ model_asset_id: fbxAsset!.id }))
      const doc4 = await readDoc()
      const fbxActor = doc4.actors.find((a) => a.id === String((fbxRes as { actor_id?: unknown }).actor_id ?? ''))
      check(fbxRes.ok === true && !!fbxActor && fbxActor.modelKind === 'fbx' && fbxActor.transform.scale[0] === 1.5 && fbxActor.transform.scale[1] === 1.5, 'add_actor 按 FBX 角色量测值换算放置缩放')
      const badPos = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ position: [1, 2] }))
      check(badPos.ok === false && badPos.error.code === 'bad_arguments', 'add_actor 非法 position 被拒')
      const mannequinMotion = await actions.executeStage3dTool(ctxFor, 'add_actor', JSON.stringify({ motion_ref: 'mot-fixture' }))
      check(mannequinMotion.ok === false && mannequinMotion.error.code === 'bad_arguments' && /Mixamo/.test(mannequinMotion.error.message), '内置人台挂动作被 Mixamo 骨架约束拒绝')

      const updRes = await actions.executeStage3dTool(ctxFor, 'update_actor', JSON.stringify({ actor_id: presetActorId, position: [0.5, 0, 0.2], pose_adjust: { armR: [0, 0, -45] }, motion_time: 2.0, opacity: 80 }))
      check(updRes.ok === true && (updRes as { updated?: string[] }).updated?.includes('pose_adjust') === true, 'update_actor 修改位置/姿势微调/定格时间/不透明度')
      const doc5 = await readDoc()
      const presetAfter = doc5.actors.find((a) => a.id === presetActorId)
      check(!!presetAfter && presetAfter.transform.position[0] === 0.5 && presetAfter.transform.position[2] === 0.2 && presetAfter.poseAdjust.armR[2] === -45 && presetAfter.poseAdjust.armL[0] === 0 && presetAfter.motionTime === 2 && presetAfter.opacity === 80, 'update_actor 部分更新保留未改姿势分组且落库')
      const mannequinId = mannequin?.id ?? ''
      const mannequinMotionUpd = await actions.executeStage3dTool(ctxFor, 'update_actor', JSON.stringify({ actor_id: mannequinId, motion_ref: 'mot-fixture' }))
      check(mannequinMotionUpd.ok === false && mannequinMotionUpd.error.code === 'bad_arguments' && /Mixamo/.test(mannequinMotionUpd.error.message), 'update_actor 给人台挂动作被拒')
      const noFields = await actions.executeStage3dTool(ctxFor, 'update_actor', JSON.stringify({ actor_id: presetActorId }))
      check(noFields.ok === false && noFields.error.code === 'bad_arguments', 'update_actor 无可修改字段被拒')
      const missingActor = await actions.executeStage3dTool(ctxFor, 'update_actor', JSON.stringify({ actor_id: 'no-such-actor', name: 'x' }))
      check(missingActor.ok === false && missingActor.error.code === 'bad_arguments', 'update_actor 不存在的角色被拒')
      const resetPose = await actions.executeStage3dTool(ctxFor, 'update_actor', JSON.stringify({ actor_id: presetActorId, reset_pose_adjust: true }))
      const doc6 = await readDoc()
      const presetReset = doc6.actors.find((a) => a.id === presetActorId)
      check(resetPose.ok === true && presetReset?.poseAdjust.armR[2] === 0, 'update_actor reset_pose_adjust 归零全部姿势分组')

      const removeRes = await actions.executeStage3dTool(ctxFor, 'remove_actor', JSON.stringify({ actor_id: mannequinId }))
      const doc7 = await readDoc()
      check(removeRes.ok === true && doc7.actors.length === 3 && !doc7.actors.some((a) => a.id === mannequinId), 'remove_actor 删除角色并落库')

      const camARes = await actions.executeStage3dTool(ctxFor, 'add_camera', JSON.stringify({ name: '正面中景', position: [0, 1.05, 5.4], look_at: [0, 1.05, 0], fov: 35 }))
      cameraAId = String((camARes as { camera_id?: unknown }).camera_id ?? '')
      check(camARes.ok === true && cameraAId.length > 0 && (camARes as { active?: boolean }).active === true, 'add_camera 新建机位并默认设为当前机位')
      const camBRes = await actions.executeStage3dTool(ctxFor, 'add_camera', JSON.stringify({ position: [5.4, 1.05, 0], look_at: [0, 1.05, 0], fov: 40, make_active: false }))
      cameraBId = String((camBRes as { camera_id?: unknown }).camera_id ?? '')
      const doc8 = await readDoc()
      check(camBRes.ok === true && doc8.cameras.length === 2 && doc8.activeCameraId === cameraAId && doc8.cameras.find((c) => c.id === cameraBId)?.name === '机位 2', 'add_camera 不设当前机位时保留原当前机位且自动命名')
      const badFov = await actions.executeStage3dTool(ctxFor, 'add_camera', JSON.stringify({ position: [0, 1, 4], look_at: [0, 1, 0], fov: 200 }))
      check(badFov.ok === false && badFov.error.code === 'bad_arguments', 'add_camera fov 越界被拒')

      const updCam = await actions.executeStage3dTool(ctxFor, 'update_camera', JSON.stringify({ camera_id: cameraAId, fov: 50, roll: 15 }))
      const doc9 = await readDoc()
      const camA = doc9.cameras.find((c) => c.id === cameraAId)
      check(updCam.ok === true && camA?.fov === 50 && camA?.roll === 15 && camA?.position[2] === 5.4, 'update_camera 部分更新保留未改字段')
      const setActive = await actions.executeStage3dTool(ctxFor, 'set_active_camera', JSON.stringify({ camera_id: cameraBId }))
      check(setActive.ok === true && (await readDoc()).activeCameraId === cameraBId, 'set_active_camera 切换当前机位')
      const badActive = await actions.executeStage3dTool(ctxFor, 'set_active_camera', JSON.stringify({ camera_id: 'no-such-cam' }))
      check(badActive.ok === false && badActive.error.code === 'bad_arguments', 'set_active_camera 不存在的机位被拒')
      const remCam = await actions.executeStage3dTool(ctxFor, 'remove_camera', JSON.stringify({ camera_id: cameraBId }))
      const doc10 = await readDoc()
      check(remCam.ok === true && doc10.cameras.length === 1 && doc10.activeCameraId === cameraAId, 'remove_camera 删当前机位自动切到剩余第一个')
      const remMissingCam = await actions.executeStage3dTool(ctxFor, 'remove_camera', JSON.stringify({ camera_id: 'no-such-cam' }))
      check(remMissingCam.ok === false && remMissingCam.error.code === 'bad_arguments', 'remove_camera 不存在的机位被拒')

      const envRes = await actions.executeStage3dTool(ctxFor, 'set_environment', JSON.stringify({ background: '#0b1320', ground: { opacity: 80, grid: false }, exposure: 1.2 }))
      const doc11 = await readDoc()
      check(envRes.ok === true && doc11.environment.background === '#0b1320' && doc11.environment.ground.opacity === 80 && doc11.environment.ground.grid === false && doc11.environment.exposure === 1.2 && doc11.environment.lighting.length === 3, 'set_environment 改背景/地面/曝光且不动灯光')
      const badGround = await actions.executeStage3dTool(ctxFor, 'set_environment', JSON.stringify({ ground: { bogus: 1 } }))
      check(badGround.ok === false && badGround.error.code === 'bad_arguments', 'set_environment ground 未知字段被拒')
      const badColor = await actions.executeStage3dTool(ctxFor, 'set_environment', JSON.stringify({ background: 'blue' }))
      check(badColor.ok === false && badColor.error.code === 'bad_arguments', 'set_environment 非 #rrggbb 颜色被拒')

      const addLight = await actions.executeStage3dTool(ctxFor, 'add_light', JSON.stringify({ type: 'point', color: '#ff0000', position: [1, 2, 3] }))
      const doc12 = await readDoc()
      const lightIndex = Number((addLight as { index?: unknown }).index)
      check(addLight.ok === true && lightIndex === 3 && doc12.environment.lighting.length === 4 && doc12.environment.lighting[3]?.type === 'point' && doc12.environment.lighting[3]?.intensity === 10, 'add_light 追加点光并按类型补默认强度')
      const updLight = await actions.executeStage3dTool(ctxFor, 'update_light', JSON.stringify({ index: lightIndex, intensity: 5, color: '#00ff00' }))
      const doc13 = await readDoc()
      check(updLight.ok === true && doc13.environment.lighting[3]?.intensity === 5 && doc13.environment.lighting[3]?.color === '#00ff00', 'update_light 修改指定灯光')
      const badLightIndex = await actions.executeStage3dTool(ctxFor, 'update_light', JSON.stringify({ index: 99, intensity: 1 }))
      check(badLightIndex.ok === false && badLightIndex.error.code === 'bad_arguments', 'update_light 序号越界被拒')
      const remLight = await actions.executeStage3dTool(ctxFor, 'remove_light', JSON.stringify({ index: lightIndex }))
      const doc14 = await readDoc()
      check(remLight.ok === true && doc14.environment.lighting.length === 3, 'remove_light 删除指定灯光')
      const remBadLight = await actions.executeStage3dTool(ctxFor, 'remove_light', JSON.stringify({ index: 99 }))
      check(remBadLight.ok === false && remBadLight.error.code === 'bad_arguments', 'remove_light 序号越界被拒')
      const replaceLights = await actions.executeStage3dTool(ctxFor, 'set_environment', JSON.stringify({ lighting: [{ type: 'ambient', color: '#ffffff', intensity: 1 }] }))
      const doc15 = await readDoc()
      check(replaceLights.ok === true && doc15.environment.lighting.length === 1 && doc15.environment.lighting[0]?.type === 'ambient', 'set_environment 传 lighting 整体替换灯光数组')

      const unknown = await actions.executeStage3dTool(ctxFor, 'no_such_tool', '{}')
      check(unknown.ok === false && unknown.error.code === 'unknown_tool', '未知工具返回 unknown_tool')
      const badJson = await actions.executeStage3dTool(ctxFor, 'get_stage_state', '{not json')
      check(badJson.ok === false && badJson.error.code === 'bad_arguments', '非法 JSON 参数返回 bad_arguments')
      const badActorId = await actions.executeStage3dTool(ctxFor, 'remove_actor', JSON.stringify({ actor_id: 123 }))
      check(badActorId.ok === false && badActorId.error.code === 'bad_arguments', 'remove_actor 非字符串 actor_id 被拒')
    },

    async turn() {
      const script = scriptedChat([
        {
          toolCalls: [toolCall('c1', 'add_actor', { preset_id: 'char-fixture', position: [2, 0, 1], name: '角色甲' }), toolCall('c2', 'add_camera', { name: '侧面机位', position: [5.4, 1.05, 0], look_at: [0, 1.05, 0], fov: 40 })],
        },
        { content: '已在舞台右侧添加角色甲并新增侧面机位。' },
      ])
      const started = await engine.startStage3dAgentTurn({ stageId: stage.id, content: '再加一个角色和一台机位', requestKey: 'probe_s3d_turn_1' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      turn1Id = started.turnId
      await started.done
      const [row] = await db.select().from(stage3dAgentTurns).where(eq(stage3dAgentTurns.id, turn1Id))
      check(row?.status === 'completed' && row.summary === '已在舞台右侧添加角色甲并新增侧面机位。', '轮次完成并落 summary')
      check(script.calls.length === 2, '工具调用与终态回复共 2 次模型请求')
      const firstMessages = script.calls[0] ?? []
      check(firstMessages[0]?.role === 'system' && String(firstMessages[0]?.content ?? '').includes('导演台搭建助手'), '系统消息是导演台 Agent 人设')
      const events = await db.select().from(stage3dAgentEvents).where(eq(stage3dAgentEvents.stageId, stage.id)).orderBy(stage3dAgentEvents.seq)
      const types = events.map((e) => e.type)
      check(types.join(',') === 'user_message,turn_started,tool_started,tool_finished,tool_started,tool_finished,narration,turn_finished', `事件按固定次序落库（实得 ${types.join(',')}）`)
      check(
        events.every((e, i) => e.seq === i + 1),
        '事件序号按舞台级从 1 连续递增',
      )
      const toolFinished = events.filter((e) => e.type === 'tool_finished')
      check(toolFinished.length === 2 && toolFinished.every((e) => (JSON.parse(e.payload) as { ok?: boolean; changed?: boolean }).ok === true && (JSON.parse(e.payload) as { changed?: boolean }).changed === true), '两次写工具调用均记成功且带 changed 标记')
      const doc = await readDoc()
      check(doc.actors.some((a) => a.name === '角色甲') && doc.cameras.some((c) => c.name === '侧面机位'), '两枚工具调用真实落库角色与机位')
    },

    async 'history-and-busy'() {
      const docNow = await readDoc()
      const charA = docNow.actors.find((a) => a.name === '角色甲')
      const script = scriptedChat([
        {
          toolCalls: [toolCall('d1', 'update_actor', { actor_id: charA?.id ?? '', name: '角色乙', scale: [1.2, 1.2, 1.2], color: '#22c55e' }), toolCall('d2', 'set_environment', { exposure: 1.4 })],
        },
        { content: '已把角色甲改名为角色乙并微调曝光。' },
      ])
      const started = await engine.startStage3dAgentTurn({ stageId: stage.id, content: '把角色甲放大并改名', requestKey: 'probe_s3d_turn_2' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [row] = await db.select().from(stage3dAgentTurns).where(eq(stage3dAgentTurns.id, started.turnId))
      check(row?.status === 'completed', '第二轮完成')
      const firstCall = script.calls[0] ?? []
      const system = String(firstCall[0]?.content ?? '')
      check(system.includes('当前舞台快照') && system.includes('导演台搭建助手'), '系统消息带当前舞台快照与人设')
      check(!system.includes('画布创作助手'), '系统消息不引用画布创作助手')
      const roles = firstCall.map((m) => String(m.role ?? ''))
      check(roles.join(',') === 'system,user,assistant,user', `历史轮次按 user/assistant 配对带进下一轮（实得 ${roles.join(',')}）`)
      const lastUser = String(firstCall[firstCall.length - 1]?.content ?? '')
      check(lastUser === '把角色甲放大并改名', '本轮用户消息位于消息链末尾')
      const docAfter = await readDoc()
      const renamed = docAfter.actors.find((a) => a.name === '角色乙')
      check(!!renamed && renamed.id === charA?.id && renamed.transform.scale[0] === 1.2 && renamed.color === '#22c55e' && docAfter.environment.exposure === 1.4, '第二轮改名、缩放、颜色与曝光真实落库')

      const dup = await engine.startStage3dAgentTurn({ stageId: stage.id, content: '把角色甲放大并改名', requestKey: 'probe_s3d_turn_2' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      check(dup.duplicate === true && dup.turnId === started.turnId, '同请求键重发返回同一轮次（幂等）')

      let notActive = ''
      try {
        await engine.cancelStage3dAgentTurn(stage.id, turn1Id)
      } catch (error) {
        notActive = error instanceof Stage3dAgentError ? error.code : String(error)
      }
      check(notActive === 'not_active', '取消已完成轮次返回 not_active')
    },

    async cancel() {
      const hanging = async (_endpoint: unknown, _messages: Record<string, unknown>[], _options: unknown, _onDelta?: (delta: string) => void, signal?: AbortSignal): Promise<never> =>
        await new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      const started = await engine.startStage3dAgentTurn({ stageId: stage.id, content: '取消用例', requestKey: 'probe_s3d_cancel' }, { chat: hanging as never, resolveEndpoint: fakeEndpoint })
      let running = false
      for (let i = 0; i < 50; i += 1) {
        const [row] = await db.select().from(stage3dAgentTurns).where(eq(stage3dAgentTurns.id, started.turnId))
        if (row?.status === 'running') {
          running = true
          break
        }
        await sleep(20)
      }
      check(running, '挂起的模型请求期间轮次进入 running')

      let busyCode = ''
      try {
        await engine.startStage3dAgentTurn({ stageId: stage.id, content: '并发一轮', requestKey: 'probe_s3d_busy' }, { chat: hanging as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        busyCode = error instanceof Stage3dAgentError ? error.code : String(error)
      }
      check(busyCode === 'busy', '同一舞台并发发起被拒 busy')

      const cancelled = await engine.cancelStage3dAgentTurn(stage.id, started.turnId)
      check(cancelled.ok === true, '取消进行中的轮次返回 ok')
      await started.done
      const [row] = await db.select().from(stage3dAgentTurns).where(eq(stage3dAgentTurns.id, started.turnId))
      check(row?.status === 'cancelled' && row.error === '已取消', '取消后轮次终态为 cancelled')
      const events = await db.select().from(stage3dAgentEvents).where(eq(stage3dAgentEvents.turnId, started.turnId))
      const finished = events.filter((e) => e.type === 'turn_finished')
      check(finished.length === 1 && (JSON.parse(finished[0]!.payload) as { status?: string }).status === 'cancelled', '取消只记一次 turn_finished 事件（无重复）')
    },

    async routes() {
      const { app } = await import('../src/app')
      const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))])

      const detailRes = await app.request(`/api/v1/stage3d-scenes/${stage.id}/agent`, { method: 'GET' })
      const detailBody = (await detailRes.json()) as { stage?: { id?: number }; turns?: Array<{ events?: unknown[] }> }
      check(detailRes.status === 200 && detailBody.stage?.id === stage.id && Array.isArray(detailBody.turns) && detailBody.turns.length >= 2 && Array.isArray(detailBody.turns[0]?.events), 'HTTP 详情返回舞台、轮次与事件回放')
      const missingDetail = await app.request('/api/v1/stage3d-scenes/999999/agent', { method: 'GET' })
      check(missingDetail.status === 404, 'HTTP 详情不存在的舞台返回 404')

      const badTurn = await app.request(`/api/v1/stage3d-scenes/${stage.id}/agent/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      check(badTurn.status === 422, 'HTTP 发起轮次缺字段被契约拒绝（422）')
      const missingStageTurn = await app.request('/api/v1/stage3d-scenes/999999/agent/turns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '不存在的舞台', requestKey: 'probe_s3d_route_missing' }),
      })
      check(missingStageTurn.status === 404, 'HTTP 对不存在舞台发起轮次返回 404（不落轮次）')

      const cancelMissing = await app.request(`/api/v1/stage3d-scenes/${stage.id}/agent/turns/999999/cancel`, { method: 'POST' })
      check(cancelMissing.status === 404, 'HTTP 取消不存在的轮次返回 404')

      const eventsAbort = new AbortController()
      const eventsRes = await withTimeout(Promise.resolve(app.request(`/api/v1/stage3d-scenes/${stage.id}/agent/events?after=0`, { method: 'GET', signal: eventsAbort.signal })), 2500, null)
      eventsAbort.abort()
      check(!!eventsRes && eventsRes.status === 200 && (eventsRes.headers.get('content-type') ?? '').includes('text/event-stream'), 'HTTP 事件流端点返回 text/event-stream')

      const detail = await reader.stage3dAgentDetail(stage.id)
      check(Number(detail.maxSeq ?? 0) > 0 && Array.isArray(detail.turns) && (detail.turns as unknown[]).length === 3, '读模型返回全部轮次（两轮完成加一轮已取消）与最大事件序号')
    },

    async recover() {
      const t = Date.now()
      const [stale] = await db.insert(stage3dAgentTurns).values({ stageId: stage.id, requestKey: 'probe_s3d_recover', userContent: '中断前的一轮', status: 'running', createdAt: t, updatedAt: t }).returning()
      const recovered = await engine.recoverStage3dAgentTurns()
      check(recovered >= 1, '启动恢复扫描到遗留的活动态轮次')
      const [row] = await db.select().from(stage3dAgentTurns).where(eq(stage3dAgentTurns.id, stale!.id))
      check(row?.status === 'failed' && (row.error ?? '').includes('服务重启'), '遗留轮次被标 failed 并说明服务重启中断')
      const events = await db.select().from(stage3dAgentEvents).where(eq(stage3dAgentEvents.turnId, stale!.id))
      check(
        events.some((e) => e.type === 'turn_finished' && (JSON.parse(e.payload) as { status?: string }).status === 'failed'),
        '恢复写入 turn_finished 事件',
      )
      check(egress === 0, '探针全程零出网')
    },
  }

  await runSections({
    log,
    title: '导演台 Agent',
    checker,
    sections,
    runners,
    cleanup: envCleanup,
  })
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
