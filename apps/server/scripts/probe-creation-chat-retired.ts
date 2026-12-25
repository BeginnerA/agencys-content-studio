/**
 * 旧版轻松创作会话入口退场探针（真库隔离环境 + 真实 HTTP 入口，零网络零付费）。
 *
 * 覆盖：
 *   - 会话创建入口（POST /creation-sessions、/from-pack）→ 410 easy_retired，契约畸形 JSON 仍 400；
 *   - 会话级旧写入口（反向参考包保存 / 素材选取 / 参考绑定 / 配乐档位 / 消息）→ 410 easy_retired 且零写库；
 *   - 旧版会话附件上传 → 410；工作区会话（runtime_version=2）复用同一上传入口仍受理；
 *   - 读入口保留：旧版会话详情仍可读；不存在的会话仍 404（不因退场掩盖编号错误）。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('creation-chat-retired')

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-creation-chat-retired')
  const checker = makeChecker(log)
  const check = checker.check

  const { initDb, db } = await import('../src/db')
  const { assets, creationMessages, creationSessions, projects } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { app } = await import('../src/app')
  const { prepareWorkspace } = await import('../src/services/creation-workspace/turn-engine')
  await initDb()

  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: '旧会话退场探针', brief: 'b', genre: 'other', templateKey: 'talking-clip', status: 'draft', tags: '[]', createdAt: now, updatedAt: now }).returning()
  const [legacySession] = await db
    .insert(creationSessions)
    .values({ projectId: project!.id, requestKey: `retired-legacy-${now}`, status: 'draft', createdAt: now, updatedAt: now })
    .returning()
  const legacyId = legacySession!.id

  const post = async (path: string, body: unknown, rawBody?: string) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody ?? JSON.stringify(body),
    })
  const patch = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const errorOf = async (res: Response): Promise<{ status: number; code: string; message: string }> => {
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    return { status: res.status, code: String(body.error?.code ?? ''), message: String(body.error?.message ?? '') }
  }
  const expectRetired = async (res: Response, phrase: string, label: string): Promise<void> => {
    const err = await errorOf(res)
    check(err.status === 410 && err.code === 'easy_retired' && err.message.includes(phrase), `${label} → 410 easy_retired（${err.status}/${err.code}）`)
  }
  const counts = async (): Promise<string> => {
    const sessions = await db.select({ id: creationSessions.id }).from(creationSessions)
    const messages = await db.select({ id: creationMessages.id }).from(creationMessages)
    const assetRows = await db.select({ id: assets.id }).from(assets)
    return JSON.stringify({ sessions: sessions.length, messages: messages.length, assets: assetRows.length })
  }

  const sections = ['create', 'write', 'upload-bridge', 'read-kept']
  const runners: Record<string, () => Promise<void>> = {
    async create() {
      const before = await counts()
      await expectRetired(await post('/api/v1/creation-sessions', { content: '旧会话', requestKey: `retired-create-${Date.now()}`, deferPlanning: true }), '旧版会话创建入口不再受理', 'POST /creation-sessions')
      await expectRetired(await post('/api/v1/creation-sessions/from-pack', { packAssetId: 1, content: '旧会话', requestKey: `retired-pack-${Date.now()}` }), '旧版会话创建入口不再受理', 'POST /creation-sessions/from-pack')
      const bad = await post('/api/v1/creation-sessions', {}, '{not-json')
      const badErr = await errorOf(bad)
      check(badErr.status === 400 && badErr.code === 'bad_json', '创建入口退场后仍保留畸形 JSON 的 400 bad_json 契约')
      check((await counts()) === before, '创建入口退场拒绝零写入（会话/消息/资产计数不变）')
    },

    async write() {
      const before = await counts()
      const missing = await post('/api/v1/creation-sessions/999999/messages', { content: 'x', requestKey: 'retired-missing' })
      check(missing.status === 404, '不存在的会话仍先回 404（退场拒绝不掩盖编号错误）')
      await expectRetired(await post(`/api/v1/creation-sessions/${legacyId}/messages`, { content: '再加一句', requestKey: `retired-msg-${Date.now()}` }), '旧版会话写入口不再受理', 'POST /:id/messages')
      await expectRetired(await post(`/api/v1/creation-sessions/${legacyId}/reverse-pack`, {}), '旧版会话写入口不再受理', 'POST /:id/reverse-pack')
      await expectRetired(await post(`/api/v1/creation-sessions/${legacyId}/attachments/from-asset`, { assetId: 1, role: 'style' }), '旧版会话写入口不再受理', 'POST /:id/attachments/from-asset')
      await expectRetired(await patch(`/api/v1/creation-sessions/${legacyId}/attachments/1/ref`, { role: 'style' }), '旧版会话写入口不再受理', 'PATCH /:id/attachments/:assetId/ref')
      await expectRetired(await patch(`/api/v1/creation-sessions/${legacyId}/music`, { mode: 'library' }), '旧版会话写入口不再受理', 'PATCH /:id/music')
      const badRef = await patch(`/api/v1/creation-sessions/${legacyId}/attachments/abc/ref`, { role: 'style' })
      check(badRef.status === 400, '旧参考绑定入口仍保留非法素材编号的 400 契约')
      check((await counts()) === before, '旧写入口退场拒绝零写入（会话/消息/资产计数不变）')
    },

    async 'upload-bridge'() {
      const legacyRes = await app.request(`/api/v1/creation-sessions/${legacyId}/attachments`, {
        method: 'POST',
        body: new FormData(),
      })
      await expectRetired(legacyRes, '旧版会话写入口不再受理', '旧版会话附件上传')
      const ws = await prepareWorkspace({ content: '工作区上传桥', requestKey: `retired-ws-${Date.now()}` })
      const form = new FormData()
      form.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'bridge.png', { type: 'image/png' }))
      const wsRes = await app.request(`/api/v1/creation-sessions/${ws.sessionId}/attachments`, { method: 'POST', body: form })
      check(wsRes.status === 201, `工作区会话仍可复用附件上传入口（HTTP ${wsRes.status}）`)
      const [row] = await db.select().from(creationSessions).where(eq(creationSessions.id, ws.sessionId))
      check(row?.runtimeVersion === 2, '上传桥仅对 runtime_version=2 的工作区会话开放')
    },

    async 'read-kept'() {
      const detail = await app.request(`/api/v1/creation-sessions/${legacyId}`)
      check(detail.status === 200, '旧版会话详情读入口保留（历史只读可查）')
      const list = await app.request('/api/v1/creation-sessions')
      check(list.status === 200, '旧版会话列表读入口保留')
    },
  }

  await runSections({
    log,
    title: 'Creation-Chat-Retired',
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
