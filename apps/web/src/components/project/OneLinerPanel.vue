<script setup lang="ts">
/**
 * 项目详情页「一句话任务」面板：自然语言 → 结构化 run 输入候选。
 * - 数据源：POST /projects/:id/one-liner（复用既有目录/推荐/预填/校验链路；至多一次文本模型补全）
 * - 只解析不执行：产物一律交回既有启动表单（RunFormModal）与既有启动闸，本面板零建 run、零声线决定
 * - 业务态在 outcome（ready/clarify/no_match/manual/failed），不按 HTTP 错误分派界面
 * - 澄清只用一次（服务端保证）：面板据此禁用二次追问，剩余缺口转「带去启动表单」
 * - 声线只作只读回显：回显口径与启动闸一致（性别自动选用 / 无效引用 / 需确认三种终态），
 *   判定与措辞走 voice-echo 单一真源，不在这里代填
 */
import { computed, ref, watch } from 'vue'
import { projectApi } from '../../lib/api'
import type {
  OneLinerField,
  OneLinerResult,
  OneLinerValueSource,
} from '../../lib/types'
import {
  audioBlockedDesc,
  effectiveVoiceDisplay,
  genderBlockedNote,
  genderEchoSuffix,
  isGhostInstanceVoice,
} from '../../lib/voice-echo'
import DatePicker from '../common/DatePicker.vue'
import Icon from '../common/Icon.vue'
import Select from '../common/Select.vue'

const props = defineProps<{ projectId: number }>()
const emit = defineEmits<{
  seed: [seed: { templateKey?: string; input?: Record<string, unknown> }]
}>()

/** 输入字数上限与服务端 one-liner 的 ONE_LINER_TEXT_MAX 同值；跨包无常量共享，改一处必须同步另一处 */
const TEXT_MAX = 500
/** 示例句要各自只命中一枚模板、且只带句式层确定性抽得到的字段（集号 / 秒数）：
 *  画质档没有声明输入、「长文 + 口播」同时命中两套模板，写进占位符就是教用户说一句解析不开的话 */
const EXAMPLE_HINT =
  '例：做一条短剧成片，第 3 集\n或：把「雨天修伞」做成口播视频，45 秒'
const text = ref('')
const res = ref<OneLinerResult | null>(null)
const busy = ref(false)
const err = ref('')
/** 多匹配轮的人选；未选不给默认（默认选型=机器替人决定） */
const picked = ref('')
const answers = ref<Record<string, unknown>>({})

const SOURCE_LABELS: Record<OneLinerValueSource, string> = {
  inherit: '继承',
  derived: '句式',
  model: '模型',
  user: '你补的',
}
const outcome = computed(() => res.value?.outcome ?? '')
const parsed = computed(() => res.value?.parsed ?? null)
/** 仍可就地补的字段（files/publications 归启动表单，面板不代选素材） */
const askFields = computed<OneLinerField[]>(() =>
  (res.value?.fields ?? []).filter(
    (f) => f.kind !== 'files' && f.kind !== 'publications',
  ),
)
const mediaFields = computed<OneLinerField[]>(() =>
  (res.value?.fields ?? []).filter(
    (f) => f.kind === 'files' || f.kind === 'publications',
  ),
)
const mappedRows = computed(() =>
  Object.entries(parsed.value?.input ?? {}).map(([key, value]) => ({
    key,
    value: fmtValue(value),
    source: SOURCE_LABELS[parsed.value?.sources?.[key] ?? 'inherit'] ?? '继承',
  })),
)
const canSeed = computed(() => !!parsed.value && outcome.value !== 'no_match')
/** 补答/抽取里不合声明的项：服务端原样带出成因，面板并入留痕列表逐条显示，不静默丢弃 */
const invalidRows = computed(() =>
  (res.value?.invalid ?? []).map(
    (x) => `「${x.key}」= ${fmtValue(x.value)} 未采用：${x.why}`,
  ),
)
/** 声线只读回显：按启动闸的真实终态分档——池空绝对拒绝；性别自动选用会注入放行；
 *  注入被拦给出成因；无效引用连确认都不放行；其余需确认才放行。本面板始终不代做声线决定。 */
const voiceNote = computed(() => {
  const v = res.value?.voice
  if (!v?.hasTts) return ''
  const blocked = audioBlockedDesc(v)
  if (blocked) return `生效声线（只读）：${blocked}`
  const echo = genderEchoSuffix(v, '')
  if (echo) return `生效声线（只读）：${echo}`
  if (isGhostInstanceVoice(v))
    return `生效声线（只读）：${effectiveVoiceDisplay(v, '')}；该引用未通过启动闸核验，勾选确认也无法放行，请先到系统设置修正该实例声线，或在启动表单显式选声线。`
  if (v.needsAck) {
    const why = genderBlockedNote(v)
    return why
      ? `配音声线待你确认：${why}。本面板不代做声线决定，启动时闸会要求确认。`
      : '配音声线待你确认：本面板不代做声线决定，启动时闸会要求确认。'
  }
  return v.voice
    ? `生效声线（只读）：${v.voice}`
    : '生效声线未设置（只读）：启动时闸会拦下。'
})

function fmtValue(v: unknown): string {
  if (v === undefined || v === null || v === '') return '（空）'
  if (typeof v === 'boolean') return v ? '是' : '否'
  if (Array.isArray(v)) return v.length ? v.join('、') : '（空）'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v).slice(0, 60)
}

function reset(): void {
  res.value = null
  err.value = ''
  picked.value = ''
  answers.value = {}
}

async function parse(): Promise<void> {
  if (!text.value.trim() || busy.value) return
  busy.value = true
  err.value = ''
  picked.value = ''
  answers.value = {}
  try {
    res.value = await projectApi.oneLiner(props.projectId, text.value.trim())
  } catch (e) {
    res.value = null
    err.value = (e as Error)?.message ?? '解析失败'
  } finally {
    busy.value = false
  }
}

/** 一次澄清：把人选 + 补答带回同一入口（服务端据此不再二次追问） */
async function reparse(): Promise<void> {
  if (busy.value) return
  if ((res.value?.candidates?.length ?? 0) > 1 && !picked.value) {
    err.value = '先从候选里挑一条模板，再提交'
    return
  }
  busy.value = true
  err.value = ''
  try {
    res.value = await projectApi.oneLiner(props.projectId, text.value.trim(), {
      ...(picked.value ? { template_key: picked.value } : {}),
      answers: cleanAnswers(),
    })
  } catch (e) {
    err.value = (e as Error)?.message ?? '解析失败'
  } finally {
    busy.value = false
  }
}

/** 空串/未答的键不提交（提交空值会被当成「人给了个空值」而非「没答」） */
function cleanAnswers(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(answers.value)) {
    if (v === '' || v === undefined || v === null) continue
    out[k] = v
  }
  return out
}

function selectOptionsOf(
  f: OneLinerField,
): Array<{ value: string; label: string }> {
  return [
    { value: '', label: '（未选）' },
    ...(f.options ?? []).map((o, i) => ({
      value: o,
      label: f.option_labels?.[i] ?? o,
    })),
  ]
}

function onPickField(f: OneLinerField, raw: unknown): void {
  if (f.kind === 'int' || f.kind === 'float') {
    answers.value[f.key] = raw === '' ? '' : Number(raw)
    return
  }
  answers.value[f.key] = raw
}

/**
 * label 的指向：日期一支改挂 DatePicker 后本体是按钮，id 只会落到它外层容器，
 * for 指过去是条断链——该形态靠 aria-label 命名，不再挂 for。
 */
function labelForOf(f: OneLinerField): string | undefined {
  return f.kind === 'date' ? undefined : `ol-${f.key}`
}

function seed(): void {
  if (!parsed.value) return
  emit('seed', {
    templateKey: parsed.value.templateKey,
    input: parsed.value.input,
  })
}

watch(
  () => props.projectId,
  () => {
    text.value = ''
    reset()
  },
)
</script>

<template>
  <section class="panel ol">
    <div class="ol-h">
      <span class="ol-ico"><Icon name="sparkles" :size="13" /></span>
      <span class="ol-t">一句话任务</span>
      <span class="ol-hint muted"
        >说清要做什么片子 →
        认出模板、填好能定的字段；这里只解析，启动仍要你确认</span
      >
    </div>

    <textarea
      v-model="text"
      class="ol-input"
      rows="3"
      :maxlength="TEXT_MAX"
      :placeholder="EXAMPLE_HINT"
      aria-label="一句话描述本期任务"
    ></textarea>

    <div class="ol-row">
      <button
        class="btn primary ol-go"
        type="button"
        :disabled="busy || !text.trim()"
        @click="parse"
      >
        <Icon name="cog" :size="13" /> {{ busy ? '解析中…' : '解析这句话' }}
      </button>
      <button
        v-if="res || err"
        class="btn"
        type="button"
        :disabled="busy"
        @click="reset"
      >
        清空
      </button>
      <span
        v-if="res?.llm?.used"
        class="badge"
        :class="res.llm.error ? 'failed' : 'queued'"
      >
        {{ res.llm.error ? '模型补全未成功' : '用了一次模型补全' }}
      </span>
      <span class="cnt muted">{{ text.length }}/{{ TEXT_MAX }}</span>
    </div>

    <p v-if="err" class="err-text">{{ err }}</p>

    <template v-if="res && !err">
      <p
        v-if="res.question"
        class="ol-q"
        :class="{ warn: outcome === 'failed' || outcome === 'manual' }"
      >
        {{ res.question }}
      </p>

      <!-- 多匹配：人选一条，机器不替人挑 -->
      <div
        v-if="outcome === 'clarify' && res.reason === 'multi_match'"
        class="ol-cands"
      >
        <button
          v-for="c in res.candidates ?? []"
          :key="c.key"
          class="chip"
          type="button"
          :class="{ on: picked === c.key }"
          :title="c.description"
          @click="picked = c.key"
        >
          {{ c.name }}
          <span class="sc muted">{{ Math.round(c.score * 100) }}%</span>
        </button>
      </div>

      <!-- 待补字段（素材类不在面板里代选） -->
      <div v-if="askFields.length" class="ol-fields">
        <div v-for="f in askFields" :key="f.key" class="fld">
          <label :for="labelForOf(f)">{{ f.label }}</label>
          <Select
            v-if="f.kind === 'select'"
            :id="`ol-${f.key}`"
            :model-value="String(answers[f.key] ?? '')"
            :options="selectOptionsOf(f)"
            @change="onPickField(f, $event)"
          />
          <div v-else-if="f.kind === 'multi_select'" class="ms">
            <label v-for="(o, i) in f.options ?? []" :key="o" class="ms-o">
              <input
                type="checkbox"
                :checked="
                  Array.isArray(answers[f.key]) &&
                  (answers[f.key] as unknown[]).includes(o)
                "
                @change="
                  onPickField(
                    f,
                    ((answers[f.key] as unknown[] | undefined) ?? []).includes(
                      o,
                    )
                      ? (answers[f.key] as unknown[]).filter((x) => x !== o)
                      : [
                          ...((answers[f.key] as unknown[] | undefined) ?? []),
                          o,
                        ],
                  )
                "
              />
              {{ f.option_labels?.[i] ?? o }}
            </label>
          </div>
          <input
            v-else-if="f.kind === 'bool'"
            :id="`ol-${f.key}`"
            type="checkbox"
            :checked="answers[f.key] === true"
            @change="
              onPickField(f, ($event.target as HTMLInputElement).checked)
            "
          />
          <DatePicker
            v-else-if="f.kind === 'date'"
            :model-value="String(answers[f.key] ?? '')"
            :aria-label="f.label"
            placeholder="选择日期"
            @update:model-value="(v: string) => onPickField(f, v)"
          />
          <!-- 数字与文本各写一枚字面量 type：绑定出来的形态静态读源看不见，控件判定面会整体失效 -->
          <input
            v-else-if="f.kind === 'int' || f.kind === 'float'"
            :id="`ol-${f.key}`"
            type="number"
            :value="(answers[f.key] as string | number | undefined) ?? ''"
            @input="onPickField(f, ($event.target as HTMLInputElement).value)"
          />
          <input
            v-else
            :id="`ol-${f.key}`"
            type="text"
            :value="(answers[f.key] as string | number | undefined) ?? ''"
            @input="onPickField(f, ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>
      <p v-if="mediaFields.length" class="muted ol-tip">
        {{
          mediaFields.map((f) => f.label).join('、')
        }}属素材选择项，请在启动表单里手选。
      </p>
      <!-- 澄清提交行与素材提示不能挂在待补字段块下：缺口全是素材类时 askFields 为空，
           人选完候选也必须仍有处提交，否则面板把服务端已有的澄清通道堵死 -->
      <div v-if="outcome === 'clarify'" class="ol-row">
        <button
          class="btn primary"
          type="button"
          :disabled="busy"
          @click="reparse"
        >
          {{ res.clarify_used ? '按这些值再解析一次' : '提交（最后一次澄清）' }}
        </button>
      </div>

      <!-- 已抽到的输入（来源可追溯） -->
      <table v-if="mappedRows.length" class="tbl ol-tbl">
        <thead>
          <tr>
            <th>字段</th>
            <th>取值</th>
            <th>来源</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in mappedRows" :key="r.key">
            <td class="muted">{{ r.key }}</td>
            <td>{{ r.value }}</td>
            <td>
              <span class="tag">{{ r.source }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <ul
        v-if="
          parsed?.unmapped?.length || invalidRows.length || res.notes.length
        "
        class="ol-un"
      >
        <li
          v-for="(n, i) in [
            ...(parsed?.unmapped ?? []),
            ...invalidRows,
            ...res.notes,
          ]"
          :key="i"
        >
          {{ n }}
        </li>
      </ul>

      <p
        v-if="voiceNote"
        class="ol-voice"
        :class="{ warn: res.voice?.needsAck }"
      >
        {{ voiceNote }}
      </p>

      <div v-if="canSeed" class="ol-row">
        <button
          class="btn primary"
          type="button"
          :disabled="busy"
          @click="seed"
        >
          <Icon name="bolt" :size="13" />
          带去启动表单（{{ parsed?.templateName }}）
        </button>
        <span class="muted ol-tip">
          仍走既有启动表单与既有启动闸；声线等未定项在那里由你确认。
        </span>
      </div>
      <p v-else-if="outcome === 'no_match'" class="muted ol-tip">
        也可以直接点上方「启动流水线」手选模板。
      </p>
    </template>
  </section>
</template>

<style scoped>
.ol {
  margin: 0 0 14px;
  padding: 16px 18px;
}

.ol-h {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-bottom: 12px;
}

.ol-ico {
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--accent-weak);
  border: 1px solid rgb(139 92 246 / 30%);
  color: var(--accent-h);
}

.ol-t {
  font-size: 15px;
  font-weight: 700;
}

.ol-hint {
  font-size: 12px;
}

.ol-input {
  width: 100%;
  min-height: 96px;
  resize: none;
  font-size: 13px;
  line-height: 1.6;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--code-bg);
}

.ol-go {
  padding: 7px 16px;
  border-radius: 10px;
  font-weight: 600;
}

.ol-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 10px 0 0;
}

.cnt {
  margin-left: auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.ol-q {
  margin: 10px 0 0;
  font-size: 13px;
}

.ol-q.warn {
  color: var(--warn);
}

.ol-cands {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 0;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  font: inherit;
  font-size: 12.5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text);
  cursor: pointer;
}

.chip:hover {
  border-color: rgb(99 102 241 / 45%);
}

.chip.on {
  border-color: var(--accent);
  background: var(--accent-weak);
}

.chip .sc {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.ol-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin: 10px 0 0;
}

.fld {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 160px;
}

.fld > label {
  font-size: 12px;
  color: var(--text-2);
}

.ms {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.ms-o {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
}

.ol-tbl {
  margin: 10px 0 0;
}

.tag {
  display: inline-block;
  padding: 1px 7px;
  font-size: 11px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-2);
}

.ol-un {
  margin: 10px 0 0;
  padding-left: 18px;
  font-size: 12.5px;
  color: var(--text-2);
}

.ol-un li {
  margin: 2px 0;
}

.ol-voice {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: var(--text-2);
}

.ol-voice.warn {
  color: var(--warn);
}

.ol-tip {
  font-size: 11.5px;
}
</style>
