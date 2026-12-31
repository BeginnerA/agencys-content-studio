/**
 * 多轨剪辑器探针（文档契约 / CRUD 与乐观并发 / 运行时间轴导入 / 多轨渲染 / 多轨工程交换 / 重启恢复）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m83.ts [--section=schema|crud|validation|from-run|render|exchange|recovery]
 *
 * 隔离策略：isolatedEnv('m83', bridge templates) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零计费：全程挂 fetch 记录桩并断言出网次数为 0。
 * 本机无可用 ffmpeg 时，渲染节按三态约定显式登记 SKIP（不冒充通过）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL/SKIP 词元。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'

const { cleanup: envCleanup } = isolatedEnv('m83', { bridge: ['templates'] })

const SECTIONS = ['schema', 'crud', 'validation', 'from-run', 'render', 'exchange', 'recovery'] as const

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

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
    const { assets, editDocuments, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { unzipSync } = await import('fflate')
    const { absPathOf, ensureProjectDirs, registerAsset, relPathOf, purposeSubDir } = await import('../src/services/storage')
    const { resolveFfmpeg, probeMediaDuration } = await import('../src/services/ffmpeg')
    const { resolveCjkFont } = await import('../src/pipeline/actions/ffmpeg-merge/title-card')
    const { recoverInterruptedEditRenders } = await import('../src/services/edit-timeline/render')
    const log = createLogger('probe-m83')
    const checker: Checker = makeChecker(log)
    const check = checker.check
    await initDb()
    const jreq = makeJreq(app)

    const mkProject = async (name: string): Promise<number> => {
      const r = await jreq('POST', '/api/v1/projects', { name, template_key: 'mengbao-episode' })
      if (r.status !== 201 || !r.body?.project?.id) throw new Error(`夹具项目创建失败：${JSON.stringify(r.body)}`)
      return Number(r.body.project.id)
    }
    const mkEpisode = async (pid: number): Promise<number> => {
      const r = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '探针剧', total_episodes: 2 })
      const eps = (r.body?.episodes ?? []) as Array<{ id: number }>
      if (r.status !== 201 || eps.length === 0) throw new Error(`夹具剧集创建失败：${JSON.stringify(r.body)}`)
      return Number(eps[0]!.id)
    }
    const mkDoc = async (pid: number, body: Record<string, unknown>): Promise<any> => {
      const r = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, body)
      if (r.status !== 201 || !r.body?.document?.id) throw new Error(`夹具剪辑文档创建失败：${JSON.stringify(r.body)}`)
      return r.body.document
    }
    const mkAsset = async (pid: number, kind: 'video' | 'image' | 'audio' | 'text', name: string, opts: { duration?: number; bytes?: Uint8Array } = {}): Promise<{ id: number; relPath: string }> => {
      ensureProjectDirs(pid)
      const ext = kind === 'video' ? 'mp4' : kind === 'image' ? 'png' : kind === 'audio' ? 'wav' : 'srt'
      const relPath = relPathOf(pid, 'source', `fixture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`)
      const bytes = opts.bytes ?? new Uint8Array(0)
      writeFileSync(absPathOf(relPath), bytes)
      const row = await registerAsset(pid, {
        name,
        kind,
        purpose: 'source',
        relPath,
        mime: kind === 'video' ? 'video/mp4' : kind === 'image' ? 'image/png' : kind === 'audio' ? 'audio/wav' : 'application/x-subrip',
        ext,
        fileSize: bytes.byteLength,
        duration: opts.duration,
      })
      return { id: row.id, relPath }
    }

    const genMedia = (ffmpeg: string, abs: string, kind: 'video' | 'image' | 'audio'): boolean => {
      const args = kind === 'image' ? ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120', '-frames:v', '1', abs] : kind === 'video' ? ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=25:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '2', abs] : ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', '-t', '2', abs]
      const r = spawnSync(ffmpeg, args, { timeout: 60_000, windowsHide: true })
      return r.status === 0 && existsSync(abs)
    }

    const mkMediaAssets = async (ffmpeg: string, pid: number): Promise<{ image: number; video: number; audio: number }> => {
      ensureProjectDirs(pid)
      const make = async (kind: 'image' | 'video' | 'audio', ext: string, duration?: number): Promise<number> => {
        const relPath = relPathOf(pid, 'source', `real-${kind}-${Date.now()}.${ext}`)
        const abs = absPathOf(relPath)
        const ok = genMedia(ffmpeg, abs, kind)
        if (!ok) throw new Error(`ffmpeg 生成测试媒体失败: ${kind}`)
        const row = await registerAsset(pid, {
          name: `real-${kind}.${ext}`,
          kind,
          purpose: 'source',
          relPath,
          mime: kind === 'video' ? 'video/mp4' : kind === 'image' ? 'image/png' : 'audio/wav',
          ext,
          fileSize: statSync(abs).size,
          duration,
        })
        return row.id
      }
      const image = await make('image', 'png')
      const video = await make('video', 'mp4', 2)
      const audio = await make('audio', 'wav', 2)
      return { image, video, audio }
    }

    const pollRender = async (docId: number, timeoutMs = 90_000): Promise<any> => {
      const deadline = Date.now() + timeoutMs
      let last: any = null
      while (Date.now() < deadline) {
        last = await jreq('GET', `/api/v1/edit-documents/${docId}/render-status`)
        const st = last.body?.renderStatus
        if (last.status === 200 && st && st !== 'rendering') return last
        await new Promise((res) => setTimeout(res, 120))
      }
      return last
    }

    const S = {
      schema: async (): Promise<void> => {
        const cols = await sqlite.execute("PRAGMA table_info('edit_documents')")
        const colMap = new Map(cols.rows.map((r) => [String(r.name), r]))
        const expected = ['id', 'project_id', 'episode_id', 'run_id', 'name', 'fps', 'width', 'height', 'doc', 'doc_rev', 'render_status', 'render_asset_id', 'render_error', 'created_at', 'updated_at']
        check(expected.every((c) => colMap.has(c)) && colMap.size === expected.length, `edit_documents 十五列齐全（实得 ${[...colMap.keys()].join(',')}）`)
        check(Number(colMap.get('id')?.pk) === 1 && Number(colMap.get('project_id')?.notnull) === 1 && Number(colMap.get('doc')?.notnull) === 1, 'id 主键且 project_id/doc 非空')
        check(Number(colMap.get('episode_id')?.notnull) === 0 && Number(colMap.get('run_id')?.notnull) === 0 && Number(colMap.get('render_asset_id')?.notnull) === 0, 'episode_id/run_id/render_asset_id 可空')
        check(String(colMap.get('fps')?.dflt_value ?? '') === '25' && String(colMap.get('doc_rev')?.dflt_value ?? '') === '0' && String(colMap.get('render_status')?.dflt_value ?? '').includes('idle'), 'fps/doc_rev/render_status 默认值由迁移落库')
        const idx = await sqlite.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='edit_documents'")
        const names = idx.rows.map((r) => String(r.name))
        check(names.includes('idx_edit_documents_project') && names.includes('idx_edit_documents_project_episode'), '项目与项目+集索引由迁移落库')
        check(purposeSubDir('edit_render') === 'video', 'edit_render 归入 video 目录')
        const { PURGE_OWNERSHIP } = await import('../src/services/project-purge-scope')
        check(PURGE_OWNERSHIP['edit_documents']?.mode === 'project', '项目彻底删除归属表登记 edit_documents')
        check(egress === 0, 'schema 节全程零出网')
      },

      crud: async (): Promise<void> => {
        const pid = await mkProject('多轨文档 CRUD')
        const epId = await mkEpisode(pid)
        const emptyList = await jreq('GET', `/api/v1/projects/${pid}/edit-documents`)
        check(emptyList.status === 200 && Array.isArray(emptyList.body?.items) && emptyList.body.items.length === 0, `新项目剪辑文档列表为空（实得 ${JSON.stringify(emptyList.body)}）`)

        const d1 = await mkDoc(pid, { name: '空文档' })
        check(d1.projectId === pid && d1.name === '空文档' && d1.docRev === 0 && d1.renderStatus === 'idle' && d1.renderDocRev === null && d1.renderStale === false && d1.trackCount === 0 && d1.clipCount === 0 && d1.totalSec === 0, `新建空文档回传默认状态（实得 ${JSON.stringify(d1)}）`)
        check(d1.doc?.version === 1 && Array.isArray(d1.doc?.tracks) && d1.doc.tracks.length === 0 && d1.fps === 25 && d1.width === 1080 && d1.height === 1920, '默认文档 version=1 / 空轨 / 25fps / 1080x1920')

        const std = await mkDoc(pid, { name: '标准模板', template: 'standard', episodeId: epId })
        const kinds = (std.doc?.tracks ?? []).map((t: any) => t.kind)
        check(std.doc?.tracks?.length === 4 && JSON.stringify(kinds) === JSON.stringify(['video', 'overlay', 'text', 'audio']) && std.episodeId === epId, `standard 模板生成四轨并绑定集（实得 ${JSON.stringify(kinds)}）`)

        const got = await jreq('GET', `/api/v1/edit-documents/${d1.id}`)
        check(got.status === 200 && got.body?.document?.id === d1.id && got.body?.document?.doc?.version === 1, `按 id 读取文档（实得 ${got.status}）`)
        const missing = await jreq('GET', '/api/v1/edit-documents/999999')
        check(missing.status === 404 && missing.body?.error?.code === 'not_found', '缺失文档拒 404')
        const badId = await jreq('GET', '/api/v1/edit-documents/abc')
        check(badId.status === 400 && badId.body?.error?.code === 'bad_id', '非法文档 id 拒 400 bad_id')

        const renamed = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, { name: '改名文档' })
        check(renamed.status === 200 && renamed.body?.document?.name === '改名文档' && renamed.body?.document?.docRev === 0, '仅改名不消耗文档版本')
        const emptyPatch = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, {})
        check(emptyPatch.status === 400 && emptyPatch.body?.error?.code === 'empty_patch', '空 patch 拒 400 empty_patch')
        const noRev = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, { doc: { version: 1, tracks: [] } })
        check(noRev.status === 400 && noRev.body?.error?.code === 'bad_rev', '带 doc 缺 rev 拒 400 bad_rev')
        const stale = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, { doc: { version: 1, tracks: [] }, rev: 5 })
        check(stale.status === 409 && stale.body?.error?.code === 'rev_conflict', `rev 不一致拒 409 rev_conflict（实得 ${stale.status}/${stale.body?.error?.code}）`)
        const saved = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, {
          rev: 0,
          doc: {
            version: 1,
            tracks: [{ id: 'tv', kind: 'video', name: '视频', muted: false, locked: false, clips: [{ id: 'c1', assetId: 1, startSec: 0, inSec: 0, outSec: 2 }] }],
          },
        })
        check(saved.status === 200 && saved.body?.document?.docRev === 1 && saved.body?.document?.clipCount === 1 && saved.body?.document?.totalSec === 2, `正确 rev 保存成功并递增 docRev（实得 ${saved.status}/${saved.body?.document?.docRev}）`)
        const stale2 = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, { doc: { version: 1, tracks: [] }, rev: 0 })
        check(stale2.status === 409, '旧 rev 再次提交仍拒 409')
        const nextSave = await jreq('PATCH', `/api/v1/edit-documents/${d1.id}`, { doc: { version: 1, tracks: [] }, rev: 1 })
        check(nextSave.status === 200 && nextSave.body?.document?.docRev === 2 && nextSave.body?.document?.clipCount === 0, '递增后的 rev 可继续保存')

        const list = await jreq('GET', `/api/v1/projects/${pid}/edit-documents`)
        check(list.status === 200 && list.body?.items?.length === 2 && list.body.items[0]?.doc === undefined, '列表两条且不带完整 doc')
        const byEp = await jreq('GET', `/api/v1/projects/${pid}/edit-documents?episodeId=${epId}`)
        check(byEp.status === 200 && byEp.body?.items?.length === 1 && byEp.body.items[0]?.id === std.id, '按 episodeId 过滤只回该集文档')
        const badEpQ = await jreq('GET', `/api/v1/projects/${pid}/edit-documents?episodeId=abc`)
        check(badEpQ.status === 400 && badEpQ.body?.error?.code === 'bad_id', '非法 episodeId 查询参数拒 400 bad_id')

        const badTpl = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', template: 'cinema' })
        check(badTpl.status === 400 && badTpl.body?.error?.code === 'bad_template', '非法 template 拒 400 bad_template')
        const both = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', template: 'standard', doc: { version: 1, tracks: [] } })
        check(both.status === 400 && both.body?.error?.code === 'bad_input', 'doc 与 template 同传拒 400 bad_input')
        const oddW = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', width: 1921, height: 1080 })
        check(oddW.status === 400 && oddW.body?.error?.code === 'bad_size', '奇数宽拒 400 bad_size')
        const halfSize = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', width: 1280 })
        check(halfSize.status === 400 && halfSize.body?.error?.code === 'bad_size', '只传宽不传高拒 400 bad_size')
        const badFps = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', fps: 0 })
        check(badFps.status === 400 && badFps.body?.error?.code === 'bad_fps', 'fps 越界拒 400 bad_fps')
        const longName = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x'.repeat(101) })
        check(longName.status === 400 && longName.body?.error?.code === 'bad_name', '名称超长拒 400 bad_name')
        const blankName = await mkDoc(pid, { name: '   ' })
        check(blankName.name === '未命名剪辑', '空白名称回落默认名')
        const custom = await mkDoc(pid, { name: '竖屏', fps: 30, width: 720, height: 1280 })
        check(custom.fps === 30 && custom.width === 720 && custom.height === 1280, '自定义 fps 与画幅原样保存')

        const otherPid = await mkProject('多轨文档 CRUD 异项目')
        const otherEp = await mkEpisode(otherPid)
        const badEp = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', episodeId: otherEp })
        check(badEp.status === 400 && badEp.body?.error?.code === 'bad_episode', '异项目集拒 400 bad_episode')
        const pidOnlyRun = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: 'x', runId: 999999 })
        check(pidOnlyRun.status === 400 && pidOnlyRun.body?.error?.code === 'bad_run', '异项目/不存在运行拒 400 bad_run')

        const del = await jreq('DELETE', `/api/v1/edit-documents/${std.id}`)
        check(del.status === 200 && del.body?.ok === true, '删除文档成功')
        const afterDel = await jreq('GET', `/api/v1/edit-documents/${std.id}`)
        check(afterDel.status === 404, '删除后读取 404')
        const delAgain = await jreq('DELETE', `/api/v1/edit-documents/${std.id}`)
        check(delAgain.status === 404, '重复删除 404')
        const patchMissing = await jreq('PATCH', '/api/v1/edit-documents/999999', { name: 'x' })
        check(patchMissing.status === 404, 'PATCH 缺失文档拒 404')

        const missingProjList = await jreq('GET', '/api/v1/projects/999999/edit-documents')
        const missingProjCreate = await jreq('POST', '/api/v1/projects/999999/edit-documents', { name: 'x' })
        const missingProjImport = await jreq('POST', '/api/v1/projects/999999/edit-documents/from-run', { runId: 1 })
        check(missingProjList.status === 404 && missingProjCreate.status === 404 && missingProjImport.status === 404, '缺失项目列表/新建/导入均拒 404')
        check(egress === 0, 'crud 节全程零出网')
      },

      validation: async (): Promise<void> => {
        const pid = await mkProject('多轨文档校验')
        const baseTrack = { id: 'tv', kind: 'video', name: '视频', muted: false, locked: false, clips: [] as any[] }
        const clip = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'c1', assetId: 1, startSec: 0, inSec: 0, outSec: 2, ...over })
        const bad = async (doc: unknown, label: string): Promise<void> => {
          const r = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: label, doc })
          check(r.status === 400 && r.body?.error?.code === 'bad_doc', `${label} 拒 400 bad_doc（实得 ${r.status}/${r.body?.error?.code}）`)
        }
        await bad({ version: 2, tracks: [] }, '错误版本')
        await bad({ version: 1, tracks: [{ ...baseTrack, kind: 'audioo' }] }, '非法轨道类型')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip(), clip({ id: 'c2', startSec: 1.5, outSec: 3 })] }] }, '同轨片段重叠')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ outSec: 0 })] }] }, '时间倒挂')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ outSec: 2 })] }], extra: 1 }, '未知顶层字段')
        await bad(
          {
            version: 1,
            tracks: [
              { ...baseTrack, clips: [clip()] },
              { ...baseTrack, kind: 'overlay', clips: [] },
            ],
          },
          '重复轨道 id',
        )
        await bad(
          {
            version: 1,
            tracks: [
              { ...baseTrack, clips: [clip()] },
              { id: 'to', kind: 'overlay', name: '叠加', muted: false, locked: false, clips: [clip({ assetId: 2 })] },
            ],
          },
          '重复片段 id',
        )
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ assetId: null })] }] }, '视频片段缺资产引用')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null })] }] }, '文字片段缺文字')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null, text: '   ' })] }] }, '文字片段空白文字')
        await bad({ version: 1, tracks: [{ id: 'ta', kind: 'audio', name: '音频', muted: false, locked: false, clips: [clip({ transform: { x: 0, y: 0, w: 10, h: 10, opacity: 1 } })] }] }, '音频片段携带 transform')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ volume: 1 })] }] }, '视频片段携带 volume')
        await bad({ version: 1, tracks: [{ id: 'to', kind: 'overlay', name: '叠加', muted: false, locked: false, clips: [clip({ transition: { type: 'fade', durSec: 0.5 } })] }] }, '叠加片段携带 transition')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ transition: { type: 'wipe', durSec: 0.5 } })] }] }, '非法转场类型')
        await bad({ version: 1, tracks: [{ ...baseTrack, clips: [clip({ transition: { type: 'fade', durSec: 0 } })] }] }, '转场时长非正')
        await bad({ version: 1, tracks: [{ id: 'ta', kind: 'audio', name: '音频', muted: false, locked: false, clips: [clip({ volume: 3 })] }] }, '音量越界')
        await bad({ version: 1, tracks: [{ id: 'to', kind: 'overlay', name: '叠加', muted: false, locked: false, clips: [clip({ transform: { x: 0, y: 0, w: 10, h: 10, opacity: 1.5 } })] }] }, '透明度越界')
        await bad({ version: 1, tracks: [{ id: 'to', kind: 'overlay', name: '叠加', muted: false, locked: false, clips: [clip({ transform: { x: 0, y: 0, w: 0, h: 10, opacity: 1 } })] }] }, '叠加宽为 0')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null, text: '字幕', style: { color: 'red' } })] }] }, '非法文字颜色')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null, text: '字幕', style: { align: 'left' } })] }] }, '非法文字对齐')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null, text: '字幕', style: { x: 1.2 } })] }] }, '文字自由位置 X 越界')
        await bad({ version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ assetId: null, text: '字幕', style: { y: -0.1 } })] }] }, '文字自由位置 Y 越界')

        const boundaryDoc = {
          version: 1,
          tracks: [
            {
              id: 'tv',
              kind: 'video',
              name: '视频',
              muted: false,
              locked: false,
              clips: [clip({ startSec: 0, inSec: 0, outSec: 2 }), clip({ id: 'c2', startSec: 2, inSec: 0.5, outSec: 2.5, transition: { type: 'dissolve', durSec: 2 } })],
            },
            { id: 'to', kind: 'overlay', name: '叠加', muted: true, locked: true, clips: [clip({ id: 'o1', assetId: 2, startSec: 0.2, inSec: 0, outSec: 1, transform: { x: -10, y: 12, w: 80, h: 60, opacity: 0 } })] },
            { id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ id: 't1', assetId: null, startSec: 0.5, inSec: 0, outSec: 1.5, text: '合法文字', style: { fontSize: 24, color: '#ffcc00', outlineColor: '#000000', outlineWidth: 2, align: 'top', x: 0.4, y: 0.8 } })] },
            { id: 'ta', kind: 'audio', name: '音频', muted: false, locked: false, clips: [clip({ id: 'a1', startSec: 0, inSec: 0, outSec: 3, volume: 2, fadeInSec: 0.5, fadeOutSec: 0.5 })] },
          ],
        }
        const okBoundary = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, { name: '边界合法', doc: boundaryDoc })
        check(okBoundary.status === 201 && okBoundary.body?.document?.clipCount === 5 && okBoundary.body?.document?.totalSec === 4, `边界合法文档放行（实得 ${okBoundary.status}/${okBoundary.body?.document?.clipCount}/${okBoundary.body?.document?.totalSec}/${JSON.stringify(okBoundary.body?.error)}）`)
        check(okBoundary.body?.document?.doc?.tracks?.[1]?.clips?.[0]?.transform?.x === -10 && okBoundary.body?.document?.doc?.tracks?.[2]?.clips?.[0]?.assetId === null, '叠加变换与文字空资产引用原样回读')
        check(okBoundary.body?.document?.doc?.tracks?.[2]?.clips?.[0]?.style?.x === 0.4 && okBoundary.body?.document?.doc?.tracks?.[2]?.clips?.[0]?.style?.y === 0.8, `文字自由位置字段原样回读（实得 ${JSON.stringify(okBoundary.body?.document?.doc?.tracks?.[2]?.clips?.[0]?.style)}）`)

        const snapDoc = await jreq('POST', `/api/v1/projects/${pid}/edit-documents`, {
          name: '帧对齐',
          fps: 25,
          doc: { version: 1, tracks: [{ ...baseTrack, clips: [clip({ startSec: 1.01, inSec: 0.01, outSec: 2.01 })] }] },
        })
        const snapped = snapDoc.body?.document?.doc?.tracks?.[0]?.clips?.[0]
        check(snapDoc.status === 201 && snapped?.startSec === 1 && snapped?.inSec === 0 && snapped?.outSec === 2, `时间字段按 fps 对齐到帧格（实得 ${JSON.stringify(snapped)}）`)

        // 纯函数侧：文字片段未填 fontSize 时，drawtext 缺省字号按画幅短边取（与字幕烧录同口径），
        // 竖屏 720×1280 不再按帧高得 64；直测组装器本身，不依赖 ffmpeg
        const { buildMultiTrackArgs } = await import('../src/services/edit-timeline/args')
        const plainTextDoc = { version: 1, tracks: [{ id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [clip({ id: 't1', assetId: null, startSec: 0, inSec: 0, outSec: 1, text: '缺省字号' })] }] }
        const portraitFs = /fontsize=(\d+)/.exec(buildMultiTrackArgs(plainTextDoc as never, {}, 'o.mp4', { fps: 25, width: 720, height: 1280, fontFile: 'C:/fonts/f.ttf' }).filterComplex)?.[1]
        const landFs = /fontsize=(\d+)/.exec(buildMultiTrackArgs(plainTextDoc as never, {}, 'o.mp4', { fps: 25, width: 1280, height: 720, fontFile: 'C:/fonts/f.ttf' }).filterComplex)?.[1]
        check(portraitFs === '36' && landFs === '36', `文字轨缺省字号取短边，横竖同占屏（竖 720×1280 → ${portraitFs}，非帧高 64；横 1280×720 → ${landFs}）`)

        check(egress === 0, 'validation 节全程零出网')
      },

      'from-run': async (): Promise<void> => {
        const pid = await mkProject('多轨运行导入')
        const epId = await mkEpisode(pid)
        const img = await mkAsset(pid, 'image', 's1.png', { bytes: Buffer.from(PNG_1X1_BASE64, 'base64') })
        const vid = await mkAsset(pid, 'video', 's2.mp4', { duration: 4 })
        const aud1 = await mkAsset(pid, 'audio', 'v1.wav', { duration: 2 })
        const aud2 = await mkAsset(pid, 'audio', 'v2.wav', { duration: 2.48 })
        const sfx = await mkAsset(pid, 'audio', 'boom.wav', { duration: 1.48 })
        const bgm = await mkAsset(pid, 'audio', 'bgm.wav', { duration: 8 })
        const sub = await mkAsset(pid, 'text', 'sub.srt', { bytes: Buffer.from('1\n00:00:01,500 --> 00:00:03,500\n第一句字幕\n') })
        const runRow = (await db.insert(pipelineRuns).values({ projectId: pid, templateKey: 'probe-m83', chainKind: 'route', status: 'completed', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning({ id: pipelineRuns.id }))[0]!
        const runId = Number(runRow.id)
        const timeline = {
          v: 1,
          fps: 25,
          width: 320,
          height: 240,
          totalSec: 10,
          introSec: 1,
          outroSec: 0,
          segments: [
            { shotId: 's1', assetId: img.id, relPath: img.relPath, kind: 'image', durSec: 3, startSec: 0, lineIds: ['l1'], silenceSec: 0 },
            { shotId: 's2', assetId: vid.id, relPath: vid.relPath, kind: 'video', durSec: 4, startSec: 3, lineIds: ['l2'], silenceSec: 0 },
          ],
          lines: [
            { lineId: 'l1', assetId: aud1.id, relPath: aud1.relPath, timelineStart: 0, durSec: 2, text: '第一句' },
            { lineId: 'l2', assetId: aud2.id, relPath: aud2.relPath, timelineStart: 3, durSec: 2.48, text: '第二句' },
          ],
          sfx: [{ shotId: 's2', assetId: sfx.id, startSec: 5.48, relPath: sfx.relPath }],
          bgm: { assetId: bgm.id, relPath: bgm.relPath, volume: 0.3, fadeSec: 1 },
          transition: { type: 'fade', durSec: 0.5 },
          subtitle: {
            assetId: sub.id,
            relPath: sub.relPath,
            cues: [
              { id: 'cue-1', startMs: 1520, endMs: 3520, text: '第一句字幕' },
              { id: 'cue-2', startMs: 5000, endMs: 6480, text: '第二句字幕' },
            ],
          },
          watermark: false,
        }
        const finalRow = (
          await db
            .insert(assets)
            .values({
              projectId: pid,
              runId,
              kind: 'video',
              purpose: 'final_video',
              name: 'final.mp4',
              relPath: relPathOf(pid, 'final_video', 'final.mp4'),
              mime: 'video/mp4',
              ext: 'mp4',
              duration: 10,
              params: JSON.stringify({ timeline }),
              tags: '[]',
              createdAt: Date.now(),
              updatedAt: Date.now(),
            })
            .returning({ id: assets.id })
        )[0]!
        await db.insert(pipelineSteps).values({
          runId,
          seq: 1,
          stepKey: 'compose',
          actionKey: 'ffmpeg_merge',
          status: 'succeeded',
          output: JSON.stringify({ asset_ids: [finalRow.id] }),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })

        const imp = await jreq('POST', `/api/v1/projects/${pid}/edit-documents/from-run`, { runId, name: '导入文档', episodeId: epId })
        const doc = imp.body?.document
        check(imp.status === 201 && doc?.runId === runId && doc?.episodeId === epId && doc?.name === '导入文档' && doc?.fps === 25 && doc?.width === 320 && doc?.height === 240, `从运行导入文档元数据对齐（实得 ${imp.status}/${JSON.stringify(imp.body?.error)}）`)
        const track = (kind: string, id: string): any => (doc?.doc?.tracks ?? []).find((t: any) => t.kind === kind && t.id === id)
        const tv = track('video', 'track-video')
        check(tv?.clips?.length === 2 && tv.clips[0].startSec === 1 && tv.clips[0].outSec === 3 && tv.clips[0].inSec === 0 && tv.clips[0].transition === undefined, `镜头段映射到视频轨并位移片头（实得 ${JSON.stringify(tv?.clips?.[0])}）`)
        check(tv?.clips?.[1]?.startSec === 4 && tv.clips[1].outSec === 4 && tv.clips[1].assetId === vid.id && tv.clips[1].transition?.type === 'fade' && tv.clips[1].transition?.durSec === 0.5, '第二镜头挂接转场并保留资产引用')
        const voice = track('audio', 'track-voice')
        check(voice?.clips?.length === 2 && voice.clips[0].startSec === 1 && voice.clips[0].outSec === 2 && voice.clips[1].startSec === 4 && voice.clips[1].outSec === 2.48, `逐句配音映射到对白轨（片头位移）实得 ${JSON.stringify(voice?.clips)}`)
        const sfxTrack = track('audio', 'track-sfx')
        check(sfxTrack?.clips?.length === 1 && sfxTrack.clips[0].startSec === 5.48 && sfxTrack.clips[0].outSec === 1.48 && sfxTrack.clips[0].assetId === sfx.id, `音效按绝对轴映射并取资产时长实得 ${JSON.stringify(sfxTrack?.clips)}`)
        const bgmTrack = track('audio', 'track-bgm')
        check(bgmTrack?.clips?.length === 1 && bgmTrack.clips[0].startSec === 0 && bgmTrack.clips[0].outSec === 10 && bgmTrack.clips[0].volume === 0.3 && bgmTrack.clips[0].fadeInSec === 1 && bgmTrack.clips[0].fadeOutSec === 1, 'BGM 映射时长/音量/淡入淡出')
        const textTrack = track('text', 'track-text')
        check(textTrack?.clips?.length === 2 && textTrack.clips[0].startSec === 1.52 && textTrack.clips[0].outSec === 2 && textTrack.clips[0].text === '第一句字幕' && textTrack.clips[1].startSec === 5 && textTrack.clips[1].outSec === 1.48, `字幕 cue 映射到文字轨（绝对轴）实得 ${JSON.stringify(textTrack?.clips)}`)
        check(doc?.totalSec === 10 && doc?.clipCount === 8 && doc?.trackCount === 5, `导入总时长/片段数/轨数（实得 ${doc?.totalSec}/${doc?.clipCount}/${doc?.trackCount}）`)
        check((doc?.doc?.tracks ?? []).filter((t: any) => t.kind === 'audio').length === 3, '导入生成三条独立音频轨')

        const listByEp = await jreq('GET', `/api/v1/projects/${pid}/edit-documents?episodeId=${epId}`)
        check(listByEp.status === 200 && listByEp.body?.items?.some((x: any) => x.id === doc.id), '导入文档可按集过滤列出')

        const badRunId = await jreq('POST', `/api/v1/projects/${pid}/edit-documents/from-run`, { runId: 'abc' })
        check(badRunId.status === 400 && badRunId.body?.error?.code === 'bad_run', `非法 runId 拒 400 bad_run（实得 ${badRunId.status}/${JSON.stringify(badRunId.body?.error)}）`)
        const missingRun = await jreq('POST', `/api/v1/projects/${pid}/edit-documents/from-run`, { runId: 999999 })
        check(missingRun.status === 404 && missingRun.body?.error?.code === 'not_found', '不存在的运行拒 404')
        const emptyRunRow = (await db.insert(pipelineRuns).values({ projectId: pid, templateKey: 'probe-m83', chainKind: 'route', status: 'completed', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning({ id: pipelineRuns.id }))[0]!
        const noFinal = await jreq('POST', `/api/v1/projects/${pid}/edit-documents/from-run`, { runId: Number(emptyRunRow.id) })
        check(noFinal.status === 400 && noFinal.body?.error?.code === 'no_final_video', `无成片运行导入拒 400 no_final_video（实得 ${noFinal.status}/${noFinal.body?.error?.code}）`)
        const otherPid = await mkProject('多轨运行导入异项目')
        const otherEp = await mkEpisode(otherPid)
        const badEp = await jreq('POST', `/api/v1/projects/${pid}/edit-documents/from-run`, { runId, episodeId: otherEp })
        check(badEp.status === 400 && badEp.body?.error?.code === 'bad_episode', '异项目集导入拒 400 bad_episode')
        const foreignRun = await jreq('POST', `/api/v1/projects/${otherPid}/edit-documents/from-run`, { runId })
        check(foreignRun.status === 404, '异项目运行导入拒 404')
        check(finalRow.id > 0 && egress === 0, 'from-run 节全程零出网')
      },

      render: async (): Promise<void> => {
        const ffmpeg = resolveFfmpeg()
        if (!ffmpeg) {
          checker.skip('本机无可用 ffmpeg，跳过多轨渲染实跑')
          return
        }
        const pid = await mkProject('多轨渲染')
        const media = await mkMediaAssets(ffmpeg, pid)
        const hasFont = resolveCjkFont(process.env) !== null
        if (!hasFont) checker.skip('未找到 CJK 字体，文字轨渲染断言跳过')
        const tracks: any[] = [
          {
            id: 'tv',
            kind: 'video',
            name: '视频',
            muted: false,
            locked: false,
            clips: [
              { id: 'c1', assetId: media.video, startSec: 0, inSec: 0, outSec: 1.2, transition: { type: 'fade', durSec: 0.2 } },
              { id: 'c2', assetId: media.image, startSec: 1.2, inSec: 0, outSec: 0.8, transition: { type: 'fade', durSec: 0.2 } },
            ],
          },
          {
            id: 'to',
            kind: 'overlay',
            name: '叠加',
            muted: false,
            locked: false,
            clips: [{ id: 'o1', assetId: media.image, startSec: 0.4, inSec: 0, outSec: 0.8, transform: { x: 20, y: 20, w: 80, h: 60, opacity: 0.8 } }],
          },
          {
            id: 'ta',
            kind: 'audio',
            name: '音频',
            muted: false,
            locked: false,
            clips: [{ id: 'a1', assetId: media.audio, startSec: 0, inSec: 0, outSec: 1.5, volume: 0.8, fadeInSec: 0.1, fadeOutSec: 0.2 }],
          },
        ]
        if (hasFont) {
          tracks.push({
            id: 'tt',
            kind: 'text',
            name: '字幕',
            muted: false,
            locked: false,
            clips: [{ id: 't1', assetId: null, startSec: 0.5, inSec: 0, outSec: 0.8, text: '测试字幕', style: { fontSize: 20, color: '#ffffff', align: 'bottom', x: 0.3, y: 0.7 } }],
          })
        }
        const doc = await mkDoc(pid, { name: '渲染样例', width: 160, height: 120, fps: 25, doc: { version: 1, tracks } })
        const emptyDoc = await mkDoc(pid, { name: '空时间轴' })
        const emptyRender = await jreq('POST', `/api/v1/edit-documents/${emptyDoc.id}/render`)
        check(emptyRender.status === 400 && emptyRender.body?.error?.code === 'empty_timeline', '空时间轴发起渲染拒 400 empty_timeline')

        const started = await jreq('POST', `/api/v1/edit-documents/${doc.id}/render`)
        check(started.status === 202 && started.body?.document?.renderStatus === 'rendering', `发起渲染回 202 并置 rendering（实得 ${started.status}/${started.body?.document?.renderStatus}）`)
        const done = await pollRender(doc.id)
        check(done?.status === 200 && done.body?.renderStatus === 'ready', `渲染进入 ready（实得 ${done?.body?.renderStatus}/${done?.body?.renderError}）`)
        const assetId = Number(done?.body?.renderAssetId ?? 0)
        const row = (await db.select().from(assets).where(eq(assets.id, assetId)).limit(1))[0]
        check(assetId > 0 && row?.kind === 'video' && row?.purpose === 'edit_render', `渲染产物登记为 video/edit_render 资产（实得 ${row?.kind}/${row?.purpose}）`)
        const p = row?.params ? (JSON.parse(row.params) as Record<string, unknown>) : {}
        check(p['documentId'] === doc.id && p['docRev'] === 0 && p['totalSec'] === 2 && p['hasAudio'] === true, `产物 params 记 documentId/docRev/totalSec/hasAudio（实得 ${JSON.stringify(p)}）`)
        check(!!row?.relPath && /video[/\\]/.test(row.relPath) && existsSync(absPathOf(row.relPath)) && statSync(absPathOf(row.relPath)).size > 0, `渲染文件落盘在项目 video 目录且非空（实得 ${row?.relPath}）`)
        const probed = row?.relPath ? probeMediaDuration(absPathOf(row.relPath)) : null
        check(probed !== null && Math.abs(probed - 2) < 0.35, `ffprobe 实测成片时长约 2s（实得 ${probed}）`)
        const listed = await jreq('GET', `/api/v1/edit-documents/${doc.id}`)
        check(listed.status === 200 && listed.body?.document?.renderStatus === 'ready' && listed.body?.document?.renderAssetId === assetId, '文档读回渲染状态与产物资产 id')
        check(done?.body?.renderDocRev === 0 && done.body?.renderStale === false && listed.body?.document?.renderDocRev === 0 && listed.body?.document?.renderStale === false, `成片版本对账：初渲 renderDocRev=0 且未过期（实得 status=${JSON.stringify({ s: done?.body?.renderDocRev, ss: done?.body?.renderStale, d: listed.body?.document?.renderDocRev, ds: listed.body?.document?.renderStale })}）`)
        const savedAfterRender = await jreq('PATCH', `/api/v1/edit-documents/${doc.id}`, { doc: listed.body.document.doc, rev: 0 })
        check(savedAfterRender.status === 200 && savedAfterRender.body?.document?.docRev === 1 && savedAfterRender.body?.document?.renderDocRev === 0 && savedAfterRender.body?.document?.renderStale === true, `保存新版本后成片标记过期（实得 ${JSON.stringify({ rev: savedAfterRender.body?.document?.docRev, rdr: savedAfterRender.body?.document?.renderDocRev, stale: savedAfterRender.body?.document?.renderStale })}）`)
        const staleStatus = await jreq('GET', `/api/v1/edit-documents/${doc.id}/render-status`)
        check(staleStatus.status === 200 && staleStatus.body?.docRev === 1 && staleStatus.body?.renderDocRev === 0 && staleStatus.body?.renderStale === true && staleStatus.body?.renderAssetId === assetId, '渲染状态接口同步回显成片版本与过期态')
        const staleList = await jreq('GET', `/api/v1/projects/${pid}/edit-documents`)
        const staleItem = (staleList.body?.items ?? []).find((x: any) => x.id === doc.id)
        check(staleItem?.renderStale === true && staleItem?.renderDocRev === 0 && staleItem?.coverAssetId === assetId, '列表摘要同步回显成片过期但与封面仍取成片')

        const badDoc = await mkDoc(pid, {
          name: '缺资产',
          doc: { version: 1, tracks: [{ id: 'tv', kind: 'video', name: '视频', muted: false, locked: false, clips: [{ id: 'c1', assetId: 999999, startSec: 0, inSec: 0, outSec: 1 }] }] },
        })
        const badStarted = await jreq('POST', `/api/v1/edit-documents/${badDoc.id}/render`)
        check(badStarted.status === 202, '缺资产文档发起渲染进入异步态')
        const badDone = await pollRender(badDoc.id)
        check(badDone?.status === 200 && badDone.body?.renderStatus === 'failed' && typeof badDone.body?.renderError === 'string' && badDone.body.renderError.length > 0 && badDone.body?.renderAssetId === null, `缺资产渲染失败并记录原因（实得 ${badDone?.body?.renderStatus}/${badDone?.body?.renderError}）`)

        const inFlight = await mkDoc(pid, { name: '在途占位' })
        await db.update(editDocuments).set({ renderStatus: 'rendering' }).where(eq(editDocuments.id, inFlight.id))
        const dup = await jreq('POST', `/api/v1/edit-documents/${inFlight.id}/render`)
        check(dup.status === 202 && dup.body?.document?.renderStatus === 'rendering', '渲染中重复发起回传现有作业（仍 rendering）')
        const stillRendering = (await db.select().from(editDocuments).where(eq(editDocuments.id, inFlight.id)).limit(1))[0]
        check(stillRendering?.renderStatus === 'rendering' && stillRendering?.renderAssetId === null, '渲染中重复发起不重置行状态')
        await db.update(editDocuments).set({ renderStatus: 'failed', renderError: 'probe 清理占位' }).where(eq(editDocuments.id, inFlight.id))
        check(egress === 0, 'render 节全程零出网')
      },

      exchange: async (): Promise<void> => {
        const pid = await mkProject('多轨交换导出')
        const img = await mkAsset(pid, 'image', 's1.png', { bytes: Buffer.from(PNG_1X1_BASE64, 'base64') })
        const vid = await mkAsset(pid, 'video', 's2.mp4', { duration: 3 })
        const aud = await mkAsset(pid, 'audio', 'v1.wav', { duration: 2 })
        const doc = await mkDoc(pid, {
          name: '交换样例',
          width: 320,
          height: 240,
          doc: {
            version: 1,
            tracks: [
              {
                id: 'tv',
                kind: 'video',
                name: '画面',
                muted: false,
                locked: false,
                clips: [
                  { id: 'c1', assetId: img.id, startSec: 0, inSec: 0, outSec: 2 },
                  { id: 'c2', assetId: vid.id, startSec: 2, inSec: 0.5, outSec: 2.5, transition: { type: 'fade', durSec: 0.5 } },
                ],
              },
              {
                id: 'to',
                kind: 'overlay',
                name: '叠加',
                muted: false,
                locked: false,
                clips: [{ id: 'o1', assetId: img.id, startSec: 0.5, inSec: 0, outSec: 1, transform: { x: 10, y: 10, w: 60, h: 40, opacity: 0.6 } }],
              },
              { id: 'tt', kind: 'text', name: '字幕', muted: false, locked: false, clips: [{ id: 't1', assetId: null, startSec: 0.5, inSec: 0, outSec: 1.5, text: '导出字幕' }] },
              { id: 'ta', kind: 'audio', name: '配音', muted: false, locked: true, clips: [{ id: 'a1', assetId: aud.id, startSec: 1, inSec: 0, outSec: 2, volume: 0.9, fadeInSec: 0.2 }] },
            ],
          },
        })

        const fcpxml = await jreq('POST', `/api/v1/edit-documents/${doc.id}/edit-exchange`, { format: 'fcpxml', include_media: true })
        check(fcpxml.status === 201 && fcpxml.body?.asset?.kind === 'archive' && fcpxml.body?.asset?.purpose === 'edit_exchange' && fcpxml.body?.format === 'fcpxml' && fcpxml.body?.documentId === doc.id, `FCPXML 导出登记 archive/edit_exchange（实得 ${fcpxml.status}/${fcpxml.body?.asset?.purpose}）`)
        check(fcpxml.body?.asset?.params?.source === 'edit_document' && fcpxml.body.asset.params.documentId === doc.id && fcpxml.body.asset.params.format === 'fcpxml', '导出资产 params 记源文档与格式')
        const fRow = (
          await db
            .select()
            .from(assets)
            .where(eq(assets.id, Number(fcpxml.body.asset.id)))
            .limit(1)
        )[0]!
        const fZip = unzipSync(new Uint8Array(readFileSync(absPathOf(fRow.relPath!))))
        const fNames = Object.keys(fZip)
        check(fNames.includes('manifest.json') && fNames.includes('README.txt') && fNames.some((n) => n.endsWith('.fcpxml')), 'FCPXML 包内含 manifest/README/工程文件')
        const fManifest = JSON.parse(new TextDecoder().decode(fZip['manifest.json']!)) as any
        check(fManifest.kind === 'edit_exchange' && fManifest.source === 'edit_document' && fManifest.document?.id === doc.id && fManifest.document?.docRev === doc.docRev && fManifest.tracks?.length === 4, `manifest 记源文档与四轨摘要（实得 ${JSON.stringify(fManifest.tracks?.map((t: any) => t.kind))}）`)
        check(fManifest.media?.length === 3 && fManifest.media.every((m: any) => fNames.includes(m.mediaFile) && m.present === true), 'include_media=true 时媒体逐个入包且清单一致')
        const fXml = new TextDecoder().decode(fZip[fManifest.projectFile]!)
        check(fXml.includes('<fcpxml version="1.10">') && (fXml.match(/<asset-clip /g) ?? []).length === 4 && (fXml.match(/<title /g) ?? []).length === 1, 'FCPXML 含 4 个 asset-clip 与 1 个 title')
        check(fXml.includes('<transition name="fade"') && (fXml.match(/<spine[\s>]/g) ?? []).length === 4, 'FCPXML 含转场与四条轨道 spine')
        const fReadme = new TextDecoder().decode(fZip['README.txt']!)
        check(fReadme.includes('轨道: 4 条 / 片段: 5 个') && fReadme.includes('静音轨 0 条 / 锁定轨 1 条'), 'README 记轨道/片段计数与锁定态')

        const otio = await jreq('POST', `/api/v1/edit-documents/${doc.id}/edit-exchange`, { format: 'otio', include_media: false })
        check(otio.status === 201 && otio.body?.format === 'otio', 'OTIO 导出成功')
        const oRow = (
          await db
            .select()
            .from(assets)
            .where(eq(assets.id, Number(otio.body.asset.id)))
            .limit(1)
        )[0]!
        const oZip = unzipSync(new Uint8Array(readFileSync(absPathOf(oRow.relPath!))))
        const oNames = Object.keys(oZip)
        check(!oNames.some((n) => n.startsWith('media/')), 'include_media=false 不打包媒体')
        const oManifest = JSON.parse(new TextDecoder().decode(oZip['manifest.json']!)) as any
        const oJson = JSON.parse(new TextDecoder().decode(oZip[oManifest.projectFile]!)) as any
        const oTracks = oJson.tracks?.children ?? []
        const oKinds = oTracks.map((t: any) => t.kind)
        check(oTracks.length === 4 && JSON.stringify(oKinds) === JSON.stringify(['Video', 'Video', 'Markdown', 'Audio']), `OTIO 每文档轨一条 Track 且类型映射正确（实得 ${JSON.stringify(oKinds)}）`)
        const oClips = oTracks[0]?.children?.filter((c: any) => String(c.OTIO_SCHEMA ?? '').includes('Clip')) ?? []
        check(oClips.length === 2 && oClips[1]?.source_range?.start_time?.value === 13 && oClips[1]?.metadata?.timeline_start?.value === 50, `OTIO 片段记裁切点与时间轴起点（实得 ${oClips[1]?.source_range?.start_time?.value}/${oClips[1]?.metadata?.timeline_start?.value}）`)
        check(oJson.metadata?.document_id === doc.id && oJson.metadata?.total_sec === 4, 'OTIO metadata 记文档 id 与总时长')

        const edl = await jreq('POST', `/api/v1/edit-documents/${doc.id}/edit-exchange`, { format: 'edl', include_media: false })
        check(edl.status === 201 && edl.body?.format === 'edl', 'EDL 导出成功')
        const eRow = (
          await db
            .select()
            .from(assets)
            .where(eq(assets.id, Number(edl.body.asset.id)))
            .limit(1)
        )[0]!
        const eZip = unzipSync(new Uint8Array(readFileSync(absPathOf(eRow.relPath!))))
        const eManifest = JSON.parse(new TextDecoder().decode(eZip['manifest.json']!)) as any
        const eText = new TextDecoder().decode(eZip[eManifest.projectFile]!)
        const events = eText.split('\r\n').filter((l) => /^\d{4}\s/.test(l))
        check(events.length === 4 && events.some((l) => l.includes(' V ')) && events.some((l) => l.includes(' AA ')) && events.some((l) => l.includes('D  00.')), `EDL 含视频/叠加压平 V 事件、转场 D 与音频 AA 事件（实得 ${events.length} 条）`)
        check(
          (eManifest.notes ?? []).some((n: string) => n.includes('文字轨不导出')),
          'EDL 清单声明文字轨不导出的语义上限',
        )

        const badFmt = await jreq('POST', `/api/v1/edit-documents/${doc.id}/edit-exchange`, { format: 'xml' })
        check(badFmt.status === 400 && badFmt.body?.error?.code === 'bad_format', '非法交换格式拒 400 bad_format')
        const missingDoc = await jreq('POST', '/api/v1/edit-documents/999999/edit-exchange', { format: 'otio' })
        check(missingDoc.status === 404, '缺失文档导出拒 404')
        check(egress === 0, 'exchange 节全程零出网')
      },

      recovery: async (): Promise<void> => {
        const pid = await mkProject('多轨重启恢复')
        const doc = await mkDoc(pid, { name: '恢复样例' })
        await db.update(editDocuments).set({ renderStatus: 'rendering' }).where(eq(editDocuments.id, doc.id))
        const recovered = await recoverInterruptedEditRenders()
        check(recovered === 1, `启动恢复将遗留 rendering 行置 failed（实得 ${recovered}）`)
        const status = await jreq('GET', `/api/v1/edit-documents/${doc.id}/render-status`)
        check(status.status === 200 && status.body?.renderStatus === 'failed' && String(status.body?.renderError ?? '').includes('服务重启中断') && status.body?.renderAssetId === null, `渲染状态接口回显恢复后的 failed 与原因（实得 ${JSON.stringify(status.body)}）`)
        const again = await recoverInterruptedEditRenders()
        check(again === 0, '恢复幂等：无遗留 rendering 时返回 0')
        const missingStatus = await jreq('GET', '/api/v1/edit-documents/999999/render-status')
        check(missingStatus.status === 404, '缺失文档渲染状态拒 404')
        const row = (await db.select().from(editDocuments).where(eq(editDocuments.id, doc.id)).limit(1))[0]
        check(row?.docRev === 0 && row?.renderStatus === 'failed', '恢复只改渲染状态不动文档版本')
        check(egress === 0, 'recovery 节全程零出网')
      },
    }

    await runSections({ log, title: 'M83', checker, sections: SECTIONS, runners: S, cleanup: envCleanup })
  } finally {
    globalThis.fetch = origFetch
  }
}

void main()
