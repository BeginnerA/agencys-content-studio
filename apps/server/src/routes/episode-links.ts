import { Hono } from 'hono'
import { addEpisodeLink, removeEpisodeLink } from '../services/episode-links'
import { HttpError, h, wb } from './helpers'

/** 实体 / 资产 ↔ 集关联路由（出现集数的写入面） */
export const episodeLinksRoutes = new Hono()

// POST /episode-links —— body { episode_id, target_kind: entity|asset, target_id }；重复关联返回既有行
episodeLinksRoutes.post(
  '/episode-links',
  h(async (c) => {
    const body = await c.req.json().catch(() => {
      throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
    })
    const r = await wb(() =>
      addEpisodeLink({
        episodeId: body['episode_id'],
        targetKind: body['target_kind'],
        targetId: body['target_id'],
      }),
    )
    return c.json({ link: r.link }, r.created ? 201 : 200)
  }),
)

// DELETE /episode-links?episode_id=&target_kind=&target_id= —— 精确解除三元组关联
episodeLinksRoutes.delete(
  '/episode-links',
  h(async (c) => {
    const removed = await wb(() =>
      removeEpisodeLink({
        episodeId: c.req.query('episode_id'),
        targetKind: c.req.query('target_kind'),
        targetId: c.req.query('target_id'),
      }),
    )
    return c.json({ ok: true, removed })
  }),
)
