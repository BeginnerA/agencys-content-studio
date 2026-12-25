/**
 * 「继续」类指令判定：整句只在表达「继续刚才中断的制作」时才触发断点恢复。
 * 带新指令的长句（如「继续任务，把第二镜改成夜景」）仍按新消息发起新一轮，不静默吞掉用户的新要求。
 */

const PREFIXES = ['那就请', '帮我', '麻烦', '好的', '好了', '可以', '请', '那就', '直接', '马上', '好', '嗯', '行', '你']
const VERBS = [
  '接着继续',
  '往下继续',
  '继续往下做',
  '接着往下做',
  '断点续跑',
  '继续往下',
  '接着往下',
  '继续做',
  '接着做',
  '接着来',
  '继续干',
  '接着干',
  '继续弄',
  '接着弄',
  '继续搞',
  '接着搞',
  '往下做',
  '往下走',
  '接下去',
  '续上',
  '续跑',
  '恢复',
  '继续',
  '接着',
  '接上',
]
const OBJECTS = [
  '未完成的',
  '断点的',
  '中断的',
  '刚才的',
  '之前的',
  '上次的',
  '原来的',
  '这个',
  '那个',
  '任务',
  '创作',
  '制作',
  '生成',
  '执行',
  '完成',
  '运行',
  '工作',
  '内容',
  '作品',
  '视频',
  '项目',
  '进度',
  '刚才',
  '之前',
  '上次',
  '原来',
  '下去',
  '一下',
  '做',
  '来',
  '弄',
  '搞',
  '干',
]
const PARTICLES = ['吧', '啊', '呢', '呗', '呀', '哦', '了', '谢谢', '多谢']
const ENGLISH_CONTINUE = /^(please)?(continue|resume|keepgoing|goon|carryon)(please|now|thetask|task|it)*(please|now)?$/

function consumeToken(tokens: string[], text: string): string | null {
  const sorted = [...tokens].sort((a, b) => b.length - a.length)
  for (const token of sorted) {
    if (text.startsWith(token)) return text.slice(token.length)
  }
  return null
}

export function isContinueCommand(text: string): boolean {
  const compact = text
    .trim()
    .replace(/[，,、。.!！?？~～…\s]+/g, '')
    .toLowerCase()
  if (!compact || compact.length > 24) return false
  if (ENGLISH_CONTINUE.test(compact)) return true
  let rest = compact
  for (let i = 0; i < 3; i += 1) {
    const next = consumeToken(PREFIXES, rest)
    if (next === null) break
    rest = next
  }
  if (!rest) return false
  const afterVerb = consumeToken(VERBS, rest)
  if (afterVerb === null) return false
  rest = afterVerb
  let sawParticle = false
  while (rest.length) {
    const particle = consumeToken(PARTICLES, rest)
    if (particle !== null) {
      rest = particle
      sawParticle = true
      continue
    }
    if (sawParticle) return false
    const object = consumeToken(OBJECTS, rest)
    if (object !== null) {
      rest = object
      continue
    }
    const verb = consumeToken(VERBS, rest)
    if (verb !== null) {
      rest = verb
      continue
    }
    return false
  }
  return true
}
