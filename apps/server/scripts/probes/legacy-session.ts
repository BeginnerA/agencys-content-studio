/**
 * 旧版创作会话夹具：按批准链退场前的落库口径直接建「影子项目 + runtime_version=1 会话 + 立项草稿留痕」。
 * 旧会话创建入口已 410 退场，探针若仍需一条历史会话现场（删除级联、归属、对账），只能这样布置；
 * 留痕载荷当场过立项草稿契约，避免夹具造出运行时永远不会出现的形状。
 */
import assert from 'node:assert/strict'

export async function seedLegacySession(content: string, requestKey: string, caller?: string | null): Promise<{ sessionId: number; projectId: number }> {
  const { db } = await import('../../src/db')
  const { creationMessages, creationSessions, projects } = await import('../../src/db/schema')
  const { initialDraftSchema } = await import('../../src/services/creation-chat/contract')
  const { hashJson } = await import('../../src/hash')
  const { resolveDefaultTemplateKey } = await import('../../src/services/creation-chat/project-meta')
  const { CALLER_KEY } = await import('../../src/services/run-delete')
  const now = Date.now()
  // 指纹算法与旧版写入口一致（内容去空白 + 附件去重集合）：夹具只需造出当年那串哈希形状的留痕
  const snapshot = { kind: 'initial_draft' as const, content, requestKey, deferPlanning: true, fingerprint: hashJson({ content: content.trim(), attachments: [] }) }
  assert.ok(initialDraftSchema.safeParse(snapshot).success, '影子项目留痕须符合立项草稿契约')
  const [project] = await db
    .insert(projects)
    .values({
      name: content.slice(0, 40),
      brief: content,
      genre: 'other',
      templateKey: resolveDefaultTemplateKey('other'),
      status: 'draft',
      tags: JSON.stringify(['轻松创作']),
      ...(caller ? { settings: JSON.stringify({ [CALLER_KEY]: caller }) } : {}),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  // Agent 化旁注：退场前的默认口径即 agentMode=1（整体回退开关随旧版会话创建入口一并删除，不再产生 null 形态的新会话）
  const [session] = await db
    .insert(creationSessions)
    .values({
      projectId: project!.id,
      requestKey,
      agentMode: 1,
      runtimeVersion: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await db.insert(creationMessages).values({ sessionId: session!.id, role: 'system', content: '', payload: JSON.stringify(snapshot), createdAt: now })
  return { sessionId: session!.id, projectId: project!.id }
}
