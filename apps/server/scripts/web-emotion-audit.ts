/**
 * 项目级配音情绪映射入口（项目详情「创作」分区）的界面判据（由 probe-web-logic 调用，本身不是探针）。
 *
 * 要拦的改坏：
 * - 项目层映射写错成整体替换 settings.audio，顺手抹掉同块的 provider / voice / speed 兄弟键；
 * - 留空保存没有删掉项目覆盖（用户以为清除了，实际旧映射仍在生效）；
 * - 输入校验比服务端松（数组 / 非字符串值写进去，被服务端 400 挡下或落库后读侧静默忽略）；
 * - 面板绕过共用保存出口，或没有真实可点的保存入口。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

type ParseResult = { ok: true; map: Record<string, string> | null } | { ok: false; error: string }

interface EmotionMapModule {
  PROJECT_EMOTION_MAP_KEY: string
  parseEmotionMapText: (raw: string) => ParseResult
  readProjectEmotionMap: (settings: Record<string, unknown> | null | undefined) => Record<string, string> | null
  applyProjectEmotionMap: (settings: Record<string, unknown>, map: Record<string, string> | null) => void
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')

export function makeEmotionSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = load<EmotionMapModule>('lib/emotion-map.ts')
    const parse = mod.parseEmotionMapText

    // 解析：留空 = 清除项目覆盖；合法对象去空白后落地；非法形态给出可读原因
    const empty = parse('   ')
    check(empty.ok && empty.map === null, '留空输入 → 清除项目覆盖（map=null）')
    const parsed = parse('{" 开心 ":" happy ","难过":"sad"}')
    check(parsed.ok && parsed.map?.['开心'] === 'happy' && parsed.map?.['难过'] === 'sad', '合法 JSON → 键值去空白后成映射')
    const emptyObj = parse('{}')
    check(emptyObj.ok && emptyObj.map === null, '空对象 → 等同于未设覆盖')
    const badJson = parse('{开心:happy}')
    check(!badJson.ok && badJson.error.includes('JSON'), 'JSON 语法错误 → 拒绝并点明 JSON')
    for (const raw of ['["开心"]', '"开心"', '1', 'null']) {
      const r = parse(raw)
      check(!r.ok, `非对象输入 ${raw} → 拒绝`)
    }
    const badVal = parse('{"开心":1}')
    check(!badVal.ok && badVal.error.includes('开心'), '非字符串值 → 拒绝并点名该基调词')
    const blankVal = parse('{"开心":""}')
    check(!blankVal.ok, '空字符串值 → 拒绝')
    const blankKey = parse('{"":"happy"}')
    check(!blankKey.ok, '空基调词键 → 拒绝')

    // 读侧：只认 audio.emotion_map 纯对象里的字符串值项；缺失 / 损坏一律视作未设覆盖
    check(mod.readProjectEmotionMap(null) === null && mod.readProjectEmotionMap({}) === null, 'settings 缺失 / 无 audio → 未设覆盖')
    check(mod.readProjectEmotionMap({ audio: 'x' }) === null && mod.readProjectEmotionMap({ audio: { emotion_map: ['x'] } }) === null, 'audio / emotion_map 非对象 → 未设覆盖')
    check(mod.readProjectEmotionMap({ audio: { emotion_map: {} } }) === null, '空映射 → 未设覆盖')
    const read = mod.readProjectEmotionMap({ audio: { emotion_map: { 开心: 'happy', 坏: 1 } } })
    check(read !== null && read['开心'] === 'happy' && !('坏' in read), '读侧保留字符串值项、跳过脏值')

    // 写侧：只动 audio.emotion_map，同块兄弟键原样保留；清除覆盖时删键不删兄弟
    const keep: Record<string, unknown> = {
      brand: { name: 'x' },
      audio: { voice: 'Cherry', speed: 1.1 },
    }
    mod.applyProjectEmotionMap(keep, { 开心: 'happy' })
    const a1 = keep['audio'] as Record<string, unknown>
    check(JSON.stringify(a1['emotion_map']) === JSON.stringify({ 开心: 'happy' }), '写入 map 落到 settings.audio.emotion_map')
    check(a1['voice'] === 'Cherry' && a1['speed'] === 1.1, '写映射保留同块 voice / speed 兄弟键')
    check((keep['brand'] as Record<string, unknown>)['name'] === 'x', '写映射不动其它 settings 分组')
    mod.applyProjectEmotionMap(keep, null)
    const a2 = keep['audio'] as Record<string, unknown>
    check(!('emotion_map' in a2) && a2['voice'] === 'Cherry', '清除覆盖只删 emotion_map，兄弟键仍在')

    const only: Record<string, unknown> = { audio: { emotion_map: { 开心: 'happy' } } }
    mod.applyProjectEmotionMap(only, null)
    check(!('audio' in only), 'audio 块只剩映射时清除后连同 audio 键一起删掉')

    const fresh: Record<string, unknown> = {}
    mod.applyProjectEmotionMap(fresh, { 难过: 'sad' })
    const a3 = fresh['audio'] as Record<string, unknown>
    check(!!a3 && JSON.stringify(a3['emotion_map']) === JSON.stringify({ 难过: 'sad' }), '无 audio 块时新建 audio.emotion_map')

    // 面板接线：创作面板随「配置项迁到独立设置页」搬进项目设置页，判据跟着搬到真实载体上
    const panelRaw = readWeb(join('views', 'project-settings', 'CreationPanel.vue'))
    const panel = lexSource(panelRaw).code
    check(panel.includes("from '../../lib/emotion-map'"), '创作面板从共用模块取情绪映射读写（不在组件里另写一份）')
    check(!panel.includes('emotion_map'), '创作面板不出现裸键名（键名只在共用模块声明）')
    check(/readProjectEmotionMap\(ps\)/.test(panel), '加载时从项目设置读回项目级映射')
    check(/const parsed = parseEmotionMapText\(emotionMapText\.value\)/.test(panel) && /if \(!parsed\.ok\)/.test(panel), '提交前先检解析结果，非法输入不落写请求')
    check(/function saveEmotionMap\(\)[\s\S]{0,1500}persistSettings\(\s*\(settings\)\s*=>\s*\{\s*applyProjectEmotionMap\(\s*settings,\s*parsed\.map\s*\)/.test(panel), '保存走面板共用同步出口，且只经 applyProjectEmotionMap 落到 settings.audio')
    check(/@click="saveEmotionMap"/.test(panelRaw) && /v-model="emotionMapText"/.test(panelRaw), '界面有真实可点的保存入口与输入绑定')
  }
}
