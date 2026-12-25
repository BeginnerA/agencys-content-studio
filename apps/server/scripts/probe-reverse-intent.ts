/**
 * 反推交付读侧契约探针（零 run 交付徽标派生 + 反推成果卡门控 + 专业反推模板只解析不产媒体）。
 * 手动执行：cd apps/server && npx tsx scripts/probe-reverse-intent.ts [--section=zero-run|side-cards|templates]
 * 隔离策略：isolatedEnv 先于任何 src 动态导入；纯函数 + 直接落库夹具，零网络零付费。
 *
 * 覆盖仍存活的三条契约：
 *   - zero-run 徽标：未起 run 会话的「本轮交付了什么」只从最新一条 assistant 消息 payload 派生——
 *     非空 imageAnalysis/refsAnalysis → reverse；textDelivery ∈ {text_only, declined_media} 透传；
 *     其余（含 undefined、空数组）→ null，徽标不得冒充已出提示词包；
 *   - sideCards 门控：draft·无 run 且携反推产物 → 右侧抬 reverseAnalysis 成果卡（取代 guide）；
 *     已建 run 后同载荷不再抬卡（run 态独占徽标）；列表行与详情共用同一判定，两页徽标同源；
 *   - templates：专业 image-reverse / video-reverse 模板仍只有解析+文案动作，不含任何媒体生成 action。
 *
 * 退场说明：原 classifier / p0-intent / p0-behavior / legacy / montage-positive / prompt-image /
 *   prompt-video / recreate 分节断言的是旧版批准链的反推意图分流与规划期行为（route-hint.ts、
 *   planning.ts、route-execution.ts、reverse-pack-store.ts），运行时模块已删除、新对话工作区不消费，
 *   按退场契约整节移除；旧入口 410 easy_retired 由既有退场探针看守，不在本面重复。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('reverse-intent', { bridge: ['templates'] })

const SECTIONS = ['zero-run', 'side-cards', 'templates'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-reverse-intent')
  const checker = makeChecker(log)
  const check = checker.check

  await runSections({
    log,
    title: 'REVERSE-INTENT',
    checker,
    cleanup,
    sections: SECTIONS,
    registry: async () => {
      const { initDb } = await import('../src/db')
      await initDb()
    },
    runners: {
      // ================= zero-run：徽标派生纯函数的全词表与拒冒领 =================
      'zero-run': async () => {
        const { zeroRunDeliveryOf } = await import('../src/services/creation-chat/store')
        // 读侧真源把缺失载荷一律落成 null（store.ts 的 ?? null），undefined 不是可达形状，故只断 null 一形。
        check(zeroRunDeliveryOf(null) === null, '空 payload → null（没交付物不抬徽标）')
        check(zeroRunDeliveryOf({}) === null, '无交付键的空对象 payload → null（不误判为已交付）')
        check(zeroRunDeliveryOf({ imageAnalysis: [{ assetId: 1 }] }) === 'reverse', '图片反推产物非空 → reverse')
        check(zeroRunDeliveryOf({ refsAnalysis: [{ assetId: 2 }] }) === 'reverse', '视频解析产物非空 → reverse')
        check(zeroRunDeliveryOf({ imageAnalysis: [], refsAnalysis: [] }) === null, '反推数组为空壳 → null（零交付不得冒充提示词包）')
        check(zeroRunDeliveryOf({ imageAnalysis: 'not-an-array' }) === null, '反推字段非数组 → null（畸形载荷不抬徽标）')
        check(zeroRunDeliveryOf({ textDelivery: 'text_only' }) === 'text_only', '纯文本交付标记透传 text_only')
        check(zeroRunDeliveryOf({ textDelivery: 'declined_media' }) === 'declined_media', '否定式媒体诉求标记透传 declined_media')
        check(zeroRunDeliveryOf({ textDelivery: 'bogus' }) === null, '词表外的 textDelivery 值 → null（不透传未知态）')
        check(zeroRunDeliveryOf({ imageAnalysis: [{ a: 1 }], textDelivery: 'text_only' }) === 'reverse', '反推产物与文本标记并存 → reverse 优先（产物重于话术）')
      },

      // ================= side-cards：反推成果卡只在 draft·无 run 时抬出，run 态独占 =================
      'side-cards': async () => {
        const { computeSideCards } = await import('../src/services/creation-chat/side-cards')
        const base = {
          status: 'draft',
          agentMode: false,
          decisionMode: null,
          hasPlan: false,
          confirmable: false,
          reason: null,
          workflowId: null,
          chainAwaiting: false,
          hasRun: false,
          runStatus: null,
          hasReview: false,
          hasResult: false,
          hasArtifacts: false,
          hasReverseDeliverable: true,
          awaitingClarify: false,
        } as const
        const keysOf = (i: Parameters<typeof computeSideCards>[0]): string[] => computeSideCards(i).map((c) => c.key)
        check(keysOf(base).join(',') === 'reverseAnalysis', 'draft·无 run·携反推产物 → 右侧恰出 reverseAnalysis 成果卡（取代 guide）')
        check(!keysOf({ ...base, hasRun: true, runStatus: 'running' }).includes('reverseAnalysis'), '已建 run 制作中 → 不再抬反推成果卡（run 态独占徽标）')
        check(!keysOf({ ...base, hasReverseDeliverable: false }).includes('reverseAnalysis'), '无产物对照：draft·无 run 也不抬反推卡（不是恒真分支）')
        check(keysOf({ ...base, hasReverseDeliverable: false }).join(',') === 'guide', 'draft·无 run·无任何交付 → 回落 guide 卡')
        check(!keysOf({ ...base, awaitingClarify: true }).includes('clarify'), '反推产物优先于待补充卡：两者同真时只抬 reverseAnalysis（成果重于追问）')
        check(keysOf({ ...base, hasReverseDeliverable: false, awaitingClarify: true }).join(',') === 'clarify', '无产物但携追问 → 抬 clarify 卡（追问态仍可检视）')
      },

      // ================= templates：专业反推模板仍只有解析+文案动作、不产媒体 =================
      templates: async () => {
        const { loadTemplate } = await import('../src/pipeline/loader')
        const imageTpl = loadTemplate('image-reverse')
        const videoTpl = loadTemplate('video-reverse')
        const actionsOf = (t: { steps?: Array<{ action?: string }> } | null | undefined): string[] => (t?.steps ?? []).map((s) => String(s.action ?? ''))
        const mediaActions = new Set(['ai_image', 'ai_video', 'tts', 'ffmpeg_merge'])
        const imageActions = actionsOf(imageTpl)
        const videoActions = actionsOf(videoTpl)
        check(!!imageTpl && imageActions.includes('image_analyze') && imageActions.includes('ai_text') && imageActions.every((a) => !mediaActions.has(a)), '专业 image-reverse 模板仍只有解析+文案动作、不产媒体')
        check(!!videoTpl && videoActions.includes('video_analyze') && videoActions.includes('ai_text') && videoActions.every((a) => !mediaActions.has(a)), '专业 video-reverse 模板仍只有解析+分镜/文案动作、不产媒体')
      },
    },
  })
}

void main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
