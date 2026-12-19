/**
 * 角色状态条目解析与命中判定（纯函数）。
 * 出图锚定注入与实体参考图分层选择共用同一套匹配语义，避免两处漂移：
 * states 条目形如「{剧情节点}：{状态短语}」，节点可为「第N场」「第N集」定位词或自由文本。
 */

/**
 * states 条目解析（纯函数）：首个「：」/「:」分割为 { node, phrase }；
 * 无分隔符 → node=全串、phrase=''（两侧空白剔除；非字符串入参视为空条目）。
 */
export function parseStateEntry(s: unknown): { node: string; phrase: string } {
  const raw = typeof s === 'string' ? s.trim() : ''
  if (!raw) return { node: '', phrase: '' }
  const i = raw.search(/[：:]/)
  if (i < 0) return { node: raw, phrase: '' }
  return { node: raw.slice(0, i).trim(), phrase: raw.slice(i + 1).trim() }
}

/** 定位词数值解析：阿拉伯数字或中文数字（一~九十九，含十/二十/三十五）；不可解析 → null */
function numFromToken(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)
  const cn: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const m = /^(?:([一二三四五六七八九])?十)([一二三四五六七八九])?$/.exec(s)
  if (m) return (m[1] ? cn[m[1]]! : 1) * 10 + (m[2] ? cn[m[2]]! : 0)
  return cn[s] ?? null
}

/** states 命中档位：scene=场次定位词 / episode=集数定位词 / episode_branch=集数+分支状态词 / text=无定位词按文本包含 */
export type StateMatchMode = 'scene' | 'episode' | 'episode_branch' | 'text'

/** 集数档附加条件来源：branch=镜头 branch 字段命中 / text=镜头文本命中 */
export type StateMatchCondition = 'branch' | 'text'

export interface StateMatchResult {
  hit: boolean
  mode: StateMatchMode
  node: string
  phrase: string
  condition?: StateMatchCondition
}

/** 归一化分支词/文本：小写、去空白与常见分隔符（只用于相容判断，不改展示原文） */
function compactToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s·・:：、,，\-—_/\\|()（）\[\]【】]+/g, '')
}

/** 分支词最短归一长度：短于此（如单字「线」）的一律不当分支证据，只算噪声 */
const BRANCH_WORD_MIN = 2

/**
 * 分支词 ↔ 镜头 branch 标注的相容判定：归一后逐字相等，或一方是另一方的**前缀**（短侧 ≥ 2 字）。
 * 只放行前缀、不放行中段包含：「现实」对「超现实线」是两条不相干的线，包含关系会把它认成同一条。
 */
function branchCompatible(branch: string, word: string): boolean {
  if (branch === word) return true
  const [shorter, longer] = branch.length <= word.length ? [branch, word] : [word, branch]
  return shorter.length >= BRANCH_WORD_MIN && longer.startsWith(shorter)
}

/** states 定位词：第N场 / 第N场次 / 第N集（N = 阿拉伯数字或中文数字一至九十九） */
const STATE_SCENE_RE = /第\s*(\d{1,3}|[一二三四五六七八九十]{1,3})\s*场(?:次)?/
const STATE_EPISODE_RE = /第\s*(\d{1,3}|[一二三四五六七八九十]{1,3})\s*集/

/**
 * 节点串的集数定位词（纯函数内部件）：返回 { num, word }，word = 集数词之外的后缀词（归一后），
 * 无「第N集」定位词 → null。命中判定与分支词汇对账共用这一处取词，避免两侧各算一套词汇。
 */
function episodeAnchor(node: string): { num: string; word: string } | null {
  const m = STATE_EPISODE_RE.exec(node)
  if (!m) return null
  return { num: m[1]!, word: compactToken(node.slice(0, m.index) + node.slice(m.index + m[0].length)) }
}

/**
 * 单条 states 命中判定（纯函数，供探针直接 import 断言）：
 * 1) 节点含「第N场/第N场次」（阿拉伯或中文数字）→ 与 ctx.scene 数值相等判命中（scene 缺失 → 不命中，**不做文本兜底**）；
 * 2) 否则节点含「第N集」：
 *    - 仅「第N集」→ 与 ctx.episode 相等判命中（episode 缺失 → 不命中）；
 *    - 「第N集 + 分支/状态词」（如「第2集现实线」「第4集失声」）→ 集数相等 **且** 分支/状态词匹配镜头上下文才命中，
 *      档位 episode_branch：镜头标注了 ctx.branch 时它是唯一证据（逐字相等或前缀相容，不相容即不命中）；
 *      镜头没有 ctx.branch（存量分镜）时才回退 ctx.text 包含该词；
 * 3) 否则（无定位词）→ 节点串包含于 ctx.text 判命中。
 * 恒返回 { hit, mode, node, phrase, condition? }。
 */
export function matchStateEntry(
  entry: string,
  ctx: { scene?: number; episode?: number; text?: string; branch?: string },
): StateMatchResult {
  const { node, phrase } = parseStateEntry(entry)
  const sceneHit = STATE_SCENE_RE.exec(node)
  if (sceneHit) {
    const n = numFromToken(sceneHit[1]!)
    return { hit: n !== null && typeof ctx.scene === 'number' && ctx.scene === n, mode: 'scene', node, phrase }
  }
  const ep = episodeAnchor(node)
  if (ep) {
    const n = numFromToken(ep.num)
    const branchWord = ep.word
    const epOk = n !== null && typeof ctx.episode === 'number' && ctx.episode === n
    if (branchWord) {
      const branch = typeof ctx.branch === 'string' ? compactToken(ctx.branch) : ''
      const textCompact = typeof ctx.text === 'string' ? compactToken(ctx.text) : ''
      /**
       * 镜头标注了 branch 就以它为准：相容即命中，不相容即不命中——**不再回落文本**。
       * 文本兜底只服务没有 branch 字段的存量分镜；否则一条画面里提到「现实线」的梦境镜头会两条分支同时命中。
       */
      const condition: StateMatchCondition | undefined = branch
        ? branchCompatible(branch, branchWord)
          ? 'branch'
          : undefined
        : branchWord.length >= BRANCH_WORD_MIN && textCompact.includes(branchWord)
          ? 'text'
          : undefined
      return { hit: epOk && !!condition, mode: 'episode_branch', node, phrase, condition }
    }
    return { hit: epOk, mode: 'episode', node, phrase }
  }
  const text = typeof ctx.text === 'string' ? ctx.text : ''
  return { hit: !!node && text.includes(node), mode: 'text', node, phrase }
}

/**
 * 多条状态条目的择优：命中条目按特异度比较（集数+branch 命中 > 集数+文本命中 > 其余），
 * 同特异度保持既有「数组靠后覆盖靠前」（数组序即时间序）；未命中或无状态短语的不参与。
 */
export function pickStateHit(
  entries: string[],
  ctx: { scene?: number; episode?: number; text?: string; branch?: string },
): (StateMatchResult & { entry: string; hit: true }) | null {
  let best: (StateMatchResult & { entry: string; hit: true }) | null = null
  let bestRank = 0
  for (const entry of entries) {
    const m = matchStateEntry(entry, ctx)
    if (!m.hit || !m.phrase) continue
    const rank = m.mode === 'episode_branch' ? (m.condition === 'branch' ? 3 : 2) : 1
    if (rank >= bestRank) {
      best = { ...m, entry, hit: true }
      bestRank = rank
    }
  }
  return best
}

/**
 * 条目声明的分支词（归一后）：节点里「第N集」定位词之外的后缀词，如「第2集现实线」→「现实线」。
 * 无集数定位词 / 泛集数条目（无后缀）/ 场集同现（命中走场次档，集数后缀不作词汇）→ null。
 */
export function stateBranchWord(entry: string): string | null {
  const { node } = parseStateEntry(entry)
  if (STATE_SCENE_RE.test(node)) return null
  return episodeAnchor(node)?.word || null
}

/** 差集里的一条词汇缺口：word = 归一后的分支词，near = 对侧最接近的写法（无则为 undefined） */
export interface BranchVocabGap {
  word: string
  /** 对侧有前缀相容但逐字不同的写法 → 拼写漂移；undefined → 对侧完全没有这条分支 */
  near?: string
}

export interface BranchVocabDrift {
  /** states 声明了分支词、本批分镜从未逐字标注 → 该状态档只能靠镜头文本兜底，或永不命中 */
  statesOnly: (BranchVocabGap & { entry: string; owner: string })[]
  /** 分镜标注了分支词、没有任何 states 条目逐字覆盖 → 该分支的状态锚定与分层参考全缺 */
  shotsOnly: (BranchVocabGap & { shotIds: string[] })[]
}

/**
 * 分镜 branch 标注 ↔ 角色 states 分支词的差集对账（纯函数，零库表零网络）。
 * 两侧词汇只有**归一后逐字相等**才算对齐；命中判定容忍前缀写法差，对账不容忍——
 * 「现实」与「现实线」撞得上，但撞上的那一刻就该被看见：提示词要求两处逐字一致，
 * 差一个字说明有一侧写歪了，运行时靠容错救回来的分支不该长期潜伏。
 * 角色侧一条分支词都没有（单线剧集）→ 不报分镜侧悬空，免得正常项目每次出图都刷屏。
 */
export function diffBranchVocabulary(
  shots: { id?: string; branch?: unknown }[],
  entries: { entry: string; owner?: string }[],
): BranchVocabDrift {
  const shotWords: string[] = []
  const shotIdsByWord = new Map<string, string[]>()
  for (const shot of shots) {
    const word = typeof shot.branch === 'string' ? compactToken(shot.branch) : ''
    if (!word) continue
    if (!shotWords.includes(word)) shotWords.push(word)
    const ids = shotIdsByWord.get(word) ?? []
    const id = typeof shot.id === 'string' ? shot.id.trim() : ''
    if (id && !ids.includes(id)) ids.push(id)
    shotIdsByWord.set(word, ids)
  }
  const stateVocab = entries
    .map((e) => ({ word: typeof e.entry === 'string' ? stateBranchWord(e.entry) : null, entry: e.entry, owner: e.owner ?? '' }))
    .filter((x): x is { word: string; entry: string; owner: string } => !!x.word)

  const nearOf = (word: string, pool: string[]): string | undefined => pool.find((x) => branchCompatible(x, word))
  const statesOnly = stateVocab
    .filter((s) => !shotWords.includes(s.word))
    .map((s) => {
      const near = nearOf(s.word, shotWords)
      return near ? { ...s, near } : { ...s }
    })
  // 角色侧没有分支词汇可言 → 分镜标注无所对照，不报悬空
  const shotsOnly = stateVocab.length === 0
    ? []
    : shotWords
        .filter((w) => !stateVocab.some((s) => s.word === w))
        .map((w) => {
          const near = nearOf(w, stateVocab.map((s) => s.word))
          const base = { word: w, shotIds: shotIdsByWord.get(w) ?? [] }
          return near ? { ...base, near } : base
        })
  return { statesOnly, shotsOnly }
}
