<script setup lang="ts">
/**
 * 导演台「与 AI 对话」面板：导演台 Agent 的对话式工作台。
 * 对话与舞台同作用域：消息经后端 Agent 循环调用舞台工具直接改写当前舞台（角色 / 机位 / 环境灯光），
 * 编辑器据 changed 事件重新拉取舞台文档同步视口；本组件只负责渲染轮次、工具动作与发送 / 取消。
 */
import { computed, nextTick, onBeforeUnmount, ref, toRef, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { Stage3dAgentEvent, Stage3dAgentTurn } from '../../lib/types'
import { useStage3dAgent } from './use-stage3d-agent'

const props = defineProps<{
  stageId: number
  beforeSend?: () => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; changed: [] }>()

const agent = useStage3dAgent(toRef(props, 'stageId'), {
  onChanged: () => emit('changed'),
  beforeSend: () =>
    props.beforeSend ? props.beforeSend() : Promise.resolve(true),
})
const { state } = agent
const draft = ref('')
const scroller = ref<HTMLElement | null>(null)
const composing = ref(false)

const QUICK_PROMPTS = [
  '读取舞台现状，告诉我有哪些角色、机位和灯光',
  '把场景搭成影棚人像：放一个预设角色，加一台正面中景机位',
  '把环境和灯光调成暖色夕阳氛围',
]

const turns = computed<Stage3dAgentTurn[]>(() => state.detail?.turns ?? [])
const busy = computed(() =>
  turns.value.some((t) => t.status === 'queued' || t.status === 'running'),
)
const canSend = computed(
  () => !!draft.value.trim() && !state.sending && !busy.value,
)

function isActive(turn: Stage3dAgentTurn): boolean {
  return turn.status === 'queued' || turn.status === 'running'
}

function narrationTextOf(ev: Stage3dAgentEvent): string {
  return typeof ev.payload['text'] === 'string' ? ev.payload['text'] : ''
}

function hasNarration(turn: Stage3dAgentTurn): boolean {
  return turn.events.some((e) => e.type === 'narration' && narrationTextOf(e))
}

function liveTextOf(turnId: number): string {
  return state.liveText[turnId] ?? ''
}

function toolTitleOf(ev: Stage3dAgentEvent): string {
  return String(ev.payload['title'] ?? ev.payload['name'] ?? '')
}

function toolBriefOf(ev: Stage3dAgentEvent): string {
  return typeof ev.payload['brief'] === 'string' ? ev.payload['brief'] : ''
}

function toolErrorOf(ev: Stage3dAgentEvent): string {
  const err = ev.payload['error']
  return typeof err === 'string' && err.trim() ? err : '执行失败'
}

function turnErrorOf(ev: Stage3dAgentEvent): string {
  const err = ev.payload['error']
  return typeof err === 'string' ? err : ''
}

async function onSend(): Promise<void> {
  if (!canSend.value) return
  const text = draft.value
  const ok = await agent.send(text)
  if (ok) draft.value = ''
}

function onEnter(e: KeyboardEvent): void {
  if (e.isComposing || composing.value) return
  e.preventDefault()
  void onSend()
}

watch(
  () => {
    const list = turns.value
    const last = list[list.length - 1]
    const evCount = last?.events.length ?? 0
    const liveLen = last ? liveTextOf(last.id).length : 0
    return `${list.length}:${evCount}:${liveLen}`
  },
  async () => {
    await nextTick()
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  },
)

onBeforeUnmount(() => agent.dispose())
</script>

<template>
  <aside class="stage-ai panel" aria-label="与 AI 对话">
    <div class="ai-h">
      <Icon name="sparkles" :size="15" />
      <span>与 AI 对话</span>
      <span class="ai-badge">导演台 Agent</span>
      <button type="button" class="iconbtn" title="收起" @click="emit('close')">
        <Icon name="x" :size="12" />
      </button>
    </div>

    <div ref="scroller" class="ai-scroll">
      <div v-if="state.loading && !state.detail" class="ai-state">
        <Icon name="clock" :size="15" /> 正在加载对话…
      </div>

      <div
        v-else-if="state.error && !state.detail"
        class="ai-state bad"
        role="alert"
      >
        <span class="err-text">{{ state.error }}</span>
        <button type="button" class="btn sm quiet" @click="agent.load()">
          重试
        </button>
      </div>

      <div v-else-if="!turns.length" class="ai-empty">
        <Icon name="sparkles" :size="22" />
        <strong>让助手直接帮你搭建舞台</strong>
        <p class="muted mini">
          它能读取舞台现状，帮你添加角色与物体、摆位、设置动作与姿势、新建机位并调整环境与灯光。
        </p>
        <div class="ai-quick">
          <button
            v-for="p in QUICK_PROMPTS"
            :key="p"
            type="button"
            class="ai-quick-btn"
            @click="draft = p"
          >
            {{ p }}
          </button>
        </div>
      </div>

      <div v-else class="ai-msgs">
        <div v-for="turn in turns" :key="turn.id" class="ai-turn">
          <div class="ai-user">{{ turn.userContent }}</div>
          <div v-for="ev in turn.events" :key="ev.seq" class="ai-ev">
            <template v-if="ev.type === 'narration'">
              <p v-if="narrationTextOf(ev)" class="ai-narration">
                {{ narrationTextOf(ev) }}
              </p>
            </template>
            <template v-else-if="ev.type === 'tool_started'">
              <div class="ai-tool running">
                <Icon name="bolt" :size="12" />
                <span class="ai-tool-t">{{ toolTitleOf(ev) }}</span>
                <span v-if="toolBriefOf(ev)" class="ai-tool-b muted mini">
                  {{ toolBriefOf(ev) }}
                </span>
              </div>
            </template>
            <template v-else-if="ev.type === 'tool_finished'">
              <div
                class="ai-tool"
                :class="ev.payload['ok'] === true ? 'ok' : 'fail'"
              >
                <Icon
                  :name="ev.payload['ok'] === true ? 'check' : 'alert'"
                  :size="12"
                />
                <span class="ai-tool-t">{{ toolTitleOf(ev) }}</span>
                <span
                  v-if="ev.payload['ok'] === true && toolBriefOf(ev)"
                  class="ai-tool-b muted mini"
                >
                  {{ toolBriefOf(ev) }}
                </span>
                <span v-else-if="ev.payload['ok'] !== true" class="ai-tool-err">
                  {{ toolErrorOf(ev) }}
                </span>
              </div>
            </template>
            <template v-else-if="ev.type === 'turn_finished'">
              <div
                v-if="ev.payload['status'] === 'failed' && turnErrorOf(ev)"
                class="ai-state bad mini"
                role="alert"
              >
                <Icon name="alert" :size="13" />
                <span class="err-text">{{ turnErrorOf(ev) }}</span>
              </div>
            </template>
          </div>
          <p v-if="liveTextOf(turn.id)" class="ai-narration streaming">
            {{ liveTextOf(turn.id) }}
          </p>
          <div v-if="isActive(turn)" class="ai-running">
            <Icon name="clock" :size="12" /> 正在处理…
          </div>
          <p
            v-else-if="!hasNarration(turn) && turn.summary"
            class="ai-narration"
          >
            {{ turn.summary }}
          </p>
        </div>
      </div>
    </div>

    <div
      v-if="state.error && state.detail"
      class="ai-state bad mini"
      role="alert"
    >
      <span class="err-text">{{ state.error }}</span>
    </div>

    <div class="ai-compose">
      <textarea
        v-model="draft"
        class="ai-input"
        rows="2"
        placeholder="描述你想在舞台上完成什么，Enter 发送，Shift+Enter 换行"
        :disabled="busy"
        @keydown.enter.exact="onEnter"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      ></textarea>
      <div class="ai-actions">
        <span class="ai-hint muted mini">
          {{
            busy
              ? '助手正在操作舞台…'
              : state.connected
                ? '实时连接中'
                : '未连接实时通道（自动重试）'
          }}
        </span>
        <button
          v-if="busy"
          type="button"
          class="btn sm"
          title="停止当前轮次"
          @click="agent.cancel()"
        >
          <Icon name="stop" :size="12" /> 停止
        </button>
        <button
          v-else
          type="button"
          class="btn sm primary"
          :disabled="!canSend"
          @click="onSend"
        >
          <Icon name="sparkles" :size="13" />
          {{ state.sending ? '发送中…' : '发送' }}
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.mini {
  font-size: 11px;
}

.iconbtn {
  display: flex;
  padding: 3px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-3);
  cursor: pointer;
}

.iconbtn:hover {
  background: var(--hover);
  color: var(--text);
}

.stage-ai {
  position: absolute;
  top: 60px;
  right: 12px;
  bottom: 12px;
  z-index: 12;
  display: flex;
  flex-direction: column;
  width: min(380px, calc(100% - 24px));
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--panel);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.ai-h {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--border);
  font-size: 13.5px;
  font-weight: 700;
}

.ai-h .iconbtn {
  margin-left: auto;
}

.ai-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent-h);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 17px;
}

.ai-scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 12px;
  overflow-y: auto;
}

.ai-state {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
}

.ai-state.bad {
  border: 1px solid color-mix(in srgb, var(--bad) 38%, transparent);
  background: var(--bad-weak);
}

.ai-state.bad .err-text {
  color: var(--text);
}

.err-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.ai-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 22px 12px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  text-align: center;
  color: var(--text-2);
}

.ai-empty strong {
  font-size: 13px;
  color: var(--text);
}

.ai-empty p {
  margin: 0;
  line-height: 1.55;
}

.ai-quick {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  margin-top: 6px;
}

.ai-quick-btn {
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.ai-quick-btn:hover,
.ai-quick-btn:focus-visible {
  border-color: var(--border-strong);
  background: var(--hover);
  color: var(--text);
}

.ai-msgs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ai-turn {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-user {
  align-self: flex-end;
  max-width: 88%;
  padding: 7px 10px;
  border-radius: 10px 10px 3px 10px;
  background: color-mix(in srgb, var(--accent) 16%, var(--panel-2));
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-ev {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ai-narration {
  margin: 0;
  padding: 0 2px;
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-narration.streaming {
  color: var(--text-2);
}

.ai-tool {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 11.5px;
  line-height: 1.5;
}

.ai-tool .ic {
  flex: none;
  align-self: center;
}

.ai-tool.running {
  color: var(--run);
}

.ai-tool.ok .ic {
  color: var(--ok);
}

.ai-tool.fail {
  background: var(--bad-weak);
  color: var(--bad);
}

.ai-tool-t {
  flex: none;
  font-weight: 600;
  color: var(--text);
}

.ai-tool.fail .ai-tool-t {
  color: var(--bad);
}

.ai-tool-b {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-tool-err {
  flex: 1;
  min-width: 0;
  color: var(--bad);
  word-break: break-word;
}

.ai-running {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--text-3);
  font-size: 11.5px;
}

.ai-compose {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border);
}

.ai-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.55;
  resize: none;
  outline: none;
}

.ai-input::placeholder {
  color: var(--text-3);
}

.ai-input:focus {
  border-color: var(--accent);
}

.ai-input:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.ai-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ai-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (pointer: coarse) {
  .ai-quick-btn,
  .ai-input {
    font-size: 13px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-quick-btn {
    transition: none;
  }
}
</style>
