/**
 * 网址资产探针（kind=link：只登记外部 URL，不落本地文件）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-asset-link.ts [--section=unit|api]
 *
 * 各节钉住的契约：
 *   unit：URL 规范化只接受绝对 http(s)、丢弃页内锚点、超长与非法协议各自报错；展示名标题优先、退域名、剥掉路径分隔符。
 *   api ：登记服务零网络请求即建档，列表可见且可按 kind 筛；文件与缩略图端点对无文件资产显式 404（不是 500）；
 *         内容覆写被 kind 守卫挡在写盘之前；同 URL 重复登记复用既有行；软删行不参与去重；回收站还原与彻底删除不因缺文件而炸。
 *
 * 登记一律经 registerLinkAsset（联网检索动作落来源时调的同一个写咽喉），回读经资产端点，
 * 于是「无本地文件的资产在文件面 / 缩略图面 / 覆写面 / 回收站面各自怎么表现」钉的是真实 API 契约。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录，夹具项目经真实端点创建（前置状态也走产品写咽喉）。
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('asset-link', { bridge: ['templates'] })

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-asset-link')
const checker = makeChecker(log)
const check = checker.check

interface AssetView {
  id: number
  kind: string
  purpose: string
  name: string
  params: { link?: { url?: string; host?: string; title?: string | null } } | null
  tags: string[]
  urls: { file: string; thumb: string | null }
}
interface DetailBody {
  asset?: AssetView
}
interface ErrBody {
  error?: { code?: string; message?: string }
}
interface ListBody {
  items: Array<{ id: number; kind: string }>
  total: number
}

await runSections({
  log,
  title: 'ASSET-LINK',
  checker,
  cleanup,
  sections: ['unit', 'api'],
  runners: {
    unit: async () => {
      const { normalizeLinkUrl, linkAssetName } = await import('../src/services/link-asset')

      const basic = normalizeLinkUrl('  https://Example.COM/a/b?x=1#末段  ')
      check(basic.url === 'https://example.com/a/b?x=1', '规范化丢弃页内锚点并把主机小写，查询串保留')
      check(basic.host === 'example.com', '主机取自 URL 而不是字符串切分')
      check(normalizeLinkUrl('http://a.co').url === 'http://a.co/', '无路径的绝对地址补根路径（与 URL 归一一致）')

      const throws = (raw: string): string => {
        try {
          normalizeLinkUrl(raw)
          return 'no-throw'
        } catch (e) {
          return (e as Error & { code?: string }).code ?? 'no-code'
        }
      }
      check(throws('javascript:alert(1)') === 'bad_scheme', '页内脚本协议被拒（点开不会执行脚本）')
      check(throws('ftp://host/f') === 'bad_scheme', '非 http(s) 协议被拒')
      check(throws('example.com/a') === 'bad_url', '缺协议的相对地址被拒（不做「猜一个 https」的静默补救）')
      check(throws('   ') === 'bad_url', '空串被拒')
      check(throws(`https://host/${'q'.repeat(2100)}`) === 'too_long', '超长 URL 单独报 too_long（区别于「不是合法地址」）')

      check(linkAssetName('意甲 数据站/统计:最新', 'example.com') === '意甲 数据站 统计 最新', '标题里的路径分隔符与冒号被替换（不能写出跨目录名或非法文件名）')
      check(linkAssetName(null, 'example.com') === 'example.com', '无标题时展示名退到域名')
      check(linkAssetName('   ', 'example.com') === 'example.com', '全空白标题等同无标题')
      check(linkAssetName('x'.repeat(200), 'example.com').length === 60, '超长标题截断到 60 字符')
      check(linkAssetName('//', 'example.com') === 'example.com', '标题剥完只剩分隔符时退域名')
    },

    api: async () => {
      const { initDb } = await import('../src/db')
      await initDb()
      const { app } = await import('../src/app')

      const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
        const init: RequestInit = { method }
        if (body !== undefined) {
          init.headers = { 'content-type': 'application/json' }
          init.body = JSON.stringify(body)
        }
        const res = await app.request(path, init)
        let json: unknown = null
        try {
          json = await res.json()
        } catch {
          /* 无 JSON 体 */
        }
        return { status: res.status, json }
      }

      const created = await req('POST', '/api/v1/projects', { name: '网址资产', genre: 'other' })
      check(created.status === 201, '夹具项目经真实端点创建')
      const projectId = Number((created.json as { project?: { id: number } })?.project?.id)

      const { registerLinkAsset, LinkAssetError } = await import('../src/services/link-asset')

      /** 建档走产品写咽喉，视图从详情端点回读：断言的是资产面真实响应而不是服务返回值 */
      const register = async (url: string, title?: string) => {
        const r = await registerLinkAsset(projectId, { url, title })
        const view = await req('GET', `/api/v1/assets/${r.asset.id}`)
        return { created: r.created, asset: (view.json as DetailBody).asset! }
      }
      const rejectCode = async (data: { url: string; title?: string }) => {
        try {
          await registerLinkAsset(projectId, data)
          return 'no-throw'
        } catch (e) {
          return e instanceof LinkAssetError ? e.code : 'other-error'
        }
      }

      const first = await register('https://example.com/report#anchor', '意甲数据站')
      const assetId = first.asset.id
      check(first.created === true, '首次登记 created=true')
      check(first.asset.kind === 'link' && first.asset.purpose === 'link', '资产为 kind=link / purpose=link')
      check(first.asset.name === '意甲数据站', '展示名取标题')
      check(first.asset.params?.link?.url === 'https://example.com/report', 'params.link.url 已丢弃页内锚点')
      check(first.asset.params?.link?.host === 'example.com', 'params.link 记录域名（前端角标与出处行直接读它）')
      check(first.asset.tags.includes('link'), '自动带上 link 标签（标签筛选可命中）')
      check(first.asset.urls.thumb === null, '链接资产无缩略图端点（前端不发起图片请求）')

      const list = (await req('GET', `/api/v1/projects/${projectId}/assets`)).json as ListBody
      check(list.items.some((x) => x.id === assetId), '默认资产列表可见该网址资产')
      const byKind = (await req('GET', `/api/v1/projects/${projectId}/assets?kind=link&tag=link`)).json as ListBody
      check(byKind.items.length === 1 && byKind.items[0]?.id === assetId, '?kind=link&tag=link 精确命中该资产')

      const file = await req('GET', `/api/v1/assets/${assetId}/file`)
      check(file.status === 404 && (file.json as ErrBody)?.error?.code === 'no_file', '文件端点对无文件资产显式 404 no_file（不是 500）')
      const thumb = await req('GET', `/api/v1/assets/${assetId}/thumb`)
      check(thumb.status === 404 && (thumb.json as ErrBody)?.error?.code === 'no_thumb', '缩略图端点显式 404 no_thumb')
      const content = await req('PATCH', `/api/v1/assets/${assetId}/content`, { content: '伪造正文' })
      check(content.status === 400 && (content.json as ErrBody)?.error?.code === 'bad_kind', '内容覆写被 kind 守卫拒绝（网址资产不可被改写成任意文本）')

      const again = await register('https://example.com/report')
      check(again.created === false, '同 URL（换写法）重复登记 → created=false')
      check(again.asset.id === assetId, '重复登记复用同一行（列表不会长出重复条目）')

      check((await rejectCode({ url: 'javascript:alert(1)' })) === 'bad_scheme', '非法协议在登记入口被拒')
      check((await rejectCode({ url: '   ' })) === 'bad_url', '空白 url 在登记入口被拒')
      const afterBad = (await req('GET', `/api/v1/projects/${projectId}/assets?kind=link`)).json as ListBody
      check(afterBad.items.length === 1, '被拒的登记没有在库里留下条目')

      const deleted = await req('DELETE', `/api/v1/assets/${assetId}`)
      check(deleted.status === 200, '网址资产可移入回收站')
      const trashList = (await req('GET', `/api/v1/projects/${projectId}/assets?trash=1`)).json as ListBody
      check(trashList.items.some((x) => x.id === assetId), '回收站视图可见该行')
      const reRegister = await register('https://example.com/report')
      check(reRegister.created === true, '软删行不参与去重：同 URL 重新登记按新行入库')
      const reId = reRegister.asset.id
      check(reId !== assetId, '重新登记得到的是新行（不复活回收站里的旧记录）')

      const restored = await req('POST', `/api/v1/assets/${assetId}/restore`)
      check(restored.status === 200, '回收站中的网址资产可还原（缺本地文件不阻断）')
      const purged = await req('DELETE', `/api/v1/assets/${reId}/purge`)
      check(purged.status === 200, '彻底删除新行成功（无文件可清也不报错）')
      const gone = await req('GET', `/api/v1/assets/${reId}`)
      check(gone.status === 404, '被彻底删除的行详情返回 404')
      const tail = (await req('GET', `/api/v1/projects/${projectId}/assets?kind=link`)).json as ListBody
      check(tail.items.length === 1 && tail.items[0]?.id === assetId, '清理后只剩还原回来的那一条')
    },
  },
})
