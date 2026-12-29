/**
 * 曲库维护路由（音乐库页）：目录设定、曲目清单、侧车编辑、导入、删除、试听流。
 *
 * 曲目一律用查询参数 ?name= 定位（不用路径段）：曲库文件名带中文、空格与多个点，
 * 塞进路径段要两头做编解码，且文件名里的斜杠会改写路由本身——查询参数没有这个面。
 *
 * 曲库文件是人在环维护的磁盘资产，不进 assets 表：这里的增删改只动目录与同名侧车。
 * 已产出成片引用的是首用复制进项目的那份副本，删库不影响历史成片。
 */
import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { mimeOfExt } from '../services/storage'
import { deleteBgmTrack, importBgmTrack, listBgmLibrary, resolveTrackAbs, setBgmLibraryDir, writeBgmSidecar } from '../services/bgm-library-admin'
import { HttpError, h, wb } from './helpers'

export const bgmLibraryRoutes = new Hono()

/** 单支上传上限（与品牌素材、音频资产上传同档） */
const MAX_TRACK_BYTES = 200 * 1024 * 1024

// GET /bgm-library —— 目录真源 + 曲目清单 + 缺口统计（只读）
bgmLibraryRoutes.get('/bgm-library', h(async (c) => c.json({ ok: true, ...(await wb(() => listBgmLibrary())) })))

// PUT /bgm-library/dir —— 设定曲库目录（body.dir 为空串/null = 清掉设置、退回环境变量）
bgmLibraryRoutes.put('/bgm-library/dir', h(async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') throw new HttpError(400, 'bad_body', '需要 JSON 请求体 { dir }')
  if (body.dir !== undefined && body.dir !== null && typeof body.dir !== 'string') throw new HttpError(400, 'bad_body', 'dir 需为字符串或 null')
  const result = await wb(() => setBgmLibraryDir(typeof body.dir === 'string' ? body.dir : ''))
  return c.json({
    ok: true,
    ...result,
    note: result.dir ? '曲库目录已更新，选曲立即按新目录取曲子' : '曲库目录已清空（未配置状态下自动选曲拿不到曲子）',
  })
}))

// POST /bgm-library/tracks —— multipart 导入（字段名 file；重名自动加序号，不覆盖既有曲目）
bgmLibraryRoutes.post('/bgm-library/tracks', h(async (c) => {
  const ct = c.req.header('content-type') ?? ''
  if (!ct.includes('multipart/form-data')) throw new HttpError(400, 'bad_form', '需 multipart/form-data 上传（字段名 file）')
  const form = await c.req.formData().catch(() => {
    throw new HttpError(400, 'bad_form', '非 multipart/form-data 请求')
  })
  const fileRaw = form.get('file')
  if (!fileRaw || typeof fileRaw === 'string') throw new HttpError(400, 'no_file', '未收到文件（字段名 file）')
  const file = fileRaw as File
  if (file.size > MAX_TRACK_BYTES) throw new HttpError(413, 'too_large', '单文件超过 200MB 上限')
  const data = new Uint8Array(await file.arrayBuffer())
  if (data.byteLength === 0) throw new HttpError(400, 'no_file', '文件内容为空')
  const track = await wb(() => importBgmTrack({ name: file.name || `bgm-${Date.now()}.mp3`, data }))
  return c.json({ ok: true, ...track, note: track.renamed ? `曲库已有同名曲目，已另存为「${track.name}」` : '曲目已导入曲库目录' }, 201)
}))

// PUT /bgm-library/tracks?name= —— 保存侧车元数据（只合并请求里出现的字段，未带的键原样保留）
bgmLibraryRoutes.put('/bgm-library/tracks', h(async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_body', '需要 JSON 请求体')
  const saved = await wb(() => writeBgmSidecar(c.req.query('name') ?? '', body))
  return c.json({ ok: true, ...saved, note: '标签已写入侧车（已复制入项目的曲目在下次选曲时刷新情绪向量）' })
}))

// DELETE /bgm-library/tracks?name= —— 删音频 + 同名侧车
bgmLibraryRoutes.delete('/bgm-library/tracks', h(async (c) => {
  const result = await wb(() => deleteBgmTrack(c.req.query('name') ?? ''))
  return c.json({ ok: true, ...result, note: '曲目已从曲库移除（已产出的成片用的是项目内副本，不受影响）' })
}))

// GET /bgm-library/tracks/file?name= —— 试听流（支持 Range，拖动进度条才不用整首重下）
bgmLibraryRoutes.get('/bgm-library/tracks/file', h(async (c) => {
  const { abs } = await wb(() => resolveTrackAbs(c.req.query('name') ?? ''))
  const size = statSync(abs).size
  const headers: Record<string, string> = {
    'Content-Type': mimeOfExt(extname(abs)),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  }
  const range = c.req.header('range')
  let start = 0
  let end = size - 1
  let status = 200
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (!m) throw new HttpError(416, 'bad_range', `不支持的 Range: ${range}`)
    if (m[1]) start = Number(m[1])
    if (m[2]) end = Math.min(Number(m[2]), size - 1)
    if (start > end || start >= size) throw new HttpError(416, 'bad_range', `Range 越界: ${range}`)
    status = 206
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = String(end - start + 1)
  return new Response(Readable.toWeb(createReadStream(abs, { start, end })) as ReadableStream, { status, headers })
}))
