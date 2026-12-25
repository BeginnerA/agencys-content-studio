/**
 * 轻松创作毕业通道探针（原「毕业通道」：把已确认并开始的方案，在同一项目起一个专业链 queued run）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m56.ts [--section=retired|drift]
 *
 * 背景：立项时曾误编号与已交付里程碑 （统一取消/续跑/预算）冲突，故按最新 roadmap 复核改用 （现有探针最高 m55）。
 *
 * 分节沿革：毕业服务体（`services/creation-chat/graduate.ts`）已随旧版轻松创作批准链一起删除，
 *   - 原先直调 graduateSchema / graduateCreation 的机器腿（请求契约 / 单集升级 / 连载立项 / 守卫）已整批移除，
 *     这些 import 现在只会让类型检查报「找不到模块」，留着比删掉更危险（读者以为通道还在）；
 *   - `retired` 分节改以真实 HTTP 请求钉住 POST /:id/graduate 的退场形状（整句 410 / 400 / 404 三级次序 / 零新增 run）；
 *   - `drift` 分节保留：它钉的是毕业链锚定的模板结构（mengbao-episode 与 series-setup 的输入面）与定妆照复用纯函数，
 *     属读侧与后续里程碑的版本漂移守卫，与写侧退场无关。
 *
 * 隔离策略：isolatedEnv('m56', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须在任何 src 动态 import 前调用。零网络、零付费模型调用：退场拒绝与模板装载都不触碰远端，
 * 会话与历史 easy run 由探针直插数据库旁路 LLM 与真实媒体执行。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m56', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['retired', 'drift'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m56')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runners: Record<string, () => Promise<void>> = {
    // ============ retired：历史 easy 会话的毕业入口只剩路由上的 410 处理器 ============
    // 防的回归：路由被改回透传到已删除的毕业服务体（运行期 500）、拒绝晚于请求体解析（畸形 JSON 抢先 400
    // 把退场伪装成「请求写错了」）、或者退场拒绝偷偷建了专业 run / 起了引擎。
    retired: async () => {
      const { db, initDb } = await import('../src/db')
      const { creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const engine = await import('../src/pipeline/engine')
      await initDb()

      // 引擎启动计数：毕业通道曾经是唯一会「建 run 即启引擎」的写入口，退场后必须一次都不启动
      const origStart = engine.engine.startRun.bind(engine.engine)
      let started = 0
      engine.engine.startRun = ((runId: number) => { void runId; started += 1; return 'started' }) as typeof engine.engine.startRun
      const post = (sessionId: number, raw: string) =>
        app.request(`/api/v1/creation-sessions/${sessionId}/graduate`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw,
        })
      try {
        const t = Date.now()
        const [p] = await db.insert(projects).values({ name: '小镖客的最后一程', genre: 'drama_short', templateKey: 'mengbao-episode', status: 'active', brief: '萌宝镖客最后一次护送的连载短剧', settings: JSON.stringify({ audio: { voice: 'Cherry' } }), tags: JSON.stringify(['轻松创作']), createdAt: t, updatedAt: t }).returning()
        const [er] = await db.insert(pipelineRuns).values({ projectId: p!.id, templateKey: 'easy-video', chainKind: 'easy', status: 'completed', input: '{}', templateSnapshot: '{}', createdAt: t, updatedAt: t } as never).returning()
        const key = `m56r${t}${Math.random().toString(36).slice(2, 6)}`
        await db.insert(creationSessions).values({ projectId: p!.id, requestKey: key, status: 'started', plan: null, planRevision: 1, planHash: 'c'.repeat(64), preflight: '{}', runHistory: '[]', runId: er!.id, createdAt: t, updatedAt: t })
        const [s] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
        const runsBefore = (await db.select().from(pipelineRuns)).length
        const seriesBefore = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.templateKey, 'series-setup'))).length

        const errOf = async (res: Response) => (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }

        // ① 合法请求体也一律退场：拒绝发生在契约校验之前（毕业请求 schema 已随服务体消失）
        const first = await post(s!.id, JSON.stringify({ mode: 'episode', episodeNumber: 2 }))
        const firstBody = await errOf(first)
        check(
          first.status === 410 && firstBody.error?.code === 'easy_retired' &&
          firstBody.error?.message === '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看',
          `单集毕业入口 410 easy_retired 整句等值（早于任何契约校验；实得 ${first.status}/${String(firstBody.error?.code)}「${firstBody.error?.message ?? ''}」）`,
        )
        // ② 已不再存在的连载立项 mode 同样只拿到退场句（不报未知字段，说明写侧机器确实摘干净）
        const second = await post(s!.id, JSON.stringify({ mode: 'series' }))
        const secondBody = await errOf(second)
        check(second.status === 410 && secondBody.error?.message === firstBody.error?.message, '连载毕业入口同一整句（两条毕业请求共用同一个退场处理器）')
        // ③ 请求体解析仍在拒绝之前：畸形 JSON 保留 400 契约，不被 410 吞掉
        const bad = await post(s!.id, '{not-json')
        const badBody = await errOf(bad)
        check(bad.status === 400 && badBody.error?.code === 'bad_json', `畸形 JSON 仍先回 400 bad_json（实得 ${bad.status}/${String(badBody.error?.code)}）`)
        // ④ 会话编号错误不被退场拒绝掩盖
        const missing = await post(9999999, '{}')
        check(missing.status === 404, `不存在的会话编号仍先回 404（实得 ${missing.status}）`)
        // ⑤ 拒绝是纯读：零新增 run、零引擎启动
        const runsAfter = await db.select().from(pipelineRuns)
        check(
          runsAfter.length === runsBefore &&
          runsAfter.filter((r) => r.templateKey === 'series-setup').length === seriesBefore &&
          started === 0,
          `毕业入口拒绝零副作用（run 总数 ${runsBefore}→${runsAfter.length}，series-setup ${seriesBefore} 条，引擎启动 ${started} 次）`,
        )
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
    },

    // ================= drift：毕业链结构不变（后续里程碑升版本也不得动毕业锚定面） =================
    drift: async () => {
      const { loadTemplate } = await import('../src/pipeline/loader')
      const ep = loadTemplate('mengbao-episode')
      check(ep.version === 19, 'mengbao-episode 当前 v19（v19 跨集剧情连续性输入，毕业锚定面未动）')
      check(JSON.stringify(ep.steps).includes('write_script'), 'write_script 步骤仍在位（毕业不 skip 任何步、不删结构）')
      check(ep.inputs.some((i) => i.key === 'setting_docs' && i.kind === 'files'), 'setting_docs 仍为既有 files 输入（锚定依赖未新增列/键）')
      const se = loadTemplate('series-setup')
      check(se.version === 7 && se.inputs.some((i) => i.key === 'plan_doc'), 'series-setup 当前 v7（v7 定妆照参考图升三态 + 智能复用）且 plan_doc 输入在位（连载锚定输入未动）')
      // [v7/v18] 定妆照身份锁纯函数：按文件名（去扩展名）=角色名匹配→ shotId→参考图 id（同名取首个，未命中不含）
      const { buildIdentityRefMap, pickExistingRefs } = await import('../src/pipeline/actions/reference-reuse')
      const idMap = buildIdentityRefMap(
        [{ id: 11, name: '妈妈.png' }, { id: 12, name: 'Ava.JPG' }, { id: 13, name: '妈妈_dup.png' }],
        [{ id: '妈妈' }, { id: 'ava' }, { id: '路人' }],
      )
      check(idMap.get('妈妈') === 11 && idMap.get('ava') === 12, 'buildIdentityRefMap：文件名去扩展=角色名命中（大小写不敏感，同名取首个）')
      check(!idMap.has('路人') && idMap.size === 2, 'buildIdentityRefMap：无同名参考图的镜头不入表（零注入、不越界）')
      // 口播分镜口径：镜头号是 S1…，角色名在 characters 字段——文件名对角色名匹配，不再要求文件名=镜头号
      const idMapChar = buildIdentityRefMap(
        [{ id: 21, name: '主播.jpg' }],
        [{ id: 'S1', characters: ['主播'] }, { id: 'S2', characters: ['主播'] }, { id: 'S3', characters: ['路人'] }],
      )
      check(idMapChar.get('S1') === 21 && idMapChar.get('S2') === 21, 'buildIdentityRefMap：characters 角色名命中定妆照（镜头号 S1… 不必等于文件名）')
      check(!idMapChar.has('S3') && idMapChar.size === 2, 'buildIdentityRefMap：角色名不匹配的镜头零注入')
      // 单人物期次兜底：底图文件名常是相机原名（ys.jpg），与分镜角色名（主播）天然对不上；
      // 只有一张底图且整批只出现一个角色名时，这张图就是本期出镜人，直接绑定全部镜头（否则「上传底图」这一步形同失效）
      const idMapSole = buildIdentityRefMap(
        [{ id: 31, name: 'ys.jpg' }],
        [{ id: 'S1', characters: ['主播'] }, { id: 'S2', characters: ['主播'] }],
      )
      check(idMapSole.size === 2 && idMapSole.get('S1') === 31 && idMapSole.get('S2') === 31, 'buildIdentityRefMap：单底图 + 单角色名 → 名称不匹配也绑定全部镜头')
      const idMapNoChar = buildIdentityRefMap([{ id: 32, name: 'portrait.png' }], [{ id: 'S1' }, { id: 'S2' }])
      check(idMapNoChar.size === 2, 'buildIdentityRefMap：单底图 + 分镜无 characters（无从判定多人）→ 同样兜底绑定')
      // 多人歧义不兜底：一张图绑到两个角色 = 把两个人画成同一张脸，必须留给用户按角色名重命名
      const idMapTwoChars = buildIdentityRefMap(
        [{ id: 33, name: 'ys.jpg' }],
        [{ id: 'S1', characters: ['主播'] }, { id: 'S2', characters: ['嘉宾'] }],
      )
      check(idMapTwoChars.size === 0, 'buildIdentityRefMap：单底图但出现两个角色名 → 零绑定（不自动把一人塞给两角）')
      const idMapTwoAssets = buildIdentityRefMap(
        [{ id: 34, name: 'a.jpg' }, { id: 35, name: 'b.jpg' }],
        [{ id: 'S1', characters: ['主播'] }],
      )
      check(idMapTwoAssets.size === 0, 'buildIdentityRefMap：两张以上底图且名称全不命中 → 零绑定（歧义交回用户）')
      // 角色登记名常带尾部限定（小小杨（6个月）），分镜里写的是裸名（小小杨）：只比字面会让这张定妆照永远挂不上。
      // 兜底沿用实体名的等价口径（限定 ↔ 裸名互认），但不同限定之间（6个月 / 1岁）不得互相冒充。
      const idMapQual = buildIdentityRefMap(
        [{ id: 41, name: '小小杨（6个月）.png' }, { id: 42, name: '爸爸.png' }],
        [
          { id: 'S1', characters: ['小小杨'] },
          { id: 'S2', characters: ['小小杨（6个月）'] },
          { id: 'S3', characters: ['小小杨（1岁）'] },
        ],
      )
      check(idMapQual.get('S1') === 41 && idMapQual.get('S2') === 41, 'buildIdentityRefMap：底图文件名带限定、分镜写裸名 → 同一人兜底命中')
      check(!idMapQual.has('S3'), 'buildIdentityRefMap：不同限定（6个月 / 1岁）不冒充，该镜零绑定')
      // 反方向同样要通：底图按裸名命名、分镜写限定名（多张底图排掉单人物兜底，否则这条断言恒真）
      const idMapBareFile = buildIdentityRefMap(
        [{ id: 43, name: '小小杨.png' }, { id: 44, name: '爸爸.png' }],
        [{ id: 'S1', characters: ['小小杨（1岁）'] }],
      )
      check(idMapBareFile.get('S1') === 43 && idMapBareFile.size === 1, 'buildIdentityRefMap：底图裸名、分镜限定名 → 兜底命中且不牵连另一张底图')
      // [v7/v18] 智能复用纯函数：逐镜查库内实体已有参考图→命中复用、空 ref/未建档/未命中均不复用（照常生成）
      const idx = (rows: Array<{ name: string; ids: number[] }>): Map<string, unknown> => {
        const m = new Map<string, unknown>()
        for (const r of rows) { const row = { name: r.name, refAssetIds: JSON.stringify(r.ids) }; m.set(r.name, row); m.set(r.name.toLowerCase(), row) }
        return m
      }
      const indexes = {
        characters: idx([{ name: '妈妈', ids: [7] }, { name: '爸爸', ids: [] }]),
        scenes: idx([{ name: '客厅', ids: [9] }]),
        props: idx([]),
      } as unknown as Parameters<typeof pickExistingRefs>[1]
      const reuse = pickExistingRefs(
        [{ id: '妈妈', characters: ['妈妈'] }, { id: '爸爸', characters: ['爸爸'] }, { id: '新角色', characters: ['新角色'] }, { id: '客厅', category: 'scene' }, { id: '空镜', category: 'scene' }],
        indexes,
      )
      check(reuse.get('妈妈') === 7, 'pickExistingRefs：定妆照角色库内已有参考图→复用其 asset id')
      check(!reuse.has('爸爸') && !reuse.has('新角色'), 'pickExistingRefs：库内空 ref / 未建档角色→不复用（照常生成）')
      check(reuse.get('客厅') === 9 && !reuse.has('空镜'), 'pickExistingRefs：category=scene 命中场景库已有→复用；未命中→不复用')
    },
  }

  await runSections({ log, title: 'M56', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
