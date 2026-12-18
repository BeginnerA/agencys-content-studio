/**
 * 实例扩展参数的层级判据：AI 配置只承载「通道事实」，创作输入既不呈现也不放行。
 *
 * 为什么要卡住写侧而不只是隐藏表单：视频请求体按 `{ ...endpoint.extra, ...params.extra }` 组装，
 * 实例级键是底座，调用方只覆盖自己显式传的那几个。参考素材这类键一旦落在实例上，就会在每条
 * 没被显式覆盖的真实请求里原样发给供应商——换掉的正是这次要生成的内容，而且已经计费。
 * 「某条链显式清空」是逐分支打补丁，消除触发条件只需让实例根本带不上这些键。
 *
 * 归属判据（一条线，不按通道重复裁定）：
 * - 换掉「这次内容是什么」→ 创作输入，归素材库 / 分镜 / 画布 / 品牌设置，实例不收；
 * - 说明「这个端点怎么连、这个型号能吃什么」→ 通道与型号事实，实例照旧（appid / resource_id /
 *   workflow_json / size / voice / vision / 本地轨采样旋钮等）。
 * 本地轨的 seed / steps / cfg_scale 之类只改复现与风格、不引入外部素材，且是自建工作流的
 * 部署期设定，按后者处理。`negative_prompt` 同理留在实例侧：它是 ComfyUI 工作流 `{{negative}}`
 * 占位符的填充值（缺值时占位符按字面量留在图里），而逐镜负向词走「必须剔除：」提示词锚点，
 * 两条通道并存、互不覆盖；语音侧的 voice / resource_id / emotion_* / asr_* 也全是通道与协议事实
 * （voice 处在声线优先链末级兜底，被上面六级覆盖，不是实例静默改写创作意图）。
 */

/** 键 → 该决定真正的归属入口（表单不再渲染，写侧拒绝时按此指路） */
const CREATION_INPUT_KEYS: Record<string, string> = {
  referenceImageUrls: '参考图按镜头选：分镜的「场景/道具参考图」或画布的参考素材入口（引用素材库资产）',
  referenceVideoUrls: '参考视频按镜头选：分镜/画布的参考素材入口',
  referenceAudioUrls: '参考音频按镜头选：分镜/画布的参考素材入口',
  generateAudio: '带不带模型原声由创作的音轨决定：对白链按批准分镜强制带声，其余走配音/BGM 合成链',
  watermark: '产出水印在品牌设置的水印槽（平台 / 项目 / run 三级，合成期叠加并登记溯源）',
}

/**
 * 从扩展参数字段清单里剔除创作输入键——配置表单据此渲染，剔掉即不再引导用户把素材填进模型实例。
 * 供应商目录仍在册（那是真实存在的端点能力），只是不属于实例配置面。
 */
export function pruneCreationInputFields<T extends { key: string }>(fields: T[]): T[] {
  return fields.filter((f) => !(f.key in CREATION_INPUT_KEYS))
}

/**
 * 实例 extra 里的创作输入键 → 逐键拒绝理由。空数组 = 全部落在通道/型号事实层，放行。
 * 值是否「有意义」不作判据：填了就是让它对该实例的每条生成请求生效，这本身就是越层。
 */
export function creationInputExtraIssues(extra: Record<string, unknown>): string[] {
  return Object.keys(extra)
    .filter((k) => k in CREATION_INPUT_KEYS)
    .map((k) => `${k} 不是模型实例参数——${CREATION_INPUT_KEYS[k]}`)
}

/**
 * 语音通道的「音色」是末级缺省，不是配音决定点——供应商目录的 help 只讲该填什么值（枚举来源、
 * 「模型:音色」格式），不含宿主侧的优先链事实，读者容易读成「在这里定配音」。这里在同一个出口
 * 补一句层级说明，让表单自解释；逐角色 / 逐台词的配置按优先链逐级压过实例值，不会被实例冲掉。
 */
const VOICE_FALLBACK_NOTE = '这里是本实例的缺省声线，不是配音的决定点——创作时逐级覆盖它：逐台词 → 角色库 → 语言映射 → 运行参数 → 集级参数 → 项目设置'

export function markVoiceFieldAsFallback<T extends { key: string; help?: string }>(fields: T[]): T[] {
  return fields.map((f) => (f.key === 'voice' ? ({ ...f, help: f.help ? `${f.help}；${VOICE_FALLBACK_NOTE}` : VOICE_FALLBACK_NOTE } as T) : f))
}

/**
 * 语音通道的情绪两项同样是通道事实，不是「这次要什么情绪」的决定点：
 * - emotion_param 是请求体承载情绪的字段名，由端点协议决定；
 * - emotion_map 是网关默认映射（基调词 → 该网关认的枚举值），项目/集级同名基调词会覆盖它。
 * 具体情绪由创作时每句台词的 emotion_hint 决定；标签与说明在同一个出口改写，表单据此呈现。
 */
const EMOTION_FIELD_NOTES: Record<string, { label: string; note: string }> = {
  emotion_param: {
    label: '情绪参数名（协议字段名，可选）',
    note: '这是端点请求体承载情绪的字段名，属协议事实；每句台词要什么情绪由创作时的情绪提示决定',
  },
  emotion_map: {
    label: '情绪映射（网关默认映射，可选，JSON）',
    note: '这里是网关默认映射（基调词 → 该网关认的枚举值）；项目设置里的同名基调词会覆盖它',
  },
}

export function markEmotionFieldsAsChannelFacts<T extends { key: string; label: string; help?: string }>(fields: T[]): T[] {
  return fields.map((f) => {
    const over = EMOTION_FIELD_NOTES[f.key]
    if (!over) return f
    return { ...f, label: over.label, help: f.help ? `${f.help}；${over.note}` : over.note } as T
  })
}

/** 供界面与探针复用的只读键集（避免第二份名单漂移） */
export const CREATION_INPUT_EXTRA_KEYS: readonly string[] = Object.keys(CREATION_INPUT_KEYS)
