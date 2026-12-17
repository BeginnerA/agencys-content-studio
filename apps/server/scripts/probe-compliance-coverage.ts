/**
 * 合规词库覆盖面与对账探针（手动执行）：
 *   cd apps/server && npx tsx scripts/probe-compliance-coverage.ts [--section=factory|levels|taxonomy|prompt|falsekill]
 *
 * 要防的事故（不是「测一下功能」，而是把两条会静默劣化的链路钉住）：
 *   ① 两份出厂词库漂移：workspace/compliance/words.txt 是运行期真源，compliance-base.ts 的
 *      BASE_RULES 是「文件缺失兜底」与「恢复出厂」的重建源。任一侧改词或改级而另一侧没跟，
 *      就会出现「用户删掉词库文件 → 命中集缩水」或「点恢复出厂 → 覆盖面被降级」，两端都不报错。
 *      判据是逐条同序相等（条数 + 类别 + 词面 + 级别），一条断言同时覆盖双向。
 *   ② 词库退化成「法规族齐备」的假象：类别清单、每类条数下限、核心禁词的级别档位都必须是硬断言，
 *      否则删掉整组注释与词条后，界面仍显示「已加载 N 条」而看不出少了什么。
 *   ③ 词库与 LLM 复审提示词各说各话：提示词自造类别名时，「采纳建议进词库」会新建重复分组，
 *      报告里同一风险出现两套类目。判据是词库类别集合与提示词枚举集合相等（双向）。
 *   ④ 扩词把误杀带进生产：on_block=fail 会让步骤直接失败，所以必须有一段正常叙事文本
 *      跑不出 block 命中（只出 warn）常驻兜底——这是分级原则（裸词 warn、宣称短语 block）的回归护栏。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('cov')

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-compliance-coverage')
const checker: Checker = makeChecker(log)
const check = checker.check

const WORDS_FILE = join(REPO_ROOT, 'workspace', 'compliance', 'words.txt')
const PROMPT_FILE = join(REPO_ROOT, 'workspace', 'prompts', 'compliance-review.md')

/** 词库必须覆盖的法规族（缺一族 = 该类内容审核面归零，界面看不出来，只能由这里判红） */
const REQUIRED_CATEGORIES = ['广告极限词', '价格促销', '引证资质', '广告可识别性', '医疗健康', '食品保健', '化妆品', '金融投资', '教育培训', '房产广告', '烟酒', '涉政', '民族宗教', '历史英烈', '迷信邪教', '暴恐', '违禁交易', '赌博', '色情', '低俗', '未成年人', '歧视偏见', '辱骂攻击', '隐私信息', '引流导流', '刷单炒信', '商业诋毁', 'AIGC标识']

/**
 * 分级原则的可执行投影。
 * mustBlock：词面本身即违法宣称/违禁服务，不看上下文也该拦（on_block=fail 会硬停，所以只放无歧义的）。
 * narrativeMustNotBlock：正常剧本与口播里必然出现的裸词/题材词，一旦被提成 block，
 * 历史剧台词、警匪片对白、体育解说都会让整个步骤失败——这类只许 warn，交人工或 LLM 复审判定。
 */
const MUST_BLOCK = ['最好', '绝对', '万能', '根治', '无效退款', '保本', '零首付', '包过', '裸聊', '刷单', '人肉搜索', '代孕', '好评返现', '国家免检']
const NARRATIVE_MUST_NOT_BLOCK = ['第一', '唯一', '独家', '领先', '完美', '原价', '专利', '名师', '升值', '美白', '电子烟', '戒烟', '毒品', '枪支', '赌博', '打赏', '偷拍', '数字人', '换脸', '擦边', '出轨', '小三', '早恋', '测评']

/** 词库行拆成 [类别, 词, 级别]；`|` 不会出现在字段内（文件本身按它分列） */
function rows(): string[][] {
  return readFileSync(WORDS_FILE, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('|').map((s) => s.trim()))
}

await runSections({
  log,
  title: 'COVERAGE',
  checker,
  cleanup,
  sections: ['factory', 'levels', 'taxonomy', 'prompt', 'falsekill'],
  runners: {
    factory: async () => {
      const { parseRules, BASE_RULES } = await import('../src/services/compliance')
      check(existsSync(WORDS_FILE), `出厂词库文件在位 ${WORDS_FILE.replace(REPO_ROOT, '')}`)
      if (!existsSync(WORDS_FILE)) return

      const text = readFileSync(WORDS_FILE, 'utf8')
      const factory = parseRules(text)
      check(factory.length === BASE_RULES.length, `出厂词库条数 = 内置地板条数（${factory.length} / ${BASE_RULES.length}）`)
      const diffs: string[] = []
      for (let i = 0; i < Math.max(factory.length, BASE_RULES.length); i++) {
        const a = factory[i]
        const b = BASE_RULES[i]
        if (!a || !b) {
          diffs.push(`第 ${i + 1} 条单侧缺失`)
          break
        }
        if (a.category !== b.category || a.word !== b.word || a.level !== b.level) diffs.push(`第 ${i + 1} 条 ${a.category}|${a.word}|${a.level} ≠ ${b.category}|${b.word}|${b.level}`)
      }
      check(diffs.length === 0, `两份出厂词库逐条同序相等（双向对账，首个差异：${diffs[0] ?? '无'}）`)
      check(
        factory.every((r) => r.maxCount === 0),
        '出厂词库全部无放行配额（兜底与恢复出厂不引入放行差异）',
      )
      check(
        rows().every((p) => p.length === 3),
        '出厂行均为三列（类别|词|级别），第四列配额只在用户自建词库里出现',
      )
      check(factory.length >= 400, `出厂词库条数不低于 400（当前 ${factory.length}；退回到示例占位规模即判红）`)
      check(!/示例占位|请按业务自行扩充维护|小型基准词表/.test(text), '出厂词库不再自称示例占位/待扩充（已按法规族补全）')
    },
    levels: async () => {
      const r = rows()
      check(
        r.every((p) => !!p[0] && !!p[1]),
        '每行都有类别与词面（坏行会被解析层静默跳过）',
      )
      check(
        r.every((p) => p.length === 3 && (p[2] === 'block' || p[2] === 'warn')),
        '级别只有 block / warn 两档',
      )
      check(
        r.every((p) => p[0]!.length <= 20),
        `类别名不超 20 字符（最长达 ${Math.max(...r.map((p) => p[0]!.length))}）`,
      )
      check(
        r.every((p) => p[1]!.length <= 40),
        `词面不超 40 字符（最长达 ${Math.max(...r.map((p) => p[1]!.length))}）`,
      )
      const keys = r.map((p) => `${p[0]}|${p[1]}`)
      check(new Set(keys).size === keys.length, '同类别同词不重复（解析层按首见去重，重复行等于白占一行）')

      const blockWords = new Set(r.filter((p) => p[2] === 'block').map((p) => p[1]))
      const warnWords = new Set(r.filter((p) => p[2] === 'warn').map((p) => p[1]))
      const missingBlock = MUST_BLOCK.filter((w) => !blockWords.has(w))
      check(missingBlock.length === 0, `核心违法宣称必须留在 block（缺失：${missingBlock.join(' ') || '无'}）`)
      const overBlocked = NARRATIVE_MUST_NOT_BLOCK.filter((w) => blockWords.has(w))
      check(overBlocked.length === 0, `叙事必现裸词不得升级为 block（会硬拦剧本与台词：${overBlocked.join(' ') || '无'}）`)
      const nakedWarn = NARRATIVE_MUST_NOT_BLOCK.filter((w) => !warnWords.has(w))
      check(nakedWarn.length === 0, `叙事裸词以 warn 起步保留人工复核通道（缺失：${nakedWarn.join(' ') || '无'}）`)
    },
    taxonomy: async () => {
      const cats = new Set(rows().map((p) => p[0]!))
      const absent = REQUIRED_CATEGORIES.filter((c) => !cats.has(c))
      check(absent.length === 0, `法规族类别齐备（缺失：${absent.join(' ') || '无'}）`)
      const extra = [...cats].filter((c) => !REQUIRED_CATEGORIES.includes(c))
      check(extra.length === 0, `无清单外类别（多余：${extra.join(' ') || '无'}；新增法源需同批登记进本探针与提示词枚举）`)
      const counts = new Map<string, number>()
      for (const p of rows()) counts.set(p[0]!, (counts.get(p[0]!) ?? 0) + 1)
      const thin = [...counts].filter(([, n]) => n < 5)
      check(thin.length === 0, `每个法规族至少 5 条才有审核意义（过薄：${thin.map(([c, n]) => `${c}=${n}`).join(' ') || '无'}）`)
      check(counts.size >= 25, `法规族数量不低于 25（当前 ${counts.size}）`)
    },
    prompt: async () => {
      check(existsSync(PROMPT_FILE), 'LLM 复审提示词在位')
      if (!existsSync(PROMPT_FILE)) return
      const md = readFileSync(PROMPT_FILE, 'utf8')
      const m = /"category":\s*"([^"]+)"/.exec(md)
      check(!!m, '提示词 schema 行含 category 枚举')
      if (!m) return
      const enumCats = (m[1] ?? '')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
      const libCats = new Set(rows().map((p) => p[0]!))
      const notInLibrary = enumCats.filter((c) => !libCats.has(c))
      check(notInLibrary.length === 0, `提示词枚举都有对应词库分组（自造类目会让采纳建议新建重复分组：${notInLibrary.join(' ') || '无'}）`)
      const notInPrompt = [...libCats].filter((c) => !enumCats.includes(c))
      check(notInPrompt.length === 0, `词库类别都在提示词枚举内（否则 LLM 结论与词库命中不同口径：${notInPrompt.join(' ') || '无'}）`)
      check(enumCats.length === libCats.size, `枚举与词库类别集合大小一致（${enumCats.length} / ${libCats.size}）`)
    },
    falsekill: async () => {
      const { parseRules, scanText } = await import('../src/services/compliance')
      if (!existsSync(WORDS_FILE)) return
      const rules = parseRules(readFileSync(WORDS_FILE, 'utf8'))

      const script = '第三集的决赛在雨中开打，他是全队第一个冲过终点的人。赛后有记者问他想说什么，他举起奖杯说只想把它带回老家给妈妈。教练补充道，孩子们的进步比名次重要，明年我们再来一次。'
      const scriptHits = scanText(script, rules)
      const scriptBlock = scriptHits.filter((h) => h.level === 'block')
      check(scriptBlock.length === 0, `正常剧本叙事零 block 命中（实际 ${scriptBlock.map((h) => h.word).join(' ') || '无'}）`)
      check(scriptHits.length > 0, `同一段叙事仍有 warn 命中（${scriptHits.length} 条）——词库确实在跑，不是空文件冒充通过`)

      const marketing = '全网爆款！全球最佳的护肤神器，绝对第一，包治百病、无效退款，用了立刻根治螨虫；投资本项目保本稳赚不赔，好评返现，加微信转账到个人账户。'
      const mkHits = scanText(marketing, rules)
      const mkBlock = new Set(mkHits.filter((h) => h.level === 'block').map((h) => h.word))
      const expected = ['绝对', '包治', '无效退款', '根治', '保本', '稳赚不赔', '好评返现', '转账到个人账户']
      const missed = expected.filter((w) => !mkBlock.has(w))
      check(missed.length === 0, `典型违规带货文案按 block 拦下（漏拦：${missed.join(' ') || '无'}）`)
      const hitCats = new Set(mkHits.map((h) => h.category))
      check(hitCats.size >= 5, `同一段文案横跨 ≥5 个法规族（实际 ${hitCats.size}：${[...hitCats].join(' ')}）`)
    },
  },
})
