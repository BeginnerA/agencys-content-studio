/**
 * 断网/重启韧性探针共享夹具：响应构造、空输入计划、隔离工作区种子与终态等待。
 * 纯工具模块，不导入 src 运行时（隔离环境必须由探针入口在加载 src 之前建立）。
 */
import type { InputPlan } from '../../src/services/creation'

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
export const bytes = (data: Buffer | Uint8Array | string, type: string): Response =>
  new Response(data, { status: 200, headers: { 'content-type': type } })

export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
export const PNG_BYTES = Buffer.from(PNG_1X1, 'base64')
export const MP3_BYTES = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0x01, 0x02])

export function makeEmptyPlan(over: Partial<InputPlan> = {}): InputPlan {
  return {
    referenceAssetIds: [],
    firstFrameAssetId: null,
    lastFrameAssetId: null,
    sourceAssetId: null,
    promptText: null,
    videoAssetIds: [],
    audioAssetIds: [],
    textInputs: [],
    promptSource: null,
    textSources: [],
    entitySources: [],
    problems: [],
    notes: [],
    ...over,
  }
}

export async function seedResilienceWorkspace(opts: {
  db: any
  projects: any
  canvases: any
  apiConfigs: any
  ensureProjectDirs: (projectId: number) => void
  T0: number
}): Promise<{ pid: number; canvas: any }> {
  const { db, projects, canvases, apiConfigs, ensureProjectDirs, T0 } = opts
  const pid = (
    await db
      .insert(projects)
      .values({
        name: '宿主断网重启探针',
        genre: 'other',
        templateKey: 'probe-kit-resilience',
        settings: '{}',
        tags: '[]',
        createdAt: T0,
        updatedAt: T0,
      })
      .returning()
  )[0]!.id as number
  ensureProjectDirs(pid)
  const canvas = (
    await db.insert(canvases).values({ projectId: pid, name: '恢复探针画布', createdAt: T0, updatedAt: T0 }).returning()
  )[0]!
  await db.insert(apiConfigs).values([
    {
      providerKey: 'comfyui_image',
      serviceType: 'image',
      name: 'probe comfy image',
      baseUrl: 'http://probe-comfy.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'probe-model',
      extra: JSON.stringify({ workflow_json: JSON.stringify({ '1': { inputs: {} } }) }),
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'openai_image',
      serviceType: 'image',
      name: 'probe openai image',
      baseUrl: 'http://probe-openai.local/v1',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'gpt-image-2',
      extra: '{}',
      priority: 1,
      isDefault: 0,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'google_video',
      serviceType: 'video',
      name: 'probe google video',
      baseUrl: 'http://probe-video.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'gemini-omni-1.1-flash',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'mureka_music',
      serviceType: 'music',
      name: 'probe mureka music',
      baseUrl: 'http://probe-music.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'auto',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
  ])
  return { pid, canvas }
}

export function makeNodeFactory(opts: {
  db: any
  canvasNodes: any
  canvasId: number
  T0: number
}): (spec: unknown) => Promise<any> {
  const { db, canvasNodes, canvasId, T0 } = opts
  return async (spec: unknown) =>
    (
      await db
        .insert(canvasNodes)
        .values({ canvasId, kind: 'gen', spec: JSON.stringify(spec), createdAt: T0, updatedAt: T0 })
        .returning()
    )[0]!
}

export function makeWaitTerminal(opts: {
  db: any
  genTasks: any
  eq: (...args: any[]) => any
  sleep: (ms: number) => Promise<void>
}): (taskId: number, timeoutMs?: number) => Promise<void> {
  const { db, genTasks, eq, sleep } = opts
  return async (taskId: number, timeoutMs = 20_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const row = (await db.select().from(genTasks).where(eq(genTasks.id, taskId)))[0]
      if (!row || ['succeeded', 'failed', 'cancelled'].includes(row.status)) return
      await sleep(100)
    }
  }
}
