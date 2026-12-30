/**
 * 画布端点择优接进设置轴探针（离线 fetch 桩 + 隔离库，零真实外发/零计费）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-canvas-endpoint-axis.ts [--section=pure|readers|behavior]
 *
 * 病灶：画布出网节点（图像 / 编辑 / 视频 / 配音）的供应商与型号只看节点自己写的 `spec.provider/model`，
 *   项目设置页选的实例、运行详情页热调改的实例对画布这条径完全不生效——而启动前的链路预检早已按设置轴
 *   解算端点。于是「预检校验 A 实例、执行付费 B 实例」，端点指纹与 `gen_tasks.provider/model` 台账、
 *   计价与预算闸也一起跟着执行侧说谎（凭受理号续跑时拿另一家的端点去核验旧任务）。
 *
 * 修复后的契约（本探针逐条钉住）：
 *   pure    ：择优入参只有一份解算——`spec.provider/model` > 集级热调 `_params.<组>.*` > 项目 `settings.<组>.*`
 *            > 既有默认择优；合并块与 `pin` 的取值口径复用链路预检那份实现。四条通道互不串道；
 *            配音只取轴上的供应商位（型号与实例钉会跳过配音能力择优，把转写端点当配音发出去）。
 *   readers ：读侧没有第二份实现——端点选择器、层合并、指纹解算、计价入参各只有一个入口，
 *            曾经自写的那份「自己拼 cfg / 自己按行序合并」必须 0 命中。
 *   behavior：从真实入口（POST /nodes/:id/run、POST /canvases/:id/run-preview、PATCH /runs/:id/params、
 *            POST /tasks/:id/retry、恢复入队）一路核到出网 URL、任务行 provider/model、端点指纹、
 *            预估单价与凭号续跑闸——包括「钉随供应商族作废」这条不显眼的降级。
 *
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'
import { bytes, json, makeWaitTerminal, MP3_BYTES, PNG_1X1, PNG_BYTES, seedResilienceWorkspace } from './probes/kit-resilience-lib'

const SECTIONS = ['pure', 'readers', 'behavior'] as const
const { tmp: TMP, cleanup: envCleanup } = isolatedEnv('canvas-endpoint-axis')

/** 剥注释：源码形态针必须只判代码，注释里复述旧形状不算回归 */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\/\/[^'"`\n]*$/gm, '')

/** 全局计数（每次新建 RegExp，避免 lastIndex 在复用同一枚字面量时漂移） */
const countMatches = (code: string, re: RegExp): number => (code.match(new RegExp(re.source, 'g')) ?? []).length

/** 取出 `function NAME(` 起始的整个函数体（花括号配对）：委托针要判「这一枚函数自己」，全局计数会被同文件的其它实现喂绿 */
function functionBody(code: string, name: string): string {
  const at = code.indexOf(`function ${name}(`)
  if (at < 0) return ''
  const open = code.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1
    else if (code[i] === '}') {
      depth -= 1
      if (depth === 0) return code.slice(open, i + 1)
    }
  }
  return code.slice(open)
}

async function main(): Promise<void> {
  const { initDb, db, sqlite } = await import('../src/db')
  await initDb()
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-canvas-endpoint-axis')
  const checker = makeChecker(log)
  const { check } = checker

  const runners: Record<string, () => Promise<void>> = {}

  // ============================ pure：端点择优的层序与形态判据 ============================
  runners.pure = async () => {
    const { resolveSettingsLayers, mergeRunSettings } = await import('../src/pipeline/run-settings')
    const { endpointSelectorOf, pinOf } = await import('../src/services/endpoint-pin')
    const { canvasEndpointChoice, canvasEndpointGroup } = await import('../src/services/creation/gen/canvas-settings')
    const { runParamFields } = await import('../src/services/run-params')
    type RunSettings = import('../src/pipeline/run-settings').RunSettings
    type RunParams = import('../src/services/run-params').RunParams

    /** 画布层序：canvas-exec 模板 defaults 恒空，最低一层就是项目档 */
    const layers = (settings: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => resolveSettingsLayers(undefined, settings as RunSettings, run as unknown as RunParams, {})
    const pick = (settings: Record<string, unknown> = {}, run: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => canvasEndpointChoice(layers(settings, run), spec as never)
    const IMAGE = { genKind: 'image', prompt: '一只探针猫' }
    const VIDEO = { genKind: 'video', prompt: '探针镜头' }
    const AUDIO = { genKind: 'audio', prompt: '配音文本' }

    // —— 通道归属 ——
    check(canvasEndpointGroup(IMAGE as never) === 'image', '图像节点按 image 通道择优')
    check(canvasEndpointGroup({ genKind: 'image', edit: { prompt: '改图' } } as never) === 'image', '编辑节点复用 image 通道（同一批图像实例）')
    check(canvasEndpointGroup({ edit: { prompt: '改图' } } as never) === 'image', '只写 edit 段（无 genKind）仍归 image 通道')
    check(canvasEndpointGroup(VIDEO as never) === 'video', '视频节点按 video 通道择优')
    check(canvasEndpointGroup(AUDIO as never) === 'audio', '配音节点按 audio 通道择优')
    check(canvasEndpointGroup({ genKind: 'llm', prompt: 'x' } as never) === null, 'LLM 节点无端点择优轴（平台级只取默认实例，接轴等于新造一套无人消费的口径）')
    check(canvasEndpointGroup({ genKind: 'compose' } as never) === null, '合成节点本地执行，无端点择优')
    check(pick({ image: { provider: 'openai_image' } }, {}, { genKind: 'llm', prompt: 'x' }) === null, 'LLM 节点即便项目设了 image 择优也不解算端点')

    // —— 空轴：交回既有默认择优 ——
    const bare = pick({}, {}, IMAGE)
    check(bare !== null && bare.provider === undefined && bare.model === undefined && bare.pin === undefined, '设置轴全空 → 三个入参都不带（沿用默认实例 + 型号声明择优，本次整改不引入新兜底）')
    check(Object.keys(bare!).length === 3, '择优入参恒为三键形态（缺位以 undefined 表达，不是键不存在）')

    // —— 供应商：spec > 热调 > 项目 ——
    const fromProject = pick({ image: { provider: 'openai_image' } }, {}, IMAGE)
    check(fromProject!.provider === 'openai_image', '项目 `settings.image.provider` 落到画布出网入参（改设置页不再对画布作废）')
    const fromRun = pick({ image: { provider: 'openai_image' } }, { image: { provider: 'comfyui_image' } }, IMAGE)
    check(fromRun!.provider === 'comfyui_image', '集级热调 `_params.image.provider` 压过项目设置')
    const fromSpec = pick({ image: { provider: 'openai_image' } }, { image: { provider: 'comfyui_image' } }, { ...IMAGE, provider: 'other_image' })
    check(fromSpec!.provider === 'other_image', '节点自己写的供应商是逐节点显式意图，压过热调与项目设置（与流水线「步骤 params 高于 settings」同序）')
    const blankUnfilled = pick({ image: { provider: '   ' } }, {}, IMAGE)
    check(blankUnfilled!.provider === undefined, '空白供应商串按未填处理，不拿它去过滤实例池（否则一条也筛不出来）')
    const specBlank = pick({ image: { provider: 'openai_image' } }, {}, { ...IMAGE, provider: '  ' })
    check(specBlank!.provider === 'openai_image', '节点写空白供应商 = 节点没写，轴继续生效')
    const specTrim = pick({ image: { provider: 'openai_image' } }, {}, { ...IMAGE, provider: '  comfyui_image  ' })
    check(specTrim!.provider === 'comfyui_image', '节点供应商裁剪前后空白后才比对与出网')
    const nullClears = pick({ image: { provider: 'openai_image' } }, { image: { provider: null } }, IMAGE)
    check(nullClears!.provider === 'openai_image', '热调里的 null 是「清除本层覆盖」：这一层不算填，项目档继续生效（与温度位同一条口径）')

    // —— 型号 ——
    const modelProject = pick({ image: { model: 'gpt-image-2' } }, {}, IMAGE)
    check(modelProject!.model === 'gpt-image-2', '项目 `settings.image.model` 落到画布择优入参（此前画布完全不读这一位）')
    const modelRun = pick({ image: { model: 'a' } }, { image: { model: 'b' } }, IMAGE)
    check(modelRun!.model === 'b', '热调型号压过项目型号')
    const modelSpec = pick({ image: { model: 'a' } }, { image: { model: 'b' } }, { ...IMAGE, model: '  c  ' })
    check(modelSpec!.model === 'c', '节点型号仍是最高一级，且裁剪空白')
    const providerOnlySpec = pick({ image: { provider: 'openai_image', model: 'gpt-image-2' } }, {}, { ...IMAGE, provider: 'other_image' })
    check(providerOnlySpec!.model === 'gpt-image-2', '节点只改供应商时型号继续按轴解算（不按「族变了就静默丢型号」）')

    // —— 实例钉（configId / configHash）：来自同一个合并块 ——
    const pinned = pick({ image: { provider: 'comfyui_image', configId: 7, configHash: 'h7' } }, {}, IMAGE)
    check(pinned!.pin?.configId === 7 && pinned!.pin?.configHash === 'h7', '项目把某一条实例钉给画布（与链路预检同一份 pinOf 口径）')
    const hashOnly = pick({ image: { configHash: 'h7' } }, {}, IMAGE)
    check(hashOnly!.pin === undefined, '只有哈希没有实例号不算钉（无从定位实例）')
    const stringId = pick({ image: { configId: '7' } }, {}, IMAGE)
    check(stringId!.pin === undefined, '实例号形态非法（字符串）不算钉：宁可回默认择优，不拿脏值筛池')
    const idOnly = pick({ image: { configId: 7 } }, {}, IMAGE)
    check(idOnly!.pin?.configId === 7 && idOnly!.pin?.configHash === '', '只钉实例号时哈希为空串（端点解析只在哈希非空时才校验，无需登记侧先跑一次取哈希）')
    const runPin = pick({ image: { configId: 7, configHash: 'h7' } }, { image: { configId: 9, configHash: 'h9' } }, IMAGE)
    check(runPin!.pin?.configId === 9 && runPin!.pin?.configHash === 'h9', '热调的钉成对压过项目的钉（号与哈希同层取值，不会拼出「热调号 + 项目哈希」）')
    // 已知取舍：层合并是逐键合并，而热调白名单里没有实例号/哈希两位，所以这枚串形在 API 面上造不出来。
    const crossed = pick({ image: { configId: 7, configHash: 'h7' } }, { image: { configId: 9 } }, IMAGE)
    check(crossed!.pin?.configId === 9 && crossed!.pin?.configHash === 'h7', '逐键合并会把「热调实例号 + 项目哈希」拼成一枚钉（登记面缺口，见下一行白名单针）')
    const fields = runParamFields('image')
    check(!fields.includes('configId') && !fields.includes('configHash'), '热调白名单不开放实例钉两位：上面那枚串形只能由同一层的成对取值产生，写不进去')

    // —— 钉随供应商族作废 ——
    const crossedFamily = pick({ image: { provider: 'comfyui_image', configId: 7, configHash: 'h7' } }, {}, { ...IMAGE, provider: 'openai_image' })
    check(crossedFamily!.provider === 'openai_image' && crossedFamily!.pin === undefined, '节点另指一家时沿用别家的实例钉＝按「这家 + 别家实例」筛池（一条也筛不出即硬失败），所以钉随族作废、回到该家默认择优')
    const crossedNoAxisProvider = pick({ image: { configId: 7, configHash: 'h7' } }, {}, { ...IMAGE, provider: 'openai_image' })
    check(crossedNoAxisProvider!.pin === undefined, '轴上没写供应商也算「另指一家」：钉不能在没有族归属时被沿用')
    const sameFamily = pick({ image: { provider: 'comfyui_image', configId: 7, configHash: 'h7' } }, {}, { ...IMAGE, provider: '  comfyui_image  ' })
    check(sameFamily!.pin?.configId === 7, '节点写的族与轴上同一家（仅空白差异）时钉继续生效：钉是这一家内部的选择')
    const noSpecProvider = pick({ image: { provider: 'comfyui_image', configId: 7 } }, {}, IMAGE)
    check(noSpecProvider!.pin?.configId === 7, '节点不指族时钉原样透出')
    const pinOnlyNoProvider = pick({ image: { configId: 7 } }, {}, IMAGE)
    check(pinOnlyNoProvider!.provider === undefined && pinOnlyNoProvider!.pin?.configId === 7, '只钉实例不写族：族位留空（端点解析不按族过滤，钉直接命中那条实例）')

    // —— 通道隔离 ——
    const isolated = pick({ image: { provider: 'openai_image', model: 'gpt-image-2' } }, {}, VIDEO)
    check(isolated!.provider === undefined && isolated!.model === undefined, '图像通道的择优不渗进视频通道（各按自己的设置段）')
    const isolatedVideo = pick({ video: { provider: 'kling_video', configId: 3 } }, {}, IMAGE)
    check(isolatedVideo!.provider === undefined && isolatedVideo!.pin === undefined, '视频通道的择优不渗进图像通道')
    const runIsolated = pick({}, { video: { provider: 'kling_video' } }, IMAGE)
    check(runIsolated!.provider === undefined, '热调也只按通道生效')

    // —— 配音：只取供应商 ——
    const audioAxis = pick({ audio: { provider: 'openai_audio', model: 'whisper-probe', configId: 11, configHash: 'h11' } }, {}, AUDIO)
    check(audioAxis!.provider === 'openai_audio', '项目 `audio.provider` 落到配音择优入参')
    check(Object.keys(audioAxis!).length === 1 && !('model' in audioAxis!) && !('pin' in audioAxis!), '配音通道不带型号也不带实例钉：命中实例自带型号，而带钉直调会跳过配音能力择优（把转写实例当配音端点发出去）')
    const audioSpec = pick({ audio: { provider: 'openai_audio' } }, { audio: { provider: 'other_audio' } }, { ...AUDIO, provider: 'dashscope_audio' })
    check(audioSpec!.provider === 'dashscope_audio', '配音节点自己写的供应商仍是最高一级')
    const audioModelIgnored = pick({ audio: { model: 'tts-1' } }, {}, AUDIO)
    check(!('model' in audioModelIgnored!), '轴上写了配音型号也不透出（画布与流水线都没有 audio.model 的消费点，接进去等于多一条无人维护的通道）')

    // —— 与链路预检同一份实现（字段逐项对账，不比字符串序） ——
    const S = { image: { provider: 'comfyui_image', model: 'probe-model', configId: 7, configHash: 'h7' } }
    const R = { image: { model: 'other-model' } }
    const fromAxis = canvasEndpointChoice(layers(S, R), { ...IMAGE } as never)
    const fromPreflight = endpointSelectorOf(mergeRunSettings(undefined, S as RunSettings, R as unknown as RunParams, {}).image)
    const sameShape = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
    check(fromAxis!.provider === fromPreflight.provider && fromAxis!.model === fromPreflight.model && sameShape(fromAxis!.pin, fromPreflight.pin), '画布择优结果与预检那份逐字段相同（预检校验与执行付费不会解算出两套端点）')
    check(sameShape(pinOf({ configId: 7, configHash: 'h7' } as never), { configId: 7, configHash: 'h7' }), `实例钉解算真源在册且形态未漂移`)
    check(pinOf({ configId: null } as never) === undefined, '实例号为 null 不算钉')
  }

  // ============================ readers：真源与消费点结构针 ============================
  runners.readers = async () => {
    const srcFiles = (() => {
      const walk = (dir: string): string[] => {
        const out: string[] = []
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const p = resolve(dir, ent.name)
          if (ent.isDirectory()) out.push(...walk(p))
          else if (ent.name.endsWith('.ts')) out.push(p)
        }
        return out
      }
      return walk(resolve('src'))
    })()
    check(srcFiles.length > 300, `src 扫描面非空（实得 ${srcFiles.length} 枚 .ts；目录改名会让全仓计数静默归零）`)
    const read = (rel: string): string => codeOnly(readFileSync(resolve(rel), 'utf8'))
    const repo = srcFiles.map((f) => codeOnly(readFileSync(f, 'utf8'))).join('\n')

    // 计数工具自身有牙：同一枚模式三处出现 + 注释里一处，只数代码里的三次
    const SAMPLE = 'pinOf(a)\npinOf(b)\n// pinOf(c)\npinOf(d) /* pinOf(e) */'
    check(countMatches(SAMPLE, /pinOf\(/g) === 5 && countMatches(codeOnly(SAMPLE), /pinOf\(/g) === 3, '计数针只数代码：行注释与行尾块注释里的复述各剥掉一处（上面所有全仓计数依赖这条）')
    check(functionBody('function a(){ return 1 }\nfunction b(){ if (x) { y } return 2 }', 'b').includes('return 2'), '函数体提取按配对花括号取本枚（不越界到下一枚）')
    check(functionBody('function a(){ return 1 }\nfunction b(){ if (x) { y } return 2 }', 'c') === '', '函数体提取找不到时返回空串（缺实现判红，不会拿整个文件当 body 蒙过）')
    check(functionBody('function a(){ mergeSettingsLayers(s) }\nfunction b(){ SETTINGS_GROUPS }', 'a').includes('mergeSettingsLayers('), '函数体提取按名定界：同文件别处的符号不会混进这一枚的判定面')

    // —— 全仓唯一入口 ——
    check(countMatches(repo, /export function endpointSelectorOf\(/g) === 1, '端点选择器解算全仓只有一处实现')
    check(countMatches(repo, /export function canvasEndpointChoice\(/g) === 1, '画布择优入参解算全仓只有一处实现')
    check(countMatches(repo, /export function mergeSettingsLayers\(/g) === 1, '层的逐键合并按高到低只有一处实现')
    check(countMatches(repo, /typeof settings\?\.configId !== 'number'/g) === 1, '「什么算钉住了一条实例」的判据全仓一份（各写一份就会有两套端点）')
    // 反向针：整改前那些「自己拼一份 cfg」的旁路读法必须彻底退场
    check(countMatches(repo, /function channelSettingsOf/g) === 0, '链路预检自写的那份端点段读取已退场（不再有两份合并块）')
    check(countMatches(repo, /interface ChannelSettings/g) === 0, '自写读取的入参类型随之退场')
    check(countMatches(repo, /function resolveEndpointFingerprint\(/g) === 0, '画布指纹解算不再另写一份（与执行径共用同一入参链）')
    check(countMatches(repo, /estimateNodeUnits\(spec,\s*plan\)/g) === 0, '计价不再有「不传择优入参」的两参形态（漏传即按节点值算钱，与执行侧的实例两套）')

    // —— 择优轴的实现侧 ——
    const axisSrc = read('src/services/creation/gen/canvas-settings.ts')
    check(axisSrc.includes('mergeSettingsLayers(layers)[group]'), '轴取的是「合并后的那一块」，不是某一层的原始段')
    check(!axisSrc.includes('SETTINGS_GROUPS'), '轴不自己遍历通道组（层序结构变了也不会漏改这里）')
    check(/if \(group === 'audio'\)[\s\S]{0,200}return \{ provider \}/.test(axisSrc), '配音通道提前返回只带供应商：型号与钉不进配音解析')
    check(axisSrc.includes('specProvider && specProvider !== axis.provider ? undefined : axis.pin'), '钉随族作废这条降级写在该函数里（读侧一眼可见，不藏在端点解析深处）')
    check(countMatches(axisSrc, /endpointSelectorOf\(/g) === 1, '轴内部不自写端点位提取，只调一次真源')

    const rsSrc = read('src/pipeline/run-settings.ts')
    const mergeRun = functionBody(rsSrc, 'mergeRunSettings')
    check(mergeRun !== '', 'mergeRunSettings 在册')
    check(mergeRun.includes('mergeSettingsLayers('), '流水线合并入口委托同一份逐键合并实现（画布与预检才不会各算一套）')
    check(!mergeRun.includes('SETTINGS_GROUPS'), 'mergeRunSettings 里没有第二份层遍历（遍历只住在被委托的那一枚里）')

    // —— 执行径消费点 ——
    const execSrc = read('src/services/creation/gen/execute.ts')
    check(execSrc.includes('const sel: EndpointSelector = canvasEndpointChoice(await loadCanvasSettingsLayers(canvas.projectId, runId), spec)'), '图像/编辑/视频径的择优入参来自同一份轴读取（带 runId，热调档在层序里）')
    check(countMatches(execSrc, /sel\.provider/g) >= 4, '出网、能力闸与端点解析都取择优后的供应商（≥4 处：参考图能力、图像、编辑、视频）')
    check(countMatches(execSrc, /sel\.model/g) >= 8, '型号逐位取择优值（图像/编辑/视频三径各含构造、指纹与台账落点）')
    check(countMatches(execSrc, /pin: sel\.pin/g) === 2, '钉只在图像与视频两径下发（配音不接钉，编辑复用图像构造）')
    check(execSrc.includes('resolveAudioEndpoint(canvasEndpointChoice(layers, spec)?.provider)'), '配音径只把供应商交给端点解析（保留配音能力择优）')
    check(!/resolveAudioEndpoint\([^)]*configId/.test(execSrc), '配音径不把实例号当第二参（那会跳过能力择优）')

    const fpSrc = read('src/services/creation/gen/task-fingerprint.ts')
    check(/resolveCanvasEndpointFingerprint\(\s*spec: NodeSpec,\s*projectId: number,\s*runId: number \| null,?\s*\)/.test(fpSrc), '续跑指纹解算带 runId：热调改的实例参与核验，无 run 归属的历史任务只剩项目档')
    check(fpSrc.includes('canvasEndpointChoice(await loadCanvasSettingsLayers(projectId, runId), spec)'), '指纹解算复用执行径那份择优入参')
    check(fpSrc.includes('resolveImageRoute(sel.provider, sel.model, sel.pin)'), '图像指纹按择优结果路由（含钉）')
    check(fpSrc.includes("resolveEndpoint('video', sel.provider, sel.pin)"), '视频指纹按择优结果解析（含钉）——此前视频根本没有实例位')
    check(countMatches(fpSrc, /spec\.provider/g) === 0, '指纹不再直读节点 spec 的供应商')

    const pfSrc = read('src/services/creation/gen/preflight.ts')
    check(/choice:\s*EndpointSelector \| null/.test(pfSrc), '预检把择优结果作为出参登记（执行与台账取它，不再各自解算）')
    check(/estimateNodeUnits\(\s*spec: NodeSpec,\s*plan: InputPlan,\s*choice: EndpointSelector \| null,?\s*\)/.test(pfSrc), '计价入参强制第三枚（漏传即编译不过）')
    check(pfSrc.includes('estimateNodeUnits(spec, plan, choice)'), '计价按择优结果算，不按节点写的值算')
    check(pfSrc.includes('resolveAudioEndpoint(choice?.provider)'), '预估单价按轴上的配音供应商命中实例取价（与执行同一家）')
    check(countMatches(pfSrc, /loadCanvasSettingsLayers\(canvas\.projectId, null\)/g) === 1, '预检读轴一次（此时 run 未建，只剩项目档，与执行径同形）')

    const runSrc = read('src/services/creation/gen/canvas-run.ts')
    check(/choice:\s*EndpointSelector \| null/.test(runSrc), '建 run 条目携带择优结果（不给它一个可选位，台账就会静默回落节点值）')
    check(runSrc.includes('provider: e.choice?.provider ?? e.spec.provider ?? null'), '任务行供应商记择优值，节点值仅作回落')
    check(runSrc.includes('model: e.choice?.model ?? e.spec.model ?? null'), '任务行型号记择优值，节点值仅作回落')
    // 反向针定在写台账这一枚文件里：建任务通用入口的入参对象也叫 spec.provider，全仓扫同形串会被它假报
    check(!/provider:\s*e\.spec\.provider\s*\?\?\s*null/.test(runSrc), '供应商台账不再直取节点值（择优缺席才会退回节点值）')

    const qSrc = read('src/services/creation/gen/queue.ts')
    check(/const \{ node, canvas, spec, plan, edges, choice, problems \} = await preflightNode\(/.test(qSrc), '入队把预检的择优结果一并取出（漏了这一枚，任务行台账就是节点值）')
    check(qSrc.includes('choice,'), '择优结果随条目进入建 run 事务')
    check(countMatches(qSrc, /resolveCanvasEndpointFingerprint\(/g) === 2, '恢复期与执行期两处端点核验都走同一枚指纹解算')
    check(countMatches(qSrc, /task\.runId \?\? null/g) >= 1, '恢复期指纹解算带上 run 归属（热调档不缺席）')

    const pinSrc = read('src/services/endpoint-pin.ts')
    check(/export function endpointSelectorOf\(\s*settings\??:/.test(pinSrc), '选择器入参可空（未配该通道时返回三个空位，调用方无需判空）')
    check(pinSrc.includes('filledTrimmed'), '「算不算填了值」在真源里只有一条判据（空白串未填、0 与 false 是实值）')
  }

  // ============================ behavior：真实入口到出网端点 ============================
  runners.behavior = async () => {
    const { apiConfigs, canvases, genTasks, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { ensureProjectDirs } = await import('../src/services/storage')
    const { app } = await import('../src/app')
    const { parseEndpointFingerprint } = await import('../src/services/endpoint-fingerprint')
    const { resolveAudioEndpoint } = await import('../src/services/tts')
    const T0 = Date.now()
    process.env.PROBE_KIT_RESILIENCE_KEY = 'sk-probe-canvas-endpoint-axis'

    const { pid, canvas } = await seedResilienceWorkspace({ db, projects, canvases, apiConfigs, ensureProjectDirs, T0 })
    const comfyWorkflow = JSON.stringify({ '1': { inputs: {} } })
    const comfyExtra = JSON.stringify({ workflow_json: comfyWorkflow })
    await db.insert(apiConfigs).values([
      // 同族第二条实例（默认族是 comfy A）：验「钉命中非默认那条」
      { providerKey: 'comfyui_image', serviceType: 'image', name: 'axis comfy B', baseUrl: 'http://probe-comfy-b.local', apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY', model: 'probe-model', extra: comfyExtra, priority: 5, isDefault: 0, isActive: 1, createdAt: T0, updatedAt: T0 },
      { providerKey: 'google_video', serviceType: 'video', name: 'axis video B', baseUrl: 'http://probe-video-b.local', apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY', model: 'gemini-omni-1.1-flash', extra: '{}', priority: 9, isDefault: 0, isActive: 1, createdAt: T0, updatedAt: T0 },
      // 配音实例与转写实例共用 service_type=audio：能力过滤先于排序，转写那条不该被当成配音端点
      { providerKey: 'openai_audio', serviceType: 'audio', name: 'axis audio dub', baseUrl: 'http://probe-audio-a.local/v1', apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY', model: 'tts-1', extra: JSON.stringify({ voice: 'InstanceVoice' }), priority: 0, isDefault: 1, isActive: 1, createdAt: T0, updatedAt: T0 },
      { providerKey: 'other_audio', serviceType: 'audio', name: 'axis audio asr', baseUrl: 'http://probe-audio-asr.local/v1', apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY', model: 'whisper-probe', extra: JSON.stringify({ audio_caps: ['asr'] }), priority: 0, isDefault: 1, isActive: 1, createdAt: T0, updatedAt: T0 },
    ])
    const rowId = async (name: string): Promise<number> => (await db.select({ id: apiConfigs.id }).from(apiConfigs).where(eq(apiConfigs.name, name)))[0]!.id as number
    const ids = {
      comfyA: await rowId('probe comfy image'),
      comfyB: await rowId('axis comfy B'),
      openaiA: await rowId('probe openai image'),
      videoA: await rowId('probe google video'),
      videoB: await rowId('axis video B'),
      asr: await rowId('axis audio asr'),
    }
    // 定价必须在任何 run 之前写：实例配置参与端点哈希，跑起来再改会让续跑核验假报「端点已变更」
    await db
      .update(apiConfigs)
      .set({ pricing: JSON.stringify({ image: 0.007 }) })
      .where(eq(apiConfigs.id, ids.comfyA))
    await db
      .update(apiConfigs)
      .set({ pricing: JSON.stringify({ image: 0.04 }) })
      .where(eq(apiConfigs.id, ids.openaiA))

    const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const init: RequestInit = { method }
      if (body !== undefined) {
        init.headers = { 'content-type': 'application/json' }
        init.body = JSON.stringify(body)
      }
      const res = await app.request(path, init)
      let parsed: any = null
      try {
        parsed = await res.json()
      } catch {
        /* 非 JSON */
      }
      return { status: res.status, body: parsed }
    }
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const waitTerminal = makeWaitTerminal({ db, genTasks, eq, sleep })
    const setSettings = async (settings: Record<string, unknown>): Promise<void> => {
      await db
        .update(projects)
        .set({ settings: JSON.stringify(settings), updatedAt: Date.now() })
        .where(eq(projects.id, pid))
    }
    const mkNode = async (spec: Record<string, unknown>): Promise<number> => {
      const res = await jreq('POST', `/api/v1/canvases/${canvas.id}/nodes`, { kind: 'gen', spec, x: 0, y: 0 })
      if (!res.body?.node?.id) throw new Error(`建节点失败：${JSON.stringify(res.body)}`)
      return res.body.node.id as number
    }
    const taskRow = async (taskId: number): Promise<any> => (await db.select().from(genTasks).where(eq(genTasks.id, taskId)))[0]

    type Wire = { url: string; method: string; host: string; path: string; body: any }
    let wire: Wire[] = []
    let openaiFails = false
    let comfySeq = 0
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      let parsed: any = null
      if (typeof init?.body === 'string') {
        try {
          parsed = JSON.parse(init.body)
        } catch {
          /* 表单/二进制载荷 */
        }
      }
      const u = new URL(url)
      wire.push({ url, method, host: u.host, path: u.pathname, body: parsed })
      if (u.pathname.endsWith('/images/generations')) {
        if (openaiFails) return json({ error: { message: 'stub openai down' } }, 500)
        return json({ data: [{ b64_json: PNG_1X1 }] })
      }
      if (method === 'POST' && u.pathname.endsWith('/prompt')) return json({ prompt_id: `comfy-${(comfySeq += 1)}` })
      if (u.pathname.includes('/history/')) {
        const id = decodeURIComponent(u.pathname.split('/history/')[1]!)
        return json({ [id]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } })
      }
      if (u.pathname.endsWith('/view')) return bytes(PNG_BYTES, 'image/png')
      if (u.pathname.endsWith('/audio/speech')) return bytes(MP3_BYTES, 'audio/mpeg')
      throw new Error(`未预期的出网请求：${method} ${url}`)
    }) as typeof fetch
    const host = (re: RegExp): string | undefined => wire.filter((w) => re.test(w.path) && !w.path.endsWith('/view')).at(-1)?.host
    const submitCount = (re: RegExp): number => wire.filter((w) => w.method === 'POST' && re.test(w.path)).length
    const imageHost = (): string | undefined => host(/\/(prompt|images\/generations)$/)
    const audioHost = (): string | undefined => host(/\/audio\/speech$/)
    const fpOf = (row: any) => parseEndpointFingerprint(row?.params ?? null)
    const previewUnits = async (nodeId: number): Promise<any[]> => {
      const r = await jreq('POST', `/api/v1/canvases/${canvas.id}/run-preview`, { nodeIds: [nodeId] })
      return r.body?.nodes?.[0]?.units ?? []
    }

    try {
      // —— T0 无设置：默认择优不变，且指纹按真正出网那条实例落库 ——
      const n0 = await mkNode({ genKind: 'image', prompt: '基准探针猫' })
      let r = await jreq('POST', `/api/v1/nodes/${n0}/run`)
      check(r.status === 200, `图像节点经真实入口执行（实得 ${r.status} ${JSON.stringify(r.body?.error ?? '')}）`)
      let taskId = r.body.taskId as number
      let runId = r.body.runId as number
      await waitTerminal(taskId)
      let row = await taskRow(taskId)
      check(row.status === 'succeeded' && imageHost() === 'probe-comfy.local', `无设置时仍按默认择优出网（status=${row.status}/host=${imageHost()}）`)
      check(row.provider === 'comfyui_image' && row.model === 'probe-model', `台账记命中实例（${row.provider}/${row.model}）`)
      const fpComfyA = fpOf(row)
      check(fpComfyA?.configId === ids.comfyA && fpComfyA.providerKey === 'comfyui_image', '端点指纹记的是真正出网那条实例的号（不是节点写的值）')
      const liveComfyParams = row.params as string

      // —— T1 项目设置选另一家：出网、台账、指纹、预估单价四面对账 ——
      await setSettings({ image: { provider: 'openai_image', model: 'gpt-image-2' } })
      const n1 = await mkNode({ genKind: 'image', prompt: '项目改道探针猫' })
      const units = await previewUnits(n1)
      check(units[0]?.unitPrice === 0.04, `启动前预估按设置轴命中的实例取价（实得 ${units[0]?.unitPrice}；0.007 = 仍在按默认实例算钱）`)
      r = await jreq('POST', `/api/v1/nodes/${n1}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(imageHost() === 'probe-openai.local', `项目设置把出网端点改到另一家（实得 ${imageHost()}）`)
      check(row.status === 'succeeded' && row.provider === 'openai_image' && row.model === 'gpt-image-2', `台账随轴翻转（${row.provider}/${row.model}）`)
      check(fpOf(row)?.configId === ids.openaiA, '指纹指向轴选的那条实例（凭号续跑核验的才是真正出网的那一家）')

      // —— T2 节点显式值压过项目设置 ——
      const n2 = await mkNode({ genKind: 'image', prompt: '节点压过设置', provider: 'comfyui_image', model: 'probe-model' })
      r = await jreq('POST', `/api/v1/nodes/${n2}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      check(imageHost() === 'probe-comfy.local', `节点自己写的供应商/型号压过项目设置（实得 ${imageHost()}）`)

      // —— T3 集级热调改道 + 白名单不开放实例钉 ——
      await setSettings({ image: { provider: 'openai_image', model: 'gpt-image-2' } })
      openaiFails = true
      const n3 = await mkNode({ genKind: 'image', prompt: '热调改道探针猫' })
      r = await jreq('POST', `/api/v1/nodes/${n3}/run`)
      taskId = r.body.taskId as number
      runId = r.body.runId as number
      await waitTerminal(taskId)
      check((await taskRow(taskId))?.status === 'failed', '前置成立：这一轮按项目设置出网并失败（热调才有对象可改）')
      openaiFails = false
      r = await jreq('PATCH', `/api/v1/runs/${runId}/params`, { params: { image: { provider: 'comfyui_image', model: 'probe-model' } } })
      check(r.status === 200, `集级热调接受图像通道的供应商/型号（实得 ${r.status} ${JSON.stringify(r.body?.error ?? '')}）`)
      const crossedWrite = await jreq('PATCH', `/api/v1/runs/${runId}/params`, { params: { image: { configId: ids.comfyB } } })
      check(crossedWrite.status === 400, `热调不接受实例钉（实得 ${crossedWrite.status}）：逐键合并拼出「热调号 + 项目哈希」串形的入口不存在`)
      r = await jreq('POST', `/api/v1/tasks/${taskId}/retry`)
      check(r.status === 200, `失败任务重跑（实得 ${r.status} ${JSON.stringify(r.body?.error ?? '')}）`)
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(imageHost() === 'probe-comfy.local', `重跑按热调选的实例出网（实得 ${imageHost()}）`)
      check(row.status === 'succeeded' && fpOf(row)?.configId === ids.comfyA, '重跑后的台账与指纹都跟着热调（不留在失败那一轮的端点）')

      // —— T4 项目把某一条实例钉给画布 ——
      await setSettings({ image: { provider: 'comfyui_image', configId: ids.comfyB } })
      const n4 = await mkNode({ genKind: 'image', prompt: '实例钉探针猫' })
      r = await jreq('POST', `/api/v1/nodes/${n4}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(imageHost() === 'probe-comfy-b.local', `轴上的实例钉命中同族非默认那条（实得 ${imageHost()}）`)
      check(fpOf(row)?.configId === ids.comfyB && row.status === 'succeeded', `指纹记钉住的那条（status=${row.status}）`)
      // 节点另指一家：沿用别家的钉会让端点解析一条也筛不出来（硬失败），所以钉随族作废
      const n5 = await mkNode({ genKind: 'image', prompt: '族变了钉作废', provider: 'openai_image', model: 'gpt-image-2' })
      r = await jreq('POST', `/api/v1/nodes/${n5}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(row.status === 'succeeded' && imageHost() === 'probe-openai.local', `节点改族时轴上的钉随族作废，该家回到默认择优（实得 ${row.status}/${imageHost()}）`)
      check(fpOf(row)?.configId === ids.openaiA, '作废钉后按该家默认实例落指纹')

      // —— T5 配音：轴上的型号与实例钉不进配音解析 ——
      await setSettings({ audio: { provider: 'openai_audio', model: 'whisper-probe', configId: ids.asr, configHash: 'bogus-hash' } })
      const expected = await resolveAudioEndpoint('openai_audio')
      const n6 = await mkNode({ genKind: 'audio', prompt: '配音只取供应商' })
      r = await jreq('POST', `/api/v1/nodes/${n6}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      const expectedHost = new URL(expected.baseUrl).host
      check(row.status === 'succeeded' && audioHost() === expectedHost, `配音按轴上的供应商命中可配音实例（实得 ${audioHost()} / 预期 ${expectedHost}）`)
      check(wire.filter((w) => w.path.endsWith('/audio/speech')).at(-1)?.body?.model === expected.model, `轴上的转写型号不被当成配音型号出网（实发 ${wire.filter((w) => w.path.endsWith('/audio/speech')).at(-1)?.body?.model}）`)
      await setSettings({ audio: { provider: 'other_audio' } })
      const n7 = await mkNode({ genKind: 'audio', prompt: '这家只有转写实例' })
      const beforeAudio = submitCount(/\/audio\/speech$/)
      r = await jreq('POST', `/api/v1/nodes/${n7}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(row.status === 'failed' && String(row.errorMsg ?? '').includes('没有可用配音实例'), `轴指到只有转写实例的一家时响亮拒绝（实得 ${row.status}/${String(row.errorMsg ?? '').slice(0, 40)}）`)
      check(submitCount(/\/audio\/speech$/) === beforeAudio, '配音能力过滤先于端点解析：没有把请求发给转写实例（零出网）')

      // —— TV 视频通道：实例钉落到请求端点（假适配器，零网络） ——
      const { getVideoAdapter, registerVideoAdapter } = await import('@agencys/ai-provider-kit')
      const originalVideoAdapter = getVideoAdapter('google_video')
      let videoRequests: string[] = []
      const fakeVideoAdapter = {
        provider: 'google_video',
        generate: async (req: any) => {
          videoRequests.push(String(req.baseUrl))
          throw new Error('探针视频桩：不真实提交')
        },
        query: async () => {
          throw new Error('探针视频桩：不该调用 query')
        },
      }
      registerVideoAdapter('google_video', fakeVideoAdapter as never)
      try {
        await setSettings({})
        const v1 = await mkNode({ genKind: 'video', prompt: '默认择优探针镜头', duration: 5 })
        r = await jreq('POST', `/api/v1/nodes/${v1}/run`)
        taskId = r.body.taskId as number
        await waitTerminal(taskId)
        row = await taskRow(taskId)
        check(videoRequests.at(-1) === 'http://probe-video.local', `视频无设置时按默认实例构造请求（实得 ${videoRequests.at(-1)}）`)
        check(row.provider === 'google_video' && fpOf(row)?.configId === ids.videoA, `提交失败也留下真实端点台账与指纹（${row.provider}/configId=${fpOf(row)?.configId}）`)
        check(wire.filter((w) => w.host.includes('probe-video')).length === 0, '视频桩全程零出网（断言不依赖外部服务）')

        videoRequests = []
        await setSettings({ video: { provider: 'google_video', configId: ids.videoB } })
        const v2 = await mkNode({ genKind: 'video', prompt: '实例钉探针镜头', duration: 5 })
        r = await jreq('POST', `/api/v1/nodes/${v2}/run`)
        taskId = r.body.taskId as number
        await waitTerminal(taskId)
        row = await taskRow(taskId)
        check(videoRequests.at(-1) === 'http://probe-video-b.local', `轴上的钉把视频请求改到同族另一条实例（实得 ${videoRequests.at(-1)}）`)
        check(fpOf(row)?.configId === ids.videoB, '视频指纹同样按钉住的实例落库（此前视频通道没有实例位）')
      } finally {
        registerVideoAdapter('google_video', originalVideoAdapter)
        await setSettings({})
      }

      // —— T7 凭受理号续跑：轴换了实例就挡下，轴回到原实例才复用旧号 ——
      const nodeResume = await mkNode({ genKind: 'image', prompt: '续跑核验探针猫' })
      const tResume = (await db.insert(genTasks).values({ projectId: pid, canvasNodeId: nodeResume, kind: 'image', provider: 'comfyui_image', model: 'probe-model', prompt: '续跑核验探针猫', params: liveComfyParams, taskId: 'comfy-resume-1', status: 'failed', attempts: 1, errorMsg: 'old failure', completedAt: T0, createdAt: T0, updatedAt: T0 }).returning())[0]!
      await setSettings({ image: { provider: 'openai_image', model: 'gpt-image-2' } })
      const beforeSubmit = submitCount(/\/(prompt|images\/generations)$/)
      r = await jreq('POST', `/api/v1/tasks/${tResume.id}/retry`)
      check(r.status === 409 && r.body?.error?.code === 'endpoint_changed', `设置轴改道后旧受理号不可续跑（实得 ${r.status}/${r.body?.error?.code}）`)
      check(submitCount(/\/(prompt|images\/generations)$/) === beforeSubmit, '续跑被挡下时零新提交（不会先付费再报端点变更）')
      await setSettings({})
      const beforeResume = submitCount(/\/(prompt|images\/generations)$/)
      const beforeHistory = wire.filter((w) => w.method === 'GET' && w.path.includes('/history/')).length
      r = await jreq('POST', `/api/v1/tasks/${tResume.id}/retry`)
      check(r.status === 200, `轴回到原实例后放行续跑（实得 ${r.status} ${JSON.stringify(r.body?.error ?? '')}）`)
      await waitTerminal(tResume.id)
      row = await taskRow(tResume.id)
      const newPosts = submitCount(/\/(prompt|images\/generations)$/) - beforeResume
      const history = wire.filter((w) => w.method === 'GET' && w.path.includes('/history/'))
      const newHistory = history.length - beforeHistory
      check(row.status === 'succeeded' && newHistory >= 1, `凭旧受理号取回产物（status=${row.status}/history=${newHistory}）`)
      check(newPosts === 0 && history.slice(beforeHistory).every((w) => w.host === 'probe-comfy.local'), `续跑只向轴命中的那家查询、零重新提交（新增 POST=${newPosts}）`)

      // —— T8 重启恢复：processing 行按当前轴核验 ——
      await setSettings({ image: { provider: 'openai_image', model: 'gpt-image-2' } })
      const nodeRec = await mkNode({ genKind: 'image', prompt: '恢复期漂移探针猫' })
      const tRec = (await db.insert(genTasks).values({ projectId: pid, canvasNodeId: nodeRec, kind: 'image', provider: 'comfyui_image', model: 'probe-model', prompt: '恢复期漂移探针猫', params: liveComfyParams, taskId: 'comfy-recover-1', status: 'processing', attempts: 1, createdAt: T0, updatedAt: T0 }).returning())[0]!
      const { recoverCanvasTasks } = await import('../src/services/creation/gen')
      const beforeRec = submitCount(/\/(prompt|images\/generations)$/)
      const rec = await recoverCanvasTasks()
      await waitTerminal(tRec.id)
      const recRow = await taskRow(tRec.id)
      check(rec.failed >= 1 && recRow.status === 'failed' && String(recRow.errorMsg ?? '').includes('端点/型号已变更'), `恢复期按设置轴核验出漂移并直接 failed（failed=${rec.failed}/status=${recRow.status}）`)
      check(submitCount(/\/(prompt|images\/generations)$/) === beforeRec, '恢复期端点漂移不重新入队、零新请求')
      // 阳性对照：轴回到原实例即放行续跑（同一条恢复链，只差设置轴）
      await setSettings({})
      const nodeRecOk = await mkNode({ genKind: 'image', prompt: '恢复期匹配探针猫' })
      const tRecOk = (await db.insert(genTasks).values({ projectId: pid, canvasNodeId: nodeRecOk, kind: 'image', provider: 'comfyui_image', model: 'probe-model', prompt: '恢复期匹配探针猫', params: liveComfyParams, taskId: 'comfy-recover-2', status: 'processing', attempts: 1, createdAt: T0, updatedAt: T0 }).returning())[0]!
      const beforeOk = submitCount(/\/(prompt|images\/generations)$/)
      const recOk = await recoverCanvasTasks()
      await waitTerminal(tRecOk.id)
      const okRow = await taskRow(tRecOk.id)
      check((recOk.resumed + recOk.requeued >= 1 || okRow.status === 'succeeded') && okRow.status === 'succeeded', `轴未变时恢复入队并取回（resumed=${recOk.resumed}/requeued=${recOk.requeued}/status=${okRow.status}）`)
      check(submitCount(/\/(prompt|images\/generations)$/) === beforeOk, '对照轮仍零新提交（凭受理号取回，不重复付费）')
      await setSettings({})

      // —— 负例：轴上写一家不存在的供应商 → 显式失败，不静默回落 ——
      await setSettings({ image: { provider: 'no_such_image' } })
      const n8 = await mkNode({ genKind: 'image', prompt: '未登记供应商探针猫' })
      const beforeNoSuch = submitCount(/\/(prompt|images\/generations)$/)
      r = await jreq('POST', `/api/v1/nodes/${n8}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      row = await taskRow(taskId)
      check(row.status === 'failed' && String(row.errorMsg ?? '').includes('未配置'), `轴指到未登记的族时失败留痕（实得 ${String(row.errorMsg ?? '').slice(0, 40)}）`)
      check(submitCount(/\/(prompt|images\/generations)$/) === beforeNoSuch, '指到未登记的族时零图像提交（不会静默回落到默认实例付费）')
      await setSettings({})
      const n9 = await mkNode({ genKind: 'image', prompt: '清轴后回到默认' })
      r = await jreq('POST', `/api/v1/nodes/${n9}/run`)
      taskId = r.body.taskId as number
      await waitTerminal(taskId)
      check((await taskRow(taskId))?.status === 'succeeded' && imageHost() === 'probe-comfy.local', '清轴后行为与整改前逐字一致（默认择优不变，本次不改无配置形态）')
      check((await taskRow(n9))?.status === 'succeeded' && imageHost() === 'probe-comfy.local', '清轴后行为与整改前逐字一致（默认择优不变，本次不改无配置形态）')
    } finally {
      globalThis.fetch = realFetch
    }
  }

  await runSections({
    log,
    title: '画布端点择优设置轴',
    checker,
    sections: SECTIONS,
    runners,
    cleanup: () => {
      try {
        sqlite.close()
      } catch {
        /* 句柄已由 libsql 持有 */
      }
      try {
        envCleanup()
      } catch {
        console.log(`临时目录未完全清理（Windows libsql 句柄；下次运行自动清理）: ${TMP}`)
      }
    },
  })
}

void main()
