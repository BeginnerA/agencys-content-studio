<script setup lang="ts">
/**
 * 音乐库：本地 BGM 曲库（磁盘目录 + 同名 *.bgm.json 侧车）的维护页。
 *
 * 为什么要有这一页：自动选曲（bgm_mode=auto）只从这一个目录取曲子，而在此之前曲库只能靠人手写
 * 文件名与侧车 JSON 维护——没有清单、没有缺口视图，直到合成时才被发现「曲库里没一支能用」。
 * 页面解决的是三件看不见的坏事：哪支缺情绪标签（退化成纯时长候选）、哪支没授权溯源（商用风险）、
 * 哪支侧车写坏了（选曲静默回退文件名，作者以为标签生效了）。
 *
 * 目录真源在服务端单点解析（settings 键优先、环境变量兜底），本页经「曲库目录」弹窗改、即时生效；
 * 词表（情绪/风格/分轨/后缀）也来自同一份后端常量，前端不另抄枚举，避免「页面能选、选曲不认」。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '../../components/common/Modal.vue'
import Icon from '../../components/common/Icon.vue'
import AudioPlayer from '../../components/common/AudioPlayer.vue'
import DatePicker from '../../components/common/DatePicker.vue'
import Select from '../../components/common/Select.vue'
import { bgmLibraryApi } from '../../lib/api'
import { bgmExpiryOf, type BgmExpiry } from '../../lib/bgm-expiry'
import { confirmDialog } from '../../lib/confirm'
import { fmtDur, fmtSize, fmtTimeShort } from '../../lib/format'
import type { BgmLibraryList, BgmLibraryTrack } from '../../lib/types'

const data = ref<BgmLibraryList | null>(null)
const loading = ref(true)
const busy = ref(false)
const err = ref('')
const note = ref('')

/** 目录配置弹窗：打开时回填当前生效值，保存成功后整表重载并收起 */
const showDir = ref(false)
const dirInput = ref('')
const dirSaving = ref(false)
const dirErr = ref('')

/** 试听：一次只挂一个播放器，src 变了浏览器自动重新装载 */
const audition = ref('')

/** 到期判定按取数时刻定格：重新扫描时刷新，不挂定时器（跨零点后重扫一次即准） */
const nowMs = ref(Date.now())
type BgmRow = BgmLibraryTrack & { expiry: BgmExpiry | null }
const tracks = computed<BgmRow[]>(() => {
  const now = nowMs.value
  return (data.value?.tracks ?? []).map((t) => ({
    ...t,
    expiry: bgmExpiryOf(t.licenseExpires, now),
  }))
})
const stats = computed(() => data.value?.stats ?? null)
const vocab = computed(
  () => data.value?.vocab ?? { moods: [], styles: [], stems: [], exts: [] },
)
const acceptExts = computed(() => vocab.value.exts.join(','))

const dirSourceText = computed(() => {
  const s = data.value?.dirSource
  if (s === 'settings') return '来自本页设置'
  if (s === 'env') return '来自环境变量 MONTAGE_BGM_DIR'
  return '未配置'
})

/** 顶部按钮的悬停说明：不开弹窗也能看见当前指向哪、从哪来 */
const dirSummary = computed(() => {
  const d = data.value
  if (!d?.dir) return '尚未指定曲库目录，点击配置'
  return `${d.dir}（${dirSourceText.value}${d.exists ? '' : ' · 目录当前不存在'}）`
})

type FilterKey = 'all' | 'no-mood' | 'unlicensed' | 'broken' | 'undecodable'
const FILTERS: Array<{ key: FilterKey; label: string; hint: string }> = [
  { key: 'all', label: '全部', hint: '目录内全部曲目' },
  {
    key: 'no-mood',
    label: '缺情绪标签',
    hint: '侧车没写出情绪 → 选曲只能按时长挑',
  },
  {
    key: 'unlicensed',
    label: '缺授权溯源',
    hint: '侧车 license.source 为空 → 商用出处无法回查',
  },
  {
    key: 'broken',
    label: '侧车写坏',
    hint: '同名 .bgm.json 不是合法 JSON，选曲会静默忽略它',
  },
  {
    key: 'undecodable',
    label: '时长探不出',
    hint: 'ffprobe 读不到时长，这种曲子进合成会打崩混音步',
  },
]
const filter = ref<FilterKey>('all')
const keyword = ref('')

function passes(key: FilterKey, t: BgmLibraryTrack): boolean {
  switch (key) {
    case 'no-mood':
      return t.mood.length === 0
    case 'unlicensed':
      return !t.licensed
    case 'broken':
      return t.sidecarInvalid
    case 'undecodable':
      return data.value?.ffprobeAvailable === true && t.durationSec === null
    default:
      return true
  }
}

const shown = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return tracks.value.filter(
    (t) =>
      passes(filter.value, t) && (!kw || t.name.toLowerCase().includes(kw)),
  )
})
/** 每档筛选项挂当前命中数（含关键词以外的全量口径），让「缺标签 12」这类缺口在切过去之前就能看见 */
const filterCounts = computed(() => {
  const out: Record<string, number> = {}
  for (const f of FILTERS)
    out[f.key] = tracks.value.filter((t) => passes(f.key, t)).length
  return out
})

async function load() {
  loading.value = true
  err.value = ''
  try {
    const d = await bgmLibraryApi.list()
    nowMs.value = Date.now()
    data.value = d
    dirInput.value = d.dir ?? ''
    if (audition.value && !d.tracks.some((t) => t.name === audition.value))
      audition.value = ''
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

function openDir() {
  dirInput.value = data.value?.dir ?? ''
  dirErr.value = ''
  showDir.value = true
}

async function saveDir() {
  dirSaving.value = true
  dirErr.value = ''
  note.value = ''
  try {
    const r = await bgmLibraryApi.setDir(dirInput.value.trim())
    note.value = r.created ? `目录不存在，已新建：${r.dir}` : r.note
    await load()
    showDir.value = false
  } catch (e) {
    dirErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    dirSaving.value = false
  }
}

function useSuggestedDir() {
  if (data.value) dirInput.value = data.value.suggestedDir
}

// 导入：一次可选多个，逐个上传（曲库是磁盘资产，不做批量并发写，进度看得见）
const fileInput = ref<HTMLInputElement | null>(null)
const importProgress = ref('')

function pickFiles() {
  fileInput.value?.click()
}

async function onFilesPicked(ev: Event) {
  const input = ev.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  busy.value = true
  err.value = ''
  note.value = ''
  let ok = 0
  for (let i = 0; i < files.length; i++) {
    importProgress.value = `正在导入 ${i + 1}/${files.length}：${files[i]!.name}`
    try {
      await bgmLibraryApi.importTrack(files[i]!)
      ok += 1
    } catch (e) {
      err.value = `「${files[i]!.name}」导入失败：${e instanceof Error ? e.message : String(e)}${ok < i ? `（此前 ${ok} 支已成功）` : ''}`
      break
    }
  }
  importProgress.value = ''
  busy.value = false
  if (!err.value)
    note.value = `已导入 ${ok} 支曲目${ok < files.length ? `（${files.length - ok} 支未处理）` : ''}，标签可逐支点「编辑标签」补`
  await load()
}

async function removeTrack(t: BgmLibraryTrack) {
  const ok = await confirmDialog({
    title: `从曲库删除「${t.name}」`,
    message:
      '会同时删掉目录里的音频与同名侧车文件。\n已产出的成片不受影响——它们用的是首次选曲时复制进项目的那份副本。',
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  busy.value = true
  err.value = ''
  try {
    if (audition.value === t.name) audition.value = ''
    const r = await bgmLibraryApi.remove(t.name)
    note.value = r.note
    await load()
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

// 侧车编辑：只提交被改动的字段，服务端合并写（人工加的额外键不动）
const showForm = ref(false)
const formErr = ref('')
const form = reactive({
  name: '',
  mood: [] as string[],
  style: [] as string[],
  stems: '',
  bpm: '',
  desc: '',
  licSource: '',
  licOrder: '',
  licScope: '',
  licExpires: '',
})

function openForm(t: BgmLibraryTrack) {
  form.name = t.name
  form.mood = [...t.mood]
  form.style = [...t.style]
  form.stems = t.stems ?? ''
  form.bpm = t.bpm ? String(t.bpm) : ''
  form.desc = t.desc ?? ''
  form.licSource = t.licenseSource ?? ''
  form.licOrder = t.licenseOrderId ?? ''
  formErr.value = ''
  form.licScope = t.licenseScope ?? ''
  form.licExpires = t.licenseExpires ?? ''
  showForm.value = true
}

const LIC_SCOPES: Array<[string, string]> = [
  ['commercial', 'commercial（商用）'],
  ['overseas', 'overseas（海外发行）'],
  ['personal', 'personal（仅个人练习）'],
]
/** 档位列表 = 法务口径的三档 ∪ 曲库里已存在的原值：手写侧车可能填了别的词，
 *  不列进选项就会被 Select 咽掉、保存时静默清成空值（读侧从不吞未知值，写侧也不能） */
const licScopeOptions = computed(() => {
  const known = new Set(LIC_SCOPES.map(([v]) => v))
  const extra =
    known.has(form.licScope) || !form.licScope
      ? []
      : [[form.licScope, `${form.licScope}（侧车原值）`] as [string, string]]
  return [
    { value: '', label: '未填写' },
    ...LIC_SCOPES.map(([value, label]) => ({ value, label })),
    ...extra.map(([value, label]) => ({ value, label })),
  ]
})
const stemsOptions = computed(() => [
  { value: '', label: '未标注' },
  ...vocab.value.stems.map((s) => ({ value: s, label: STEM_TEXT[s] ?? s })),
])
const STEM_TEXT: Record<string, string> = {
  full: 'full（含人声整轨）',
  instrumental: 'instrumental（纯音乐）',
  vocal: 'vocal（人声轨）',
}

function toggleTag(list: string[], tag: string) {
  const i = list.indexOf(tag)
  if (i >= 0) list.splice(i, 1)
  else list.push(tag)
}

async function saveForm() {
  formErr.value = ''
  const t = tracks.value.find((x) => x.name === form.name)
  if (!t) return
  const body: Record<string, unknown> = {}
  if (form.mood.join('|') !== t.mood.join('|')) body.mood = form.mood
  if (form.style.join('|') !== t.style.join('|')) body.style = form.style
  if (form.stems !== (t.stems ?? '')) body.stems = form.stems || null
  if ((form.bpm.trim() || '') !== (t.bpm ? String(t.bpm) : ''))
    body.bpm = form.bpm.trim() ? Number(form.bpm.trim()) : null
  if (form.desc !== (t.desc ?? '')) body.desc = form.desc
  // 授权块是整块替换（不是逐键合并）：四个键全带上，漏一个就等于保存一次抹掉一次
  const license = {
    source: form.licSource.trim(),
    order_id: form.licOrder.trim(),
    scope: form.licScope.trim(),
    expires: form.licExpires.trim(),
  }
  const prevLicense = `${t.licenseSource ?? ''}|${t.licenseOrderId ?? ''}|${t.licenseScope ?? ''}|${t.licenseExpires ?? ''}`
  if (
    `${license.source}|${license.order_id}|${license.scope}|${license.expires}` !==
    prevLicense
  ) {
    body.license =
      license.source || license.order_id || license.scope || license.expires
        ? license
        : null
  }
  if (!Object.keys(body).length) {
    showForm.value = false
    return
  }
  busy.value = true
  try {
    const r = await bgmLibraryApi.saveSidecar(form.name, body)
    note.value = r.note
    showForm.value = false
    await load()
  } catch (e) {
    formErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function toggleAudition(name: string) {
  audition.value = audition.value === name ? '' : name
}

onMounted(load)
</script>

<template>
  <div class="lib-page">
    <div class="page-h">
      <h1>音乐库</h1>
      <span class="sub">
        <template v-if="stats">
          {{ stats.total }} 支 · {{ fmtDur(stats.totalDurationSec) }} · 已授权
          {{ stats.licensed }} · 缺情绪标签 {{ stats.withoutMood }}
        </template>
        <template v-else>本地 BGM 曲库</template>
      </span>
      <div class="page-h-actions">
        <button class="btn" :title="dirSummary" @click="openDir">
          <Icon name="folder" :size="14" /> 曲库目录
        </button>
        <button class="btn" :disabled="loading || busy" @click="load">
          <Icon name="refresh" :size="14" /> 重新扫描
        </button>
        <button class="btn primary" :disabled="busy" @click="pickFiles">
          <Icon name="upload" :size="14" :stroke-width="2.2" /> 导入曲目
        </button>
        <input
          ref="fileInput"
          class="hidden-file"
          type="file"
          :accept="acceptExts"
          multiple
          @change="onFilesPicked"
        />
      </div>
    </div>

    <div v-if="err" class="msg err-text">{{ err }}</div>
    <div v-if="importProgress" class="msg note-text">{{ importProgress }}</div>
    <div v-else-if="note" class="msg note-text">{{ note }}</div>
    <div v-if="data?.exists && !data.ffprobeAvailable" class="msg warn-text">
      没找到
      ffprobe，时长列全部留空——这不是曲子坏了，但选曲只能按「时长未知」参与排序。
    </div>

    <div v-if="!loading && tracks.length" class="tools">
      <input
        v-model="keyword"
        class="kw"
        placeholder="按文件名筛选…"
        spellcheck="false"
      />
      <div class="chips">
        <button
          v-for="f in FILTERS"
          :key="f.key"
          class="chip"
          :class="{ on: filter === f.key }"
          :title="f.hint"
          @click="filter = f.key"
        >
          {{ f.label }}<span class="n">{{ filterCounts[f.key] ?? 0 }}</span>
        </button>
      </div>
    </div>

    <div v-if="loading" class="empty">
      扫描曲库中…（首次要逐支读时长，曲目多会慢一些）
    </div>
    <div v-else-if="!data" class="empty">
      曲库信息取不到，先确认服务已启动。
    </div>
    <div v-else-if="!data.dir" class="empty">
      还没有指定曲库目录——没有曲库时，模板里的自动选曲一支候选都拿不到。
      <div class="empty-cta">
        <button class="btn primary" @click="openDir">配置曲库目录</button>
      </div>
      <span class="hint"
        >填绝对路径（目录不存在会当场建好），再把曲子拷进去，或直接用「导入曲目」上传。</span
      >
    </div>
    <div v-else-if="!data.exists" class="empty">
      目录
      <code>{{ data.dir }}</code>
      当前不存在（被移走或还没建）。
      <div class="empty-cta">
        <button class="btn" @click="openDir">重新指一个路径</button>
      </div>
      <span class="hint"
        >也可以在这个弹窗里直接保存一次，让系统把目录建出来。</span
      >
    </div>
    <div v-else-if="!tracks.length" class="empty">
      <code>{{ data.dir }}</code> 里还没有
      {{ vocab.exts.join('/') }}
      音频。点右上角「导入曲目」，或把正版曲直接拷进这个目录后「重新扫描」。
    </div>
    <div v-else-if="!shown.length" class="empty">
      当前筛选下没有曲目{{ keyword ? `（关键词「${keyword}」）` : '' }}。
    </div>

    <div v-else class="list">
      <div v-for="t in shown" :key="t.name" class="row panel">
        <div class="rmain">
          <div class="nm" :title="t.name">{{ t.name }}</div>
          <div class="meta">
            <span class="mono">{{ fmtDur(t.durationSec) }}</span>
            <span class="dot">·</span>
            <span class="mono">{{ fmtSize(t.size) }}</span>
            <span class="dot">·</span>
            <span>{{ fmtTimeShort(t.modifiedAt) }}</span>
            <template v-if="t.expiry">
              <span v-if="t.expiry.tone === 'plain'" class="dot">·</span>
              <span
                :class="
                  t.expiry.tone === 'plain' ? 'mono' : 'badge ' + t.expiry.tone
                "
                :title="t.expiry.hint"
                >{{ t.expiry.text }}</span
              >
            </template>
            <span
              v-if="!t.hasSidecar"
              class="badge skip"
              title="没有同名 .bgm.json，情绪/授权全靠文件名内联提示"
              >无侧车</span
            >
            <span
              v-if="t.sidecarInvalid"
              class="badge warn"
              title="同名 .bgm.json 解析不出 JSON，选曲会忽略它"
              >侧车非法</span
            >
            <span v-if="!t.licensed" class="badge warn">缺授权溯源</span>
            <span
              v-if="t.durationSec === null && data?.ffprobeAvailable"
              class="badge warn"
              title="ffprobe 读不出正时长；这种文件进混音会打崩合成步"
              >时长探不出</span
            >
          </div>
          <div class="tags">
            <span v-for="m in t.mood" :key="`m${m}`" class="tag mood">{{
              m
            }}</span>
            <span v-for="s in t.style" :key="`s${s}`" class="tag">{{ s }}</span>
            <span v-if="t.stems" class="tag stem">{{ t.stems }}</span>
            <span v-if="t.bpm" class="tag">{{ t.bpm }} BPM</span>
            <span v-if="!t.mood.length" class="tag miss"
              >无情绪标签 → 只按时长选</span
            >
          </div>
          <div v-if="t.desc" class="desc muted">{{ t.desc }}</div>
          <AudioPlayer
            v-if="audition === t.name"
            class="player"
            :src="bgmLibraryApi.fileUrl(t.name, t.modifiedAt)"
            :label="`试听 ${t.name}`"
          />
        </div>
        <div class="ops">
          <button class="btn tiny" @click="toggleAudition(t.name)">
            <Icon :name="audition === t.name ? 'stop' : 'play'" :size="12" />
            {{ audition === t.name ? '收起' : '试听' }}
          </button>
          <button class="btn tiny" @click="openForm(t)">
            <Icon name="pencil" :size="12" /> 编辑标签
          </button>
          <button
            class="btn tiny danger"
            :disabled="busy"
            @click="removeTrack(t)"
          >
            <Icon name="trash" :size="12" /> 删除
          </button>
        </div>
      </div>
    </div>

    <Modal
      v-if="showDir"
      title="曲库目录"
      :width="620"
      @close="showDir = false"
    >
      <div class="form">
        <div class="fld">
          <label>当前生效</label>
          <div class="cur">
            <code>{{ data?.dir ?? '未配置' }}</code>
            <span class="badge" :class="data?.dir === null ? 'skip' : 'ok'">{{
              dirSourceText
            }}</span>
            <span v-if="data?.dir && !data.exists" class="badge warn"
              >目录当前不存在</span
            >
          </div>
        </div>
        <div class="fld">
          <label>改成别的目录</label>
          <div class="dir-row">
            <input
              v-model="dirInput"
              class="dir"
              placeholder="绝对路径，例如 D:\music\bgm"
              spellcheck="false"
            />
            <button
              v-if="data?.suggestedDir"
              class="btn tiny"
              @click="useSuggestedDir"
            >
              用建议目录
            </button>
          </div>
          <p class="hint">
            填绝对路径；目录不存在时保存会当场建好，改完立即生效，不用重启服务。
          </p>
        </div>
        <p class="hint">
          自动选曲只从这个目录取曲子（支持 {{ vocab.exts.join(' / ') }}，同名
          <code>.bgm.json</code>
          存标签），且只扫这一层——子目录里的曲子看不见。曲库文件请自己备份；删曲子不影响已产出的成片，首次选曲时已经复制进项目了。
        </p>
        <div v-if="dirErr" class="err-text">{{ dirErr }}</div>
      </div>
      <template #footer>
        <div class="modal-ops">
          <button class="btn" @click="showDir = false">取消</button>
          <span class="spacer" />
          <button class="btn primary" :disabled="dirSaving" @click="saveDir">
            保存
          </button>
        </div>
      </template>
    </Modal>

    <Modal
      v-if="showForm"
      :title="`编辑标签 · ${form.name}`"
      :width="660"
      @close="showForm = false"
    >
      <div class="form">
        <div class="fld">
          <label>情绪（可多选）</label>
          <div class="chips">
            <button
              v-for="m in vocab.moods"
              :key="m"
              class="chip"
              :class="{ on: form.mood.includes(m) }"
              @click="toggleTag(form.mood, m)"
            >
              {{ m }}
            </button>
          </div>
          <p class="hint">
            自动选曲按情绪向量就近匹配；这里的情绪词会参与编码，非枚举词也能填（进原始词表）。
          </p>
        </div>
        <div class="fld">
          <label>风格（可多选）</label>
          <div class="chips">
            <button
              v-for="s in vocab.styles"
              :key="s"
              class="chip"
              :class="{ on: form.style.includes(s) }"
              @click="toggleTag(form.style, s)"
            >
              {{ s }}
            </button>
          </div>
        </div>
        <div class="fld-row">
          <div class="fld">
            <label>分轨</label>
            <Select v-model="form.stems" :options="stemsOptions" />
          </div>
          <div class="fld bpm">
            <label>BPM</label>
            <input v-model="form.bpm" inputmode="numeric" placeholder="选填" />
          </div>
        </div>
        <div class="fld">
          <label>备注</label>
          <textarea
            v-model="form.desc"
            rows="2"
            placeholder="这支适合什么段落／哪一集用过"
          />
        </div>
        <div class="fld">
          <label>授权溯源</label>
          <div class="fld-row">
            <div class="fld">
              <input
                v-model="form.licSource"
                placeholder="出处（曲多多 / Mureka / 自购）"
                spellcheck="false"
              />
            </div>
            <div class="fld">
              <input
                v-model="form.licOrder"
                placeholder="单号 / ISRC（选填）"
                spellcheck="false"
              />
            </div>
          </div>
          <div class="fld-row">
            <div class="fld">
              <Select v-model="form.licScope" :options="licScopeOptions" />
            </div>
            <div class="fld">
              <DatePicker
                v-model="form.licExpires"
                placeholder="到期日（选填）"
                aria-label="授权到期日"
              />
            </div>
          </div>
          <p class="hint">
            出处填了才算「已授权」；留空则本支在预检里计入缺授权溯源。系统不替你保证授权，只让它看得见。
          </p>
        </div>
        <div v-if="formErr" class="err-text">{{ formErr }}</div>
      </div>
      <template #footer>
        <div class="modal-ops">
          <button class="btn" @click="showForm = false">取消</button>
          <span class="spacer" />
          <button class="btn primary" :disabled="busy" @click="saveForm">
            保存
          </button>
        </div>
      </template>
    </Modal>
  </div>
</template>

<style scoped src="./list.css"></style>
