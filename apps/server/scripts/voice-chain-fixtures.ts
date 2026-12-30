/**
 * 声线探针的链级模板夹具（自 probe-voice-effective.ts 拆出，内容逐字不变）：
 * 三份流水线模板 yaml 纯数据、桥接残渣命名集、幽灵克隆库行夹具。文件名不带 probe- 前缀，
 * 不被 run-probes 发现为探针，只作为探针的夹具模块被 import。
 */
import { join } from 'node:path'
import { REPO_ROOT, bridgedResidueTemplateKey } from './probe-lib'

/** 出厂模板目录（清扫与退场回收的目标面）：仓库根路径，不依赖 junction 是否仍在 */
export const REAL_TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')

/**
 * 写进桥接目录的模板 key 集：residue 名内嵌本进程 PID，入口清扫按存活判定——
 * 并行探针见活即绕行（互删堵死），本进程被杀后下次任意探针起跑收回。
 * sweepUser 是用户自起 probe- 前缀名的对照件：清扫必须永不匹配它。
 * 死命名空间清扫夹具带本实例随机 tag：并发复跑同一探针时两个实例各钉各件，判据互不踩。
 */
const deadNs = 'acs-probe-residue-999999999-'
const sweepTag = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`
export const VOICE_TPL = {
  chain: bridgedResidueTemplateKey('chain'),
  pin: bridgedResidueTemplateKey('pin'),
  // 声线写在 defaults.audio.voice 的对照模板：设置轴空值（null/空串）在闸与执行链的分叉只在有 defaults 层时才可见
  layer: bridgedResidueTemplateKey('layer'),
  echo: bridgedResidueTemplateKey('echo'),
  sweepLive: bridgedResidueTemplateKey('sweep-live'),
  // 用户件对照同样按 PID 唯一化：并发复跑本探针的两个实例互不覆盖；
  // 命名保持普通模板形态（不匹配清扫的残渣正则），用来证明普通件永不被扫
  sweepUser: `probe-user-style-template-${process.pid}`,
  deadNs,
  sweepTag,
  sweepA: `${deadNs}sweep-a-${sweepTag}.yaml`,
  sweepB: `${deadNs}sweep-b-${sweepTag}.yml`,
}

/** 无钉死声线的配音步骤：生效声线完全由启动闸链决定 */
export const CHAIN_TTS_STEP = ['  - key: voice', '    action: tts', '    title: 配音', '    inputs: { lines: input.lines }'].join('\n')
/** params 钉死声线的配音步骤：闸不应拦死、且优先于性别推导 */
export const CHAIN_PIN_STEP = ['  - key: voice', '    action: tts', '    title: 配音', '    inputs: { lines: input.lines }', '    params: { voice: "FunAudioLLM/CosyVoice2-0.5B:bella" }'].join('\n')
/** 纯 literal 步骤的空段模板载荷：非配音模板 prefill 应零声线块（骨架与配音模板不同构，单独给成品） */
const echoStep = '  - { key: echo, action: literal, inputs: { text: input.persona }, params: { payload: ok } }'
export function chainEchoPayload(key: string): { key: string; yaml: string } {
  return { key, yaml: ['name: 链探针-空段', 'inputs:', '  - { key: persona, label: 人设, kind: text, required: false }', 'steps:', echoStep].join('\n') }
}

/**
 * 幽灵克隆两态（pending/ready）的音色库夹具行：v1 克隆创建端点同步打供应商、
 * 本探针零出网红线不可用；状态行本身是产品合法数据形态，按库表真源直插、成对删除。
 */
export async function seedGhostCloneRows(): Promise<Array<{ id: number; voiceId: string }>> {
  const { db } = await import('../src/db')
  const { voiceClones } = await import('../src/db/schema')
  const now = Date.now()
  const out: Array<{ id: number; voiceId: string }> = []
  for (const [name, status, voiceId] of [
    ['probe-ghost-pending', 'pending', 'probe-clone-voice-pending'],
    ['probe-ghost-ready', 'ready', 'probe-clone-voice-ready'],
  ] as const) {
    const [row] = await db
      .insert(voiceClones)
      .values({ name, providerKey: 'openai_audio', model: 'FunAudioLLM/CosyVoice2-0.5B', voiceId, status, meta: '{}', createdAt: now, updatedAt: now } as never)
      .returning()
    out.push({ id: row!.id, voiceId: row!.voiceId })
  }
  return out
}

/** 收尾删除夹具行（按 id 集合，与 seedGhostCloneRows 成对使用） */
export async function removeGhostCloneRows(ids: number[]): Promise<void> {
  const { db } = await import('../src/db')
  const { voiceClones } = await import('../src/db/schema')
  const { inArray } = await import('drizzle-orm')
  await db.delete(voiceClones).where(inArray(voiceClones.id, ids))
}

/** POST /api/v1/templates 载荷：人设 + 台词输入的两步式链探针模板骨架（`defaultsLines` 追加 defaults 块） */
export function chainTplPayload(key: string, firstStep: string, defaultsLines: string[] = []): { key: string; yaml: string } {
  return {
    key,
    yaml: [
      `name: 链探针-${key}`,
      'inputs:',
      '  - { key: persona, label: 人设, kind: text, required: false }',
      '  - { key: lines, label: 台词, kind: files, required: true, accept: [text] }',
      ...defaultsLines,
      'steps:',
      ...firstStep.split('\n').map((l) => `  ${l}`),
    ].join('\n'),
  }
}
