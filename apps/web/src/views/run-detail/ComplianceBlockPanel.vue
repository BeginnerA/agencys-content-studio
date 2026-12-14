<script setup lang="ts">
/**
 * 合规拦截详情：compliance_check 步骤被拦停时，直接列出「哪个内容里的哪个词、出现几次、为什么拦」。
 *
 * 取数优先级（按可信度，不按新旧）：
 * 1. 被检内容资产自身的 params.compliance 标记（动作逐资产写入，含命中词/类别/级别/次数与模型复审）；
 *    被检对象 id 来自失败步骤的 inputs.content，因此与本次运行严格对应。
 * 2. 汇总报告资产 params.details（后加的字段，改造前落库的历史报告没有）——仅当 1 取不到时兜底。
 * 3. 两者都取不到时如实说明「没有逐项明细」，不输出「命中 0 个」这类由缺数据推出来的假数字。
 */
import { computed, ref, watch } from 'vue'
import { assetApi, projectApi } from '../../lib/api'
import type { Asset, Run, RunStep } from '../../lib/types'
import Icon from '../../components/common/Icon.vue'

const props = defineProps<{ run: Run; steps: RunStep[] }>()
const emit = defineEmits<{
  'open-report': [assetId: number]
  'open-asset': [assetId: number]
  'go-params': []
  'go-wordbook': []
  rerun: [step: RunStep]
  /** 本 run 是否确实被合规拦停（父级失败横幅与面板共用同一判定，不各算一遍） */
  blocked: [boolean]
}>()

interface Hit {
  word: string
  category: string
  level: string
  count: number
  maxCount: number
}
interface LlmItem {
  category: string
  quote: string
  reason: string
}
interface Item {
  assetId: number | null
  name: string
  chars: number | null
  status: string
  hits: Hit[]
  llm: { verdict: string; items: LlmItem[] } | null
}

/**
 * 失败的合规步骤（同一 run 至多一个：拦截即终止）。
 * attempts=0 排除在外：崩溃恢复会把整条链未派发的步骤一并置 failed，
 * 那种步骤根本没跑过，不是本次失败原因。
 */
const failedStep = computed(
  () =>
    props.steps.find(
      (s) =>
        s.status === 'failed' &&
        s.attempts > 0 &&
        s.actionKey === 'compliance_check',
    ) ?? null,
)

const items = ref<Item[]>([])
const reportId = ref<number | null>(null)
const overall = ref('')
const loading = ref(false)
const loadErr = ref('')
const showRaw = ref(false)

/**
 * 拦停实证：本步产出过合规报告，或被检内容带过合规标记。
 * 两者皆无说明这一步没给出合规结论（输入为空、执行异常等失败都属此类），
 * 此时不按「内容合规检查未通过」解释失败原因。
 */
const evidence = computed(
  () => reportId.value !== null || items.value.length > 0,
)
const visible = computed(
  () =>
    props.run.status === 'failed' &&
    failedStep.value !== null &&
    evidence.value,
)
watch(visible, (v) => emit('blocked', v), { immediate: true })

function asHits(v: unknown): Hit[] {
  if (!Array.isArray(v)) return []
  const out: Hit[] = []
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue
    const h = raw as Record<string, unknown>
    const word = typeof h.word === 'string' ? h.word : ''
    if (!word) continue
    out.push({
      word,
      category: typeof h.category === 'string' ? h.category : '未分类',
      level: typeof h.level === 'string' ? h.level : 'block',
      count: Number.isFinite(Number(h.count)) ? Number(h.count) : 0,
      maxCount: Number.isFinite(Number(h.maxCount)) ? Number(h.maxCount) : 0,
    })
  }
  return out
}

function asLlm(v: unknown): Item['llm'] {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const verdict = typeof o.verdict === 'string' ? o.verdict : ''
  const rawItems = Array.isArray(o.items) ? o.items : []
  const list: LlmItem[] = []
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue
    const it = raw as Record<string, unknown>
    list.push({
      category: typeof it.category === 'string' ? it.category : '',
      quote: typeof it.quote === 'string' ? it.quote : '',
      reason: typeof it.reason === 'string' ? it.reason : '',
    })
  }
  if (!verdict && !list.length) return null
  return { verdict, items: list }
}

/** 失败步骤 inputs.content 里的被检资产 id（也可能是字面文本，则无 id 可取） */
function contentIdsOf(step: RunStep): number[] {
  const raw = step.input?.['content']
  if (Array.isArray(raw))
    return raw.filter((n): n is number => typeof n === 'number')
  return typeof raw === 'number' ? [raw] : []
}

function itemFromMark(
  assetId: number | null,
  name: string,
  chars: number | null,
  mark: Record<string, unknown>,
): Item {
  return {
    assetId,
    name,
    chars,
    status: typeof mark.status === 'string' ? mark.status : 'block',
    hits: asHits(mark.hits),
    llm: asLlm(mark.llm),
  }
}

async function load(): Promise<void> {
  const step = failedStep.value
  if (!step) {
    items.value = []
    reportId.value = null
    overall.value = ''
    return
  }
  loading.value = true
  loadErr.value = ''
  try {
    // 报告资产：既做 overall 真源，也做明细兜底
    const res = await projectApi.assets(
      props.run.projectId,
      '?purpose=compliance_report&limit=50',
    )
    const match: Asset | null =
      res.items.find((a) => a.stepId === step.id) ?? null
    reportId.value = match?.id ?? null
    const rp = (match?.params ?? {}) as Record<string, unknown>
    overall.value = typeof rp['overall'] === 'string' ? rp['overall'] : ''
    const reportItems: Item[] = Array.isArray(rp['details'])
      ? (rp['details'] as unknown[])
          .filter(
            (d): d is Record<string, unknown> => !!d && typeof d === 'object',
          )
          .map((d) =>
            itemFromMark(
              typeof d.assetId === 'number' ? d.assetId : null,
              typeof d.name === 'string' ? d.name : '未知内容',
              typeof d.chars === 'number' ? d.chars : null,
              d,
            ),
          )
      : []

    // 首选：被检内容资产自身的合规标记
    const ids = contentIdsOf(step)
    const marks: Item[] = []
    for (const id of ids) {
      const { asset } = await assetApi.detail(id)
      const m = asset.params?.['compliance']
      if (!m || typeof m !== 'object') continue
      const fromReport = reportItems.find((d) => d.assetId === id)
      marks.push(
        itemFromMark(
          id,
          asset.name,
          fromReport?.chars ?? null,
          m as Record<string, unknown>,
        ),
      )
    }
    items.value = marks.length ? marks : reportItems
  } catch (e) {
    loadErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

watch(() => [props.run.id, failedStep.value?.id], load, { immediate: true })

const hitTotal = computed(() =>
  items.value.reduce((n, it) => n + it.hits.length, 0),
)
const headline = computed(() => {
  if (!items.value.length) return '本步骤被内容合规检查拦停'
  return `本步骤被内容合规检查拦停：${items.value.length} 个内容命中 ${hitTotal.value} 个禁用词`
})

function statusText(s: string): string {
  return s === 'block'
    ? '拦截'
    : s === 'warn'
      ? '警示'
      : s === 'pass'
        ? '通过'
        : s
}
function verdictText(v: string): string {
  return v === 'block'
    ? '判定拦截'
    : v === 'risk'
      ? '认为有风险'
      : v === 'pass'
        ? '认为无风险'
        : v
}
</script>

<template>
  <section v-if="visible" class="cb panel">
    <div class="cb-h">
      <Icon name="shield" :size="13" />
      <b>合规拦截详情</b>
      <span class="cb-sub">{{ headline }}</span>
      <span class="grow" />
      <button
        class="btn sm"
        type="button"
        :disabled="!failedStep"
        @click="failedStep && emit('rerun', failedStep)"
      >
        <Icon name="refresh" :size="12" /> 重跑本步骤
      </button>
      <button
        class="btn sm"
        type="button"
        :disabled="reportId === null"
        @click="reportId !== null && emit('open-report', reportId)"
      >
        <Icon name="doc" :size="12" /> 查看完整报告
      </button>
    </div>

    <div v-if="loading" class="cb-dim">正在读取合规结果…</div>
    <div v-else-if="loadErr" class="cb-dim err">
      合规明细读取失败：{{ loadErr }}
    </div>
    <div v-else-if="!items.length" class="cb-note">
      这次拦截没有留下可展示的逐项命中清单（改造前跑出的历史运行会这样）。
      命中词可在右上角「查看完整报告」里核对；下方整改办法照常适用。
    </div>

    <div v-else class="cb-list">
      <div
        v-for="(it, i) in items"
        :key="i"
        class="cb-obj"
        :class="{ block: it.status === 'block' }"
      >
        <div class="cb-obj-h">
          <button
            v-if="it.assetId !== null"
            class="cb-name link"
            type="button"
            @click="emit('open-asset', it.assetId)"
          >
            {{ it.name }}
          </button>
          <span v-else class="cb-name">{{ it.name }}</span>
          <span class="cb-status" :class="it.status">{{
            statusText(it.status)
          }}</span>
          <span v-if="it.chars !== null" class="cb-dim">{{ it.chars }} 字</span>
        </div>

        <div v-if="it.hits.length" class="cb-hits">
          <div
            v-for="h in it.hits"
            :key="`${h.category}-${h.word}`"
            class="cb-hit"
          >
            <span class="cb-word">「{{ h.word }}」</span>
            <span class="cb-meta">
              {{ h.category }} · 出现 {{ h.count }} 次 ·
              {{ h.maxCount > 0 ? `允许 ${h.maxCount} 次` : '不允许出现' }} ·
              {{ h.level === 'block' ? '这个词命中即拦截' : '仅警示' }}
            </span>
          </div>
        </div>
        <div v-else class="cb-dim">词库未命中（由模型复审判定）</div>

        <div v-if="it.llm" class="cb-llm">
          <div class="cb-llm-t">
            模型复审：{{ verdictText(it.llm.verdict) }}
          </div>
          <div v-for="(l, j) in it.llm.items" :key="j" class="cb-llm-i">
            <span v-if="l.quote" class="cb-quote">「{{ l.quote }}」</span>
            <span class="cb-reason">
              <template v-if="l.category">[{{ l.category }}] </template
              >{{ l.reason }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="cb-fix">
      <div class="cb-fix-t"><Icon name="check" :size="12" /> 怎么改</div>
      <ol>
        <li>
          打开上面列出的内容（点文件名即可预览），把命中的词改写或删除，然后点右上角「重跑本步骤」。
        </li>
        <li>
          认为这些词属于误报（例如「最佳」在你的赛道里是允许表述）：到「合规」页调整词库的级别或允许次数，再重跑。
          <button
            class="btn sm ghost"
            type="button"
            @click="emit('go-wordbook')"
          >
            去调整词库
          </button>
        </li>
        <li>
          这次运行不想做合规检查：到「参数」页把「合规检查」设为关闭再重跑，只影响本次运行，其余运行不变。
          <button class="btn sm ghost" type="button" @click="emit('go-params')">
            去参数页
          </button>
        </li>
      </ol>
    </div>

    <div class="cb-raw">
      <button class="link" type="button" @click="showRaw = !showRaw">
        {{ showRaw ? '收起' : '查看' }}原始报错
      </button>
      <span v-if="showRaw" class="cb-raw-x mono">{{
        failedStep?.error ?? ''
      }}</span>
    </div>
  </section>
</template>

<style scoped>
.cb {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-color: rgb(248 113 113 / 24%);
}

.cb-h {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--bad);
  flex-wrap: wrap;
}

.cb-h b {
  font-size: 13px;
}

.cb-sub {
  font-size: 11.5px;
  color: var(--text-2);
}

.grow {
  flex: 1;
}

.cb-dim {
  font-size: 11.5px;
  color: var(--text-3);
}

.cb-dim.err {
  color: var(--bad);
}

.cb-note {
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 1px dashed var(--border);
  border-radius: 7px;
  padding: 8px 10px;
}

.cb-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cb-obj {
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--panel-2);
}

.cb-obj.block {
  border-color: rgb(248 113 113 / 26%);
}

.cb-obj-h {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.cb-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.cb-status {
  font-size: 10px;
  font-family: var(--mono);
  border-radius: 4px;
  padding: 0 5px;
  background: var(--chip-bg);
  color: var(--text-2);
}

.cb-status.block {
  background: var(--bad-weak);
  color: var(--bad);
}

.cb-status.warn {
  background: var(--warn-weak);
  color: var(--warn);
}

.cb-status.pass {
  background: var(--ok-weak);
  color: var(--ok);
}

.cb-hits {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cb-hit {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11.5px;
  flex-wrap: wrap;
}

.cb-word {
  color: var(--bad);
  font-weight: 600;
}

.cb-meta {
  color: var(--text-2);
}

.cb-llm {
  border-top: 1px dashed var(--border);
  padding-top: 5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cb-llm-t {
  font-size: 11.5px;
  color: var(--text-2);
}

.cb-llm-i {
  font-size: 11.5px;
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.cb-quote {
  color: var(--text);
}

.cb-reason {
  color: var(--text-2);
}

.cb-fix {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
}

.cb-fix-t {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.cb-fix ol {
  margin: 5px 0 0;
  padding-left: 18px;
  font-size: 11.5px;
  color: var(--text-2);
  line-height: 1.8;
}

.cb-fix li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.cb-raw {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
}

.cb-raw-x {
  color: var(--text-3);
  word-break: break-all;
}

.link {
  background: none;
  border: none;
  padding: 0;
  color: var(--accent);
  cursor: pointer;
  font-size: inherit;
  font-family: inherit;
}

.ghost {
  background: var(--panel-2);
}
</style>
