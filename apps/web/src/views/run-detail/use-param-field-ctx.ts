/**
 * 热调面板「一个字段此刻该渲染成什么」的装配处（候选取数与措辞的唯一落点）。
 *
 * 面板只管表单值与提交，这里只管三件事：能给哪些候选、留空会跟随谁、以及此刻为什么给不了。
 * 候选一律来自既有真源——通道与型号取自 AI 配置的在用实例，画质档与时长域取自模板 prefill
 * 的能力出口，声线候选与回显取自同一 prefill 的声线判定；这里不另抄档位表，也不新立取数端点。
 *
 * 取数不到时退回手填并说清「读不到」，绝不写成「尚未配置」：后者会把使用者支去新建一个
 * 其实已经存在的实例。判据由探针 web-run-params-audit 按同一函数实测。
 */
import {
  MAX_TOKEN_CHOICES,
  SERVICE_TYPE_OF_GROUP,
  TEMPERATURE_CHOICES,
  pixelChoicesOf,
  tierModeOf,
  type FieldCtx,
  type ParamFieldUi,
  type ParamGroupKey,
  type ParamGroupUi,
} from '../../lib/run-params-ui'
import {
  audioBlockedDesc,
  effectiveVoiceDisplay,
  genderEchoSuffix,
  manualVoiceIssue,
  voiceSourceLabel,
} from '../../lib/voice-echo'
import type { ApiProvider, VideoOverride, VoiceOverride } from '../../lib/types'
import type { Ref } from 'vue'

export interface ParamCtxSources {
  /** AI 配置里的服务商（逐实例带启用与默认标记，候选只认在用且启用的实例） */
  providers: Ref<ApiProvider[]>
  /** 模板预填给出的视频能力（档位消费形态、可选档、时长域） */
  videoCaps: Ref<VideoOverride | null>
  /** 模板预填给出的声线判定（候选、成因、回显来源） */
  voiceInfo: Ref<VoiceOverride | null>
  /** 候选还在读：此刻既不是「有候选」也不是「没配置」，只能说还在读 */
  refsLoading: Ref<boolean>
  /** 两路候选都没读到：退回手填而不是断言没有 */
  refsFailed: Ref<boolean>
  /** 读当前表单草稿值：型号候选要按已选通道收窄，而通道本身也是草稿 */
  draftOf: (group: string, key: string) => string
}

const emptyCtx = (): FieldCtx => ({
  choices: [],
  blank: '',
  note: '',
  lock: '',
  suggest: [],
  datalist: [],
})

/** 装配函数返回 `(组, 字段) → 控件上下文`；面板在模板里按字段调用，读到的都是同一批 ref */
export function useParamFieldCtx(
  src: ParamCtxSources,
): (g: ParamGroupUi, f: ParamFieldUi) => FieldCtx {
  const { providers, videoCaps, voiceInfo, refsLoading, refsFailed, draftOf } =
    src

  /** 同类型的在用服务商（有启用实例才算可用候选） */
  function channelChoices(
    serviceType: string,
  ): Array<{ value: string; label: string }> {
    return providers.value
      .filter(
        (p) =>
          p.isActive &&
          p.serviceType === serviceType &&
          p.configs.some((c) => c.isActive),
      )
      .map((p) => ({ value: p.key, label: p.name || p.key }))
  }
  /** 型号候选：已选通道则只看该通道，否则收同类型全部在用启用实例 */
  function modelOptions(serviceType: string, providerKey: string): string[] {
    const out: string[] = []
    for (const p of providers.value) {
      if (p.serviceType !== serviceType) continue
      if (providerKey && p.key !== providerKey) continue
      for (const c of p.configs) {
        if (!c.isActive || !c.model) continue
        if (!out.includes(c.model)) out.push(c.model)
      }
    }
    return out
  }

  /** 画质档控件的三态，判据取自服务端能力出口，本模块不另抄档位表 */
  function tierCtx(): FieldCtx {
    const ctx = emptyCtx()
    const mode = tierModeOf(videoCaps.value)
    if (mode === 'none') {
      ctx.lock =
        videoCaps.value?.consumption === 'wh'
          ? '该视频通道按像素尺寸（宽x高）下发，没有画质档可覆盖；成片像素请改「成片尺寸」'
          : '该视频通道的请求体不读画质档，改这一项不会改变出片'
      return ctx
    }
    if (mode === 'text') {
      ctx.placeholder = '档位拼写：数字 + p'
      ctx.note = '未取到该型号的能力档位（模板或通道已换），填了由服务端裁决'
      return ctx
    }
    const caps = videoCaps.value
    ctx.choices = (caps?.selectableResolutions ?? []).map((r) => ({
      value: r,
      label: caps?.defaultResolution === r ? `${r}（推荐）` : r,
    }))
    ctx.blank = '跟随项目设置'
    ctx.note = caps?.defaultResolution
      ? `档位由 ${caps.model} 的能力表背书，推荐 ${caps.defaultResolution}`
      : '档位由该型号的能力表背书'
    return ctx
  }

  /** 单镜时长域：能力表给出档位时按它收窄输入；没给就只标下限——替模型编一个上界会让界面把合法长镜拦在框外 */
  function secondsCtx(): FieldCtx {
    const ctx = emptyCtx()
    const caps = videoCaps.value
    const list = caps?.durations ?? []
    const lo = list.length ? Math.min(...list) : 1
    const hi = list.length ? Math.max(...list) : null
    ctx.min = lo
    ctx.max = hi ?? undefined
    ctx.step = 1
    ctx.placeholder = hi == null ? `不低于 ${lo} 秒` : `${lo}–${hi} 秒`
    const rec = caps?.defaultDuration
      ? `，模型推荐 ${caps.defaultDuration}s`
      : ''
    ctx.note = list.length
      ? `本通道可发 ${lo}–${hi} 秒${rec}`
      : `该模型暂无背书单镜档位，实际能发多久由服务端按通道能力裁定${rec}`
    return ctx
  }

  /** 声线控件的候选与回显：本集生效值、来源、以及会被服务端拒的令牌即时预警 */
  function voiceCtx(runVoice: string): FieldCtx {
    const ctx = emptyCtx()
    const info = voiceInfo.value
    const blocked = audioBlockedDesc(info)
    if (blocked) {
      ctx.lock = blocked
      return ctx
    }
    const cands = info?.candidates ?? []
    ctx.datalist = cands.map((c) => ({
      value: c.value,
      label: c.gender
        ? `${c.label} · ${c.gender === 'female' ? '女声' : '男声'}`
        : c.label,
    }))
    ctx.placeholder = cands.length
      ? '从候选选择或手输声线'
      : '该通道未登记候选，按供应商文档手输 ASCII 声线'
    const issue = manualVoiceIssue(info, runVoice)
    if (issue) {
      ctx.note = issue
      return ctx
    }
    const echo = `本集生效：${effectiveVoiceDisplay(info, runVoice)}（来源：${voiceSourceLabel(info, runVoice)}）`
    const gender = genderEchoSuffix(info, runVoice)
    ctx.note = gender ? `${echo} ${gender}` : echo
    return ctx
  }

  /** 措辞风格选中档位后的说明随行变化，读者不必知道 0.2 与 1.2 差在哪 */
  function styleCtx(runValue: string): FieldCtx {
    const ctx = emptyCtx()
    ctx.choices = TEMPERATURE_CHOICES.map((c) => ({
      value: c.value,
      label: c.label,
    }))
    ctx.blank = '跟随项目设置'
    ctx.allowCustom = true
    ctx.min = 0
    ctx.max = 2
    ctx.step = 0.1
    ctx.placeholder = '0–2 之间的小数'
    const hit = TEMPERATURE_CHOICES.find((c) => c.value === runValue.trim())
    ctx.note = hit ? hit.note : '越接近 0 越稳、越接近 2 越发散'
    return ctx
  }

  function tokensCtx(runValue: string): FieldCtx {
    const ctx = emptyCtx()
    ctx.choices = [...MAX_TOKEN_CHOICES]
    ctx.blank = '跟随项目设置'
    ctx.allowCustom = true
    ctx.min = 256
    ctx.max = 65536
    ctx.step = 1
    ctx.placeholder = '256–65536'
    // 选中预设时说明已由选项文案带出，不再补一行重复的话
    const hit = MAX_TOKEN_CHOICES.find((c) => c.value === runValue.trim())
    ctx.note = hit ? '' : '文案结尾被截断时调大它'
    return ctx
  }

  function pixelCtx(g: ParamGroupUi): FieldCtx {
    const ctx = emptyCtx()
    ctx.choices = pixelChoicesOf(g.key)
    ctx.blank = '跟随项目设置'
    ctx.allowCustom = true
    ctx.placeholder = '宽x高（如 1080x1920）'
    ctx.note =
      g.key === 'video'
        ? '边长须为正偶数（视频编码要求）'
        : '合成时按成片尺寸裁切'
    return ctx
  }

  /** 通道候选的三态：还在读、读不到（退回手填）、真没配（锁住并指路去哪配） */
  function channelCtx(g: ParamGroupUi): FieldCtx {
    const ctx = emptyCtx()
    const st = SERVICE_TYPE_OF_GROUP[g.key as ParamGroupKey]
    const list = channelChoices(st)
    if (refsLoading.value) {
      ctx.note = '正在读取已配置的通道…'
      return ctx
    }
    if (!list.length) {
      if (refsFailed.value) {
        // 读不到不等于没有：给出成因并放开手填，提交后由服务端同一判据裁决
        ctx.note =
          '通道候选未能读取（服务未响应），可手填服务商标识，提交后由服务端裁决'
        ctx.placeholder = `服务商标识（如 ${g.key === 'audio' ? 'minimax' : 'dashscope'}）`
        return ctx
      }
      // 确实没有在用实例：填了也不会生效，只呈现成因并指路配置入口
      ctx.lock = `尚未配置可用的${g.label}通道；请到系统设置 → AI 配置新建并启用一个实例，或留空沿用默认实例`
      return ctx
    }
    ctx.choices = list
    ctx.blank = '跟随默认实例'
    return ctx
  }

  function modelCtx(g: ParamGroupUi): FieldCtx {
    const ctx = emptyCtx()
    const st = SERVICE_TYPE_OF_GROUP[g.key as ParamGroupKey]
    ctx.suggest = modelOptions(st, draftOf(g.key, 'provider').trim())
    ctx.blank = ctx.suggest.length ? '跟随该通道的默认型号' : ''
    ctx.placeholder = ctx.suggest.length
      ? '搜索或手填型号'
      : refsFailed.value
        ? '型号候选未能读取（服务未响应），可手填型号，提交后由服务端裁决'
        : '该类型暂无在用实例，可按供应商文档手填型号，提交后由服务端裁决'
    // 留空跟随谁已写进空值选项，不再在下面补一行同义的话
    return ctx
  }

  return function ctxOf(g: ParamGroupUi, f: ParamFieldUi): FieldCtx {
    const val = draftOf(g.key, f.key)
    switch (f.control) {
      case 'channel':
        return channelCtx(g)
      case 'model':
        return modelCtx(g)
      case 'pixel':
        return pixelCtx(g)
      case 'tier':
        return tierCtx()
      case 'seconds':
        return secondsCtx()
      case 'voice':
        return voiceCtx(val)
      case 'style':
        return styleCtx(val)
      case 'tokens':
        return tokensCtx(val)
      default:
        return emptyCtx()
    }
  }
}
