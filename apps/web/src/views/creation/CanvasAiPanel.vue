<script setup lang="ts">
/**
 * 画布「与 AI 对话」面板：画布创作 Agent 的对话式工作台。
 * 对话与画布同作用域：消息经后端 Agent 循环调用画布工具直接操作当前画布（建节点 / 连线 / 执行 / 等待），
 * 画布页据 canvas.changed 实时对账；本组件只负责渲染轮次、工具动作与发送 / 取消。
 */
import { computed, nextTick, onBeforeUnmount, ref, toRef, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { CanvasAgentEvent, CanvasAgentTurn } from '../../lib/types'
import { useCanvasAgent } from './use-canvas-agent'

const props = defineProps<{ canvasId: number }>()
const emit = defineEmits<{ close: [] }>()

const agent = useCanvasAgent(toRef(props, 'canvasId'))
const { state } = agent
const draft = ref('')
const scroller = ref<HTMLElement | null>(null)
const composing = ref(false)

const QUICK_PROMPTS = [
  '先读一下画布，告诉我哪些节点还没就绪、怎么补齐',
  '帮我搭一条 15 秒短视频：写脚本 → 配音 → 生成画面 → 合成',
  '把现有画布整理成从左到右的清晰流程',
]

const turns = computed<CanvasAgentTurn[]>(() => state.detail?.turns ?? [])
const busy = computed(() => turns.value.some(isActive))
const awaitingConfirm = computed(() =>
  turns.value.some((t) => t.status === 'awaiting_confirmation'),
)
const canSend = computed(
  () => !!draft.value.trim() && !state.sending && !busy.value,
)

const confirming = ref(false)

function isActive(turn: CanvasAgentTurn): boolean {
  return (
    turn.status === 'queued' ||
    turn.status === 'running' ||
    turn.status === 'awaiting_confirmation'
  )
}

function confirmCallIdOf(ev: CanvasAgentEvent): string {
  const callId = ev.payload['callId']
  return typeof callId === 'string' ? callId : ''
}

function confirmCardState(
  ev: CanvasAgentEvent,
  turn: CanvasAgentTurn,
): 'pending' | 'approved' | 'rejected' | 'expired' {
  const callId = confirmCallIdOf(ev)
  for (const e of turn.events) {
    if (e.type === 'confirmation_resolved' && confirmCallIdOf(e) === callId) {
      return e.payload['approved'] === true ? 'approved' : 'rejected'
    }
  }
  return turn.status === 'awaiting_confirmation' ? 'pending' : 'expired'
}

async function onConfirm(
  turnId: number,
  callId: string,
  approved: boolean,
): Promise<void> {
  if (confirming.value || !callId) return
  confirming.value = true
  try {
    await agent.confirm(turnId, callId, approved)
  } finally {
    confirming.value = false
  }
}

function narrationTextOf(ev: CanvasAgentEvent): string {
  return typeof ev.payload['text'] === 'string' ? ev.payload['text'] : ''
}

function hasNarration(turn: CanvasAgentTurn): boolean {
  return turn.events.some((e) => e.type === 'narration' && narrationTextOf(e))
}

function liveTextOf(turnId: number): string {
  return state.liveText[turnId] ?? ''
}

function toolTitleOf(ev: CanvasAgentEvent): string {
  return String(ev.payload['title'] ?? ev.payload['name'] ?? '')
}

function toolBriefOf(ev: CanvasAgentEvent): string {
  return typeof ev.payload['brief'] === 'string' ? ev.payload['brief'] : ''
}

function toolErrorOf(ev: CanvasAgentEvent): string {
  const err = ev.payload['error']
  return typeof err === 'string' && err.trim() ? err : '执行失败'
}

function turnErrorOf(ev: CanvasAgentEvent): string {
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
  <aside class="ai-drawer panel" aria-label="与 AI 对话">
    <div class="ai-h">
      <Icon name="sparkles" :size="15" />
      <span>与 AI 对话</span>
      <span class="ai-badge">画布创作 Agent</span>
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
        <strong>让助手直接帮你完成画布</strong>
        <p class="muted mini">
          它能看到画布上的节点与连线，帮你新建 /
          修改节点、按端口连线、执行生成并等待结果。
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
            <template v-else-if="ev.type === 'confirmation_requested'">
              <div class="ai-confirm" :class="confirmCardState(ev, turn)">
                <div class="ai-confirm-h">
                  <Icon name="alert" :size="13" />
                  <span>需要你确认：{{ toolTitleOf(ev) }}</span>
                </div>
                <p class="ai-confirm-b">
                  {{
                    toolBriefOf(ev) || '执行画布上的生成节点'
                  }}。确认后才会真正运行，会消耗模型 / 媒体费用。
                </p>
                <div
                  v-if="confirmCardState(ev, turn) === 'pending'"
                  class="ai-confirm-a"
                >
                  <button
                    type="button"
                    class="btn sm primary"
                    :disabled="confirming"
                    @click="onConfirm(turn.id, confirmCallIdOf(ev), true)"
                  >
                    <Icon name="check" :size="12" /> 确认执行
                  </button>
                  <button
                    type="button"
                    class="btn sm"
                    :disabled="confirming"
                    @click="onConfirm(turn.id, confirmCallIdOf(ev), false)"
                  >
                    不执行
                  </button>
                </div>
                <div v-else class="ai-confirm-state mini">
                  {{
                    confirmCardState(ev, turn) === 'approved'
                      ? '已确认执行'
                      : confirmCardState(ev, turn) === 'rejected'
                        ? '未执行（画布保持原样）'
                        : '已失效'
                  }}
                </div>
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
          <div
            v-if="turn.status === 'awaiting_confirmation'"
            class="ai-running waiting"
          >
            <Icon name="alert" :size="12" /> 等待你确认是否执行…
          </div>
          <div v-else-if="isActive(turn)" class="ai-running">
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
        placeholder="描述你想在画布上完成什么，Enter 发送，Shift+Enter 换行"
        :disabled="busy"
        @keydown.enter.exact="onEnter"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      ></textarea>
      <div class="ai-actions">
        <span class="ai-hint muted mini">
          {{
            awaitingConfirm
              ? '等待你确认是否执行生成…'
              : busy
                ? '助手正在操作画布…'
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

.ai-drawer {
  position: absolute;
  top: 72px;
  right: 16px;
  bottom: 16px;
  z-index: 12;
  display: flex;
  flex-direction: column;
  width: min(380px, calc(100% - 32px));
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

.ai-running.waiting {
  color: var(--run);
}

.ai-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border: 1px solid color-mix(in srgb, var(--run) 40%, var(--border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--run) 8%, var(--panel-2));
}

.ai-confirm.approved,
.ai-confirm.expired {
  border-color: var(--border);
  background: var(--panel-2);
}

.ai-confirm.rejected {
  border-color: var(--border);
  background: var(--panel-2);
}

.ai-confirm-h {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
}

.ai-confirm-h .ic {
  flex: none;
  color: var(--run);
}

.ai-confirm.approved .ai-confirm-h .ic,
.ai-confirm.rejected .ai-confirm-h .ic,
.ai-confirm.expired .ai-confirm-h .ic {
  color: var(--text-3);
}

.ai-confirm-b {
  margin: 0;
  color: var(--text-2);
  font-size: 11.5px;
  line-height: 1.55;
  word-break: break-word;
}

.ai-confirm-a {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ai-confirm-state {
  color: var(--text-3);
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
