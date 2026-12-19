/**
 * 探针（克隆链情绪声明按克隆型号判定）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-tts-clone-emotion.ts [--section=family|precedence]
 *
 * 隔离策略：isolatedEnv('tts-clone-emotion') 一次性临时目录（独立 studio.db + workspace），先于任何 src import。
 * 零网络：全局 fetch 桩拦截并计数，克隆端点解析全程不得外发（不发起任何付费调用）。
 *
 * 分节：
 *   - family：基型号与克隆型号跨族时，克隆端点的情绪声明取克隆型号（正向补声明 / 反向不继承 / 无兜底通道不透传）；
 *   - precedence：实例显式 emotion_param 在克隆链仍压过按族兜底；缓存按 provider+型号分条，命中不串型号。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('tts-clone-emotion')

const SECTIONS = ['family', 'precedence'] as const

const ALIYUN = 'aliyun_bailian_tts'
const QWEN_AUDIO = 'qwen-audio-3.0-tts-flash'
const QWEN3 = 'qwen3-tts-flash'

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-tts-clone-emotion')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { eq } = await import('drizzle-orm')
  const { db, initDb } = await import('../src/db')
  await initDb()
  const { apiConfigs, apiProviders } = await import('../src/db/schema')
  const { resolveAudioEndpoint } = await import('../src/services/tts')
  const { cloneEndpoint } = await import('../src/services/tts-clone')
  type CloneRow = Parameters<typeof cloneEndpoint>[0]
  type Endpoint = Awaited<ReturnType<typeof cloneEndpoint>>

  const T0 = Date.now()
  let outbound = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    outbound += 1
    return new Response(JSON.stringify({ stubbed: true }), { status: 599, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  /** 受控实例：唯一 audio 行，型号与 extra 由用例给定（null = 交给供应商预置首项） */
  async function useInstance(providerKey: string, model: string | null, extra: Record<string, unknown> = {}): Promise<void> {
    process.env.PROBE_CLONE_EMO_KEY = 'probe-key-clone-emo'
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'audio'))
    await db.insert(apiConfigs).values({
      providerKey,
      serviceType: 'audio',
      name: `探针克隆情绪-${providerKey}`,
      baseUrl: providerKey === ALIYUN ? 'http://probe-clone-emo.local/api/v1' : 'http://probe-clone-emo.local/v1',
      apiKeyRef: 'env:PROBE_CLONE_EMO_KEY',
      model,
      extra: JSON.stringify(extra),
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    })
  }

  /** 预置型号目录首项即基默认型号（实例未填 model 时的取值来源） */
  async function usePreset(providerKey: string, presets: string[]): Promise<void> {
    const rows = await db.select({ id: apiProviders.id }).from(apiProviders).where(eq(apiProviders.key, providerKey)).limit(1)
    const presetModels = JSON.stringify(presets)
    if (rows[0]) {
      await db.update(apiProviders).set({ presetModels }).where(eq(apiProviders.id, rows[0].id))
      return
    }
    await db.insert(apiProviders).values({
      key: providerKey,
      name: providerKey,
      serviceType: 'audio',
      presetModels,
      createdAt: T0,
      updatedAt: T0,
    })
  }

  const cloneOf = (providerKey: string, model: string): CloneRow => ({
    id: 900_001,
    name: '探针克隆声线',
    providerKey,
    model,
    voiceId: 'vc-probe-emo',
    status: 'ready',
    meta: '{}',
    createdAt: T0,
    updatedAt: T0,
  })

  const family = async (): Promise<void> => {
    // 正向跨族：基 qwen3 族无声明 → 克隆 qwen-audio 族须自带 instruction
    await useInstance(ALIYUN, QWEN3)
    const base = await resolveAudioEndpoint(ALIYUN)
    check(base.model === QWEN3 && base.emotion === undefined, `基端点（${QWEN3}，实例未声明 emotion_param）：无情绪声明`)
    const ep = await cloneEndpoint(cloneOf(ALIYUN, QWEN_AUDIO))
    check(ep.model === QWEN_AUDIO && ep.emotion?.param === 'instruction', `跨族克隆（${QWEN3} → ${QWEN_AUDIO}）：克隆端点按克隆型号拿到 instruction 声明（不继承基端点的空声明）`)
    check(ep.baseUrl === base.baseUrl && ep.apiKey === base.apiKey, '克隆端点沿用基端点网关与密钥：只换型号与情绪声明')

    // 反向跨族：基 qwen-audio 族自带 instruction → 克隆 qwen3 族不得继承
    await useInstance(ALIYUN, QWEN_AUDIO)
    const baseAudio = await resolveAudioEndpoint(ALIYUN)
    check(baseAudio.model === QWEN_AUDIO && baseAudio.emotion?.param === 'instruction', `基端点（${QWEN_AUDIO}）：按族拿到 instruction`)
    const epBack = await cloneEndpoint(cloneOf(ALIYUN, QWEN3))
    check(epBack.model === QWEN3 && epBack.emotion === undefined, `反向跨族（${QWEN_AUDIO} → ${QWEN3}）：克隆端点不透传基族的 instruction（错族字段名不下发）`)

    // 基型号取自供应商预置首项（实例 model 留空）时同样按克隆型号改判
    await useInstance(ALIYUN, null, { audio_caps: ['tts'] })
    await usePreset(ALIYUN, [QWEN_AUDIO])
    const epPreset = await cloneEndpoint(cloneOf(ALIYUN, QWEN3))
    check(epPreset.model === QWEN3 && epPreset.emotion === undefined, '基型号来自预置首项：跨族克隆后仍按克隆型号判定（不取预置族）')

    // 无兜底声明的通道：两者皆无 → 克隆端点不带情绪声明
    await useInstance('openai_audio', 'tts-1')
    const epOpenai = await cloneEndpoint(cloneOf('openai_audio', 'tts-1-hd'))
    check(epOpenai.model === 'tts-1-hd' && epOpenai.emotion === undefined, '无协议兜底的通道：克隆端点 emotion 为 undefined（绝不向供应商发未知字段）')
  }

  const precedence = async (): Promise<void> => {
    // 实例显式声明压过按族兜底（连同实例 emotion_map 底表）
    await useInstance(ALIYUN, QWEN3, { emotion_param: 'custom_emotion', emotion_map: { 开心: 'happy' } })
    const ep = await cloneEndpoint(cloneOf(ALIYUN, QWEN_AUDIO))
    check(ep.emotion?.param === 'custom_emotion' && ep.emotion.map?.['开心'] === 'happy', '克隆链优先级：实例显式 emotion_param 压过克隆型号的族兜底字段名')

    // 空白声明不算声明 → 回落克隆型号的族兜底
    await useInstance(ALIYUN, QWEN3, { emotion_param: '   ' })
    const blank = await cloneEndpoint(cloneOf(ALIYUN, QWEN_AUDIO))
    check(blank.emotion?.param === 'instruction', '实例声明为空白：按未声明处理，回落克隆型号的族兜底')

    // 缓存分条：同 provider 不同克隆型号各自成条，命中不串声明
    await useInstance(ALIYUN, QWEN3)
    const cache = new Map<string, Endpoint>()
    const first = await cloneEndpoint(cloneOf(ALIYUN, QWEN_AUDIO), cache)
    const second = await cloneEndpoint(cloneOf(ALIYUN, QWEN3), cache)
    const firstAgain = await cloneEndpoint(cloneOf(ALIYUN, QWEN_AUDIO), cache)
    check(cache.size === 2 && first.emotion?.param === 'instruction' && second.emotion === undefined, '同 provider 两个克隆型号 → 两条缓存、声明按各自型号定型')
    check(firstAgain === first && firstAgain.emotion?.param === 'instruction' && firstAgain.model === QWEN_AUDIO, '缓存命中路径复用同一条目对象（不同型号互不污染，且不重新拼装端点）')

    check(outbound === 0, '克隆端点解析零外发（不触发任何付费合成）')

    globalThis.fetch = realFetch
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'audio'))
  }

  await runSections({
    log,
    title: 'tts-clone-emotion',
    checker,
    sections: [...SECTIONS],
    runners: { family, precedence },
    cleanup: envCleanup,
  })
}

void main()
