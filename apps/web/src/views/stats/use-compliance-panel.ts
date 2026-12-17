/**
 * 合规词库面板状态（自 CompliancePanel.vue 拆出，行为零变更；≤800 行红线拆分）。
 * 持有「词库行级增删改」与「词库补充建议采纳」两块面板的全部状态与逻辑，SFC 只留模板与样式。
 *
 * - 词库真源是服务端 workspace/compliance/words.txt：每次审核现读文件，保存即生效、无缓存
 * - 规则以磁盘行号定位，改删请求同时回传该行当前的 (类别, 词)；与磁盘不符服务端返 409
 *   ——手工编辑过文件或并发删行会让行号漂移，此时只刷新列表取回真实现场，不按位置硬写
 * - source='builtin' = 词库文件缺失、当前生效的是代码内置基准地板；内置地板不在文件里，
 *   按行改删不会生效，所以明细行 editable=false，只留「新增」与「恢复出厂」两个出口
 * - 补充建议：从既有已付费复审结论聚合候选新词（零新 LLM 计费），勾选后采纳进词库
 * 不猜测/保留人工：建议一律 warn 起步（升 block 属法务判断）；采纳只跳过重复，不覆盖既有行的级别。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ApiError, complianceApi, projectApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import type {
  ComplianceRuleItem,
  ComplianceRulesList,
  Project,
  SuggestedRule,
} from '../../lib/types'

type DraftLevel = 'block' | 'warn'
/** 级别只有两档：分段按钮直接写回字面量，不走原生下拉（展开列表由系统绘制，与暗色主题脱节） */
export const LEVELS = ['block', 'warn'] as const
export const LEVEL_FILTERS: Array<{
  value: string
  label: string
  tint: string
}> = [
  { value: '', label: '全部级别', tint: '' },
  { value: 'block', label: 'block', tint: 'lv-block' },
  { value: 'warn', label: 'warn', tint: 'lv-warn' },
]
/** 编辑行的类别下拉里「＋ 新类别…」这个候选的哨兵值（不是合法类别名） */
export const NEW_CATEGORY = '__new__'

interface RuleDraft {
  category: string
  word: string
  level: DraftLevel
  maxCount: number
}

export function useCompliancePanel() {
  const loading = ref(true)
  const err = ref('')
  const msg = ref('')

  const projects = ref<Project[]>([])
  const projectId = ref<number | ''>('')

  const list = ref<ComplianceRulesList | null>(null)
  const suggestions = ref<SuggestedRule[]>([])
  const selected = ref<Set<string>>(new Set())
  const loadingSuggest = ref(false)
  const adopting = ref(false)
  /** 词库写操作进行中：同一时刻只放一笔，避免两行编辑互相覆盖 */
  const busy = ref(false)

  const filters = reactive({ q: '', category: '', level: '' })

  /** 新增表单是表格上方的一行内联表单（词库维护是短平快动作，不弹窗） */
  const adding = ref(false)
  const draft = reactive<RuleDraft>({
    category: '',
    word: '',
    level: 'warn',
    maxCount: 0,
  })

  /** 行内编辑：同一时刻只编辑一行，身份用磁盘行号 */
  const editingLine = ref<number | null>(null)
  const editDraft = reactive<RuleDraft>({
    category: '',
    word: '',
    level: 'warn',
    maxCount: 0,
  })
  /** 编辑行的类别：默认从已有类别里选，选「新类别」才切输入框（候选下拉组件会被表格内滚容器裁掉） */
  const catCustom = ref(false)

  const items = computed(() => list.value?.items ?? [])
  const catList = computed(() =>
    list.value
      ? Object.entries(list.value.byCategory).sort((a, b) => b[1] - a[1])
      : [],
  )
  const catOptions = computed(() => catList.value.map(([c]) => c))
  /** 编辑行的候选 = 词库已有类别 ∪ 该行当前类别（手填过的类别不会从下拉里消失） */
  const catChoices = computed(() => {
    const set = new Set(catOptions.value)
    if (editDraft.category && editDraft.category !== NEW_CATEGORY)
      set.add(editDraft.category)
    return [...set]
  })
  const filtering = computed(
    () => !!(filters.q || filters.category || filters.level),
  )
  /** 空词库是风险状态而非中性状态：合规扫描等于没做，必须显式标红 */
  const emptyLibrary = computed(
    () => list.value?.source === 'file' && list.value.total === 0,
  )

  function fail(e: unknown): void {
    err.value = e instanceof Error ? e.message : String(e)
  }

  /** 409 = 本地行号或身份已过期，服务端才是现场；回读列表，不让用户对着旧表反复点保存 */
  function isConflict(e: unknown): boolean {
    return e instanceof ApiError && e.status === 409
  }

  async function loadRules(): Promise<void> {
    err.value = ''
    try {
      list.value = await complianceApi.listRules({ ...filters })
    } catch (e) {
      fail(e)
    }
  }

  /** 搜索输入防抖：逐字符打服务端会把一次筛选打成十次请求 */
  let timer: ReturnType<typeof setTimeout> | null = null
  function onQuery(): void {
    if (timer) clearTimeout(timer)
    timer = setTimeout(loadRules, 300)
  }
  onBeforeUnmount(() => {
    if (timer) clearTimeout(timer)
  })

  function toggleCategory(c: string): void {
    filters.category = filters.category === c ? '' : c
    loadRules()
  }

  function clearFilters(): void {
    filters.q = ''
    filters.category = ''
    filters.level = ''
    loadRules()
  }
  /** 级别筛选点同一档不重发请求 */
  function setLevel(v: string): void {
    if (filters.level === v) return
    filters.level = v
    loadRules()
  }
  function startAdd(): void {
    editingLine.value = null
    adding.value = true
    draft.category = filters.category || catOptions.value[0] || ''
    draft.word = ''
    draft.level = 'warn'
    draft.maxCount = 0
  }

  async function saveAdd(): Promise<void> {
    if (!draft.word.trim()) return
    busy.value = true
    err.value = ''
    msg.value = ''
    try {
      const r = await complianceApi.addRules([{ ...draft }])
      msg.value =
        r.added > 0
          ? `已新增「${draft.word}」（词库共 ${r.total} 条）`
          : `「${draft.word}」已在词库中，未重复写入`
      adding.value = false
      await loadRules()
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }

  function startEdit(row: ComplianceRuleItem): void {
    adding.value = false
    editingLine.value = row.lineNo
    catCustom.value = false
    editDraft.category = row.category
    editDraft.word = row.word
    editDraft.level = row.level
    editDraft.maxCount = row.maxCount
  }

  function cancelEdit(): void {
    editingLine.value = null
    catCustom.value = false
  }

  /** 选「新类别」后切输入框手填：下拉不会凭空造出一个候选外的类别，手填才允许 */
  function onCatPick(e: Event): void {
    if ((e.target as HTMLSelectElement).value !== NEW_CATEGORY) return
    catCustom.value = true
    editDraft.category = ''
  }

  async function saveEdit(row: ComplianceRuleItem): Promise<void> {
    busy.value = true
    err.value = ''
    msg.value = ''
    try {
      await complianceApi.updateRule(
        row.lineNo,
        {
          category: editDraft.category,
          word: editDraft.word,
          level: editDraft.level,
          maxCount: editDraft.maxCount,
        },
        { category: row.category, word: row.word },
      )
      msg.value = `已更新「${editDraft.word}」`
      editingLine.value = null
      await loadRules()
    } catch (e) {
      fail(e)
      if (isConflict(e)) await loadRules()
    } finally {
      busy.value = false
    }
  }

  async function removeRow(row: ComplianceRuleItem): Promise<void> {
    const ok = await confirmDialog({
      title: '删除词库规则',
      message: `删除「${row.category}|${row.word}」？删除后该词不再参与合规扫描，保存即生效。`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
    busy.value = true
    err.value = ''
    msg.value = ''
    try {
      const r = await complianceApi.deleteRule(row.lineNo, {
        category: row.category,
        word: row.word,
      })
      msg.value = `已删除「${row.word}」（词库共 ${r.total} 条）`
      if (editingLine.value === row.lineNo) editingLine.value = null
      await loadRules()
    } catch (e) {
      fail(e)
      if (isConflict(e)) await loadRules()
    } finally {
      busy.value = false
    }
  }

  async function resetBuiltin(): Promise<void> {
    const ok = await confirmDialog({
      title: '恢复出厂基准词',
      message:
        '用代码内置的出厂词库（广告极限词 + 各内容禁令与标识义务法规族）重建词库文件？当前词库内容会被整体覆盖，不可撤销。',
      confirmText: '恢复出厂',
      danger: true,
    })
    if (!ok) return
    busy.value = true
    err.value = ''
    msg.value = ''
    try {
      const r = await complianceApi.resetBuiltin()
      msg.value = `已写入内置基准词 ${r.total} 条`
      clearFilters()
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function loadSuggest(): Promise<void> {
    loadingSuggest.value = true
    err.value = ''
    msg.value = ''
    selected.value = new Set()
    try {
      const r = await complianceApi.suggest(
        projectId.value === '' ? undefined : (projectId.value as number),
      )
      suggestions.value = r.items
    } catch (e) {
      fail(e)
    } finally {
      loadingSuggest.value = false
    }
  }

  function keyOf(r: SuggestedRule): string {
    return `${r.category}\u0000${r.word}`
  }
  function toggle(r: SuggestedRule): void {
    const k = keyOf(r)
    if (selected.value.has(k)) selected.value.delete(k)
    else selected.value.add(k)
  }

  function toggleAll(): void {
    if (selected.value.size === suggestions.value.length)
      selected.value = new Set()
    else selected.value = new Set(suggestions.value.map(keyOf))
  }

  async function adopt(): Promise<void> {
    const picked = suggestions.value.filter((r) => selected.value.has(keyOf(r)))
    if (!picked.length) return
    adopting.value = true
    err.value = ''
    msg.value = ''
    try {
      const r = await complianceApi.addRules(
        picked.map((p) => ({
          category: p.category,
          word: p.word,
          level: p.level,
        })),
      )
      msg.value = `已追加 ${r.added} 条新词进词库（当前共 ${r.total} 条）`
      if (r.skipped) msg.value += `，${r.skipped} 条重复跳过`
      await loadRules()
      await loadSuggest()
    } catch (e) {
      fail(e)
    } finally {
      adopting.value = false
    }
  }
  onMounted(async () => {
    loading.value = true
    try {
      const [pr] = await Promise.all([projectApi.list(), loadRules()])
      projects.value = pr.items
    } finally {
      loading.value = false
    }
  })

  return {
    loading,
    err,
    msg,
    busy,
    projects,
    projectId,
    list,
    items,
    suggestions,
    selected,
    loadingSuggest,
    adopting,
    filters,
    adding,
    draft,
    editingLine,
    editDraft,
    catCustom,
    catList,
    catOptions,
    catChoices,
    filtering,
    emptyLibrary,
    LEVELS,
    LEVEL_FILTERS,
    NEW_CATEGORY,
    onQuery,
    toggleCategory,
    clearFilters,
    setLevel,
    startAdd,
    saveAdd,
    startEdit,
    cancelEdit,
    onCatPick,
    saveEdit,
    removeRow,
    resetBuiltin,
    loadSuggest,
    keyOf,
    toggle,
    toggleAll,
    adopt,
  }
}
