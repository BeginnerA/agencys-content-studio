/**
 * 供应商目录型号事实探针
 *   cd apps/server && npx tsx scripts/probe-provider-catalog.ts [--section=seed|gates]
 *
 * 主题：目录行（api_providers.preset_models，设置页的型号候选项）与适配层真正接受的型号名必须一致。
 * 两者分处两地——厂商停服 / 官方换默认型号发生在依赖包内，候选项是本仓库的种子文本；
 * 一旦漂移，用户在下拉里选到的是「发出去必然失败」的型号，而且失败要到计费阶段才暴露。
 *
 * seed 节：种子落库后逐行核对现役型号名、通道行为说明，并把整张退场表当通用闸扫候选（已停服零命中、
 *   计划下线仅在该行无在服候选时放行），另负向扫描述里的日期与网关厂商名，零网络。
 * gates 节：把每行登记的每个候选型号送进适配层，用 fetch 桩拦在出线口。
 *   桩记录到调用 = 该型号过了适配层的型号门；桩没被调用 = 请求发出前就被拒（目录在推荐失效项，判红）。
 *   已停服通道反向断言「零调用」，确保它不再发出任何可能计费的网络请求。
 *
 * 隔离策略：isolatedEnv('provider-catalog') 独立临时库；fetch 全程被打桩，不发真实请求。
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('provider-catalog')

const SECTIONS = ['seed', 'gates'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-provider-catalog')
const checker: Checker = makeChecker(log)
const check = checker.check

/** 型号名出现在候选项列表里的精确元素匹配（'gpt-image-1' 不应被 'gpt-image-1-mini' 顶穿） */
function hasModel(list: string[], model: string): boolean {
  return list.includes(model)
}

async function loadCatalog(): Promise<Map<string, { presets: string[]; url: string; desc: string; serviceType: string }>> {
  const { db } = await import('../src/db')
  const { apiProviders } = await import('../src/db/schema')
  const rows = await db.select().from(apiProviders)
  const out = new Map<string, { presets: string[]; url: string; desc: string; serviceType: string }>()
  for (const r of rows) {
    let presets: string[] = []
    try {
      const parsed = JSON.parse(r.presetModels ?? '[]') as unknown
      if (Array.isArray(parsed)) presets = parsed.map(String)
    } catch {
      presets = []
    }
    out.set(r.key, { presets, url: r.defaultUrl ?? '', desc: r.description ?? '', serviceType: r.serviceType })
  }
  return out
}

await runSections({
  log,
  title: 'PROVIDER-CATALOG',
  checker,
  sections: SECTIONS,
  cleanup,
  runners: {
    seed: async () => {
      const { initDb } = await import('../src/db')
      await initDb()
      const cat = await loadCatalog()

      const openaiImage = cat.get('openai_image')?.presets ?? []
      check(
        hasModel(openaiImage, 'gpt-image-2') && !hasModel(openaiImage, 'gpt-image-1'),
        `openai_image 推荐现役 gpt-image-2、不再推荐官方已关停的 gpt-image-1（当前：${openaiImage.join(' / ')}）`,
      )
      // Legacy 不等于停服：kit 仍按 image-01 / image-01-live 各自的尺寸档位在服背书，
      // 这里只钉「目录不再推荐新建 Legacy 项」，存量配置行不会被摘预设打掉。
      const minimaxImage = cat.get('minimax_image')?.presets ?? []
      check(
        hasModel(minimaxImage, 'MiniMax-H3-Image') && !hasModel(minimaxImage, 'image-01') && !hasModel(minimaxImage, 'image-01-live'),
        `minimax_image 推荐现役 H3-Image 族、不再推荐官方归入 Legacy 的 image-01 两条（当前：${minimaxImage.join(' / ') || '无'}）`,
      )
      const geminiImage = cat.get('gemini_image')?.presets ?? []
      check(hasModel(geminiImage, 'gemini-nano-banana-2.1'), `gemini_image 含官方迁移目标 gemini-nano-banana-2.1（当前：${geminiImage.join(' / ')}）`)
      const bailianImage = cat.get('aliyun_bailian_image')?.presets ?? []
      check(
        hasModel(bailianImage, 'wanx2.1-imageedit'),
        'aliyun_bailian_image 含编辑通道唯一在册型号 wanx2.1-imageedit（生成型型号进不了编辑请求）',
      )

      const googleVideo = cat.get('google_video')?.presets ?? []
      check(
        hasModel(googleVideo, 'gemini-omni-1.1-flash') && !googleVideo.some((m) => /veo/i.test(m)),
        `google_video 只推荐 gemini-omni 族、不推荐已停服的 Veo 型号（当前：${googleVideo.join(' / ')}）`,
      )
      const openaiVideo = cat.get('openai_video')
      check(
        (openaiVideo?.presets.length ?? -1) === 0
          && (openaiVideo?.desc ?? '').includes('请求在发出前即报错')
          && (openaiVideo?.desc ?? '').includes('不产生计费'),
        `openai_video 候选项清空且说明带出「请求前报错、不计费」行为（当前候选 ${(openaiVideo?.presets ?? []).length} 项：${openaiVideo?.presets.join(' / ') || '无'}）`,
      )
      check((cat.get('kling_video')?.desc ?? '').includes('endpointFallback'), 'kling_video 说明给出表外型号的显式放行出路')

      // 候选名单与型号真源逐值相等：型号表在依赖包内登记，目录漏一项就是「用户选不到官方在服的型号」
      const { MINIMAX_H3_MODEL_IDS } = await import('@agencys/ai-provider-kit')
      const minimaxVideo = cat.get('minimax_video')?.presets ?? []
      check(
        JSON.stringify(minimaxVideo) === JSON.stringify([...MINIMAX_H3_MODEL_IDS]),
        `minimax_video 候选项与 kit 官方型号 enum 逐值同序（目录：${minimaxVideo.join(' / ') || '无'} ｜ kit：${MINIMAX_H3_MODEL_IDS.join(' / ')}）`,
      )

      // 通用闸：候选下拉不得含退场表里的已停服型号；计划下线型号仅在该行没有任何在服候选时放行
      // （清空等于让存量配置行失去下拉，百炼音乐线即此情形）。逐名 pin 只覆盖卡片点名过的项，
      // 本闸覆盖整张退场表——登记新条目即自动生效，不必回来补名字。
      const { modelRetirementOf } = await import('../src/adapters/model-retirement')
      const dead = [...cat.entries()]
        .flatMap(([k, r]) => r.presets.filter((m) => modelRetirementOf(m)?.kind === 'retired').map((m) => `${k}/${m}`))
      check(dead.length === 0, `目录候选零「已停服」精确命中（命中 ${dead.length} 项：${dead.join(' / ') || '无'}）`)
      const early = [...cat.entries()]
        .filter(([, r]) => r.presets.some((m) => modelRetirementOf(m)?.kind === 'scheduled') && r.presets.some((m) => !modelRetirementOf(m)))
        .map(([k, r]) => `${k}: ${r.presets.filter((m) => modelRetirementOf(m)?.kind === 'scheduled').join(' / ')}`)
      check(early.length === 0, `目录候选不在有在服型号的行里推荐计划下线型号（命中 ${early.length} 行：${early.join(' ｜ ') || '无'}）`)

      // Google 侧：图像两代让位型号与语音已停服预览都不该留在下拉，语音首位须是适配器默认型号
      const geminiAudio = cat.get('google_audio')?.presets ?? []
      check(
        !hasModel(geminiImage, 'gemini-3.1-flash-image') && !hasModel(geminiImage, 'gemini-2.5-flash-image'),
        `gemini_image 不再推荐官方让位的两代图像型号（当前：${geminiImage.join(' / ') || '无'}）`,
      )
      check(
        !hasModel(geminiAudio, 'gemini-3.1-flash-tts-preview') && geminiAudio[0] === 'gemini-3.8-flash-tts',
        `google_audio 摘掉已停服 TTS 预览且首位对齐 kit 默认型号（当前：${geminiAudio.join(' / ') || '无'}）`,
      )

      // 文案纪律负向闸：日期与第三方网关厂商名都不属于目录描述——前者随厂商公告漂移，
      // 后者是「实例 Base URL 取不同值」而非供应商。两类事实一旦抄进描述，外部一变就得回来改文案。
      const rows = [...cat.entries()]
      const dated = rows.filter(([, r]) => /\d{4}-\d{2}-\d{2}|\d{1,2}\s*月\s*\d{1,2}\s*日/.test(r.desc)).map(([k]) => k)
      check(dated.length === 0, `目录描述零日期字串（命中 ${dated.length} 行：${dated.join(' / ') || '无'}）`)
      const gatewayNamed = rows.filter(([, r]) => /siliconflow|硅基流动|pollinations|openrouter/i.test(r.desc)).map(([k]) => k)
      check(gatewayNamed.length === 0, `目录描述不点名第三方网关厂商（命中 ${gatewayNamed.length} 行：${gatewayNamed.join(' / ') || '无'}）`)

      // 种子幂等：重放后候选项不重复、不丢失
      await initDb()
      const again = await loadCatalog()
      check(
        JSON.stringify(again.get('openai_image')?.presets ?? []) === JSON.stringify(openaiImage),
        '种子重放后 openai_image 候选项逐值不变',
      )
    },

    gates: async () => {
      const { initDb } = await import('../src/db')
      await initDb()
      const cat = await loadCatalog()
      const { getVideoAdapter } = await import('@agencys/ai-provider-kit')

      const realFetch = globalThis.fetch
      let calls = 0
      globalThis.fetch = (async () => {
        calls += 1
        return new Response(JSON.stringify({ error: 'probe-stub' }), { status: 599 })
      }) as typeof fetch

      /** 返回 { sent, error }：sent = 出线口被调用过（型号过了门） */
      const attempt = async (providerKey: string, model: string): Promise<{ sent: boolean; error: string }> => {
        calls = 0
        try {
          // HappyWan 只部署在百炼业务空间专属域：用专属域名过型号门，公共域会被地域约束在出线前拒收
          const baseUrl =
            providerKey === 'aliyun_bailian_video' && /^happywan/i.test(model)
              ? 'https://probe.cn-beijing.maas.aliyuncs.com/api/v1'
              : cat.get(providerKey)?.url || 'https://probe.invalid/v1'
          await getVideoAdapter(providerKey).generate({
            prompt: 'probe',
            model,
            baseUrl,
            apiKey: 'probe-key',
          })
        } catch (err) {
          return { sent: calls > 0, error: (err as Error).message }
        }
        return { sent: calls > 0, error: '' }
      }

      try {
        // 逐行逐候选：目录推荐过的型号，适配层必须至少肯发出去
        const rejected: string[] = []
        for (const [key, row] of cat) {
          if (row.serviceType !== 'video' || row.presets.length === 0) continue
          for (const model of row.presets) {
            const r = await attempt(key, model)
            if (!r.sent) rejected.push(`${key}/${model}：${r.error.slice(0, 60)}`)
          }
        }
        check(rejected.length === 0, `视频目录候选项全部过了适配层型号门（请求前被拒 ${rejected.length} 项：${rejected.join(' ｜ ') || '无'}）`)

        // 反向：已停服线路零出线（不产生计费请求）
        const sora = await attempt('openai_video', 'sora-2')
        check(!sora.sent && sora.error.includes('停服'), `openai_video 停服线路请求前失败且不发网络：${sora.error.slice(0, 70)}`)
        const veo = await attempt('google_video', 'veo-3.1-generate-preview')
        check(
          !veo.sent && veo.error.includes('gemini-omni'),
          `google_video 命中 Veo 型号请求前失败并给出后继型号：${veo.error.slice(0, 70)}`,
        )
        const klingUnknown = await attempt('kling_video', 'kling-9.9-unverified')
        check(
          !klingUnknown.sent && klingUnknown.error.includes('endpointFallback'),
          `kling_video 表外型号请求前失败并点名放行出路：${klingUnknown.error.slice(0, 70)}`,
        )
        // 反向：HappyWan 走公共 dashscope 域在出线前本地拒收（不把无上下文的远端错误留给用户）
        calls = 0
        const happyPublicErr = await getVideoAdapter('aliyun_bailian_video')
          .generate({ prompt: 'probe', model: 'happywan', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', apiKey: 'probe-key' })
          .then(() => '', (err: Error) => err.message)
        check(
          calls === 0 && happyPublicErr.includes('业务空间专属域名'),
          `HappyWan 公共域请求前本地拒收并指路专属域：${happyPublicErr.slice(0, 70)}`,
        )
      } finally {
        globalThis.fetch = realFetch
      }
    },
  },
})
