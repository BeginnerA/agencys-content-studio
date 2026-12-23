/**
 * 型号退场判定的单一真源（全域：配音 / 克隆 / 音乐 / 图像 / 视频 / LLM）。
 *
 * 事实源：各供应商官方的型号下线公告页（百炼「模型下线机制与清单」、Google deprecations 表、
 * MiniMax 订阅侧变更通知）。百炼的机制是「公告日 → 约 30 天后停止新购 → 约 3 个月后停止服务」
 * 两段时间线，Google 只单列 shutdown date（故 newPurchaseUntil 为 null），且下线可暂停或延期——
 * 本表因此高度易变：增删条目或改日期前必须现核对应供应商页，不得照抄旧快照。
 *
 * 判定规则（消费方共守，不存在静默通道）：
 * - 精确命中 only：键为官方清单的完整型号串。供应商公告型号名本身带命名空间时（如网关按
 *   「qwen/」前缀公告），完整带斜杠串就是官方精确事实，照录为键；裸名与带前缀名是否同一服务
 *   未核实时不互推——任一形态只登记公告给出的那一形态，另一形态只给「未证实」诊断，
 *   既不入拒绝、也不背书健康；子串相近（如带 -latest 后缀、版本号不同）一律不命中。
 * - 'retired'（已下线）：新建/改选实例被该型号 → 响亮拒绝（400 带型号名+日期+影响）；
 *   执行路径（启动闸 / 生乐）出网前即拒。绝不静默替换令牌、绝不自动挑「看起来可用」的替代型号。
 * - 'scheduled'（计划下线）：停止新购≠现有实例停服——不拒绝，但每个展示与执行出口必须带
 *   「停止新购日 + 停服日」两个日期；不得写成「停新购日起即不可用」。
 * - 'unconfirmed'：仅诊断标注，不改变任何放行/拒绝行为。
 * - 官方页不含声线（音色）令牌级下线表：本模块不覆盖声线令牌，令牌级形态事实另行按型号核实。
 *
 * 职责边界：供应商生命周期判定只在本模块声明。
 * adapters/audio-select.ts 的 ASR/TTS 族名枚举只是本地型号名能力分类器（选池分流用），
 * 不得当作供应商可用性真源；退场逻辑不写进族名枚举，本模块也不做能力分类。
 * 网关声线目录（adapters/gateway-voice-catalog）不持有退场名单或投影：其退场结论在调用时
 * 按本表精确命中派生（retired 才拒），本表是唯一的日期事实来源。
 *
 * 消费面：routes/api-configs（新建/改选拒绝 + 存量视图标注）、routes/voice-clones 与
 * services/tts-clone（克隆入口与试听）、services/voice-effective（裸名已停服型号的启动闸拒绝）、
 * services/music-gen（生乐提示/拒绝）。
 */

/** 'retired' = 官方已下线表精确命中；'scheduled' = 计划下线表精确命中（现有服务未停） */
export type ModelRetirementKind = 'retired' | 'scheduled'

export interface ModelRetirementEntry {
  kind: ModelRetirementKind
  /** 停止服务日（ISO 日期）：retired 为已生效，scheduled 为公告 EoS */
  serviceEnd: string
  /** 停止新购起始日（官方分列时填写；已下线批公告未列则 null） */
  newPurchaseUntil: string | null
}

/**
 * 退场事实表：精确型号串 → 带日期事实。可变更导出供探针「建删同源」注入（断言完即复原），
 * 任何消费方不得复制本表或另立名单。
 */
export const MODEL_RETIREMENTS: Record<string, ModelRetirementEntry> = {
  // —— 官方「已下线」表精确命中（2026-10-10 批次，公告未单列停新购日）——
  'qwen-voice-enrollment': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'qwen3-tts-vc-2026-01-22': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'qwen-image-max': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'qwen-image-plus': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'qwen-tts': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'sensevoice-v1': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'cosyvoice-v3': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  'cosyvoice-clone-v1': { kind: 'retired', serviceEnd: '2026-10-10', newPurchaseUntil: null },
  // —— 官方「计划下线」表精确命中：2026-12-30 起停止新购、2027-03-01 停止服务 ——
  'fun-music-v1': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'fun-music-preview': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'qwen3-tts-flash': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'MiniMax-M2.5': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'wan2.6-t2i': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'wan2.5-t2i-preview': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  'wan2.2-t2i-plus': { kind: 'scheduled', serviceEnd: '2027-03-01', newPurchaseUntil: '2026-12-30' },
  // —— Google 官方 deprecations 表精确命中（只单列 shutdown date，故 newPurchaseUntil 为 null）——
  // 停服日已过期，请求必定在供应商侧失败，故按 retired 响亮拒绝而非 scheduled。
  'gemini-3.1-flash-tts-preview': { kind: 'retired', serviceEnd: '2026-11-17', newPurchaseUntil: null },
  // gemini-2.5-flash-image 不登记：官方 deprecations 页称 2.5 族「未弃用、继续服务」，
  // pricing 页却列了已过的停服日——两处口径冲突时不硬拒绝，只按「目录不再推荐新建」摘预设。
  // —— MiniMax 官方订阅侧公告（与百炼托管下线清单是两条线，日期各自独立）——
  // 12-28 停的是「新用户接入」，存量订阅可调用到 01-27，故按 scheduled 而非 retired 登记。
  'MiniMax-M3': { kind: 'scheduled', serviceEnd: '2027-01-27', newPurchaseUntil: '2026-12-28' },
}

/** 三态判定：精确命中给事实；带命名空间前缀且裸名命中给 'unconfirmed'；其余 null */
export type ModelRetirementStatus = 'retired' | 'scheduled' | 'unconfirmed'

/** 精确命中查询（不做任何模糊/前缀归一）；未命中 → null */
export function modelRetirementOf(model: unknown): ModelRetirementEntry | null {
  if (typeof model !== 'string') return null
  const m = model.trim()
  return m && Object.hasOwn(MODEL_RETIREMENTS, m) ? MODEL_RETIREMENTS[m] ?? null : null
}

/**
 * 命名空间变体探测：形如 ns/name 的型号，若斜杠后裸名在表内，返回该裸名（仅诊断用）。
 * 这是「未证实」而非「命中」：网关前缀行与官方裸名是否同一服务没有核实事实，不得凭名字推断。
 */
export function namespaceRetirementProbe(model: unknown): string | null {
  if (typeof model !== 'string') return null
  const m = model.trim()
  const slash = m.indexOf('/')
  if (slash <= 0 || slash === m.length - 1) return null
  const bare = m.slice(slash + 1)
  return Object.hasOwn(MODEL_RETIREMENTS, bare) ? bare : null
}

/** 生命周期状态（含未证实变体诊断）；健康/无关型号 → null */
export function modelRetirementStatus(model: unknown): ModelRetirementStatus | null {
  const hit = modelRetirementOf(model)
  if (hit) return hit.kind
  return namespaceRetirementProbe(model) ? 'unconfirmed' : null
}

/**
 * 统一可读文案（展示出口共用措辞，判定事实只在本模块）：
 * retired/scheduled 带日期与影响；unconfirmed 明说「未核实同一服务」。
 */
export function modelRetirementNotice(model: unknown): string | null {
  if (typeof model !== 'string') return null
  const m = model.trim()
  const hit = modelRetirementOf(m)
  if (hit?.kind === 'retired') {
    return `型号「${m}」已被供应商于 ${hit.serviceEnd} 下线停止服务，本系统不再向其发起请求；请改用该供应商在服型号（以官方清单现核为准）。`
  }
  if (hit?.kind === 'scheduled') {
    return (
      `型号「${m}」计划下线：${hit.newPurchaseUntil ?? '近期'} 起停止新购，${hit.serviceEnd} 停止服务` +
      `（停服日前现有调用仍有效，以官方公告调整为准）。`
    )
  }
  const bare = namespaceRetirementProbe(m)
  if (bare) {
    return (
      `型号「${m}」与退场名单中的「${bare}」同名（带命名空间前缀），是否为同一服务未核实：` +
      `本系统既不按退场处理，也不背书其健康；请前往供应商页现核后再决定取舍。`
    )
  }
  return null
}

/** 硬拒绝文案：仅 'retired' 精确命中成立（scheduled 现有服务未停、unconfirmed 未证实，都不拒绝）。 */
export function modelRetirementRejection(model: unknown): string | null {
  return modelRetirementOf(model)?.kind === 'retired' ? modelRetirementNotice(model) : null
}
