/**
 * 画布执行径的设置轴读取面（LLM 径、配音径与四条出网通道的端点择优共用）。
 *
 * 病灶：画布 LLM 节点把温度/输出预算写成「节点没填就 0.8 / 出口兜底档」，配音节点只私读
 * `settings.audio.voice` 一段，图像/视频/配音的供应商与型号则一律只看节点自己写的值——于是
 * 项目设置页改了温度、运行详情页热调了声线或供应商，画布这条执行径照旧按旧值出网（同一份设置
 * 在流水线径里是生效的），而启动前的链路预检已经按设置轴校验了另一个实例。
 * 本模块把这些读侧接回与流水线同源的层序实现。
 *
 * 画布特有的两条口径：
 * - 没有模板 defaults 轴：内置动态模板 `canvas-exec` 的 defaults 恒为空对象，层序从项目档起算，
 *   所以引用位解算无输入可查（传空表只为满足签名）；
 * - 节点 spec 高于设置轴：spec 是使用者逐节点显式写的意图，项目设置与集级热调是运行级口径，
 *   与流水线里「步骤 params 高于合并后的 settings」同序。
 */
import { eq } from 'drizzle-orm'
import { db } from '../../../db'
import { pipelineRuns } from '../../../db/schema'
import {
  mergeSettingsLayers,
  pickSettingsValue,
  resolveSettingsLayers,
  type RunSettings,
  type SettingsLayers,
} from '../../../pipeline/run-settings'
import { endpointSelectorOf, type EndpointSelector } from '../../endpoint-pin'
import { LLM_SAFE_MAX_TOKENS } from '../../llm'
import type { NodeSpec } from '../spec'
import { readProjectSettings } from '../../project-settings'
import { readRunParams } from '../../run-params'

/** 三层都没填温度时的内置档：画布节点自初版就按 0.8 出网，接回层序不改这个既有默认 */
export const CANVAS_LLM_DEFAULT_TEMPERATURE = 0.8
/** 未配预算的输出档取 LLM 出口兜底（`LLM_SAFE_MAX_TOKENS` 真源，推理模型思维链会吃满低档） */
export const CANVAS_LLM_FALLBACK = { temperature: CANVAS_LLM_DEFAULT_TEMPERATURE, maxTokens: LLM_SAFE_MAX_TOKENS } as const

/**
 * 一次画布执行的设置轴：项目档（真源读法）+ 该 run 的集级热调覆盖。
 * `runId` 为空（任务尚未挂到 run）时 run 档缺席，只剩项目档。
 * 每条执行径各读一次：不做跨任务缓存，热调与设置页改动在下一节点执行即可生效。
 */
export async function loadCanvasSettingsLayers(projectId: number, runId: number | null): Promise<SettingsLayers> {
  const projectSettings = (await readProjectSettings(projectId)) as RunSettings
  let runParams
  if (runId === null) {
    runParams = undefined
  } else {
    const rows = await db.select({ input: pipelineRuns.input }).from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
    runParams = readRunParams(rows[0]?.input ?? null)
  }
  return resolveSettingsLayers(undefined, projectSettings, runParams, {})
}

/** 设置轴上 LLM 组的数字位：形态非法（含空白/null）按未填继续回落，不拿它去出网 */
function axisLlmNumber(layers: SettingsLayers, key: 'temperature' | 'max_tokens', accepts: (v: unknown) => boolean): number | undefined {
  const hit = pickSettingsValue(layers, 'llm', key, accepts)
  return hit ? (hit.value as number) : undefined
}

const finiteNumber = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v)
const positiveInt = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v > 0

/**
 * LLM 节点生效调用参数：`spec` 显式值 > 设置轴（项目 `llm.*` / 热调 `_params.llm.*`）> 内置兜底档。
 * 合法值判据与流水线同一条（温度取有限数、预算取正整数）。
 */
export function canvasLlmOptions(layers: SettingsLayers, spec: NodeSpec): { temperature: number; maxTokens: number } {
  return {
    temperature: spec.temperature ?? axisLlmNumber(layers, 'temperature', finiteNumber) ?? CANVAS_LLM_FALLBACK.temperature,
    maxTokens: spec.maxTokens ?? axisLlmNumber(layers, 'max_tokens', positiveInt) ?? CANVAS_LLM_FALLBACK.maxTokens,
  }
}

export interface CanvasAudioAxis {
  /**
   * 设置轴命中的声线原始值（未过供应商令牌合法性判断：`clone:{id}` 与语义短语由声线链自己分级）。
   * `layer` 是给声线链的落点标签——热调命中标 `run`、项目设置命中标 `settings`，混标会让
   * 「这一句的声音到底来自哪一层」这条回执说谎（与流水线 tts 同一处理）。
   */
  voice: { value: string; layer: 'run' | 'settings' } | null
  /** 情绪映射覆盖（`audio.emotion_map`，形态非法 → undefined，由 `parseEmotionMapOverride` 再收窄） */
  emotionMap: unknown
  /** 语速（`audio.speed`，非数字 → undefined） */
  speed: number | undefined
}

/**
 * 配音节点的设置轴档位：整段音频级参数一次读出，声线合法性与克隆引用仍由声线链判定，
 * 这里只负责「取哪一层的值、来自哪一层」。
 */
export function canvasAudioAxis(layers: SettingsLayers): CanvasAudioAxis {
  const hit = pickSettingsValue(layers, 'audio', 'voice')
  const speed = pickSettingsValue(layers, 'audio', 'speed', finiteNumber)
  return {
    // trim 保留画布既有口径：写入侧只校验「是字符串」，前后空白会一路带到供应商请求体里
    voice: hit && typeof hit.value === 'string' ? { value: hit.value.trim(), layer: hit.layer === 'run' ? 'run' : 'settings' } : null,
    emotionMap: pickSettingsValue(layers, 'audio', 'emotion_map')?.value,
    speed: speed ? (speed.value as number) : undefined,
  }
}

/**
 * 该节点按哪条通道的设置轴择优端点：编辑节点复用图像通道（同一批图像实例）。
 * 合成节点在本地跑、无端点；LLM 通道平台级没有择优轴（链路预检与流水线动作都只取默认实例），
 * 两者一律返回 null，由调用方保持既有解析。
 */
export function canvasEndpointGroup(spec: NodeSpec): 'image' | 'video' | 'audio' | null {
  if (spec.edit || spec.genKind === 'image') return 'image'
  if (spec.genKind === 'video') return 'video'
  if (spec.genKind === 'audio') return 'audio'
  return null
}

/**
 * 节点生效的端点择优入参：`spec.provider/model`（逐节点显式）> 设置轴（项目 `<组>.provider/model/configId`
 * 与热调 `_params.<组>.*`）> 都没填则交回既有默认择优（默认实例 + 显式型号时按型号声明挑实例）。
 * 合并块与 `pin` 的取值口径直接复用链路预检那份实现，两边解算不出两套才可能对齐——
 * 预检校验 A 实例、执行付费 B 实例正是本模块要消除的形态。
 */
export function canvasEndpointChoice(layers: SettingsLayers, spec: NodeSpec): EndpointSelector | null {
  const group = canvasEndpointGroup(spec)
  if (!group) return null
  const axis = endpointSelectorOf(mergeSettingsLayers(layers)[group])
  const specProvider = spec.provider?.trim()
  const provider = specProvider || axis.provider
  const model = spec.model?.trim()
  if (group === 'audio') {
    // 配音不接设置轴上的型号与实例钉：命中实例自带型号（轴上没有 audio.model 的消费点），
    // 而带钉直调会跳过配音能力择优（见 resolveAudioEndpoint），把转写实例当配音端点发出去
    return { provider }
  }
  // 实例钉是「轴选的那一家」里的一条实例：节点自己另指一家时沿用旧钉等于按「这家 + 别家实例」
  // 筛配置（端点解析先按供应商族过滤，再按 configId 收窄），一条也筛不出来就直接硬失败，
  // 所以钉随族作废，让节点显式写的这一家回到默认择优。
  const pin = specProvider && specProvider !== axis.provider ? undefined : axis.pin
  return { provider, model: model || axis.model, pin }
}
