/**
 * 探针夹具补充：为只有「链路结构」断言、未配媒体通道的隔离测试库补上最小的可执行默认实例。
 * 只在对应 service_type 没有任何活跃实例时插入（不扰动已有配置断言的探针），必须在 isolatedEnv 之后调用。
 */
import { and, asc, desc, eq } from 'drizzle-orm'

type Need = Partial<Record<'image' | 'video', boolean>>

export async function ensureProbeChannelConfigs(need: Need): Promise<void> {
  const { db, initDb } = await import('../../src/db')
  const { apiConfigs } = await import('../../src/db/schema')
  const { writeSecret } = await import('../../src/services/secrets')
  const { modelExecutability } = await import('../../src/adapters/model-executability')
  await initDb()
  const ref = 'probe:channel-seed'
  writeSecret(ref, 'probe-channel-seed-offline-key')
  const now = Date.now()
  const specs: Record<keyof Need, { providerKey: string; serviceType: string; model: string; extra: string }> = {
    image: { providerKey: 'openai_image', serviceType: 'image', model: 'Tongyi-MAI/Z-Image-Turbo', extra: '{}' },
    video: { providerKey: 'volcengine_video', serviceType: 'video', model: 'doubao-seedance-2-0-mini-260615', extra: '{}' },
  }
  for (const kind of Object.keys(specs) as Array<keyof Need>) {
    if (!need[kind]) continue
    const spec = specs[kind]
    // 按真实选型序看当前命中行：已可执行就不动它（不扰动探针既有配置断言）；
    // 命中行不可执行（如价格探针的占位 provider）或尚无实例 → 补一条优先级最高的可执行默认。
    const [top] = await db
      .select()
      .from(apiConfigs)
      .where(and(eq(apiConfigs.serviceType, spec.serviceType), eq(apiConfigs.isActive, 1)))
      .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
      .limit(1)
    if (top && modelExecutability(spec.serviceType, top.providerKey, top.model).executable) continue
    await db.insert(apiConfigs).values({
      name: `探针通道兜底-${kind}`,
      providerKey: spec.providerKey,
      serviceType: spec.serviceType,
      model: spec.model,
      extra: spec.extra,
      apiKeyRef: ref,
      baseUrl: 'http://127.0.0.1:1/v1',
      pricing: '{}',
      isDefault: 1,
      isActive: 1,
      priority: top ? -100 : 0,
      createdAt: now,
      updatedAt: now,
    })
  }
}
