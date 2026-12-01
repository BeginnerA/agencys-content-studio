# 共享 action 按链分派（subtitle 切片）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让 `subtitle` 的通用字幕核心留在基座，轻松创作的严格批准方案对齐策略由产品侧按 easy 链注入，且所有严格媒体探针都走真实注册表分派。

**Architecture:** 基座导出中立的 `runSubtitle(ctx, strictPolicy?)`，只理解“严格模式必须提供语音时间轴策略”；产品侧 `strictSubtitle` 校验冻结 recipe，并调用 `strictVoicePlan` 生成 `lineId → timeline shift ms`。非严格 easy 字幕委托 default，route 字幕继续使用 default；action key、YAML 与存量模板快照不变。

**Tech Stack:** TypeScript、tsx、drizzle-orm/libsql、现有隔离数据库与 ffmpeg 探针。

**Spec:** `docs/superpowers/plans/2026-11-20-pipeline-dependency-inversion.md`、`docs/records/架构整改-依赖方向-落地记.md`、`docs/superpowers/plans/2026-11-30-action-chain-dispatch-tts.md`。

## Global Constraints

- 本轮只完成 #8 的 `subtitle` 切片；不迁移 `ai_image`、`ai_video`、`ffmpeg_merge`，不实施音效 A。
- 不新增依赖，不修改 action key、模板 YAML、`loader.KNOWN_ACTIONS` 或存量 `template_snapshot` 语义。
- 基座 `pipeline/**` 不得 import `services/creation-chat`；产品可以 import 基座。
- `strict_delivery=true` 在基座 default 实现中必须 fail-closed；只有 easy 产品实现能提供严格对齐策略。
- `strictVoicePlan` 暂留基座，其产品类型反向依赖是后续 `ffmpeg_merge` 切片的已知债务，不在本轮扩面处理。
- 当前第一切片改动尚未提交；本轮继续在其工作区上修改，不 commit、不 push、不 merge。
- 注释与探针文案自解释，禁止外部编号指针；`scripts`、`server/src`、`web/src` 单文件不超过 800 行。
- 临时审计产物只放 `.superpowers/tmp-audit/action-chain-subtitle/`，收尾删除；正式结论写入 `docs/records/架构整改-依赖方向-落地记.md`。

---

### Task 1: 写真实分派 RED 探针并迁移 subtitle 严格策略

**Files:**
- Modify: `apps/server/scripts/probe-action-dispatch.ts`
- Modify: `apps/server/scripts/probe-arch.ts`
- Modify: `apps/server/scripts/probe-m30.ts`
- Modify: `apps/server/scripts/probe-m31.ts`
- Modify: `apps/server/src/pipeline/actions/subtitle.ts`
- Create: `apps/server/src/services/creation-chat/actions/strict-subtitle.ts`
- Modify: `apps/server/src/services/creation-chat/actions/index.ts`

**Interfaces:**
- Consumes: `ActionChain`、`actionChainOf(run)`、`getAction(key, chain?)`、`registerChainAction`、`recipeOf(run)`、`strictVoicePlan(plan, voices, projectId)`。
- Produces: `SubtitleStrictPolicy { alignVoices(voices: Asset[]): Promise<Map<string, number>> }`、`runSubtitle(ctx, strictPolicy?)`、`strictSubtitle(ctx)`。
- Produces: 组合根注册 `registerChainAction('subtitle', 'easy', strictSubtitle)`。

- [x] **Step 1: 扩展 action-dispatch 的真实 bootstrap 身份断言**

在 `probe-action-dispatch.ts` 的 `engineDispatch` 子进程中新增：

```ts
const { subtitle } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/subtitle.ts'))})
const { strictSubtitle } = await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/strict-subtitle.ts'))})
console.log(JSON.stringify({
  defaultTts: getAction('tts') === tts,
  easyTts: getAction('tts', 'easy') === strictTts,
  defaultSubtitle: getAction('subtitle') === subtitle,
  easySubtitle: getAction('subtitle', 'easy') === strictSubtitle,
}))
```

同步扩展 `bootstrapIdentities` 类型与两条断言：

```ts
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.defaultSubtitle,
  '真实 bootstrapActions 注册 subtitle 默认实现',
)
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.easySubtitle,
  '真实 bootstrapActions 注册 subtitle/easy 严格实现',
)
```

- [x] **Step 2: 扩展架构闸并观察 RED**

在 `probe-arch.ts` 的 `invertedFiles` 加入 `'pipeline/actions/subtitle.ts'`，并新增产品实现存在性断言：

```ts
check(
  existsSync(join(SERVER_SRC, 'services/creation-chat/actions/strict-subtitle.ts')),
  '严格字幕实现已迁到轻松创作产品侧',
)
```

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts --section=engine
cd apps/server && npx tsx scripts/probe-arch.ts --section=registry-inversion
```

Expected: 旧实现下 `subtitle/easy` 回退 default，身份断言失败；`subtitle.ts` 仍 import 产品 recipe，架构闸失败；产品 strict-subtitle 文件尚不存在。

- [x] **Step 3: 严格媒体探针改走真实链分派**

`probe-m30.ts` 的 media 节移除直接 import `subtitle`，改为：

```ts
const { bootstrapActions } = await import('../src/bootstrap-actions')
bootstrapActions()
const { getAction } = await import('../src/pipeline/action-registry')
const { actionChainOf } = await import('../src/pipeline/chain')
check(getAction('subtitle', 'easy') !== getAction('subtitle'), '严格媒体探针按 easy 链取得产品字幕实现')
```

`runSubtitle` 改为：

```ts
const res = await getAction('subtitle', actionChainOf(run))(ctx)
```

`probe-m31.ts` 的 `bgm` 与 `firstframe` 两节同样先 `bootstrapActions()`，再 import `getAction`/`actionChainOf`，把两处 `subtitle(ctx1)` 改为 `getAction('subtitle', actionChainOf(run))(ctx1)`；其中 `bgm` 节当前变量名为 `run`，`firstframe` 节为 `rr`，按各自真实 run 取值。

- [x] **Step 4: 基座抽出中立 strict policy 边界**

修改 `apps/server/src/pipeline/actions/subtitle.ts`：

1. 删除 `recipeOf` 与 `strictVoicePlan` import。
2. 新增 `Asset` 类型 import 与接口：

```ts
import type { Asset } from '../../db/schema'

export interface SubtitleStrictPolicy {
  alignVoices(voices: Asset[]): Promise<Map<string, number>>
}
```

3. 保留原 `subtitle` 文档注释，函数体改为委托：

```ts
export async function subtitle(ctx: StepContext): Promise<StepResult> {
  return runSubtitle(ctx)
}
```

4. 将原执行体改名导出为 `runSubtitle(ctx: StepContext, strictPolicy?: SubtitleStrictPolicy)`。
5. 严格判定处替换产品 recipe 检查：

```ts
const strict = params['strict_delivery'] === true
if (strict && !strictPolicy) throw new Error('严格字幕需要链级对齐策略')
```

6. measured 分支将对齐对象改为偏移表：

```ts
const voices = await ctx.assetsOf(voiceIds)
const shifts = strictPolicy ? await strictPolicy.alignVoices(voices) : null
```

7. 位移应用改为：

```ts
if (shifts) {
  timed = timed.map((cue) => {
    const lineId = cue.id.slice(0, cue.id.lastIndexOf('.'))
    const shift = shifts.get(lineId)
    if (shift === undefined) throw new Error('字幕台词 ID 不在批准方案中')
    return { ...cue, start_ms: cue.start_ms + shift, end_ms: cue.end_ms + shift }
  })
}
```

其余 fixed/estimated/双语/标题排版/SRT 登记逻辑逐字不变。

- [x] **Step 5: 产品侧实现严格字幕并注册 easy 槽**

创建 `apps/server/src/services/creation-chat/actions/strict-subtitle.ts`：

```ts
import { strictVoicePlan } from '../../../pipeline/actions/ffmpeg-merge/strict'
import { runSubtitle, subtitle } from '../../../pipeline/actions/subtitle'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { recipeOf } from '../recipe'

export async function strictSubtitle(ctx: StepContext): Promise<StepResult> {
  if (ctx.def.params?.['strict_delivery'] !== true) return subtitle(ctx)
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('严格字幕缺少批准方案')
  return runSubtitle(ctx, {
    async alignVoices(voices) {
      const aligned = strictVoicePlan(recipe.plan, voices, ctx.run.projectId)
      return new Map(aligned.lines.map((line) => [
        line.lineId,
        Math.round((line.timelineStart - line.speechStart) * 1000),
      ]))
    },
  })
}
```

在 `services/creation-chat/actions/index.ts` import `strictSubtitle`，并注册：

```ts
registerChainAction('subtitle', 'easy', strictSubtitle)
```

- [x] **Step 6: 跑定向 GREEN**

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts
cd apps/server && npx tsx scripts/probe-arch.ts
cd apps/server && npx tsx scripts/probe-m30.ts --section=media
cd apps/server && npx tsx scripts/probe-m31.ts --section=bgm
cd apps/server && npx tsx scripts/probe-m31.ts --section=firstframe
cd apps/server && npx tsx scripts/probe-m3.ts
cd apps/server && npx tsx scripts/probe-m24.ts
cd apps/server && npx tsx scripts/probe-m53.ts
cd apps/server && npx tsx scripts/probe-m61.ts
cd apps/server && npx tsx scripts/probe-m22.ts
```

Expected: 全部退出 0；严格媒体路径仍产出可解码 MP4，错映射仍被拒绝；通用 fixed/measured/estimated/双语/标题排版回归保持绿色。

### Task 2: 变异证明、全量回归、独立复核与正式收口

**Files:**
- Modify: `apps/server/scripts/probe-arch.ts`（仅变异时临时修改，验证后恢复）
- Modify: `docs/records/架构整改-依赖方向-落地记.md`
- Create: `.superpowers/tmp-audit/action-chain-subtitle/` 下的临时审计产物

**Interfaces:**
- Consumes: Task 1 的 default/easy 双实现与真实分派探针。
- Produces: 架构闸变异证据、定向/全量验证证据、独立 scoped review 结论、正式落地记录。

- [x] **Step 1: 证明基座 easy 注册变异会被架构闸拦截**

临时在 `apps/server/src/pipeline/actions/index.ts` 加入：

```ts
registerChainAction('subtitle', 'easy', subtitle)
```

Run:

```bash
cd apps/server && npx tsx scripts/probe-arch.ts --section=product-action-ownership
```

Expected: 退出 1，并点名 `pipeline/actions/index.ts` 的 `subtitle/easy` 基座注册。恢复该行后重跑同 section，Expected: 退出 0。保留 RED/GREEN 日志。

- [x] **Step 2: 跑完整静态检查与模板校验**

Run:

```bash
pnpm check:comments
pnpm -r typecheck
pnpm --filter @acs/web format:check
pnpm --filter @acs/server validate:templates
```

Expected: 全部退出 0；单文件行数不超过 800。

- [x] **Step 3: 跑全量探针并记录精确增量**

Run:

```bash
pnpm --filter @acs/server probe:all
```

Expected: 退出 0。记录探针数、总断言数、墙钟时间，并与上一轮 `86 / 7129 / 532.8s` 对账；只允许本轮新增身份断言、架构断言与真实分派断言带来正增量，不允许既有断言消失。

- [x] **Step 4: 独立 scoped review**

审查范围限定为本轮 subtitle 文件、产品组合根、三个探针与架构闸；重点检查：

- default 是否仍完整保留通用字幕能力；
- strict 是否可能绕过 recipe、语音归属、真实解码与台词映射；
- 非严格 easy 是否逐字委托 default；
- 探针是否真实经过 bootstrap 与链分派，而不是直接 import 产品实现；
- 是否意外改动 YAML、action key、模板快照或其他共享 action。

输出 Critical/Important/Minor findings；有 finding 则先写 `fixR1-snapshot`，再修复、定向复验并 scoped re-review。

- [x] **Step 5: 写正式落地记并清理临时件**

在 `docs/records/架构整改-依赖方向-落地记.md` 追加 subtitle 切片：边界、RED 证据、变异证据、定向/全量结果、独立复核结论、已知 `strictVoicePlan` 债务与下一刀 `ai_image`。核对本计划所有 checkbox 已勾选后，删除 `.superpowers/tmp-audit/action-chain-subtitle/`；不提交 Git。
