import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Approval, ConfirmRequest, ContinuityIO, EntryDoc, EntryRef, EntryView, Item, SourcePick, TargetRequest } from '../../../src/services/continuity/contract'
import type { ChatMessage, LlmResult } from '../../../src/services/llm'
import type { StepContext } from '../../../src/pipeline/context'
import { REPO_ROOT } from '../../probe-lib'
import { temporaryRoot } from './bootstrap'

/** 只有网络/配置边界是假的；usage 写入的是隔离的真实 SQLite 库。 */
export function fakeIO(result: LlmResult): { io: ContinuityIO; calls: () => number; messages: ChatMessage[][]; optionsLog: Array<unknown> } {
  // bootstrap 只复制 git 已跟踪的 prompts；continuity-extract 提示词尚未入库，所以在这里显式补拷。
  const prompt = join(REPO_ROOT, 'workspace/prompts/continuity-extract.md')
  if (existsSync(prompt)) copyFileSync(prompt, join(temporaryRoot, 'workspace/prompts/continuity-extract.md'))
  let count = 0
  const messages: ChatMessage[][] = []
  const optionsLog: Array<unknown> = []
  return { calls: () => count, messages, optionsLog, io: {
    endpoint: async () => ({ baseUrl: 'https://m70.invalid/v1', apiKey: 'fixture-only', providerKey: 'fixture', model: 'fixture' }),
    chat: async (input, endpoint, opts) => {
      count++
      assert.equal(endpoint?.baseUrl, 'https://m70.invalid/v1')
      assert.equal(endpoint.apiKey, 'fixture-only')
      messages.push(structuredClone(input))
      optionsLog.push(structuredClone(opts))
      return structuredClone(result)
    },
    budget: async () => null,
    usage: async p => (await import('../../../src/services/usage')).recordLlmUsage(p),
    now: () => Date.now(), fault: () => {},
  } }
}

export function confirmation(v: EntryView, key: string): ConfirmRequest {
  assert.ok(v.document && v.doc)
  return { expectedRevision: v.revision, document: v.document, sourceFingerprint: v.doc.source.fingerprint,
    warningsHash: v.warningsHash, expectedCurrentConfirmedId: v.currentConfirmedId,
    acceptedWarnings: [...new Set([...v.doc.warnings, ...(v.history === 'history_unavailable' ? ['history_unavailable'] : [])])].sort(),
    approvalKey: key }
}

/** 续跑目标夹具模板：只写入临时 WORKSPACE，绝不写真实目录。
 * 步骤带 inputs:{} 是因为加载器必填该字段；prompt_inline 则避免依赖提示词文件。 */
const FIXTURE_TEMPLATES: Record<string, string> = {
  'm70-fixture-episode': `key: m70-fixture-episode
name: M70离线目标
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
`,
  'm70-fixture-small': `key: m70-fixture-small
name: M70离线目标·低上限
version: 1
genre: drama_short
defaults:
  continuity:
    max_render_chars: 2000
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
`,
  'm70-fixture-noin': `key: m70-fixture-noin
name: M70离线目标·缺集号声明
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
`,
  'm70-fixture-dup': `key: m70-fixture-dup
name: M70离线目标·双目标步
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params: { continuity_role: episode_script, prompt_inline: 仅使用隔离测试输入生成本集剧本。, output_purpose: script }
  - key: write_script_alt
    action: ai_text
    title: 备选剧本步
    inputs: {}
    params: { continuity_role: episode_script, prompt_inline: 备选目标步，必须被判为不支持。, output_purpose: script }
`,
  'm70-fixture-noslot': `key: m70-fixture-noslot
name: M70离线目标·缺槽位声明
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
`,
  'm70-fixture-llm': `key: m70-fixture-llm
name: M70离线目标·带默认调用参数
version: 1
genre: drama_short
defaults:
  llm: { temperature: 0.7, max_tokens: 31000 }
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
`,
  'm70-fixture-mixed': `key: m70-fixture-mixed
name: M70离线目标·目标步+普通步
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 生成本集剧本
    inputs: {}
    params:
      continuity_role: episode_script
      prompt_inline: 仅使用隔离测试输入生成本集剧本。
      output_purpose: script
  - key: notes
    action: ai_text
    title: 普通笔记步
    inputs: {}
    params: { prompt_inline: 普通笔记步，不消费承接包。, output_purpose: script }
`,
  'm70-fixture-batchrole': `key: m70-fixture-batchrole
name: M70离线目标·batch目标步
version: 1
genre: drama_short
inputs:
  - { key: brief, label: 简报, kind: text, required: true }
  - { key: episode_number, label: 集号, kind: int, required: true }
  - { key: with_continuity, label: 连续性, kind: bool, default: false }
  - { key: continuity_context, label: 承接包, kind: files, required: false }
  - { key: shots, label: 列表, kind: files, required: false }
steps:
  - key: write_script
    action: ai_text
    title: 批量剧本步
    inputs: {}
    params: { continuity_role: episode_script, prompt_inline: 批量目标步，必须被判为非法。, output_purpose: script }
    batch: { field: shots, max_concurrent: 1, retry: 0 }
`,
}

export function installTargetFixture(): void {
  for (const [key, yaml] of Object.entries(FIXTURE_TEMPLATES)) {
    writeFileSync(join(temporaryRoot, 'workspace/templates', `${key}.yaml`), yaml, 'utf8')
  }
}

/** 只组合公开的连续性服务：extract → 人工复核 → confirm。 */
export async function confirmEpisode(f: Awaited<ReturnType<typeof seedStory>>, index: number, io: ContinuityIO): Promise<EntryView> {
  const { confirmEntry } = await import('../../../src/services/continuity/entries')
  const { withContinuityIO } = await import('../../../src/services/continuity/runtime')
  return withContinuityIO(io, async () => {
    const draft = await extractAndReview(f, index, io)
    return confirmEntry(f.projectId, draft.id, confirmation(draft, randomUUID()))
  })
}

/** 主流程夹具：先提取、经人工修正，最后由调用方显式确认。 */
export async function extractAndReview(f: Awaited<ReturnType<typeof seedStory>>, index: number, io: ContinuityIO): Promise<EntryView> {
  const { previewExtraction, extractEntry } = await import('../../../src/services/continuity/extract')
  const { patchEntry, getEntry } = await import('../../../src/services/continuity/entries')
  const { withContinuityIO } = await import('../../../src/services/continuity/runtime')
  return withContinuityIO(io, async () => {
    const source = f.sources[index]!, episode = f.episodes[index]!
    const preview = await previewExtraction(f.projectId, episode, source)
    const v = await extractEntry(f.projectId, episode, { source, previewHash: preview.previewHash,
      operationKey: randomUUID(), allowModelCall: true, acceptUnpriced: true })
    assert.ok(v.doc)
    const reviewed = await storyDocument(f, index, v.doc.basis)
    reviewed.source = v.doc.source; reviewed.history = v.doc.history; reviewed.warnings = v.doc.warnings
    // 前序 topic/channel/knower 身份取自实际已批准版本，而不是猜出来的 ID。
    for (const item of reviewed.items) {
      item.origin = 'manual'; item.editNote = '人工逐句复核合成原文'
      for (const ref of reviewed.basis) {
        const previous = (await getEntry(f.projectId, ref.entryId)).doc!.items.find(p => p.included && p.topicKey === item.topicKey
          && p.channel === item.channel && (p.channel !== 'knowledge' || (item.channel === 'knowledge' && p.knower === item.knower)))
        if (previous) item.previous = { ...ref, itemId: previous.id }
      }
    }
    return patchEntry(f.projectId, v.id, { expectedRevision: v.revision, doc: reviewed })
  })
}

/** 所有运行时导入都置于 bootstrap 之后；每次调用各自持有全新的合成项目。 */
export async function seedStory(): Promise<{
  projectId: number; seriesId: number; episodes: [number, number, number]
  sources: [SourcePick, SourcePick, SourcePick]; texts: [string, string, string]
}> {
  const { db } = await import('../../../src/db')
  const { projects, series, episodes, pipelineRuns, pipelineSteps, execSnapshots } = await import('../../../src/db/schema')
  const { loadTemplate } = await import('../../../src/pipeline/loader')
  const { writeTextAsset } = await import('../../../src/services/storage')
  const { recordAssetTextVersion } = await import('../../../src/services/provenance')
  const [p] = await db.insert(projects).values({ name: 'M70隔离三集', createdAt: 1, updatedAt: 1 }).returning()
  const [s] = await db.insert(series).values({ projectId: p!.id, name: '离线剧', totalEpisodes: 3, createdAt: 1, updatedAt: 1 }).returning()
  const es = await db.insert(episodes).values([1, 2, 3].map(number => ({ projectId: p!.id, seriesId: s!.id, number, createdAt: 1, updatedAt: 1 }))).returning()
  assert.equal(es.length, 3)
  const texts: [string, string, string] = [
    '开场【𠮷】。甲受伤。钥匙归甲。观众知道甲是卧底。乙尚不知甲是卧底。红信封未开。',
    '钥匙交乙。乙怀疑甲是卧底。红信封未开。',
    '红信封揭晓：甲是卧底。未来计划：乙明天去车站。',
  ]
  const picks: SourcePick[] = []
  const template = loadTemplate('mengbao-episode')
  for (const [index, episode] of es.entries()) {
    const [run] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: p!.id, templateKey: template.key,
      templateSnapshot: JSON.stringify(template), input: JSON.stringify({ episode_number: episode.number }),
      status: 'completed', createdAt: 1, updatedAt: 1 }).returning()
    for (const key of ['write_script', 'script_review']) {
      const spec = template.steps.find(step => step.key === key)!
      const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: key === 'write_script' ? 1 : 2,
        stepKey: key, actionKey: spec.action, title: spec.title, status: 'succeeded', createdAt: 1, updatedAt: 1 }).returning()
      const asset = await writeTextAsset(p!.id, { name: `${randomUUID()}.md`, content: key === 'write_script' ? texts[index]! : '审查报告，不是本集剧本。',
        purpose: 'script', runId: run!.id, stepId: step!.id })
      const version = await recordAssetTextVersion({ asset, content: key === 'write_script' ? texts[index]! : '审查报告，不是本集剧本。', source: 'generate' })
      const { eq } = await import('drizzle-orm')
      await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [asset.id], gate: { decision: 'approve', at: 1 } }) }).where(eq(pipelineSteps.id, step!.id))
      await db.insert(execSnapshots).values({ projectId: p!.id, execKind: 'pipeline_step', runId: run!.id, stepId: step!.id,
        templateKey: template.key, inputHash: 'a'.repeat(64), frozenAt: 1, createdAt: 1 })
      if (key === 'write_script') picks.push({ runId: run!.id, stepId: step!.id, assetId: asset.id, versionId: version.id })
    }
  }
  return { projectId: p!.id, seriesId: s!.id, episodes: es.map(e => e.id) as [number, number, number],
    sources: picks as [SourcePick, SourcePick, SourcePick], texts }
}

/** 同项目额外分集来源，文本精确指定，用于尺寸边界探针（编号必须超出已播种分集）。
 * opts.snapshot=false 跳过 exec 快照，使派生来源的 history 变成 history_unavailable。 */
export async function seedSource(story: Awaited<ReturnType<typeof seedStory>>, number: number, text: string,
  opts: { snapshot?: boolean } = {}): Promise<{ pick: SourcePick; episodeId: number }> {
  const { db } = await import('../../../src/db')
  const { episodes, pipelineRuns, pipelineSteps, execSnapshots } = await import('../../../src/db/schema')
  const { loadTemplate } = await import('../../../src/pipeline/loader')
  const { writeTextAsset } = await import('../../../src/services/storage')
  const { recordAssetTextVersion } = await import('../../../src/services/provenance')
  const template = loadTemplate('mengbao-episode')
  const [episode] = await db.insert(episodes).values({ projectId: story.projectId, seriesId: story.seriesId, number, createdAt: 1, updatedAt: 1 }).returning()
  const [run] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: story.projectId, templateKey: template.key,
    templateSnapshot: JSON.stringify(template), input: JSON.stringify({ episode_number: number }),
    status: 'completed', createdAt: 1, updatedAt: 1 }).returning()
  const spec = template.steps.find(step => step.key === 'write_script')!
  const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'write_script',
    actionKey: spec.action, title: spec.title, status: 'succeeded', createdAt: 1, updatedAt: 1 }).returning()
  const asset = await writeTextAsset(story.projectId, { name: `${randomUUID()}.md`, content: text, purpose: 'script', runId: run!.id, stepId: step!.id })
  const version = await recordAssetTextVersion({ asset, content: text, source: 'generate' })
  const { eq } = await import('drizzle-orm')
  await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [asset.id], gate: { decision: 'approve', at: 1 } }) }).where(eq(pipelineSteps.id, step!.id))
  if (opts.snapshot !== false) {
    await db.insert(execSnapshots).values({ projectId: story.projectId, execKind: 'pipeline_step', runId: run!.id, stepId: step!.id,
      templateKey: template.key, inputHash: 'a'.repeat(64), frozenAt: 1, createdAt: 1 })
  }
  return { pick: { runId: run!.id, stepId: step!.id, assetId: asset.id, versionId: version.id }, episodeId: episode!.id }
}

/** 一条先前 run，其模板快照即续跑目标夹具模板，用于续跑目标探针。
 * opts.template 可改选其他已安装的夹具快照（如 m70-fixture-batchrole = 无有效目标步骤）。 */
export async function seedResumeRun(story: Awaited<ReturnType<typeof seedStory>>, number: number, input: Record<string, unknown>,
  opts: { snapshot?: boolean; template?: string } = {}): Promise<number> {
  const { db } = await import('../../../src/db')
  const { pipelineRuns } = await import('../../../src/db/schema')
  const { loadTemplate } = await import('../../../src/pipeline/loader')
  const templateKey = opts.template ?? 'm70-fixture-episode'
  const [run] = await db.insert(pipelineRuns).values({ projectId: story.projectId, templateKey, chainKind: 'route',
    templateSnapshot: opts.snapshot === false ? null : JSON.stringify(loadTemplate(templateKey)),
    input: JSON.stringify(input), status: 'failed', createdAt: 1, updatedAt: 1 }).returning()
  return run!.id
}

/** 仅测试用的未决消费调用（该状态流转由真实服务负责）：续跑必须显式认可的那条 unknown 行。 */
export async function seedUnknownUse(story: Awaited<ReturnType<typeof seedStory>>, runId: number, episodeId: number): Promise<number> {
  const { db } = await import('../../../src/db')
  const { contentContinuityRecords } = await import('../../../src/db/schema')
  const { writeTextAsset } = await import('../../../src/services/storage')
  const { recordAssetTextVersion } = await import('../../../src/services/provenance')
  const { resolveUnit } = await import('../../../src/services/continuity/scope')
  const unit = await resolveUnit(story.projectId, episodeId, db)
  const asset = await writeTextAsset(story.projectId, { name: `${randomUUID()}.json`, purpose: 'continuity_use', format: 'continuity-json', content: '{}' })
  const version = await recordAssetTextVersion({ asset, content: '{}', source: 'generate' })
  const [row] = await db.insert(contentContinuityRecords).values({ ...unit, rowType: 'consumption', status: 'unknown', runId,
    operationKey: randomUUID(), requestHash: 'a'.repeat(64), documentAssetId: asset.id, documentVersionId: version.id,
    documentHash: version.sha256!, createdAt: 1, updatedAt: 1 }).returning()
  return row!.id
}

/** 把冻结批准绑定到全新 pipeline run/step（台账绑定由服务端持有）并构造 StepContext。
 * gate 义务：run 行一律经公开 createRunRow（统一建 run + 批准认领 CAS）构造，不再手工插入；
 * 引擎惰性建步，探针补目标步行并用与 ai_text 接线同一公开入口绑定 stepId。
 * 幂等：已绑定 run 的 context 原样复用该 run（及其绑定 step）。 */
export async function makeStepContext(story: Awaited<ReturnType<typeof seedStory>>,
  approval: import('../../../src/services/continuity/contract').Approval,
  templateKey = 'm70-fixture-episode'): Promise<StepContext> {
  const { db } = await import('../../../src/db')
  const { contentContinuityRecords, pipelineSteps } = await import('../../../src/db/schema')
  const { and, eq } = await import('drizzle-orm')
  const { loadTemplate } = await import('../../../src/pipeline/loader')
  const { readContext } = await import('../../../src/services/continuity/context')
  const { withContinuityIO } = await import('../../../src/services/continuity/runtime')
  const { createStepContext } = await import('../../../src/pipeline/context')
  const { createRunRow } = await import('../../../src/services/run-create')
  const { loadTargetPack } = await import('../../../src/services/continuity/run-binding')
  const template = loadTemplate(templateKey)
  const doc = await readContext(story.projectId, approval, db)
  assert.equal(doc.target.request.kind, 'manual')
  const requestInput = doc.target.request.kind === 'manual' ? doc.target.request.input : {}
  const run = await withContinuityIO(fakeIO(emptyResult).io, () => createRunRow({
    projectId: story.projectId,
    templateKey,
    input: { ...requestInput, continuity_context: [approval.document.assetId] },
    continuityApproval: approval,
  }))
  const [contextRow] = await db.select().from(contentContinuityRecords).where(eq(contentContinuityRecords.id, approval.contextId))
  assert.ok(contextRow && contextRow.status === 'bound' && contextRow.runId === run.id)
  let step
  if (contextRow.stepId !== null) {
    const rows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, contextRow.stepId))
    step = rows[0]
    assert.ok(step, `已绑定步骤 #${contextRow.stepId} 不存在`)
  } else {
    const def = template.steps[0]!
    const inserted = await db.insert(pipelineSteps).values({ runId: run.id, seq: 1, stepKey: def.key, actionKey: def.action,
      title: def.title, status: 'running', createdAt: 1, updatedAt: 1 }).returning()
    step = inserted[0]!
    // 步骤级绑定走生产入口 loadTargetPack（内含目标步骤比对与 CAS），不直调内部实现
    const stepContext = await createStepContext({ run, step: step!, template, def: template.steps[0]!, input: JSON.parse(run.input) as Record<string, unknown> })
    await loadTargetPack(stepContext)
    const rows = await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, run.id), eq(pipelineSteps.id, step.id)))
    step = rows[0]!
  }
  assert.ok(step)
  return createStepContext({ run, step: step!, template, def: template.steps[0]!, input: JSON.parse(run.input) as Record<string, unknown> })
}

/** claim 阶段只需端点常量与冻结侧一致；chat 不发生。 */
const emptyResult: LlmResult = { content: '', usage: null, provider: 'fixture', model: 'fixture' }

export async function storyDocument(story: Awaited<ReturnType<typeof seedStory>>, index = 0, basis: EntryRef[] = []): Promise<EntryDoc> {
  const { db } = await import('../../../src/db')
  const { readSource } = await import('../../../src/services/continuity/sources')
  const { source, text } = await readSource(story.projectId, story.episodes[index]!, story.sources[index]!, db)
  const subjects = [ ['a', '甲'], ['b', '乙'], ['audience', '观众'] ].map(([key, label]) => ({ key: key!, label: label!, entityId: null, aliases: [] }))
  const facts: [string, string, Item['channel'], Item['type'], string[]][] = index === 0 ? [
    ['injury', '甲受伤', 'fact', 'state', ['a']], ['key', '钥匙归甲', 'fact', 'possession', ['a']],
    ['secret', '观众知道甲是卧底', 'knowledge', 'state', ['a']], ['secret', '乙尚不知甲是卧底', 'knowledge', 'state', ['a']],
    ['envelope', '红信封未开', 'fact', 'thread', []],
  ] : index === 1 ? [ ['key', '钥匙交乙', 'fact', 'possession', ['a', 'b']],
    ['secret', '乙怀疑甲是卧底', 'knowledge', 'state', ['a']], ['envelope', '红信封未开', 'fact', 'thread', []],
  ] : [ ['envelope', '红信封揭晓：甲是卧底', 'fact', 'thread', ['a']], ['station', '未来计划：乙明天去车站', 'plan', 'event', ['b']] ]
  const items: Item[] = facts.map(([topicKey, quote, channel, type, keys], i) => {
    const start = text.indexOf(quote)
    assert.ok(start >= 0)
    const common = { id: `e${index + 1}_${i}`, topicKey, type, operation: 'set' as const, subjects: keys, value: quote,
      previous: null, evidence: [{ start, end: start + quote.length, quote }], origin: 'extracted' as const, editNote: '', included: true }
    return channel === 'knowledge' ? { ...common, channel, knower: quote.startsWith('观众') ? 'audience' : 'b',
      epistemic: quote.startsWith('观众') ? 'knows' : index === 0 ? 'unaware' : 'believes' } : { ...common, channel }
  })
  const { projectId, scopeKind, scopeId, unitKind, unitId, unitOrdinal } = source
  return { schemaVersion: 1, unit: { projectId, scopeKind, scopeId, unitKind, unitId, unitOrdinal }, source, basis,
    history: source.history, subjects, topics: [...new Set(items.map(i => i.topicKey))].map(key => ({ key, label: key })),
    items, warnings: [], noChanges: false, releasedBasis: [] }
}

/** 路由面探针的决策夹具（lifecycle/route 共用；纯数据，无 IO）。 */
export const specOf = (brief: string, episode: number) => ({
  brief: { kind: 'text', value: brief }, episode_number: { kind: 'number', value: episode },
  with_continuity: { kind: 'boolean', value: true },
})
export const templateDecisionEp = (brief: string, episode: number, templateKey = 'm70-fixture-episode') => ({
  mode: 'template' as const, roleKey: 'planner', rationale: '单模板直出，段间无链',
  templateRun: { templateKey, catalogSnapshot: { key: templateKey, version: 1 }, inputSpec: specOf(brief, episode) },
})
export const chainDecision = (brief1: string, brief2: string) => ({
  mode: 'chain' as const, roleKey: 'planner', rationale: '两段链式推进，段间暂停等批准',
  chain: [
    { templateKey: 'm70-fixture-episode', catalogSnapshot: { key: 'm70-fixture-episode', version: 1 }, title: '第一段', inputSpec: specOf(brief1, 2) },
    { templateKey: 'm70-fixture-episode', catalogSnapshot: { key: 'm70-fixture-episode', version: 1 }, title: '第二段', inputSpec: specOf(brief2, 3) },
  ],
})

/** 最小台账行（生命周期守卫的探针直插面；列对齐 schema，文档字段按需省略）。
 * ck_continuity_document 要求文档三字段全空仅限 entry 的 extracting/failed/unknown——其余状态补齐文档三件套。 */
export async function insertLedgerRow(projectId: number, o: { rowType: string; status: string; unitId?: number; runId?: number }): Promise<number> {
  const { db } = await import('../../../src/db')
  const { contentContinuityRecords: records } = await import('../../../src/db/schema')
  const { writeTextAsset } = await import('../../../src/services/storage')
  const { recordAssetTextVersion } = await import('../../../src/services/provenance')
  const docAsset = await writeTextAsset(projectId, { name: `${randomUUID()}.json`, purpose: 'continuity_use', content: '{}' })
  const docVersion = await recordAssetTextVersion({ asset: docAsset, content: '{}', source: 'generate' })
  const [row] = await db.insert(records).values({
    projectId, scopeKind: 'series', scopeId: 1, unitKind: 'episode', unitId: o.unitId ?? 1, unitOrdinal: o.unitId ?? 1,
    rowType: o.rowType as 'entry' | 'context' | 'consumption',
    status: o.status as 'extracting' | 'draft' | 'failed' | 'unknown' | 'confirmed' | 'superseded'
      | 'frozen' | 'bound' | 'prepared' | 'dispatching' | 'completed', runId: o.runId ?? null,
    documentAssetId: docAsset.id, documentVersionId: docVersion.id, documentHash: docVersion.sha256!,
    operationKey: randomUUID(), requestHash: 'a'.repeat(64), createdAt: 1, updatedAt: 1,
  }).returning()
  return row!.id
}

/** 仅测试用的持久化，不能替代连续性确认服务。 */
export async function persistEntry(doc: EntryDoc, status: 'draft' | 'confirmed' = 'confirmed'): Promise<EntryRef> {
  const { db } = await import('../../../src/db')
  const { contentContinuityRecords } = await import('../../../src/db/schema')
  const { writeTextAsset } = await import('../../../src/services/storage')
  const { recordAssetTextVersion } = await import('../../../src/services/provenance')
  const content = JSON.stringify(doc)
  const asset = await writeTextAsset(doc.unit.projectId, { name: `${randomUUID()}.json`, purpose: 'continuity_entry', content })
  const version = await recordAssetTextVersion({ asset, content, source: 'generate' })
  const [row] = await db.insert(contentContinuityRecords).values({ ...doc.unit, rowType: 'entry', status, operationKey: randomUUID(),
    requestHash: version.sha256!, documentAssetId: asset.id, documentVersionId: version.id, documentHash: version.sha256!,
    sourceRunId: doc.source.runId, sourceStepId: doc.source.stepId, sourceAssetId: doc.source.assetId,
    sourceVersionId: doc.source.versionId, sourceHash: doc.source.hash, createdAt: 1, updatedAt: 1 }).returning()
  return { entryId: row!.id, assetId: asset.id, versionId: version.id, hash: version.sha256!, unitOrdinal: doc.unit.unitOrdinal }
}

/**
 * 「已起链的历史会话」现场：旧批准链的确认/推进入口已对外退场（410），但会话详情读侧的段间待承接投影
 * 仍要为历史数据负责，所以现场按退场前的落库形状布置——影子会话重指到故事项目并置 chain 决策 +
 * started + workflowId，首段 run 走活服务 startWorkflow 携已冻结承接包批准建出并绑定台账。
 * 零模型调用、零真实执行：引擎 startRun 须由调用方桩住（各节自带节级桩）。
 */
export async function seedStartedChain(f: Awaited<ReturnType<typeof seedStory>>, ef: ReturnType<typeof fakeIO>,
  brief1: string, brief2: string): Promise<{ sessionId: number; workflowId: number; runId: number; approval: Approval }> {
  const { db } = await import('../../../src/db')
  const { eq } = await import('drizzle-orm')
  const { creationSessions } = await import('../../../src/db/schema')
  const { agentDecisionSchema } = await import('../../../src/services/creation-chat/agent/decision-schema')
  const { hashJson } = await import('../../../src/hash')
  const { createWorkflow, startWorkflow } = await import('../../../src/services/workflow')
  const { previewContext, freezeContext } = await import('../../../src/services/continuity/context')
  const { withContinuityIO } = await import('../../../src/services/continuity/runtime')
  const { seedLegacySession } = await import('../legacy-session')
  const decision = agentDecisionSchema.parse(chainDecision(brief1, brief2))
  const { sessionId } = await seedLegacySession(`M70 起链现场：${brief1}`, `lc_chain_${randomUUID()}`)
  const wf = await createWorkflow({ projectId: f.projectId, name: '探针链', autoAdvance: 0, budgetCap: null,
    segments: [
      { templateKey: 'm70-fixture-episode', inputSpec: { brief: brief1, episode_number: '2', with_continuity: 'true' } },
      { templateKey: 'm70-fixture-episode', inputSpec: { brief: brief2, episode_number: '3', with_continuity: 'true' } },
    ] })
  const target: Extract<TargetRequest, { kind: 'workflow' }> = { kind: 'workflow', workflowId: wf.id, nextSeq: 0, previousRunId: null }
  const p = await withContinuityIO(ef.io, () => previewContext(f.projectId, { target, includePlans: false }))
  assert.deepEqual(p.blockers, [])
  const approval = await withContinuityIO(ef.io, () => freezeContext(f.projectId, { target, includePlans: false,
    previewHash: p.doc.previewHash,
    acceptedGaps: p.doc.gaps.map(g => ({ key: g.key, fingerprint: g.fingerprint, reason: '已核对' })),
    operationKey: randomUUID() }))
  const { runId } = await withContinuityIO(ef.io, () => startWorkflow(wf.id, { continuityApproval: approval }))
  await db.update(creationSessions).set({ projectId: f.projectId, status: 'started', workflowId: wf.id,
    decision: JSON.stringify(decision), decisionHash: hashJson(decision), planRevision: 1,
    preflight: JSON.stringify({ ready: true, issues: [], summary: { mode: decision.mode, templateKeys: [] } }),
    error: null, updatedAt: Date.now() }).where(eq(creationSessions.id, sessionId))
  return { sessionId, workflowId: wf.id, runId, approval }
}
