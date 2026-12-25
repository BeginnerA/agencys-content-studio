/**
 * 创作方案「参考反推承载」契约探针（方案 schema 对解析/反推产物与权威标记的加法承载 + planHash 联动）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m58.ts [--section=schema|drift]
 *
 * 隔离策略：纯契约级（creationPlanSchema / hashJson），isolatedEnv('m58', bridge templates+prompts) 即可，
 *   零 DB、零网络、零模型调用。
 *
 * 断言聚焦仍存活的契约面：
 *   - schema 加法兼容：老方案（无 refsAnalysis/imageAnalysis/source）逐字通过；条目 strict 拒越界键；
 *     解析条目 ≤12 / 图片反推条目 ≤8 超限拒绝；shot.source='reverse' 枚举内值通过、越界值拒绝；
 *   - drift：undefined 键 JSON 落库自动脱落（无参考老路径逐字零漂移）；解析/反推产物进 plan → 进 planHash
 *     （改产物即改 hash → 旧确认作废重确认，与参考变化同律）；LLM 自报 source 键可被剥净（服务端权威清/写）。
 *
 * 退场说明：原 normalize / draft / facts / gating 分节断言的是「批准链规划期把解析产物编进方案」的
 *   纯函数前置（refs-analysis.ts / route-hint.ts），随旧版轻松创作批准链整体删除，运行时已无生产者，
 *   按退场契约整节移除；images 分节的有界截断部分同批移除，其中仍属契约面的 strict 收口与
 *   planHash 联动并入以下两节。提示词资产 video-storyboard.md 仍由专业模板 video-reverse 引用。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m58', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['schema', 'drift'] as const

/** 最小合法轻方案基线（无新字段——向后兼容对照） */
function makePlan() {
  return {
    title: '小镖客', summary: '一次护送', genre: 'story' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode: 'slideshow' as const, style: '古风',
    script: '风沙起。刀出鞘。人未归。',
    lines: [{ id: 'l1', text: '风沙起' }, { id: 'l2', text: '刀出鞘' }, { id: 'l3', text: '人未归' }],
    shots: [
      { id: 's1', duration: 10, image_prompt: '大漠', motion_prompt: '推近', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '少年', motion_prompt: '环绕', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '归马', motion_prompt: '下移', lines: ['l3'] },
    ],
  }
}

/** 合形的视频解析产物条目（refsAnalysisEntrySchema 直接消费，不再经已删的归一函数） */
function makeRefsEntry(assetId: number, name: string) {
  return {
    assetId, name, duration: 45,
    scenes: [{ t: 0, desc: '画面0（特写）' }, { t: 2, desc: '画面1' }],
    transcript: '语'.repeat(50), transcribed: true,
  }
}

/** 合形的图片反推产物条目（imageAnalysisEntrySchema 直接消费） */
function makeImageEntry(assetId: number, name: string) {
  return {
    assetId, name, subject: '少年镖客', style: '水墨古风',
    imagePrompt: 'a young escort in ink-wash style', negativePrompt: 'blurry, lowres',
    palette: ['#2b2b2b', '#7a8fa6'],
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m58')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runners: Record<string, () => Promise<void>> = {
    // ================= schema：加法兼容 + strict 收口 + 上限 =================
    schema: async () => {
      const { creationPlanSchema, refsAnalysisEntrySchema, imageAnalysisEntrySchema, MAX_REFS_ANALYSIS, MAX_IMAGE_ANALYSIS } = await import('../src/services/creation-chat/contract')
      check(creationPlanSchema.safeParse(makePlan()).success, '老方案（无 refsAnalysis / imageAnalysis / shot.source）逐字通过（向后兼容零漂移）')
      check(creationPlanSchema.safeParse({ ...makePlan(), refsAnalysis: [makeRefsEntry(7, '参考.mp4')] }).success, '带解析产物的新方案通过校验')
      check(!refsAnalysisEntrySchema.safeParse({ assetId: 7, name: 'x', duration: 1, scenes: [], transcribed: false, bogus: 1 }).success, '视频解析条目 strict：越界键拒收（LLM/外部不可扩形）')
      check(!refsAnalysisEntrySchema.safeParse({ assetId: 7, name: 'x', duration: 1, scenes: [{ t: 0, desc: 'ok', bogus: 1 }], transcribed: false }).success, '场景段 strict：越界键同样拒收')
      check(creationPlanSchema.safeParse({ ...makePlan(), shots: makePlan().shots.map((s) => ({ ...s, source: 'reverse' as const })) }).success, 'shot.source=reverse 加法通过（枚举内值）')
      check(!creationPlanSchema.safeParse({ ...makePlan(), shots: makePlan().shots.map((s) => ({ ...s, source: 'bogus' })) }).success, '非法 source 值 → 拒绝（字面量枚举收紧，LLM 不能自造标）')
      const many = Array.from({ length: MAX_REFS_ANALYSIS + 1 }, (_, i) => makeRefsEntry(100 + i, `参考${i}.mp4`))
      check(!creationPlanSchema.safeParse({ ...makePlan(), refsAnalysis: many }).success, `解析条目超上限（>${MAX_REFS_ANALYSIS}）→ 方案校验拒绝（有界收口）`)
      // 图片反推补口的契约面：strict 收口 + 核心字段必在 + 上限
      check(!imageAnalysisEntrySchema.safeParse({ assetId: 1, name: 'a', imagePrompt: 'p', palette: [], bogus: 1 }).success, '图片反推条目 strict：越界键拒收（LLM/外部不可扩形）')
      check(!imageAnalysisEntrySchema.safeParse({ assetId: 1, name: 'a', palette: [] }).success, '缺 imagePrompt（产物核心）→ 拒绝（不许空壳条目）')
      check(creationPlanSchema.safeParse({ ...makePlan(), imageAnalysis: [makeImageEntry(11, '参考图.jpg')] }).success, '带图片反推产物的新方案通过校验（加法兼容）')
      const manyImages = Array.from({ length: MAX_IMAGE_ANALYSIS + 1 }, (_, i) => makeImageEntry(200 + i, `图${i}.jpg`))
      check(!creationPlanSchema.safeParse({ ...makePlan(), imageAnalysis: manyImages }).success, `imageAnalysis 超上限（>${MAX_IMAGE_ANALYSIS}）→ 方案校验拒绝（多模态成本有界）`)
    },

    // ================= drift：脱落零漂移 + 进 planHash + 权威标记可剥净 =================
    drift: async () => {
      const { hashJson } = await import('../src/hash')
      const baseline = JSON.stringify(makePlan())
      check(JSON.stringify({ ...makePlan(), refsAnalysis: undefined, imageAnalysis: undefined }) === baseline, '无参考产物 → undefined 键落库时自动脱落（老路径 JSON 逐字零漂移）')
      const entry = makeRefsEntry(7, '参考.mp4')
      const h0 = hashJson({ plan: makePlan(), execution: null })
      const h1 = hashJson({ plan: { ...makePlan(), refsAnalysis: [entry] }, execution: null })
      check(h0 !== h1 && h1 !== hashJson({ plan: { ...makePlan(), refsAnalysis: [{ ...entry, scenes: entry.scenes.slice(0, 1) }] }, execution: null }), '解析产物进 plan → 进 planHash：写入或摘要变化都改 hash（旧确认作废重确认，与参考变化同律）')
      const img = makeImageEntry(11, '参考图.jpg')
      const hi = hashJson({ plan: { ...makePlan(), imageAnalysis: [img] }, execution: null })
      check(h0 !== hi && hi !== hashJson({ plan: { ...makePlan(), imageAnalysis: [{ ...img, imagePrompt: img.imagePrompt + 'x' }] }, execution: null }), '图片反推产物进 plan → 进 planHash：反推内容变化同样作废旧确认（与解析产物同律）')
      // 权威标记模式：先剥 LLM 自报 source 再按服务端事实统一写/清
      const llmPlan = { ...makePlan(), shots: makePlan().shots.map((s) => ({ ...s, source: 'reverse' })) }
      const strip = (shots: { source?: string }[]) => shots.map(({ source: _s, ...rest }) => rest)
      check(strip(llmPlan.shots).every((s) => !('source' in s)), 'LLM 自报 source 键可被剥净（服务端权威清/写，不采信模型自称反推）')
    },
  }

  await runSections({ log, title: 'M58', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
