/**
 * seedProviders() 幂等补写探针（overwrite 分支等值比较）——离线零付费、隔离数据目录。
 * 手动执行：cd apps/server && npx tsx scripts/probe-seed-idempotent.ts
 * 覆盖：连续两次补种零写入（行快照 + updated_at）；overwrite 纠错正例（值变了必须覆盖）；
 * 值未变反例（不写入）；老库增量补种（缺失插入 / 空列回填 / description/name/vendor 不一致更新）。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('seed-idempotent')
const SECTIONS = ['idempotent', 'overwrite', 'legacy-backfill'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-seed-idempotent')
const checker = makeChecker(log)
const check = checker.check

type ProviderRow = {
  key: string
  name: string
  serviceType: string
  vendor: string | null
  description: string | null
  defaultUrl: string | null
  presetModels: string | null
  createdAt: number
  updatedAt: number
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

await runSections({
  log,
  title: 'SEED-IDEMPOTENT',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
  },
  runners: {
    idempotent: async () => {
      const { db } = await import('../src/db')
      const { apiProviders } = await import('../src/db/schema')
      const { seedProviders } = await import('../src/db/seed')
      const snapshot = async (): Promise<ProviderRow[]> => (await db.select().from(apiProviders)).map((r) => ({ key: r.key, name: r.name, serviceType: r.serviceType, vendor: r.vendor, description: r.description, defaultUrl: r.defaultUrl, presetModels: r.presetModels, createdAt: r.createdAt, updatedAt: r.updatedAt })).sort((a, b) => a.key.localeCompare(b.key))
      const before = await snapshot()
      check(before.length > 0, '首次 initDb 已写入全部目录行（快照非空）')
      await wait(8)
      await seedProviders()
      const after = await snapshot()
      check(JSON.stringify(after) === JSON.stringify(before), '连续两次补种：api_providers 全表行快照零变化（内容与 updated_at 均不变）')
      const changedUpdated = after.filter((r, i) => r.updatedAt !== before[i]?.updatedAt).map((r) => r.key)
      check(changedUpdated.length === 0, `连续两次补种：无任何行 updated_at 被刷新（异常行：${changedUpdated.join(' / ') || '无'}）`)
      await wait(8)
      await seedProviders()
      const third = await snapshot()
      check(JSON.stringify(third) === JSON.stringify(before), '第三次补种：仍为零写入（幂等可重复）')
    },

    overwrite: async () => {
      const { db } = await import('../src/db')
      const { apiProviders } = await import('../src/db/schema')
      const { PROVIDER_SEEDS, seedProviders } = await import('../src/db/seed')
      const { eq } = await import('drizzle-orm')
      const rowOf = async (key: string): Promise<ProviderRow | undefined> => {
        const rows = await db.select().from(apiProviders).where(eq(apiProviders.key, key))
        const r = rows[0]
        return r ? { key: r.key, name: r.name, serviceType: r.serviceType, vendor: r.vendor, description: r.description, defaultUrl: r.defaultUrl, presetModels: r.presetModels, createdAt: r.createdAt, updatedAt: r.updatedAt } : undefined
      }
      const presetSeed = PROVIDER_SEEDS.find((p) => p.key === 'deepseek_llm')!
      const urlSeed = PROVIDER_SEEDS.find((p) => p.key === 'kling_image')!
      const origPreset = presetSeed.presetModels
      const origUrl = urlSeed.defaultUrl
      try {
        const beforePreset = (await rowOf('deepseek_llm'))!
        const beforeUrl = (await rowOf('kling_image'))!
        // 值未变反例：等值比较不写
        await wait(8)
        await seedProviders()
        check((await rowOf('deepseek_llm'))!.updatedAt === beforePreset.updatedAt && (await rowOf('kling_image'))!.updatedAt === beforeUrl.updatedAt, 'overwrite 行值未变：不写库（updated_at 不变）')
        // overwrite 纠错正例：目录种子值真的变化时必须覆盖（presetModels 按序列化 JSON 文本比较）
        presetSeed.presetModels = JSON.stringify(['probe-model-a', 'probe-model-b'])
        urlSeed.defaultUrl = 'https://probe.invalid/v1'
        await wait(8)
        await seedProviders()
        const afterPreset = (await rowOf('deepseek_llm'))!
        const afterUrl = (await rowOf('kling_image'))!
        check(afterPreset.presetModels === presetSeed.presetModels && afterPreset.updatedAt > beforePreset.updatedAt, 'overwritePresetModels 正例：种子 presetModels 变化 → 覆盖该行并刷新 updated_at')
        check(afterUrl.defaultUrl === 'https://probe.invalid/v1' && afterUrl.updatedAt > beforeUrl.updatedAt, 'overwriteDefaultUrl 正例：种子 defaultUrl 变化 → 覆盖该行并刷新 updated_at')
        // 同一值再次重跑：反例零写入
        const stablePresetAt = afterPreset.updatedAt
        const stableUrlAt = afterUrl.updatedAt
        await wait(8)
        await seedProviders()
        check((await rowOf('deepseek_llm'))!.updatedAt === stablePresetAt && (await rowOf('kling_image'))!.updatedAt === stableUrlAt, '覆盖后再跑同值：再次零写入（覆盖稳定后幂等）')
      } finally {
        presetSeed.presetModels = origPreset
        urlSeed.defaultUrl = origUrl
        await seedProviders()
      }
      const restoredPreset = (await rowOf('deepseek_llm'))!
      const restoredUrl = (await rowOf('kling_image'))!
      check(restoredPreset.presetModels === origPreset && restoredUrl.defaultUrl === origUrl, '恢复原始种子值后再次覆盖回落（纠错通道回退一致）')
    },

    'legacy-backfill': async () => {
      const { db } = await import('../src/db')
      const { apiProviders } = await import('../src/db/schema')
      const { PROVIDER_SEEDS, seedProviders } = await import('../src/db/seed')
      const { eq } = await import('drizzle-orm')
      const target = PROVIDER_SEEDS.find((p) => p.key === 'openai_llm')!
      const missingKey = 'localai_music'
      const missingSeed = PROVIDER_SEEDS.find((p) => p.key === missingKey)!
      try {
        await db.update(apiProviders).set({ defaultUrl: null, description: 'old-desc', name: 'old-name', vendor: 'old-vendor' }).where(eq(apiProviders.key, target.key))
        await db.delete(apiProviders).where(eq(apiProviders.key, missingKey))
        await seedProviders()
        const [restored] = await db.select().from(apiProviders).where(eq(apiProviders.key, target.key))
        check(restored?.defaultUrl === target.defaultUrl, '老库增量：空 defaultUrl 仍回填')
        check(restored?.description === target.description && restored?.name === target.name && restored?.vendor === target.vendor, '老库增量：description/name/vendor 不一致仍更新')
        const [inserted] = await db.select().from(apiProviders).where(eq(apiProviders.key, missingKey))
        check(!!inserted && inserted.presetModels === missingSeed.presetModels && inserted.defaultUrl === missingSeed.defaultUrl, '老库增量：缺失行仍插入且带齐种子列')
      } finally {
        await seedProviders()
      }
    },
  },
})
