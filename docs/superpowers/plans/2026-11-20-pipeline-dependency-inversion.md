# 整改② 第一阶段：依赖方向闸 + 错放归位 + 注册表反转 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让通用流水线基座不再直接依赖画布产品链，并把「只服务单一产品链的 action」与「被错放进产品目录的通用工具」各归其位，用探针把依赖方向机械钉住。

**Architecture:** 三件事。①先立一道常红依赖方向闸（红灯先写，存量归零后转绿）。②把五处「通用能力被错放进产品目录」的纯函数/原语搬到中立位置，行为零变更。③把注册表从「基座直接 import 全部实现」反转为「基座持有注册机制，产品在组合根注册自己的 action」，使 `dialogue_subtitle`/`strict_tts` 这两个只被 `easy-dialogue.yaml` 使用的 action 迁出基座。

**Tech Stack:** TypeScript + tsx（`node --import tsx`）、Hono、drizzle-orm/libsql、探针脚本（`apps/server/scripts/probe-*.ts`，由 `run-probes.ts` 自动发现）。

**Spec:** 本计划源自会话内架构评审的四项确认发现，其中本阶段处理「依赖倒置被破坏」一条。评审证据：`apps/server/src/pipeline/context.ts:9`、8 个 pipeline 文件反向 import `services/creation*`、`workspace/templates/easy-dialogue.yaml` 是 `dialogue_subtitle`/`strict_tts` 的唯一消费者。

## Global Constraints

- 注释必须自解释，禁止外部编号指针（§节号 / M里程碑 / P阶段 / E单元 / Task号 / 切片号 / 期号）。确需保留编号时该行加 `pointer-ok` 并写明理由。门禁：`pnpm check:comments`。
- 单文件 ≤800 行（`probe-m26.ts` 的 split-audit 常红约束，覆盖 `scripts` + `server/src` + `web/src`）。
- 提交前必跑：`pnpm check:comments` 与 `pnpm -r typecheck`。
- 临时脚本与审计输出一律放 `.superpowers/tmp-audit/`，收尾删除。
- 文档写 `docs/`，里程碑记录写 `docs/records/`。
- **行为零变更红线**：本阶段全部是位置迁移与注册机制反转，不得改变任何 action 的执行语义、ffmpeg argv、产物形状。既有 85 枚探针是回归判据。
- **失败归因基线**：`pnpm ci:check` 在本计划开始前已是红的——`apps/web/src/views/easy-create/CreationPlanCard.vue`(828 行) 与 `CreationReview.vue`(818 行) 超 800 红线，触发 `probe-m26` split-audit 失败。该失败属继承红灯，不在本阶段范围内（前端改动需单独授权）。本阶段验收一律以「相对基线零新增失败」为准，且必须先记录基线失败清单。
- 不代用户提交 git。每个 Task 末尾的 commit 步骤是**交付给用户的命令**，由用户执行；执行者只做到「改动落盘 + 验证通过 + 给出命令」。

## 范围边界（明确不做）

本阶段**不处理** `services/creation-chat` 的反向依赖。取证结论：`ai_image`/`ai_video`/`ffmpeg_merge`/`subtitle` 对 `recipe.plan` 有 24 处字段访问，另读 `recipe.estimatedDialogue/endpoints/asr/videoMode/requestDurations/refs`——它们实质是轻松创作执行器本体。真修需要「按链分派实现」（action key 不变，产品侧在组合根注册 easy 链实现），属行为承载型重构，必须在第一阶段落地后单独出计划。

因此本阶段的闸只钉两条已能归零的规则，第二阶段再扩展到 `creation-chat`。**不设手工豁免清单**（那正是本项目已拆掉的第二真源反模式）。

---

### Task 1: 记录回归基线 + 立依赖方向闸（红灯）

**Files:**
- Create: `apps/server/scripts/probe-arch.ts`
- Create: `.superpowers/tmp-audit/baseline-red.txt`（临时，收尾删）
- Modify: `apps/server/scripts/probe-m26.ts:252`（把新探针纳入基建脚本自身 ≤800 行自检清单）

**Interfaces:**
- Consumes: `probe-lib` 的 `REPO_ROOT, isolatedEnv, makeChecker, runSections, type Checker`
- Produces: `probe-arch.ts` 暴露 `collectSubstrateViolations(serverSrcDir: string): Violation[]`，其中 `Violation = { file: string; line: number; specifier: string }`。第二阶段扩展规则时复用此函数。

- [ ] **Step 1: 记录继承红灯基线**

Run:
```bash
cd D:/work/AI/Agent/agencys-content-studio/apps/server
npx tsx scripts/run-probes.ts --only=m26 > ../../.superpowers/tmp-audit/baseline-red.txt 2>&1
echo "exit=$?" >> ../../.superpowers/tmp-audit/baseline-red.txt
```
Expected: 退出码 1，输出含 `split-audit 红线存量归零` 的 FAIL，点名 `CreationPlanCard.vue` 与 `CreationReview.vue`。这份文件是后续「零新增失败」的对账依据。

- [ ] **Step 2: 写失败测试（依赖方向闸）**

Create `apps/server/scripts/probe-arch.ts`:

```ts
/**
 * 架构结构闸——手动执行：
 *   cd apps/server && npx tsx scripts/probe-arch.ts
 *
 * 钉住两条结构规则（不是代码卫生，是依赖方向与职责归属）：
 *   规则一 通用基座不得反向依赖画布产品链：src/pipeline/** 不得 import services/creation/。
 *          基座是被全部产品链复用的执行substrate，一旦它 import 某个产品的目录，
 *          「模板 + 可插拔 action」的扩展点就名存实亡——新增体裁必须改核心文件。
 *   规则二 只服务单一产品链的 action 不得住在基座里：若某 action 的全部消费者模板
 *          都是 conversationOnly（产品专属可见性），它的实现必须归产品所有，
 *          由组合根注册进基座注册表，而不是被基座直接 import。
 *
 * 两条规则都不维护手工豁免清单：违规集合由扫描算出，期望值是空集。
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT, isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('arch')

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const PIPELINE_DIR = join(SERVER_SRC, 'pipeline')
const TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')

export interface Violation { file: string; line: number; specifier: string }

function walkTs(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walkTs(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** 规则一：基座 → 画布产品链的 import（含 type-only import，类型依赖同样是方向依赖） */
export function collectSubstrateViolations(serverSrcDir: string): Violation[] {
  const out: Violation[] = []
  const dir = join(serverSrcDir, 'pipeline')
  for (const abs of walkTs(dir)) {
    const rel = relative(serverSrcDir, abs).replace(/\\/g, '/')
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
    lines.forEach((text, i) => {
      const m = /from\s+'([^']*services\/creation\/[^']*)'/.exec(text)
      if (m) out.push({ file: rel, line: i + 1, specifier: m[1]! })
    })
  }
  return out
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-arch')
  const checker: Checker = makeChecker(log)
  const { check } = checker

  const runners: Record<string, () => Promise<void>> = {
    'dependency-direction': async () => {
      const v = collectSubstrateViolations(SERVER_SRC)
      for (const x of v) log.error(`基座反向依赖画布产品链：${x.file}:${x.line} → ${x.specifier}`)
      check(v.length === 0, `src/pipeline 不得 import services/creation/（当前 ${v.length} 处）`)
    },

    'product-action-ownership': async () => {
      const { templateFlags } = await import('../src/pipeline/loader')
      // action → 消费者模板集合（从出厂 YAML 的 action 字段算出，不维护第二份清单）
      const consumers = new Map<string, string[]>()
      for (const f of readdirSync(TEMPLATES_DIR).filter((x) => /\.ya?ml$/.test(x))) {
        const key = f.replace(/\.ya?ml$/, '')
        const text = readFileSync(join(TEMPLATES_DIR, f), 'utf8')
        for (const m of text.matchAll(/^\s*-?\s*action:\s*([a-z_]+)\s*$/gm)) {
          const list = consumers.get(m[1]!) ?? []
          list.push(key)
          consumers.set(m[1]!, list)
        }
      }
      const misplaced: string[] = []
      for (const [action, keys] of consumers) {
        if (keys.length === 0) continue
        if (!keys.every((k) => templateFlags(k).conversationOnly)) continue
        // 全部消费者都是产品专属模板 → 实现必须归产品所有
        const inSubstrate = walkTs(join(PIPELINE_DIR, 'actions'))
          .some((abs) => new RegExp(`export\\s+(async\\s+)?function\\s+\\w+|export\\s+const\\s+\\w+`).test(readFileSync(abs, 'utf8'))
            && readFileSync(abs, 'utf8').includes(action))
        if (inSubstrate) misplaced.push(`${action}（消费者：${keys.join('/')}）`)
      }
      for (const x of misplaced) log.error(`产品专属 action 住在基座里：${x}`)
      check(misplaced.length === 0, `产品专属 action 必须归产品所有（当前 ${misplaced.length} 个）`)
    },
  }

  await runSections({ log, title: 'ARCH', checker, sections: ['dependency-direction', 'product-action-ownership'] as const, runners, cleanup })
}

void main()
```

- [ ] **Step 3: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts`
Expected: 退出码 1。`dependency-direction` FAIL 并点名 `pipeline/actions/subtitle.ts` → `services/creation/gen/subtitle`、`pipeline/actions/video-analyze.ts` → `services/creation/gen/frame`。`product-action-ownership` FAIL 点名 `dialogue_subtitle` 与 `strict_tts`。

**若一次就绿，说明扫描规则失效**：手工在 `src/pipeline/` 下临时加一行 `import { x } from '../services/creation/gen/frame'` 再跑，必须转红；验完删除该行。

- [ ] **Step 4: 把新探针纳入基建脚本自检**

Modify `apps/server/scripts/probe-m26.ts:252`，在数组里加 `'probe-arch.ts'`：
```ts
for (const f of ['probe-lib.ts', 'run-probes.ts', 'validate-templates.ts', 'probe-m26.ts', 'probe-arch.ts']) {
```

- [ ] **Step 5: 验证 typecheck 与注释门禁**

Run: `cd D:/work/AI/Agent/agencys-content-studio && pnpm -r typecheck && pnpm check:comments`
Expected: 两者退出 0。

- [ ] **Step 6: 交付 commit 命令（不代执行）**

```bash
git add apps/server/scripts/probe-arch.ts apps/server/scripts/probe-m26.ts
git commit -m "test(arch): 立依赖方向与产品 action 归属闸（红灯先写）"
```

---

### Task 2: hashJson 归位到中立模块

**Files:**
- Create: `apps/server/src/hash.ts`
- Modify: `apps/server/src/services/creation-chat/contract.ts:304-306`（删除定义）
- Modify: 19 处 import（下列精确清单）

**Interfaces:**
- Produces: `export function hashJson(value: unknown): string`（签名与实现逐字不变）
- Consumes: 无

**为什么这是错放而不是产品知识**：`hashJson` 是 `sha256(JSON.stringify(value))`，与轻松创作领域无关，却被 24 个文件跨 5 个域消费（pipeline / creation-chat / rework）。它住在产品契约模块里，导致基座为了一个通用哈希而 import 产品目录。

- [ ] **Step 1: 写失败测试**

在 `apps/server/scripts/probe-arch.ts` 的 `dependency-direction` runner 之前新增一个 runner `utility-ownership`，断言 `hashJson` 的定义点中立：

```ts
    'utility-ownership': async () => {
      const { hashJson } = await import('../src/hash')
      check(hashJson({ a: 1 }) === hashJson({ a: 1 }), 'hashJson 同值同哈希')
      check(hashJson({ a: 1 }) !== hashJson({ a: 2 }), 'hashJson 异值异哈希')
      check(/^[0-9a-f]{64}$/.test(hashJson(null)), 'hashJson 输出 64 位十六进制')
      const contract = readFileSync(join(SERVER_SRC, 'services/creation-chat/contract.ts'), 'utf8')
      check(!/export function hashJson/.test(contract), 'hashJson 定义点已迁出产品契约模块')
    },
```
并把 `'utility-ownership'` 加进 `sections` 数组。

- [ ] **Step 2: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=utility-ownership`
Expected: FAIL，`Cannot find module '../src/hash'`。

- [ ] **Step 3: 创建中立模块**

Create `apps/server/src/hash.ts`:
```ts
import { createHash } from 'node:crypto'

/** 结构化内容的稳定指纹：JSON 序列化后取 sha256。用于批准冻结、幂等去重与篡改核验。 */
export function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
```

- [ ] **Step 4: 删除产品模块里的定义并改全部消费点**

从 `contract.ts` 删除 `export function hashJson` 三行；若 `createHash` 在该文件已无其它使用，一并删除其 import。

按下表改 import（路径相对各文件自身位置）：

| 文件 | 新 import |
|---|---|
| `pipeline/actions/dialogue-subtitle.ts:9` | `import { hashJson } from '../../hash'` |
| `pipeline/actions/ffmpeg-merge/index.ts:34` | `import { hashJson } from '../../../hash'` |
| `services/creation-chat/agent/normalize.ts:7` | 从 `'../contract'` 的 import 中移除 `hashJson`，另加 `import { hashJson } from '../../../hash'` |
| `services/creation-chat/dialogue-cache.ts:7` | `import { hashJson } from '../../hash'` |
| `services/creation-chat/dialogue-media.ts:6` | 移除 `hashJson`，保留 `type CreationPlan`；另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/dialogue.ts:2` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/execution.ts:15` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/music-bind.ts:4` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/planning.ts:16` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/preflight.ts:12` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/recipe.ts:9` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/ref-bind.ts:4` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/creation-chat/route-execution.ts:22` | 移除 `hashJson`，另加 `import { hashJson } from '../../hash'` |
| `services/rework/baseline.ts:28` | `import { hashJson } from '../../hash'` |
| `services/rework/capability.ts:27` | `import { hashJson } from '../../hash'` |
| `services/rework/compose-input-apply.ts:23` | `import { hashJson } from '../../hash'` |
| `services/rework/compose-input-preview.ts:16` | `import { hashJson } from '../../hash'` |
| `services/rework/parse.ts:19` | `import { hashJson } from '../../hash'` |
| `services/rework/preview.ts:12` | `import { hashJson } from '../../hash'` |

改完必须反向 grep 收口，确认无残留：
```bash
grep -rn "hashJson" apps/server/src apps/server/scripts --include='*.ts' | grep "creation-chat/contract\|from './contract'\|from '../contract'"
```
Expected: 无输出。探针脚本若也从 contract 取 `hashJson`，一并改。

- [ ] **Step 5: 运行验证**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=utility-ownership && cd ../.. && pnpm -r typecheck`
Expected: utility-ownership 全 PASS；typecheck 退出 0。

- [ ] **Step 6: 交付 commit 命令**

```bash
git add apps/server/src/hash.ts apps/server/src/services/creation-chat/contract.ts apps/server/src/pipeline/actions/dialogue-subtitle.ts apps/server/src/pipeline/actions/ffmpeg-merge/index.ts apps/server/src/services/rework apps/server/src/services/creation-chat apps/server/scripts/probe-arch.ts
git commit -m "refactor(hash): 通用内容指纹迁出产品契约模块，行为零变更"
```

---

### Task 3: 供应商错误格式化与端点钉归位

**Files:**
- Create: `apps/server/src/services/provider-error.ts`
- Create: `apps/server/src/services/endpoint-pin.ts`
- Modify: `apps/server/src/services/creation-chat/recipe.ts:181-184`（删 `pinOf`）、`:276-287`（删 `mediaFailure`）
- Modify: `apps/server/src/pipeline/actions/ai-image.ts:19`、`ai-video.ts:22`、`strict-tts.ts:5`

**Interfaces:**
- Produces:
  - `export function mediaFailure(error: unknown, pinned: boolean): string`
  - `export interface EndpointPin { configId: number; configHash: string }`
  - `export function pinOf(settings?: Record<string, unknown>): EndpointPin | undefined`
- Consumes: `provider-error.ts` 需要 `recipe.ts` 现有的 `providerErrorDetail`、`billingFailure`、`BILLING_FAILURE` 三个内部符号——**必须一并迁出**，否则新模块反过来 import 产品目录，闸仍红。

- [ ] **Step 1: 取证内部依赖**

Run:
```bash
grep -n "providerErrorDetail\|billingFailure\|BILLING_FAILURE\|EndpointPin" apps/server/src/services/creation-chat/recipe.ts
grep -rn "providerErrorDetail\|billingFailure\|BILLING_FAILURE\|EndpointPin" apps/server/src --include='*.ts' | grep -v "creation-chat/recipe.ts"
```
Expected: 列出这三个符号的定义行与全部外部消费者。把定义行与消费者清单抄进本步骤的执行记录——Step 3 的迁移范围以此为准，不得凭记忆。

- [ ] **Step 2: 写失败测试**

在 `probe-arch.ts` 新增 runner `provider-error-ownership`：
```ts
    'provider-error-ownership': async () => {
      const { mediaFailure } = await import('../src/services/provider-error')
      const { pinOf } = await import('../src/services/endpoint-pin')
      check(mediaFailure(new Error('boom'), false) === 'boom', '未钉配置时原样返回错误文本')
      check(mediaFailure(new Error('HTTP 402: insufficient balance'), true).includes('402'), '钉配置时保留 HTTP 状态码')
      check(pinOf(undefined) === undefined, '无 settings → 无端点钉')
      check(pinOf({ configId: 7, configHash: 'abc' })?.configId === 7, '端点钉取 configId')
      check(pinOf({ configId: 7 })?.configHash === '', '缺 configHash 回落空串')
      check(pinOf({ configId: 'x' }) === undefined, 'configId 非 number → 无端点钉')
      const recipe = readFileSync(join(SERVER_SRC, 'services/creation-chat/recipe.ts'), 'utf8')
      check(!/export function mediaFailure/.test(recipe), 'mediaFailure 定义点已迁出产品 recipe')
      check(!/export function pinOf/.test(recipe), 'pinOf 定义点已迁出产品 recipe')
    },
```
加进 `sections`。

- [ ] **Step 3: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=provider-error-ownership`
Expected: FAIL，模块不存在。

- [ ] **Step 4: 迁移实现**

把 Step 1 取证到的 `mediaFailure`、`providerErrorDetail`、`billingFailure`、`BILLING_FAILURE` 四个符号的**完整定义逐字搬**到 `apps/server/src/services/provider-error.ts`；把 `pinOf` 与 `EndpointPin` 逐字搬到 `apps/server/src/services/endpoint-pin.ts`。从 `recipe.ts` 删除这些定义，并按需从新模块 import（`recipe.ts` 自身仍消费 `mediaFailure`）。

三个基座消费点改为：
- `pipeline/actions/ai-image.ts:19`：从 `'../../services/creation-chat/recipe'` 的 import 中移除 `pinOf`、`mediaFailure`（保留 `recipeOf`、`recipeRefImageIds`），另加两行从中立模块 import。
- `pipeline/actions/ai-video.ts:22`：同上（保留 `recipeOf`、`recipeFirstFrameId`、`isCreationTemplate`）。
- `pipeline/actions/strict-tts.ts:5`：移除 `mediaFailure`（保留 `recipeOf`），另加中立 import。

反向 grep 收口：
```bash
grep -rn "mediaFailure\|pinOf\|EndpointPin" apps/server/src apps/server/scripts --include='*.ts' | grep "creation-chat/recipe"
```
Expected: 只剩 `recipe.ts` 自身从新模块 import 的那一行，无其它文件从 recipe 取这些符号。

- [ ] **Step 5: 运行验证**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=provider-error-ownership && npx tsx scripts/probe-m44.ts && cd ../.. && pnpm -r typecheck`
Expected: 新 runner 全 PASS；`probe-m44`（消费 `mediaFailure` 与 recipe 的媒体探针）相对基线零新增失败；typecheck 退出 0。

- [ ] **Step 6: 交付 commit 命令**

```bash
git add apps/server/src/services/provider-error.ts apps/server/src/services/endpoint-pin.ts apps/server/src/services/creation-chat/recipe.ts apps/server/src/pipeline/actions/ai-image.ts apps/server/src/pipeline/actions/ai-video.ts apps/server/src/pipeline/actions/strict-tts.ts apps/server/scripts/probe-arch.ts
git commit -m "refactor(provider): 供应商错误格式化与端点钉迁出产品 recipe，行为零变更"
```

---

### Task 4: SRT 工具族归位

**Files:**
- Create: `apps/server/src/services/subtitle/srt.ts`
- Modify: `apps/server/src/services/creation/gen/subtitle.ts`（删除迁出的导出）
- Modify: `apps/server/src/pipeline/actions/subtitle.ts:6`
- Modify: `apps/server/scripts/probe-m24.ts`（消费 `buildBilingualSrt`）

**Interfaces:**
- Produces（签名逐字不变）：
  - `export interface SubtitleSegment`、`export interface SrtCue`、`export interface BilingualSeg`
  - `export function buildSegmentSrt(segs: SubtitleSegment[]): string | null`
  - `export function buildBilingualSrt(segs: BilingualSeg[], dstMap: Map<string, string>, mode: 'both' | 'merged'): { bilingual: string | null; target: string | null }`
  - `export function parseSrtCues(srt: string): SrtCue[]`
  - `export function retimeSrtCues(cues: SrtCue[], segs: Array<{ startSec: number; segDur: number }>): string | null`
- Consumes: 内部私有符号 `renderSrt`、`round3`、`SRT_TIME_RE`、`srtTsToSec` —— 必须一并迁出。

**为什么整族迁而不是只迁 `buildBilingualSrt`**：这七个导出共享同一套 cue 结构与时间戳解析私有件，只迁一个会让新模块反向 import 画布目录，闸仍红。

- [ ] **Step 1: 取证整族边界**

Run:
```bash
grep -n "^export\|^function\|^const\|^interface" apps/server/src/services/creation/gen/subtitle.ts
grep -rn "creation/gen/subtitle" apps/server/src apps/server/scripts --include='*.ts'
```
Expected: 列出全部导出与私有件、以及全部外部消费者。迁移范围 = 七个导出 + 它们传递依赖的私有件；画布专属逻辑（若有）留在原文件。

- [ ] **Step 2: 写失败测试**

在 `probe-arch.ts` 新增 runner `srt-ownership`：
```ts
    'srt-ownership': async () => {
      const { buildBilingualSrt, parseSrtCues, buildSegmentSrt } = await import('../src/services/subtitle/srt')
      const segs = [{ id: 'a', text: '你好', startMs: 0, endMs: 1000 }]
      const both = buildBilingualSrt(segs, new Map([['a', 'Hello']]), 'both')
      check(both.bilingual?.includes('你好') === true && both.bilingual?.includes('Hello') === true, '双语 cue 含原文与译文')
      check(both.target?.includes('Hello') === true && both.target?.includes('你好') === false, '纯目标语轨不含原文')
      check(buildBilingualSrt(segs, new Map(), 'merged').target === null, 'merged 档不产出纯目标语轨')
      check(buildBilingualSrt([], new Map(), 'both').bilingual === null, '空段列表 → 双 null')
      check(buildBilingualSrt(segs, new Map(), 'both').bilingual === buildSegmentSrt([{ text: '你好', startSec: 0, endSec: 1 }]), '无译文时双语轨回落原文')
      const cues = parseSrtCues('1\n00:00:00,000 --> 00:00:01,000\n你好\n')
      check(cues.length === 1 && cues[0]!.text === '你好', 'SRT 解析出单 cue')
      const old = readFileSync(join(SERVER_SRC, 'services/creation/gen/subtitle.ts'), 'utf8')
      check(!/export function buildBilingualSrt/.test(old), 'buildBilingualSrt 定义点已迁出画布目录')
    },
```
加进 `sections`。**注意**：`buildSegmentSrt` 的入参形状必须按 Step 1 取证到的 `SubtitleSegment` 真实字段写，不得凭此处示例假定；若字段名不同，以真实定义为准修正本断言。

- [ ] **Step 3: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=srt-ownership`
Expected: FAIL，模块不存在。

- [ ] **Step 4: 迁移**

按 Step 1 的边界把整族逐字搬到 `apps/server/src/services/subtitle/srt.ts`。原文件若还有画布专属导出则保留并改为从新模块 import；若整文件都是通用件则删除该文件，并更新 `services/creation/gen/index.ts` 的再导出。

消费点改路径：`pipeline/actions/subtitle.ts:6` → `'../../services/subtitle/srt'`；`probe-m24.ts` 同步改。

反向 grep 收口：
```bash
grep -rn "creation/gen/subtitle" apps/server/src apps/server/scripts --include='*.ts'
```
Expected: 无输出（或只剩画布内部对保留部分的引用）。

- [ ] **Step 5: 运行验证**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=srt-ownership && npx tsx scripts/probe-m24.ts && cd ../.. && pnpm -r typecheck`
Expected: 新 runner 全 PASS；`probe-m24` 相对基线零新增失败；typecheck 退出 0。

- [ ] **Step 6: 交付 commit 命令**

```bash
git add apps/server/src/services/subtitle apps/server/src/services/creation/gen apps/server/src/pipeline/actions/subtitle.ts apps/server/scripts/probe-m24.ts apps/server/scripts/probe-arch.ts
git commit -m "refactor(subtitle): SRT 工具族迁出画布产品目录，行为零变更"
```

---

### Task 5: 抽帧原语归位

**Files:**
- Create: `apps/server/src/services/ffmpeg/frame.ts`
- Modify: `apps/server/src/services/creation/gen/frame.ts:74-162`（迁出原语簇）
- Modify: `apps/server/src/services/creation/gen/index.ts`（再导出路径）
- Modify: `apps/server/src/pipeline/actions/video-analyze.ts:7`

**Interfaces:**
- Produces:
  - `export const FRAME_SEEK_BACKOFFS = [0, 0.1, 0.3, 0.7, 1.5]`
  - `export async function extractVideoFrame(srcAbs: string, outAbs: string, timeSec: number, scaleWidth?: number): Promise<void>`
- Consumes: 私有件 `FrameExtractError`（class，含 `retryable`）、`runFrameExtractOnce`、模块级 `log`、`resolveFfmpeg` —— 必须一并迁出或改为从中立模块取。

**为什么是原语簇而不是单函数**：`extractVideoFrame` 的寻址降级语义由 `FRAME_SEEK_BACKOFFS` + `FrameExtractError.retryable` + `runFrameExtractOnce` 三者共同构成，拆开迁会改变降级行为，破零变更红线。

- [ ] **Step 1: 取证原语簇边界**

Run:
```bash
sed -n '1,20p;70,165p' apps/server/src/services/creation/gen/frame.ts
grep -rn "FRAME_SEEK_BACKOFFS\|extractVideoFrame\|creation/gen/frame" apps/server/src apps/server/scripts --include='*.ts'
```
Expected: 看清 `runFrameExtractOnce` 全文与 `FrameExtractError` 定义、以及全部消费者。画布专属的「从视频节点抽帧并建 asset 节点」逻辑（`frame.ts:164` 之后）留在原文件。

- [ ] **Step 2: 写失败测试**

在 `probe-arch.ts` 新增 runner `frame-ownership`（零付费、不触网；ffmpeg 缺失时按既有探针口径显式跳过而非静默计入通过）：
```ts
    'frame-ownership': async () => {
      const mod = await import('../src/services/ffmpeg/frame')
      check(JSON.stringify(mod.FRAME_SEEK_BACKOFFS) === JSON.stringify([0, 0.1, 0.3, 0.7, 1.5]), '寻址降级档位逐字不变')
      check(typeof mod.extractVideoFrame === 'function', '抽帧原语可从中立模块取得')
      const { resolveFfmpeg } = await import('../src/services/ffmpeg')
      if (!resolveFfmpeg()) {
        log.warn('本机无可用 ffmpeg：抽帧实跑断言跳过（不计入通过）')
      } else {
        const { mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs')
        const dir = join(REPO_ROOT, '.superpowers', 'tmp-audit', 'frame-probe')
        mkdirSync(dir, { recursive: true })
        const src = join(dir, 'src.mp4')
        const out = join(dir, 'out.jpg')
        const { spawnSync } = await import('node:child_process')
        const ffmpeg = resolveFfmpeg()!
        spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=64x64:rate=10', '-y', src], { encoding: 'utf8' })
        try {
          await mod.extractVideoFrame(src, out, 1.0)
          check(existsSync(out), '抽帧产出目标文件')
          // 超出末帧 PTS → 必须走寻址降级而不是抛错
          await mod.extractVideoFrame(src, out, 99)
          check(existsSync(out), '请求时刻无帧可取时降级成功而非抛错')
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      const old = readFileSync(join(SERVER_SRC, 'services/creation/gen/frame.ts'), 'utf8')
      check(!/export async function extractVideoFrame/.test(old), '抽帧原语定义点已迁出画布目录')
    },
```
加进 `sections`。

- [ ] **Step 3: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=frame-ownership`
Expected: FAIL，模块不存在。

- [ ] **Step 4: 迁移**

把原语簇逐字搬到 `apps/server/src/services/ffmpeg/frame.ts`，`log` 改为 `createLogger('ffmpeg-frame')`。`creation/gen/frame.ts` 保留画布专属逻辑并从新模块 import `extractVideoFrame`；`creation/gen/index.ts` 的再导出改指新模块。`pipeline/actions/video-analyze.ts:7` → `'../../services/ffmpeg/frame'`。

反向 grep 收口：
```bash
grep -rn "creation/gen/frame" apps/server/src/pipeline --include='*.ts'
```
Expected: 无输出。

- [ ] **Step 5: 运行验证**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=frame-ownership && cd ../.. && pnpm -r typecheck`
Expected: 新 runner 全 PASS（或 ffmpeg 缺失时显式跳过实跑断言）；typecheck 退出 0。

- [ ] **Step 6: 交付 commit 命令**

```bash
git add apps/server/src/services/ffmpeg/frame.ts apps/server/src/services/creation/gen/frame.ts apps/server/src/services/creation/gen/index.ts apps/server/src/pipeline/actions/video-analyze.ts apps/server/scripts/probe-arch.ts
git commit -m "refactor(ffmpeg): 抽帧原语簇迁出画布产品目录，降级语义逐字不变"
```

---

### Task 6: 注册表反转 + 产品专属 action 归位

**Files:**
- Create: `apps/server/src/pipeline/action-registry.ts`
- Create: `apps/server/src/services/creation-chat/actions/index.ts`
- Create: `apps/server/src/bootstrap-actions.ts`
- Move: `apps/server/src/pipeline/actions/dialogue-subtitle.ts` → `apps/server/src/services/creation-chat/actions/dialogue-subtitle.ts`
- Move: `apps/server/src/pipeline/actions/strict-tts.ts` → `apps/server/src/services/creation-chat/actions/strict-tts.ts`
- Modify: `apps/server/src/pipeline/actions/index.ts`
- Modify: `apps/server/src/index.ts`（组合根调用 bootstrap）
- Modify: `apps/server/scripts/validate-templates.ts`（校验前 bootstrap）
- Modify: `apps/server/scripts/probes/m44/recipe.ts:40`（取 getAction 前 bootstrap）

**Interfaces:**
- Produces:
  - `pipeline/action-registry.ts`：`export function registerAction(key: string, fn: ActionFn): void`、`export function getAction(key: string): ActionFn`、`export function listActionKeys(): string[]`
  - `bootstrap-actions.ts`：`export function bootstrapActions(): void`（幂等，重复调用不重复注册）
- Consumes: `ActionFn` 类型仍由 `pipeline/actions/index.ts` 导出（保持既有对外可导入名不变）

**关键约束（必须遵守，否则破既有门禁）**：
1. **action key 不得改**。`template_snapshot` 在 run 创建时冻结模板正文，存量 run 续跑仍按旧 key 取实现；改 key 会让存量 run 直接「未注册」。
2. **`loader.KNOWN_ACTIONS` 保持静态完整**。它是模板加载期校验的放行清单，被 `validate-templates.ts` 与 8 枚探针消费。`probe-m26` 的 split-audit 断言 `listActionKeys()` 与 `KNOWN_ACTIONS` **集合相等**——反转后该断言仍必须成立且仍有意义（一侧是声明清单、一侧是已注册实现），因此 `KNOWN_ACTIONS` 不得改成从 registry 派生，否则那道防漂移闸变成自证。
3. **校验器与探针必须先 bootstrap**。`validate-templates.ts` 直接 import `KNOWN_ACTIONS` 而不启动服务；若不 bootstrap，`easy-dialogue.yaml` 的 `dialogue_subtitle`/`strict_tts` 会被判「未注册」，把出厂模板校验打成红灯。

- [ ] **Step 1: 写失败测试**

在 `probe-arch.ts` 新增 runner `registry-inversion`：
```ts
    'registry-inversion': async () => {
      const { bootstrapActions } = await import('../src/bootstrap-actions')
      bootstrapActions()
      const { listActionKeys, getAction } = await import('../src/pipeline/action-registry')
      const { KNOWN_ACTIONS } = await import('../src/pipeline/loader')
      const reg = new Set(listActionKeys())
      const known = new Set<string>(KNOWN_ACTIONS)
      check([...reg].every((k) => known.has(k)) && [...known].every((k) => reg.has(k)),
        `bootstrap 后注册实现与声明清单集合相等（registry ${reg.size} / KNOWN ${known.size}）`)
      check(typeof getAction('dialogue_subtitle') === 'function', '产品专属 action 经组合根注册后可取得')
      check(typeof getAction('strict_tts') === 'function', '严格配音 action 经组合根注册后可取得')
      check(typeof getAction('ai_video') === 'function', '基座通用 action 仍可取得')
      let threw = false
      try { getAction('definitely_not_an_action') } catch { threw = true }
      check(threw, '未注册 key 仍抛错')
      const before = listActionKeys().length
      bootstrapActions()
      check(listActionKeys().length === before, 'bootstrap 幂等，重复调用不膨胀')
      const registrySrc = readFileSync(join(SERVER_SRC, 'pipeline/actions/index.ts'), 'utf8')
      check(!/services\/creation/.test(registrySrc), '基座注册表不再 import 任何产品目录')
    },
```
加进 `sections`。

- [ ] **Step 2: 运行确认红灯**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts --section=registry-inversion`
Expected: FAIL，`Cannot find module '../src/bootstrap-actions'`。

- [ ] **Step 3: 建中立注册表**

Create `apps/server/src/pipeline/action-registry.ts`:
```ts
import type { StepContext } from './context'
import type { StepResult } from './types'

export type ActionFn = (ctx: StepContext) => Promise<StepResult>

/** action 实现注册表。基座只持有注册机制与通用实现；产品专属实现由组合根注册，
 *  基座因此不 import 任何产品目录。key 是模板契约的一部分，注册后不得改名。 */
const registry = new Map<string, ActionFn>()

export function registerAction(key: string, fn: ActionFn): void {
  registry.set(key, fn)
}

export function getAction(key: string): ActionFn {
  const fn = registry.get(key)
  if (!fn) throw new Error(`action「${key}」未注册`)
  return fn
}

export function listActionKeys(): string[] {
  return [...registry.keys()]
}
```

- [ ] **Step 4: 基座注册表只注册通用 action**

Modify `apps/server/src/pipeline/actions/index.ts`：删除 `dialogueSubtitle`、`strictTts` 两个 import 与 registry 里的对应两行；把 `registry` 对象改为逐个 `registerAction(key, fn)` 调用；`getAction`/`listActionKeys`/`ActionFn`/`StepContext`/`StepResult` 改为从 `../action-registry` 再导出，保持既有对外可导入名不变。

- [ ] **Step 5: 迁走两个产品专属 action**

用 `git mv` 移动两个文件到 `apps/server/src/services/creation-chat/actions/`，然后修正其相对 import 深度（原 `../../services/x` → `../../x`；原 `../../db/x` → `../../../db/x`；原 `../types` → `../../../pipeline/types`；原 `../cancel` → `../../../pipeline/cancel`）。**逐个 import 核对，不得凭模式批量替换。**

Create `apps/server/src/services/creation-chat/actions/index.ts`:
```ts
import { registerAction } from '../../../pipeline/action-registry'
import { dialogueSubtitle } from './dialogue-subtitle'
import { strictTts } from './strict-tts'

/** 轻松创作专属 action：只被 conversationOnly 模板消费，实现归产品所有。 */
export function registerCreationChatActions(): void {
  registerAction('dialogue_subtitle', dialogueSubtitle)
  registerAction('strict_tts', strictTts)
}
```
（两个导出名以迁移后文件的真实导出为准；若原名不同，按真实名写。）

- [ ] **Step 6: 建组合根**

Create `apps/server/src/bootstrap-actions.ts`:
```ts
import './pipeline/actions'
import { registerCreationChatActions } from './services/creation-chat/actions'

let done = false

/** 组合根：把基座通用实现与产品专属实现装进同一张注册表。
 *  服务启动、模板校验器、以及任何直接取 action 的探针都必须先调用它。 */
export function bootstrapActions(): void {
  if (done) return
  registerCreationChatActions()
  done = true
}
```

- [ ] **Step 7: 三个入口接上 bootstrap**

- `apps/server/src/index.ts`：在 `import { engine, ... } from './pipeline/engine'` 之后加 `import { bootstrapActions } from './bootstrap-actions'`，并在启动序列最前（`initDb()` 之前）调用 `bootstrapActions()`。
- `apps/server/scripts/validate-templates.ts`：在 `main()` 开头调用 `bootstrapActions()`（import 放文件顶部）。
- `apps/server/scripts/probes/m44/recipe.ts:40`：在 `await import('../../../src/pipeline/actions')` 之前先 `const { bootstrapActions } = await import('../../../src/bootstrap-actions'); bootstrapActions()`。

- [ ] **Step 8: 运行验证（含既有防漂移闸）**

Run:
```bash
cd apps/server
npx tsx scripts/probe-arch.ts --section=registry-inversion
npx tsx scripts/probe-m26.ts --section=split-audit
npx tsx scripts/validate-templates.ts
npx tsx scripts/probe-m44.ts
cd ../.. && pnpm -r typecheck && pnpm check:comments
```
Expected:
- `registry-inversion` 全 PASS。
- `probe-m26` split-audit 的「registry 与 KNOWN_ACTIONS 集合相等」仍 PASS（**这道闸不得被削弱**）；该节其余 FAIL 只允许是继承的 `CreationPlanCard.vue`/`CreationReview.vue` 超线。
- `validate-templates.ts` 退出 0，`easy-dialogue` 不得报「action 未注册」。
- `probe-m44` 相对基线零新增失败。
- typecheck 与 check:comments 退出 0。

- [ ] **Step 9: 交付 commit 命令**

```bash
git add apps/server/src/pipeline/action-registry.ts apps/server/src/pipeline/actions/index.ts apps/server/src/services/creation-chat/actions apps/server/src/bootstrap-actions.ts apps/server/src/index.ts apps/server/scripts/validate-templates.ts apps/server/scripts/probes/m44/recipe.ts apps/server/scripts/probe-arch.ts
git commit -m "refactor(registry): 注册表反转，产品专属 action 归产品所有并由组合根注册"
```

---

### Task 7: 闸转绿 + 全量回归 + 落地记

**Files:**
- Modify: `apps/server/scripts/probe-arch.ts`（若前六个 Task 已使其全绿则无需改）
- Create: `docs/records/架构整改-依赖方向-落地记.md`
- Delete: `.superpowers/tmp-audit/baseline-red.txt`

**Interfaces:**
- Consumes: Task 1–6 的全部产出
- Produces: 一份说明「本阶段钉住了什么、没钉住什么、下一阶段要钉什么」的落地记

- [ ] **Step 1: 确认两条规则归零**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts`
Expected: 退出 0，全部 runner PASS。若仍红，按点名位置修到绿——**不得放宽判据或加豁免清单**。

- [ ] **Step 2: 变异验证（证明闸真的会红）**

临时在 `apps/server/src/pipeline/actions/subtitle.ts` 顶部加一行：
```ts
import { buildBilingualSrt as _probe } from '../../services/creation/gen/subtitle'
```
Run: `npx tsx scripts/probe-arch.ts --section=dependency-direction`
Expected: 转红并点名该行。验完**立即删除该行**，再跑一次确认回绿。

（若 Task 4 已把 `creation/gen/subtitle.ts` 整文件删除，则改用任一仍存在的 `services/creation/` 模块做变异，判据相同。）

- [ ] **Step 3: 全量回归并对账基线**

Run:
```bash
cd apps/server && npx tsx scripts/run-probes.ts > ../../.superpowers/tmp-audit/after.txt 2>&1; echo "exit=$?" >> ../../.superpowers/tmp-audit/after.txt
```
Expected: 失败集合 ⊆ Task 1 记录的基线失败集合。逐条比对 `baseline-red.txt` 与 `after.txt`，任何新增失败必须归因并修掉。**注意管道会吃掉退出码，故用 `; echo exit=$?` 单独记录。**

- [ ] **Step 4: 写落地记**

Create `docs/records/架构整改-依赖方向-落地记.md`，内容必须包含：
- 本阶段迁出的五处错放（各自旧位置 → 新位置 → 消费者数量）。
- 注册表反转后的依赖方向：基座持有注册机制，产品在组合根注册；`KNOWN_ACTIONS` 仍是静态声明清单，`probe-m26` 的集合相等闸未被削弱。
- **明确未解决**：`src/pipeline` 仍 import `services/creation-chat`（6 个文件），因为四个共享 action 实质是轻松创作执行器本体（`recipe.plan` 24 处字段访问）。下一阶段需按链分派实现，action key 保持不变以保存量 run 续跑语义。
- 继承红灯：两枚前端文件超 800 行，`ci:check` 在本阶段前后都红，归因与处置另行授权。
- 验证命令与实跑结果（不得写「全部接通」这类无断言支撑的话）。

- [ ] **Step 5: 清理临时文件**

Run: `rm -rf .superpowers/tmp-audit/baseline-red.txt .superpowers/tmp-audit/after.txt .superpowers/tmp-audit/frame-probe`
Expected: 本阶段产生的临时件全部清除。

- [ ] **Step 6: 交付 commit 命令**

```bash
git add docs/records/架构整改-依赖方向-落地记.md apps/server/scripts/probe-arch.ts
git commit -m "docs(arch): 依赖方向整改第一阶段落地记与闸转绿"
```

---

## 后续计划（不在本文件范围内，各自独立成计划）

| 顺序 | 整改 | 前置 | 关键设计叉路 |
|---|---|---|---|
| 2 | ② 第二阶段：共享 action 按链分派实现 | 本计划落地 | action key 不变（保存量 run 快照语义）；产品侧注册 easy 链实现；`recipe.plan` 的 24 处访问全部迁出基座 |
| 3 | ③ schema 单一真源 | 无（但与②第二阶段互斥文件集，需串行） | 4 处声明点 43 表 + 18 张手写 CREATE + 25 条启动 ALTER 收敛；**涉及真实数据不可逆，必须先备份并拍板路线**；`docs/records/db-migration-rebaseline-spec.md` 自称「已执行」但兜底仍在，需先查清当年方案 A 实际落了什么 |
| 4 | ④ 问题生命周期分层 | ③ | `quality_issues` 清空重建 vs 持久结论分层；收掉 `character_consistency_results` 旁路表；明确 5 套问题/返修载体的写入边界 |
| 5 | ① 画布链收归 run 聚合 | ②③ | 爆炸半径最大；两个同名 `buildComposeArgs` 归一；画布链从不创建 `pipelineRuns`，需决定是收归还是显式宣布为冻结子集 + 能力矩阵闸 |

## 自审记录

- **Spec 覆盖**：本阶段对应评审发现「依赖倒置被破坏」中**可零风险归零的部分**。`creation-chat` 反向依赖未覆盖，已在「范围边界」与 Task 7 落地记中显式登记为未解决，不假装收口。
- **占位符扫描**：Task 3/4/5 的迁移范围依赖执行时取证（Step 1），因为私有符号的完整边界必须读真实代码而非凭记忆——这些 Step 给出了精确命令与判据，不是 TBD。Task 4 Step 2 的 `buildSegmentSrt` 入参形状已显式标注「以真实定义为准修正」，避免执行者照抄错误字段名。
- **类型一致性**：`Violation`、`collectSubstrateViolations`、`registerAction`/`getAction`/`listActionKeys`、`bootstrapActions`、`EndpointPin`/`pinOf`、`mediaFailure`、`extractVideoFrame`/`FRAME_SEEK_BACKOFFS` 在各 Task 间签名一致。`ActionFn` 由 `pipeline/actions/index.ts` 再导出自 `action-registry.ts`，既有消费点（`engine.ts:17`）无需改动。
- **已识别的执行陷阱**：①`KNOWN_ACTIONS` 若改成从 registry 派生会让 `probe-m26` 防漂移闸变自证——明令禁止。②校验器与 m44 探针不 bootstrap 会把出厂模板打成红灯——已列为 Step 7 必做项。③`git mv` 后相对 import 深度必须逐个核对。④全量回归用管道会吃掉退出码——已用 `; echo exit=$?` 规避。