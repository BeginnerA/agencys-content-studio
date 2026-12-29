/**
 * 智能创作首页的选题卡数据面，从 home.vue 上提到这里（行为同源，只是换了承载文件）：
 *   - 真源是「选题雷达」沉淀进记忆的选题清单（`memoryApi.list('?type=topics')`），零新端点零计费。
 *   - 无沉淀 / 接口失败 / 解析为空一律停在静态示例上并标「示例」——个性化推荐没有真源时不许冒充。
 *   - 卡面标签与点进去的那句话按同一形态派生，点击只填文本、不代提交。
 * 这里只管取数、解析与降级，不碰 DOM——输入框与聚焦由首页组件持有。
 */
import { ref } from 'vue'
import { memoryApi } from '../../lib/api'

export interface TopicChip {
  title: string
  tag: string
  sentence: string
}

/**
 * 兜底卡面：没有选题沉淀时显示，标签一律带「示例」——个性化推荐没有真源时不许冒充。
 * title 是卡面上的钩子，sentence 是点下去真正填进需求框的那句话，两者刻意不同形，
 * 这样高屏档那张被拉高的卡有第二段可读内容，而不是把一句长文居中悬在卡面中间。
 */
const FALLBACK_CHIPS: TopicChip[] = [
  {
    title: '一杯咖啡从豆子到入口',
    tag: '示例 · 图文 · 30秒',
    sentence: '做一条 30 秒的咖啡科普短视频，轻松一点。',
  },
  {
    title: '一个温暖的睡前小故事',
    tag: '示例 · 短剧 · 45秒',
    sentence: '用 45 秒讲一个温暖的睡前小故事，竖屏。',
  },
  {
    title: '一只保温杯凭什么值这个价',
    tag: '示例 · 图文 · 30秒',
    sentence: '介绍一款保温杯的卖点，30 秒，图文配音即可。',
  },
  {
    title: '第一次理财到底该买什么',
    tag: '示例 · 口播 · 30秒',
    sentence: '用 30 秒讲清「第一次理财该买什么」，别堆术语。',
  },
  {
    title: '夜里十点的城市跑道',
    tag: '示例 · 视频 · 45秒',
    sentence: '做一条 45 秒城市夜跑的旁白短片，节奏慢一点。',
  },
  {
    title: '街角那家还在营业的旧书店',
    tag: '示例 · 图文 · 30秒',
    sentence: '介绍一家社区旧书店，30 秒，图文配音即可。',
  },
  {
    title: '养不死的三盆绿植',
    tag: '示例 · 口播 · 30秒',
    sentence: '用 30 秒讲清「家里绿植总养不死」的三个要点。',
  },
  {
    title: '手冲入门的第一壶',
    tag: '示例 · 视频 · 45秒',
    sentence: '做一条 45 秒的手冲入门记录，只留环境声和旁白。',
  },
  {
    title: '老城区的一条早餐街',
    tag: '示例 · 视频 · 30秒',
    sentence: '介绍一条老城区的早餐街，30 秒，竖屏。',
  },
  {
    title: '为什么你的周报没人看',
    tag: '示例 · 口播 · 30秒',
    sentence: '用 30 秒讲清「周报该怎么写才有人看」，别堆套话。',
  },
  {
    title: '一次两小时的旧货市场闲逛',
    tag: '示例 · 视频 · 45秒',
    sentence: '做一条 45 秒的旧货市场闲逛记录，节奏慢一点。',
  },
  {
    title: '把阳台改成一米菜园',
    tag: '示例 · 图文 · 30秒',
    sentence: '介绍怎么把阳台改成一米菜园，30 秒，图文配音即可。',
  },
]
const TOPIC_PAGE = 3
const TOPIC_POOL_MAX = 12
/** 一次取满十二张：宽栏高屏档铺四列三行吃满左栏，窄栏矮屏由样式收成一行三张（多取不影响小屏渲染） */
const TOPIC_SHOWN = 12

/** 选题条目的标题行格式即读写两端的契约：「## T01｜选题方向（content_format…，type）」（见 prompts/topic-radar.md） */
function parseTopicLines(md: string): { title: string; format: string }[] {
  const out: { title: string; format: string }[] = []
  const re = /^##\s*T\d+\s*[｜|]\s*(.+?)\s*（([^（）]+?)，/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(md))) {
    const title = (m[1] ?? '').trim()
    const format = (m[2] ?? '').split('·')[0]?.trim().toLowerCase() ?? ''
    if (title) out.push({ title, format })
  }
  return out
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 形态决定口播还是图文，也决定那句话里的时长与画幅；标签文字与句子必须同源，否则点完对不上 */
function topicChip(t: { title: string; format: string }): TopicChip {
  const full = clip(t.title, 48)
  const title = clip(t.title, 36)
  const f = t.format
  if (f.startsWith('drama') || f.startsWith('anime'))
    return {
      title,
      tag: '短剧 · 45秒 · 竖屏',
      sentence: `用 45 秒把「${full}」拍成有故事感的短剧视频，竖屏。`,
    }
  if (f.startsWith('talking'))
    return {
      title,
      tag: '口播 · 30秒',
      sentence: `口播一条 30 秒的短视频：「${full}」，轻松一点。`,
    }
  if (f === 'article' || f === 'note')
    return {
      title,
      tag: '图文 · 30秒',
      sentence: `把「${full}」做成 30 秒短视频，图文配音即可。`,
    }
  return {
    title,
    tag: '视频 · 30秒 · 竖屏',
    sentence: `做一条 30 秒的短视频：「${full}」，竖屏，轻松一点。`,
  }
}

export function useHomeTopics() {
  const topicPool = ref<TopicChip[]>([])
  const hasTopics = ref(false)
  const chips = ref<TopicChip[]>([...FALLBACK_CHIPS])
  const rollSeq = ref(0)

  /** 从选题池随机换一批；池空时留在静态示例上，不给空卡片 */
  function rollChips(): void {
    const pool = topicPool.value
    if (!pool.length) {
      chips.value = [...FALLBACK_CHIPS]
      return
    }
    const idx = pool.map((_, i) => i).sort(() => Math.random() - 0.5)
    chips.value = idx
      .slice(0, Math.min(TOPIC_SHOWN, pool.length))
      .map((i) => pool[i]!)
    rollSeq.value++
  }

  async function loadTopicChips(): Promise<void> {
    try {
      const res = await memoryApi.list(`?type=topics&limit=${TOPIC_PAGE}`)
      const seen = new Set<string>()
      const list: TopicChip[] = []
      for (const mem of res.items ?? []) {
        for (const t of parseTopicLines(mem.content ?? '')) {
          const c = topicChip(t)
          if (seen.has(c.sentence)) continue
          seen.add(c.sentence)
          list.push(c)
          if (list.length >= TOPIC_POOL_MAX) break
        }
        if (list.length >= TOPIC_POOL_MAX) break
      }
      if (list.length) {
        topicPool.value = list
        hasTopics.value = true
        rollChips()
      }
    } catch {
      /* 静默：选题推荐是增量，失败就停在静态示例上 */
    }
  }

  return { chips, hasTopics, rollSeq, rollChips, loadTopicChips }
}
