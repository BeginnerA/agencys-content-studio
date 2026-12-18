/**
 * 定妆照参考复用与创作链重跑关联探针 — 隔离环境与共享夹具。
 *
 * 职责：
 *   1. 一次性临时根目录（数据与工作区隔离），桥接真实模板/提示词目录；
 *   2. 禁止未打桩外发：任何真实 fetch 计数后抛错；
 *   3. 建库后打桩 engine.startRun：探针只验证「是否被拉起」，绝不真实执行 run（零计费）；
 *   4. 真实导入服务落盘图片资产（与上传参考图同一写入通道）。
 *
 * 播种口径：项目 / 角色 / 分层登记 / 图片资产经真实端点与服务产生；
 * 运行记录、步骤与出图任务是执行历史输入（无独立服务形态），由各节按既有探针同款方式直建。
 */
import { join } from 'node:path'
import { isolatedEnv } from '../../probe-lib'

// ── 隔离环境（必须先于任何 src 模块加载）────────────────────────────────────
const env = isolatedEnv('m75', { bridge: ['templates', 'prompts'] })

const originalFetch = globalThis.fetch
let blockedFetchAttempts = 0
globalThis.fetch = async () => {
  blockedFetchAttempts += 1
  throw new Error('探针环境禁止未打桩的外发')
}

/** 未被替身拦截的 fetch 调用次数（大于 0 即说明某条链路绕过了桩）。 */
export function blockedAttempts(): number {
  return blockedFetchAttempts
}

export const temporaryRoot = env.tmp

let closeDatabase: (() => void) | undefined
let initializing: Promise<void> | undefined
let enginePatched = false

/** 探针期间被拉起执行的 run id（stub 只记录不执行）。 */
export const startCalls: number[] = []

export function resetStartCalls(): void {
  startCalls.length = 0
}

export function cleanup(): void {
  closeDatabase?.()
  globalThis.fetch = originalFetch
  env.cleanup()
}

export function initDatabase(): Promise<void> {
  return (initializing ??= buildDatabase())
}

async function buildDatabase(): Promise<void> {
  const { initDb, sqlite } = await import('../../../src/db')
  closeDatabase = () => sqlite.close()
  await initDb()
  await (await import('../channel-seed')).ensureProbeChannelConfigs({ image: true, video: true })

  const runtimeEnv = await import('../../../src/env')
  if (runtimeEnv.DATA_DIR !== join(env.tmp, 'data') || runtimeEnv.WORKSPACE_DIR !== join(env.tmp, 'workspace')) {
    throw new Error(`隔离环境未生效：data=${runtimeEnv.DATA_DIR} workspace=${runtimeEnv.WORKSPACE_DIR}`)
  }

  const { engine } = await import('../../../src/pipeline/engine')
  if (!enginePatched) {
    enginePatched = true
    ;(engine as unknown as { startRun: (id: number) => string }).startRun = (id: number): string => {
      startCalls.push(id)
      return 'started'
    }
  }
}

// ── 真实落盘图片资产 ───────────────────────────────────────────────────────

function pngBytes(label: string): Uint8Array {
  const base = Uint8Array.from(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  )
  const tail = new TextEncoder().encode(`|${label}`)
  const out = new Uint8Array(base.length + tail.length)
  out.set(base, 0)
  out.set(tail, base.length)
  return out
}

let assetSeq = 0

/** 真实导入服务落盘一张图片资产。 */
export async function newImageAsset(projectId: number, label: string): Promise<number> {
  assetSeq += 1
  const { importFiles } = await import('../../../src/services/storage')
  const rows = await importFiles(projectId, [{ name: `m75-${assetSeq}-${label}.png`, data: pngBytes(`${assetSeq}-${label}`) }], { purpose: 'reference_character' })
  const row = rows[0]
  if (!row) throw new Error(`图片资产落盘失败：${label}`)
  return row.id
}
