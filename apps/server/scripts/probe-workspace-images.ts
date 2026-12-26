/**
 * 对话工作区图片入模与循环状态探针：真库隔离环境 + 注入假模型通道（零网络、零付费）。
 * 覆盖：首条消息不再按 4 张截断（上传几张就送几张）、消息里只存轻量占位（loop_state 不落 base64）、
 * 发请求前才展开为缩放后的 JPEG data URI（最长边 ≤1280）、单图不可读降级为文字说明。
 * 手动执行：cd apps/server && npx tsx scripts/probe-workspace-images.ts
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('workspace-images')

const IMAGE_COUNT = 6

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-workspace-images')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const skip = checker.skip

  const { db, initDb } = await import('../src/db')
  const { eq } = await import('drizzle-orm')
  const { creationSessions, creationTurns } = await import('../src/db/schema')
  const { registerAsset, relPathOf, absPathOf, ensureProjectDirs } = await import('../src/services/storage')
  const { resolveFfmpeg, resolveFfprobe, probeMediaSize } = await import('../src/services/ffmpeg')
  const { assetToVisionDataUri, VISION_IMAGE_WIDTH } = await import('../src/services/asset-ref')
  const engine = await import('../src/services/creation-workspace/turn-engine')
  const { buildTurnMessages, expandMessageImages } = await import('../src/services/creation-workspace/context')

  await initDb()

  const state = { sessionId: 0, projectId: 0, assetIds: [] as number[], messages: [] as Record<string, unknown>[], originalBase64Total: 0 }

  type ScriptStep = { content?: string; toolCalls?: Array<{ id: string; name: string; arguments: string }> }
  function scriptedChat(steps: ScriptStep[]) {
    const calls: Array<Array<Record<string, unknown>>> = []
    let index = 0
    const chat = async (_endpoint: unknown, messages: Record<string, unknown>[]): Promise<{ content: string; toolCalls: Array<{ id: string; name: string; arguments: string }>; usage: null; finishReason: string }> => {
      calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
      const step = steps[index] ?? { content: '好的' }
      index += 1
      const toolCalls = (step.toolCalls ?? []).map((tc) => ({ ...tc }))
      return { content: step.content ?? '', toolCalls, usage: null, finishReason: toolCalls.length ? 'tool_calls' : 'stop' }
    }
    return { chat, calls }
  }
  const fakeEndpoint = async () => ({
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'probe-key',
    model: 'probe-model',
    providerKey: 'probe',
    vision: true,
  })

  const sections = ['fixture', 'build', 'expand', 'turn']
  const runners: Record<string, () => Promise<void>> = {
    async fixture() {
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg) {
        skip('本机无 ffmpeg：跳过工作区图片探针（无法生成测试图片与缩放编码）')
        return
      }
      const prepared = await engine.prepareWorkspace({ content: `把这 ${IMAGE_COUNT} 张照片做成一支纪念短片`, requestKey: 'probe_wsi_prepare' })
      state.sessionId = prepared.sessionId
      state.projectId = prepared.projectId
      ensureProjectDirs(state.projectId)
      let originalTotal = 0
      for (let i = 0; i < IMAGE_COUNT; i += 1) {
        const name = `photo-${i + 1}.jpg`
        const relPath = relPathOf(state.projectId, 'source', `${Date.now()}-${name}`)
        const absPath = absPathOf(relPath)
        const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=2400x1600:rate=1:duration=1', '-frames:v', '1', '-q:v', '2', absPath], { timeout: 60_000, windowsHide: true })
        if (r.error || r.status !== 0 || !existsSync(absPath)) {
          skip('ffmpeg 生成测试图片失败：跳过工作区图片探针')
          return
        }
        const bytes = readFileSync(absPath).byteLength
        originalTotal += Math.ceil(bytes / 3) * 4
        const asset = await registerAsset(state.projectId, {
          name,
          kind: 'image',
          purpose: 'source',
          relPath,
          mime: 'image/jpeg',
          ext: '.jpg',
          fileSize: bytes,
        })
        state.assetIds.push(asset.id)
      }
      state.originalBase64Total = originalTotal
      check(state.assetIds.length === IMAGE_COUNT, `夹具就绪：${IMAGE_COUNT} 张原尺寸测试图片已登记为项目素材`)
    },

    async build() {
      if (!state.assetIds.length) return
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, state.sessionId))
      const messages = await buildTurnMessages({
        session: session!,
        projectId: state.projectId,
        currentVersion: null,
        historyTurns: [],
        content: `把这 ${IMAGE_COUNT} 张照片做成一支纪念短片`,
        attachmentIds: state.assetIds,
        vision: true,
      })
      state.messages = messages
      const last = messages[messages.length - 1] as { role?: string; content?: unknown }
      const parts = Array.isArray(last?.content) ? (last.content as Array<Record<string, unknown>>) : []
      const imageParts = parts.filter((p) => p?.type === 'image_url')
      check(parts[0]?.type === 'text' && String(parts[0]?.text ?? '').includes(`#${state.assetIds[0]}`), '首条用户消息文本列出本轮附件素材')
      check(imageParts.length === IMAGE_COUNT, `首条消息送出全部 ${IMAGE_COUNT} 张图（不再截断为 4 张，实得 ${imageParts.length}）`)
      const urls = imageParts.map((p) => String((p.image_url as { url?: unknown } | undefined)?.url ?? ''))
      check(
        state.assetIds.every((id, i) => urls[i] === `acs-asset://${id}`),
        '消息里的图片是轻量资产占位（按附件顺序逐张对应）',
      )
      check(!urls.some((u) => u.startsWith('data:')), '装配出的消息不含 base64 data URI')
      const serialized = JSON.stringify(messages)
      check(serialized.length < 30_000, `含图消息序列化体积保持轻量（实得 ${serialized.length} 字符）`)
    },

    async expand() {
      if (!state.messages.length) return
      const before = JSON.stringify(state.messages)
      const expanded = await expandMessageImages(state.messages, state.projectId)
      check(JSON.stringify(state.messages) === before, '展开返回新数组、不改原消息（loop_state 仍是占位）')
      const last = expanded[expanded.length - 1] as { content?: unknown }
      const parts = Array.isArray(last?.content) ? (last.content as Array<Record<string, unknown>>) : []
      const urls = parts.filter((p) => p?.type === 'image_url').map((p) => String((p.image_url as { url?: unknown } | undefined)?.url ?? ''))
      check(urls.length === IMAGE_COUNT, `发请求前把 ${IMAGE_COUNT} 张占位全部展开为图片`)
      check(
        urls.every((u) => u.startsWith('data:image/jpeg;base64,') && u.length > 500),
        '展开结果是 JPEG data URI（缩放编码后内联）',
      )
      const expandedTotal = urls.reduce((sum, u) => sum + u.length, 0)
      check(expandedTotal < state.originalBase64Total, `展开后体积小于原图 base64 总量（${expandedTotal} < ${state.originalBase64Total}）`)
      const ffprobe = resolveFfprobe()
      if (ffprobe) {
        const tmpFile = join(tmpdir(), `acs-probe-wsi-${Date.now()}.jpg`)
        try {
          writeFileSync(tmpFile, Buffer.from(urls[0]!.split(',')[1]!, 'base64'))
          const size = probeMediaSize(tmpFile)
          check(!!size && size.width <= VISION_IMAGE_WIDTH && size.height <= VISION_IMAGE_WIDTH, `缩放图最长边 ≤${VISION_IMAGE_WIDTH}px（实得 ${size?.width}×${size?.height}）`)
        } finally {
          try {
            rmSync(tmpFile, { force: true })
          } catch {
            /* 临时件清理失败忽略 */
          }
        }
      } else {
        skip('本机无 ffprobe：跳过缩放后尺寸核对')
      }
      // 同一缓存重复展开结果一致
      const cache = new Map<number, string>()
      const first = await expandMessageImages(state.messages, state.projectId, cache)
      const second = await expandMessageImages(state.messages, state.projectId, cache)
      check(JSON.stringify(first) === JSON.stringify(second) && cache.size === IMAGE_COUNT, '同轮缓存复用：重复展开结果一致且按图缓存')
      const direct = await assetToVisionDataUri(state.assetIds[0]!, state.projectId)
      check(direct === urls[0], 'assetToVisionDataUri 与消息展开取同一编码结果')

      // 单图不可读：该占位换文字说明，不当成图片地址外发
      const broken = JSON.parse(JSON.stringify(state.messages)) as Array<Record<string, unknown>>
      const userMsg = broken[broken.length - 1] as { content?: Array<Record<string, unknown>> }
      const imgPart = userMsg.content?.find((p) => p?.type === 'image_url') as { image_url?: { url?: string } } | undefined
      if (imgPart?.image_url) imgPart.image_url.url = 'acs-asset://999999'
      const degraded = await expandMessageImages(broken, state.projectId)
      const degradedParts = (degraded[degraded.length - 1] as { content?: Array<Record<string, unknown>> }).content ?? []
      check(degradedParts.some((p) => p?.type === 'text' && String(p.text ?? '').includes('无法读取')) && !JSON.stringify(degraded).includes('acs-asset://999999'), '缺失图片的占位降级为文字说明（不外泄内部占位地址）')
    },

    async turn() {
      if (!state.assetIds.length) return
      const script = scriptedChat([{ content: '收到照片了。' }])
      const started = await engine.startTurn({ sessionId: state.sessionId, content: `把这 ${IMAGE_COUNT} 张照片做成一支纪念短片`, requestKey: 'probe_wsi_turn_1', attachmentIds: state.assetIds }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(turn?.status === 'completed', '发起带图轮次正常收口')
      const sent = script.calls[0] ?? []
      const sentUser = sent[sent.length - 1] as { content?: unknown } | undefined
      const sentParts = Array.isArray(sentUser?.content) ? (sentUser.content as Array<Record<string, unknown>>) : []
      const sentImages = sentParts.filter((p) => p?.type === 'image_url')
      check(sentImages.length === IMAGE_COUNT && sentImages.every((p) => String((p.image_url as { url?: unknown } | undefined)?.url ?? '').startsWith('data:image/jpeg;base64,')), `真正发往模型的请求带全部 ${IMAGE_COUNT} 张展开后的图片`)
      const loopState = turn?.loopState ?? ''
      check(loopState.includes('acs-asset://') && !loopState.includes('data:image'), '落库 loop_state 只存占位、无 base64 图片数据')
      check(loopState.length < 60_000, `单轮 loop_state 体积保持轻量（实得 ${loopState.length} 字节）`)
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, state.sessionId))
      check(session?.status === 'idle' && session?.activeTurnId === null, '收口后会话回到 idle')

      // 图片参考塞进 generate_text：工具层明确拒绝并指路，不落到「文本模型无法读取」的占位说明
      const genScript = scriptedChat([{ toolCalls: [{ id: 'gen-img', name: 'generate_text', arguments: JSON.stringify({ prompt: '逐张描述这些照片', reference_asset_ids: [state.assetIds[0]] }) }] }, { content: '图片参考不能注入文本生成，我改用对话里直接看到的图片。' }])
      const genTurn = await engine.startTurn({ sessionId: state.sessionId, content: '逐张描述这些照片', requestKey: 'probe_wsi_turn_gen_reject' }, { chat: genScript.chat as never, resolveEndpoint: fakeEndpoint })
      await genTurn.done
      const [genRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, genTurn.turnId))
      const genState = JSON.parse(genRow?.loopState ?? '{}') as { messages?: Array<{ role?: string; content?: string }> }
      const genResult = (genState.messages ?? [])
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(String(m.content ?? '{}')) as { ok?: boolean; error?: { code?: string; message?: string } })
        .find((r) => r.ok === false)
      check(genResult?.error?.code === 'bad_asset' && String(genResult?.error?.message ?? '').includes('不是文本资产'), 'generate_text 传图片参考被拒（bad_asset 说明非文本资产）')
      check(String(genResult?.error?.message ?? '').includes('run_template') && String(genResult?.error?.message ?? '').includes('已直接可见'), '拒绝文案指路：图片在消息里可见、模板走 run_template')
    },
  }

  await runSections({
    log,
    title: '对话工作区图片入模与循环状态',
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
