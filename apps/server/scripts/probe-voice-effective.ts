/**
 * 配音声线显式化探针（生效值解析 + 启动闸 + run 级来源标注 + 直启/批量双入口 + 执行链请求体实证）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-voice-effective.ts [--section=pure|catalog|http|batch|chain]
 *
 * 本体已按节拆到 scripts/probes/voice-effective/（runner 发现的探针 id 仍为 voice-effective），
 * 各节钉住的契约：
 *   pure   ：声线来源裁决与执行链同序；候选枚举按「型号级 profile 优先」跨语音键解析；
 *            _params 白名单 audio.voice 可空且不收数字强转与非 ASCII 令牌；显式声线核验纯函数；
 *            resolveVoiceChain 新增 run 级且不改变既有档位优先级、旧调用签名逐字兼容。
 *   catalog：本仓网关声线目录真源的反例钉——逐型号默认绝不 alloy、qwen 收 alloy/跨体系
 *            拼接形态给响亮 issue、未知与 text 型型号返回空交预检、clone 引用不被目录顶掉、
 *            执行链末级（resolveVoiceChain/synthSpeech）对非 OpenAI 音系要么目录默认要么
 *            出网前拒绝；性别诚实（qwen 候选无性别事实 → modelScoped 且不可推性别）。
 *   http   ：真实入口面——非配音模板 prefill 零声线块；无显式声线时启动被 400 voice_required
 *            拦截；ack 凭证与显式声线放行且如实落库；run 级覆盖可用 null 热调清除；
 *            模板钉死 audio.provider 时绝不回落到其它供应商的「平台默认」实例（虚值）；
 *            性别推导仅在候选集与端点实际一致时注入；节末钉网关目录闸收紧
 *            （G10 ack 注入目录默认 / G9 ack 不放行目录外声线 / G11 无默认响亮拒绝）。
 *   batch  ：批量入口与直启同闸——无凭证批次整单 400 带组号且零落库；ack/性别注入逐组固化。
 *   chain  ：执行链请求体级实证（引擎真实起跑 + 供应商出口全部桩拦截）——女声人设实际下发
 *            推导女声；模板钉死优先；目录外/数字/非 ASCII 显式声线被拒时供应商侧零请求；
 *            幽灵克隆三态拒、ready 克隆真实生效；ack 如实沿用；编排推进命中闸暂停可消解；
 *            跨集连续性预闸豁免不外溢、冻结散列不被注入污染。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录（独立 studio.db，模板目录桥接且自建模板收尾清扫；
 * 自建模板 key 走 probe-lib 的 PID 哨兵命名，探针入口只回收已死进程遗留的同款残渣，
 * 并行互删与用户同名件误删两个方向都有钉，钉段本体在 voice-sweep-pins）；
 * 项目/实例/角色全部走真实 POST 端点建立。零网络零计费：http/batch 断言只查 HTTP 状态与落库 input；
 * chain/catalog 节把 globalThis.fetch 换成录制桩（合成请求体入册、其余域名的出网一律抛错），
 * 引擎在隔离库内真实执行配音步骤。
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'
import { REAL_TEMPLATES_DIR, VOICE_TPL } from './voice-chain-fixtures'
import { pinTempSweepBehaviour } from './temp-sweep-pins'

const { cleanup: envCleanup } = isolatedEnv('voice-effective', { bridge: ['templates'] })
// chain 节经真实入口把自建模板写进 junction 桥接的真实模板目录；隔离目录的清理只删 junction
// 本身不会带走这些文件，必须在退场时显式删除（key 集与存活语义见 VOICE_TPL 注释）。
const PROBE_TEMPLATE_KEYS = [VOICE_TPL.chain, VOICE_TPL.pin, VOICE_TPL.layer, VOICE_TPL.echo, VOICE_TPL.sweepLive, VOICE_TPL.sweepUser]
const cleanup = (): void => {
  for (const key of PROBE_TEMPLATE_KEYS) {
    for (const ext of ['yaml', 'yml']) {
      // 句柄占用/已不存在都不该让退场清理抛穿：force 吞缺件，占用抛错由 runSections 的清理保护接住
      rmSync(join(REAL_TEMPLATES_DIR, `${key}.${ext}`), { force: true })
    }
  }
  envCleanup()
}

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-voice-effective')
const checker = makeChecker(log)

await runSections({
  log,
  title: 'VOICE-EFFECTIVE',
  checker,
  cleanup,
  sections: ['pure', 'catalog', 'http', 'batch', 'chain'],
  runners: {
    pure: async () => {
      await (await import('./probes/voice-effective/pure')).runPure(checker)
      pinTempSweepBehaviour(checker.check)
    },
    catalog: async () => (await import('./probes/voice-effective/catalog')).runCatalog(checker),
    http: async () => (await import('./probes/voice-effective/http')).runHttp(checker),
    batch: async () => (await import('./probes/voice-effective/batch')).runBatch(checker),
    chain: async () => (await import('./probes/voice-effective/chain')).runChain(checker),
  },
})
