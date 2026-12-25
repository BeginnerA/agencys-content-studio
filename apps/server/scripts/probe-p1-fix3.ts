/**
 * 删除归属、素材登记真值与 SRT 字符集的收口探针。
 * 手动执行：cd apps/server && npx tsx scripts/probe-p1-fix3.ts [--section=...]
 * 隔离策略：isolatedEnv('p1-fix3') 先于任何 src 动态导入；fetch 仅放行一次性离线图片桩，零网络零付费。
 * 删除归属节的影子项目 + 旧版会话行改用「在线项目创建路由盖章 + 直插会话行」构造：
 * 旧版轻松创作会话创建入口（planning.createSession）已整模块删除，历史行仍要能被安全删除，故只夹具数据、不夹具服务。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup, tmp } = isolatedEnv('p1-fix3', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['delete-ownership', 'media-register', 'srt-charset'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-p1-fix3')
const checker = makeChecker(log)
const check = checker.check

let sequence = 0

await runSections({
  log,
  title: 'P1-FIX3',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成')
  },
  runners: {
    'delete-ownership': async () => {
      const { db } = await import('../src/db')
      const { assets, creationSessions, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { parseCallerStamp } = await import('../src/services/run-delete')
      const { writeTextAsset } = await import('../src/services/storage')

      // 历史 easy 会话的夹具按落库口径构造：归属戳仍由在线的项目创建路由盖（X-Caller-Id → settings 内部键），
      // 再把项目改成 draft 影子态、挂一条旧版会话行——旧版会话创建入口已退场，但库里的历史行必须仍能被安全删除。
      const create = async (caller?: string): Promise<{ status: number; sessionId: number; projectId: number }> => {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (caller) headers['X-Caller-Id'] = caller
        const res = await app.request('/api/v1/projects', { method: 'POST', headers, body: JSON.stringify({ name: `p1-fix3-${++sequence}-${Date.now()}`, genre: 'other', template_key: 'quick-video', brief: '删除归属探针项目' }) })
        const body = (await res.json().catch(() => ({}))) as { project?: { id?: number } }
        const projectId = body.project?.id ?? -1
        const t = Date.now()
        await db.update(projects).set({ status: 'draft', updatedAt: t }).where(eq(projects.id, projectId))
        const requestKey = `p1-fix3-${sequence}-${t}`
        await db.insert(creationSessions).values({ projectId, requestKey, status: 'draft', planRevision: 0, runtimeVersion: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        const [row] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, requestKey))
        return { status: res.status, sessionId: row!.id, projectId }
      }
      const del = async (sessionId: number, opts: { caller?: string; confirm?: boolean } = {}): Promise<{ status: number; mode: string; projectId: number | null; reason: string }> => {
        const headers: Record<string, string> = {}
        if (opts.caller) headers['X-Caller-Id'] = opts.caller
        const query = opts.confirm ? '?confirm_foreign=1' : ''
        const res = await app.request(`/api/v1/creation-sessions/${sessionId}${query}`, { method: 'DELETE', headers })
        const body = (await res.json().catch(() => ({}))) as { mode?: string; projectId?: number | null; reason?: string }
        return { status: res.status, mode: body.mode ?? '', projectId: body.projectId ?? null, reason: body.reason ?? '' }
      }
      const projectExists = async (id: number): Promise<boolean> => (await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id))).length > 0
      const assetExists = async (id: number): Promise<boolean> => (await db.select({ id: assets.id }).from(assets).where(eq(assets.id, id))).length > 0
      const sessionExists = async (id: number): Promise<boolean> => (await db.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.id, id))).length > 0

      // ① 同主建同主删：戳随创建请求写入，删除时匹配放行，项目与资产一并清除
      const same = await create('probe-p1-fix3-A')
      const [sameProj] = await db.select().from(projects).where(eq(projects.id, same.projectId))
      check(same.status === 201 && parseCallerStamp(sameProj?.settings) === 'probe-p1-fix3-A', '创建会话携带调用方标识时影子项目写入归属戳')
      const sameDel = await del(same.sessionId, { caller: 'probe-p1-fix3-A' })
      check(sameDel.status === 200 && sameDel.mode === 'draft_purged' && sameDel.projectId === same.projectId, '同主删除：仍然连带清除影子项目')
      check(!(await projectExists(same.projectId)) && !(await sessionExists(same.sessionId)), '同主删除后影子项目与会话行均已清除')

      // ② 异主删除：降级仅删会话，项目与资产保留，原因指名归属信息与显式放行方式
      const foreign = await create('probe-p1-fix3-A')
      const foreignAsset = await writeTextAsset(foreign.projectId, { name: 'keep.txt', content: '保留素材', purpose: 'reference' })
      const foreignDel = await del(foreign.sessionId, { caller: 'probe-p1-fix3-B' })
      check(foreignDel.status === 200 && foreignDel.mode === 'session_only' && foreignDel.reason.includes(`#${foreign.projectId}`) && foreignDel.reason.includes('probe-p1-fix3-A') && foreignDel.reason.includes('probe-p1-fix3-B') && foreignDel.reason.includes('归属') && foreignDel.reason.includes('confirm_foreign=1'), '异主删除：降级仅删会话并回传指名归属原因与显式放行方式')
      check((await projectExists(foreign.projectId)) && (await assetExists(foreignAsset.id)), '异主删除后影子项目与其资产原样保留')
      check(!(await sessionExists(foreign.sessionId)), '异主删除仍清除会话记录')

      // ③ 无调用方标识删除已盖戳项目：与异主同口径保护，不连带清项目
      const noHeader = await create('probe-p1-fix3-A')
      const noHeaderAsset = await writeTextAsset(noHeader.projectId, { name: 'keep-no-header.txt', content: '保留素材', purpose: 'reference' })
      const noHeaderDel = await del(noHeader.sessionId)
      check(noHeaderDel.status === 200 && noHeaderDel.mode === 'session_only' && noHeaderDel.reason.includes('probe-p1-fix3-A') && noHeaderDel.reason.includes('未声明') && noHeaderDel.reason.includes('归属'), '无调用方标识删除：降级仅删会话并指明本次未声明标识')
      check((await projectExists(noHeader.projectId)) && (await assetExists(noHeaderAsset.id)), '无调用方标识删除后影子项目与资产均保留')

      // ④ 显式 confirm_foreign=1 放行本次一个项目：异主删除同同主结果
      const confirmed = await create('probe-p1-fix3-A')
      const confirmedAsset = await writeTextAsset(confirmed.projectId, { name: 'purge-me.txt', content: '可清理素材', purpose: 'reference' })
      const confirmedDel = await del(confirmed.sessionId, { caller: 'probe-p1-fix3-B', confirm: true })
      check(confirmedDel.status === 200 && confirmedDel.mode === 'draft_purged' && !(await projectExists(confirmed.projectId)) && !(await assetExists(confirmedAsset.id)), '显式 confirm_foreign=1 放行本次：异主也可连带清除影子项目与资产')

      // ⑤ 历史未盖戳会话：按归属不明保护，即使删除方声明了标识也不静默清项目
      const legacy = await create()
      const [legacyProj] = await db.select().from(projects).where(eq(projects.id, legacy.projectId))
      check(legacy.status === 201 && parseCallerStamp(legacyProj?.settings) === null, '未声明标识创建：影子项目按归属不明留空戳')
      const legacyAsset = await writeTextAsset(legacy.projectId, { name: 'legacy-keep.txt', content: '历史素材', purpose: 'reference' })
      const legacyDel = await del(legacy.sessionId, { caller: 'probe-p1-fix3-A' })
      check(legacyDel.status === 200 && legacyDel.mode === 'session_only' && legacyDel.reason.includes('未标记') && legacyDel.reason.includes('归属') && (await projectExists(legacy.projectId)) && (await assetExists(legacyAsset.id)), '历史未盖戳会话按归属不明保护：不得静默清项目与资产')
    },

    'media-register': async () => {
      const { db } = await import('../src/db')
      const { projects } = await import('../src/db/schema')
      const { resolveFfmpeg, resolveFfprobe } = await import('../src/services/ffmpeg')
      const ffmpeg = resolveFfmpeg()
      if (!ffmpeg || !resolveFfprobe()) {
        checker.skip('缺少 ffmpeg/ffprobe，跳过媒体登记实测')
        return
      }
      const now = Date.now()
      const [project] = await db.insert(projects).values({ name: 'p1-fix3-media', brief: 'b', genre: 'other', templateKey: 'easy-video', status: 'draft', tags: '[]', settings: '{}', createdAt: now, updatedAt: now }).returning()
      const pngPath = join(tmp, 'p1-fix3-fixture.png')
      try {
        const gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=16x10', '-frames:v', '1', '-update', '1', pngPath], { timeout: 120_000, windowsHide: true })
        if (gen.status !== 0) {
          check(false, `生成 PNG 夹具失败：${String(gen.stderr ?? '').slice(-120)}`)
          return
        }
        const pngBytes = readFileSync(pngPath)
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (url === 'https://probe.invalid/assets/pic.png?sig=offline') return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
          throw new Error(`探针禁止网络请求: ${url}`)
        }) as typeof fetch
        try {
          const { saveGeneratedMedia } = await import('../src/services/net')
          const urlAsset = await saveGeneratedMedia({
            projectId: project!.id,
            kind: 'image',
            purpose: 'probe-media',
            prompt: '离线图片桩',
            params: {},
            source: { kind: 'url', url: 'https://probe.invalid/assets/pic.png?sig=offline' },
          })
          check(urlAsset.mime === 'image/png', `URL 后缀识别与 MIME 映射一致（实得 ${urlAsset.mime}）`)
          check(urlAsset.width === 16 && urlAsset.height === 10, `URL 分支从落盘文件实测宽高（实得 ${urlAsset.width}x${urlAsset.height}）`)
          const b64Asset = await saveGeneratedMedia({
            projectId: project!.id,
            kind: 'image',
            purpose: 'probe-media',
            prompt: 'base64 图片',
            params: {},
            source: { kind: 'base64', data: pngBytes.toString('base64'), mime: 'image/png' },
          })
          check(b64Asset.mime === 'image/png' && b64Asset.width === 16 && b64Asset.height === 10, `base64 分支同样补 MIME 与实测宽高（实得 ${b64Asset.mime}/${b64Asset.width}x${b64Asset.height}）`)
        } finally {
          globalThis.fetch = originalFetch
        }
      } finally {
        rmSync(pngPath, { force: true })
      }
    },

    'srt-charset': async () => {
      const { mimeOfExt, withUtf8Charset } = await import('../src/services/storage')
      check(mimeOfExt('.srt') === 'application/x-subrip', `SRT 扩展名归一到唯一 MIME 真源（实得 ${mimeOfExt('.srt')}）`)
      check(withUtf8Charset('application/x-subrip') === 'application/x-subrip; charset=utf-8', 'application/x-subrip 补齐 UTF-8 字符集')
      check(withUtf8Charset('text/plain') === 'text/plain; charset=utf-8', 'text/plain 仍补齐 UTF-8 字符集')
      check(withUtf8Charset('application/x-subrip; charset=gbk') === 'application/x-subrip; charset=gbk', '已带 charset 的 MIME 原样返回')
      check(withUtf8Charset('image/png') === 'image/png', '二进制 MIME 不得被追加 charset')
    },
  },
})
