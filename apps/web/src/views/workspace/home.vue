<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import ParamSelect from './ParamSelect.vue'
import { fmtTime } from '../../lib/format'
import { creationChatApi, newRequestKey, workspaceApi } from '../../lib/api'
import { ApiError } from '../../lib/api/core'
import { confirmDialog } from '../../lib/confirm'
import {
  CREATION_FOREIGN_MESSAGE,
  deleteWithOwnershipRetry,
} from '../../lib/delete-ownership'
import { useHomeTopics, type TopicChip } from './use-home-topics'
import type { WorkspaceListItem } from '../../lib/types'

type ParamKey = 'ratio' | 'lang' | 'subtitle'
type StatusTone = 'ok' | 'warn' | 'run' | 'dim'

interface ParamDef {
  key: ParamKey
  label: string
  options: string[]
  phrase: (value: string) => string
}

const router = useRouter()
const idea = ref('')
const busy = ref(false)
const error = ref('')
const items = ref<WorkspaceListItem[]>([])
const total = ref(0)
const loadingList = ref(false)
const files = ref<{ file: File; name: string }[]>([])
const fileInput = ref<HTMLInputElement | null>(null)
const areaEl = ref<HTMLTextAreaElement | null>(null)
const brokenCovers = ref<Record<number, boolean>>({})
/** 封面画幅（资产 id → 横板）：原图宽高要到加载完成才可知，判档后交给样式分档裁切 */
const landCovers = ref<Record<number, boolean>>({})
const dragging = ref(false)
const expanded = ref(false)

const PARAM_DEFS: ParamDef[] = [
  {
    key: 'ratio',
    label: '画幅',
    options: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    phrase: (v) => `画幅 ${v}`,
  },
  {
    key: 'lang',
    label: '语言',
    options: ['中文', '英文'],
    phrase: (v) => `旁白语言 ${v}`,
  },
  {
    key: 'subtitle',
    label: '字幕',
    options: ['开启', '关闭'],
    phrase: (v) => `字幕${v}`,
  },
]

const params = reactive<Record<ParamKey, string>>({
  ratio: '16:9',
  lang: '中文',
  subtitle: '开启',
})

const PREVIEW_LIMIT = 24
const PAGE_LIMIT = 50

const FLOW_STEPS = ['输入目标', '生成脚本', '确认分镜', '配音合成', '审核导出']

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return e instanceof Error ? e.message : String(e)
}

// ===== 选题卡：取数与解析上提为同名 composable（≤800 行红线拆分，行为零变更） =====
const { chips, hasTopics, rollSeq, rollChips, loadTopicChips } = useHomeTopics()

function useChip(t: TopicChip): void {
  if (busy.value) return
  idea.value = t.sentence
  void nextTick(() => {
    grow()
    areaEl.value?.focus()
  })
}

function grow(): void {
  const el = areaEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight + 2, 240)}px`
}

function setParam(key: ParamKey, value: string): void {
  if (busy.value) return
  params[key] = value
}

function composeRequest(base: string): string {
  const extras = PARAM_DEFS.map((def) => def.phrase(params[def.key])).filter(
    Boolean,
  )
  return `${base}（偏好设置，按本次需要采用：${extras.join('，')}）`
}

// 服务端 pageQuery 把 limit 钳到 50，展开全部只能按 offset 逐页取到 total
async function loadList(): Promise<void> {
  loadingList.value = true
  try {
    if (!expanded.value) {
      const res = await workspaceApi.list(`?limit=${PREVIEW_LIMIT}&offset=0`)
      items.value = res.items
      total.value = res.total
      return
    }
    const acc: WorkspaceListItem[] = []
    let count = 0
    while (acc.length < count || acc.length === 0) {
      const res = await workspaceApi.list(
        `?limit=${PAGE_LIMIT}&offset=${acc.length}`,
      )
      count = res.total
      if (!res.items.length) break
      acc.push(...res.items)
    }
    items.value = acc
    total.value = count
  } catch (e) {
    error.value = errText(e)
  } finally {
    loadingList.value = false
  }
}

function toggleMore(): void {
  if (loadingList.value) return
  expanded.value = !expanded.value
  void loadList()
}

// ===== 删除创作记录 =====
// 是否在途、要不要保留项目一律由服务端判定（前端不复制一份状态谓词，容易和写侧漂移），
// 被拒时把服务端原话贴在本区下方；回执不能写在卡片里——删成功后这张卡就从列表里消失了。
const delBusy = ref(0)
const delNotice = ref('')
const delError = ref('')

async function removeItem(item: WorkspaceListItem): Promise<void> {
  if (delBusy.value) return
  const ok = await confirmDialog({
    title: '删除创作记录',
    message:
      `删除「${item.title}」这条创作记录？\n` +
      '还没立项的会连同它临时建的项目一并清除，删完不留任何记录；' +
      '已经立项的作品连同全部产物保留在项目里，只删这条对话记录。',
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  delBusy.value = item.id
  delNotice.value = ''
  delError.value = ''
  try {
    const res = await deleteWithOwnershipRetry(
      (confirmed) => workspaceApi.remove(item.id, confirmed),
      CREATION_FOREIGN_MESSAGE,
    )
    await loadList()
    delNotice.value =
      res.mode === 'draft_purged'
        ? '已删除（尚未立项，没留任何项目）'
        : res.reason || '已删除创作记录（项目保留）'
  } catch (e) {
    delError.value = errText(e)
  } finally {
    delBusy.value = 0
  }
}

function pickFiles(): void {
  fileInput.value?.click()
}

function addFiles(list: File[]): void {
  if (busy.value) return
  const accepted = list.filter(
    (f) =>
      f.type.startsWith('image/') ||
      f.type.startsWith('video/') ||
      f.type.startsWith('audio/'),
  )
  if (!accepted.length && list.length) {
    error.value = '参考仅支持图片 / 视频 / 音频文件'
    return
  }
  for (const file of accepted) {
    if (files.value.length >= 8) {
      error.value = '一次最多添加 8 个参考素材'
      break
    }
    files.value.push({ file, name: file.name })
  }
}

function onFiles(e: Event): void {
  const input = e.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  addFiles(picked)
}

function onDragOver(e: DragEvent): void {
  if (e.dataTransfer?.types?.includes('Files')) dragging.value = true
}

function onDrop(e: DragEvent): void {
  dragging.value = false
  addFiles(Array.from(e.dataTransfer?.files ?? []))
}

function removeFile(index: number): void {
  files.value.splice(index, 1)
}

function coverOf(item: WorkspaceListItem): string | null {
  const id = item.coverAssetId ?? null
  if (!id || brokenCovers.value[id]) return null
  return `/api/v1/assets/${id}/thumb?v=2`
}

/** 虚化衬底取同一张缩略图：URL 只由数字资产 id 拼成，无外部输入 */
function coverStyle(
  item: WorkspaceListItem,
): Record<string, string> | undefined {
  const src = coverOf(item)
  return src ? { '--cover-bg': `url("${src}")` } : undefined
}

function onCoverError(id: number): void {
  brokenCovers.value[id] = true
}

function onCoverLoad(item: WorkspaceListItem, e: Event): void {
  const id = item.coverAssetId
  const img = e.target as HTMLImageElement
  if (!id || !img.naturalWidth) return
  landCovers.value[id] = img.naturalWidth >= img.naturalHeight
}

function isLandCover(item: WorkspaceListItem): boolean {
  const id = item.coverAssetId
  return !!id && !!landCovers.value[id]
}

function statusOf(item: WorkspaceListItem): {
  label: string
  tone: StatusTone
} {
  if (item.status === 'working') return { label: '制作中', tone: 'run' }
  if (item.status === 'waiting_user') return { label: '待确认', tone: 'warn' }
  if (item.versionCount > 0) return { label: '已完成', tone: 'ok' }
  return { label: '草稿', tone: 'dim' }
}

async function go(): Promise<void> {
  const base = idea.value.trim()
  if (!base || busy.value) return
  busy.value = true
  error.value = ''
  let sessionId = 0
  try {
    const text = composeRequest(base)
    const prepared = await workspaceApi.prepare(text, newRequestKey('ws'))
    sessionId = prepared.sessionId
    const assetIds: number[] = []
    for (const item of files.value) {
      const uploaded = await creationChatApi.uploadAttachment(
        sessionId,
        item.file,
      )
      assetIds.push(uploaded.assetId)
    }
    await workspaceApi.startTurn(sessionId, {
      content: text,
      requestKey: newRequestKey('turn'),
      ...(assetIds.length ? { attachmentIds: assetIds } : {}),
    })
    await router.push(`/create/${sessionId}`)
  } catch (e) {
    error.value = errText(e)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void loadList()
  void loadTopicChips()
})
</script>

<template>
  <div class="home">
    <div class="desk">
      <main class="stage">
        <nav class="crumb" aria-label="位置">
          <span>工作台</span>
          <span class="crumb-sep" aria-hidden="true">/</span>
          <b>轻松创作</b>
        </nav>

        <section class="hero-card" aria-label="创作需求">
          <div class="eyebrow">
            <span class="eyebrow-dot" aria-hidden="true" />
            <span class="mono">AI CREATION STUDIO</span>
          </div>
          <h1 class="title">想做一条什么视频？</h1>
          <p class="lede">
            一句话说清目标，助手自动查能力、写脚本、出图、配音、合成；<br />
            完成后还能继续修改镜头、节奏和配乐。
          </p>

          <form
            class="dock"
            :class="{ busy, dragging }"
            @submit.prevent="go"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <label class="sr-only" for="home-idea">创作需求</label>
            <textarea
              id="home-idea"
              ref="areaEl"
              v-model="idea"
              class="dock-input"
              rows="3"
              maxlength="6000"
              :disabled="busy"
              placeholder="例如：做一条 30 秒的咖啡科普短视频，轻松一点，中文旁白"
              aria-label="创作需求"
              @input="grow"
              @keydown.enter.exact.prevent="go"
            />

            <div v-if="files.length" class="tray">
              <span v-for="(f, i) in files" :key="i" class="chip">
                <Icon name="upload" :size="12" />
                <span class="chip-name">{{ f.name }}</span>
                <button
                  class="chip-x"
                  type="button"
                  title="移除参考"
                  aria-label="移除参考"
                  @click="removeFile(i)"
                >
                  ×
                </button>
              </span>
            </div>

            <div class="dock-bar">
              <div class="dock-tools">
                <input
                  ref="fileInput"
                  class="file-in"
                  type="file"
                  accept="image/*,video/*,audio/*"
                  multiple
                  @change="onFiles"
                />
                <button
                  class="tool-btn"
                  type="button"
                  :disabled="busy"
                  @click="pickFiles"
                >
                  <Icon name="upload" :size="14" /> 添加参考
                </button>
                <span class="tool-hint">图片 / 视频 / 音频，最多 8 个</span>
              </div>
              <div class="dock-actions">
                <button
                  class="cta"
                  type="submit"
                  :disabled="busy || !idea.trim()"
                  :title="!idea.trim() ? '先写一句想做什么视频' : ''"
                >
                  {{ busy ? '正在开始…' : '开始创作' }}
                </button>
              </div>
            </div>

            <div v-if="dragging" class="drop-veil" aria-hidden="true">
              <Icon name="upload" :size="18" />
              <span>松手添加参考素材</span>
            </div>
          </form>

          <p v-if="error" class="err" role="alert">
            <Icon name="alert" :size="13" /> {{ error }}
          </p>

          <div class="params" aria-label="视频参数">
            <ParamSelect
              v-for="def in PARAM_DEFS"
              :key="def.key"
              :label="def.label"
              :options="def.options"
              :model-value="params[def.key]"
              @update:model-value="setParam(def.key, $event)"
            />
          </div>
        </section>

        <div class="flow-strip" aria-label="创作流程">
          <ol>
            <li
              v-for="(step, i) in FLOW_STEPS"
              :key="step"
              :class="{ on: i === 0 }"
            >
              <span class="flow-step">{{ step }}</span>
              <span
                v-if="i < FLOW_STEPS.length - 1"
                class="flow-arrow"
                aria-hidden="true"
              />
            </li>
          </ol>
        </div>

        <section
          class="topic-sec"
          :aria-label="hasTopics ? '选题库推荐' : '试试'"
        >
          <div class="sec-head">
            <div class="sec-titles">
              <h2>{{ hasTopics ? '选题库推荐' : '试试' }}</h2>
              <p class="sec-tagline">
                {{
                  hasTopics
                    ? '来自你跑过的选题雷达'
                    : '先写一句想做的视频，或挑一句改'
                }}
              </p>
            </div>
            <div class="sec-side">
              <span v-if="!hasTopics" class="sec-hint"
                >跑一次选题雷达，这里就换成你自己的选题</span
              >
              <button
                v-if="hasTopics"
                class="sec-more"
                type="button"
                title="从选题库再随机换一批"
                @click="rollChips"
              >
                <Icon name="refresh" :size="12" />
                <span>换一批</span>
              </button>
            </div>
          </div>

          <div class="topic-grid">
            <button
              v-for="(t, i) in chips"
              :key="`${rollSeq}-${i}`"
              class="topic-card"
              type="button"
              :disabled="busy"
              :aria-label="`填入需求：${t.title}`"
              @click="useChip(t)"
            >
              <span class="topic-tag mono">{{ t.tag }}</span>
              <span class="topic-title">{{ t.title }}</span>
              <!-- 静态示例的标题就是那句话本身，重复一遍只会把卡面填满没用的字 -->
              <span v-if="t.sentence !== t.title" class="topic-sentence">
                {{ t.sentence }}
              </span>
              <span class="topic-cta">
                <Icon name="pencil" :size="12" />
                <span>填入需求，改完再开始</span>
                <Icon class="cta-x" name="chevron-right" :size="12" />
              </span>
            </button>
          </div>
        </section>
      </main>

      <aside class="recent" aria-label="最近项目">
        <div class="recent-head">
          <Icon class="recent-ic" name="flag" :size="15" />
          <h2>最近项目</h2>
          <span v-if="total" class="count mono">{{ total }}</span>
          <button
            v-if="expanded || total > items.length"
            class="recent-more"
            type="button"
            :disabled="loadingList"
            @click="toggleMore"
          >
            <span>{{ expanded ? '收起' : `查看全部 ${total}` }}</span>
            <Icon
              :name="expanded ? 'chevron-down' : 'chevron-right'"
              :size="12"
            />
          </button>
          <button
            class="refresh"
            type="button"
            title="刷新列表"
            aria-label="刷新列表"
            :disabled="loadingList"
            @click="loadList"
          >
            <Icon name="refresh" :size="14" />
          </button>
        </div>

        <div class="recent-panel">
          <div
            v-if="loadingList && !items.length"
            class="rlist"
            aria-hidden="true"
          >
            <div v-for="i in 3" :key="i" class="rsk">
              <span class="rsk-cover" />
              <span class="rsk-main">
                <span class="rsk-line w60" />
                <span class="rsk-line w40" />
                <span class="rsk-line w80" />
              </span>
            </div>
          </div>

          <div v-else-if="!items.length" class="recent-empty">
            <span class="re-empty-ic"><Icon name="film" :size="20" /></span>
            <p class="re-empty-t">还没有创作记录</p>
            <p class="re-empty-s">
              在左边写一句想做的视频，或挑一句选题，开始第一条作品。
            </p>
          </div>

          <div v-else class="rlist">
            <RouterLink
              v-for="item in items"
              :key="item.id"
              class="rcard"
              :to="`/create/${item.id}`"
            >
              <div
                class="rcover"
                :class="{ ph: !coverOf(item) }"
                :style="coverStyle(item)"
              >
                <img
                  v-if="coverOf(item)"
                  :src="coverOf(item)!"
                  :class="{ land: isLandCover(item) }"
                  alt=""
                  loading="lazy"
                  @load="onCoverLoad(item, $event)"
                  @error="onCoverError(item.coverAssetId!)"
                />
                <Icon v-else name="film" :size="20" />
              </div>
              <div class="rbody">
                <div class="rtop">
                  <span class="rtitle">{{ item.title }}</span>
                  <span class="rstat" :class="statusOf(item).tone">
                    <span class="stat-dot" aria-hidden="true" />
                    {{ statusOf(item).label }}
                  </span>
                </div>
                <div class="rrow">
                  <span v-if="item.versionCount" class="ver mono"
                    >v{{ item.versionCount }}</span
                  >
                  <button
                    class="rdel"
                    type="button"
                    title="删除这条创作记录"
                    aria-label="删除这条创作记录"
                    :disabled="delBusy > 0"
                    @click.prevent.stop="removeItem(item)"
                  >
                    <Icon
                      :name="delBusy === item.id ? 'refresh' : 'trash'"
                      :size="13"
                    />
                  </button>
                </div>
                <div class="rtime">{{ fmtTime(item.updatedAt) }}</div>
                <p v-if="item.brief" class="rbrief">{{ item.brief }}</p>
              </div>
            </RouterLink>
          </div>

          <div
            v-if="!loadingList && items.length && total <= items.length"
            class="rlist-end"
          >
            已显示全部 {{ total }} 条
          </div>

          <div v-if="delNotice" class="del-notice" role="status">
            <Icon name="check" :size="13" /> {{ delNotice }}
          </div>
          <div v-if="delError" class="del-notice err" role="alert">
            <Icon name="alert" :size="13" /> {{ delError }}
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped src="./home.css"></style>
