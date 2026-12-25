/**
 * 资产预览查看器状态与操作（弹窗 index.vue 与内联 InlineAssetPreview.vue 共用同一份，靠 inline 参数分档）
 * —— 装配约定：props/emit 由宿主注入，本文件只持预览态（当前资产/缩放/播放/复制下载等），不复制宿主数据
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { assetApi } from '../../../lib/api'
import type { Asset } from '../../../lib/types'
import {
  KIND_TEXT,
  fmtDur,
  fmtSize,
  fmtTime,
  parseAssetCompliance,
  parseAssetLink,
  parseAssetQuality,
  tagText,
  qualityText,
} from '../../../lib/format'
import { registerEscLayer } from '../../../lib/esc-layer'
import { confirmDialog } from '../../../lib/confirm'

// ---- 组件对外契约（宿主 index.vue / InlineAssetPreview.vue 各自 inline defineProps，本文件按参数注入，字段改动三处一起动）----
export interface PreviewerProps {
  assets: Asset[]
  index?: number
  /** 开放顶栏「删除」入口（默认关闭；宿主需监听 removed 刷新列表，画布/挑图等引用宿主勿开） */
  removable?: boolean
  /** 只读宿主不开放编辑、重检、标签与还原入口。 */
  readonly?: boolean
  /** 预览内容由宿主临时合成（如 blob: 地址）：下载端点是服务端契约，对合成地址拼 ?download=1 只会点开一个坏链接，故隐藏入口 */
  hideDownload?: boolean
}

export interface PreviewerEmits {
  close: []
  changed: [asset: Asset]
  removed: [asset: Asset]
  /** 预览期间在项目内新增了别的资产（网址资产抓正文）；宿主监听后刷新列表，不监听不影响既有行为 */
  appended: [asset: Asset]
}

/** emit 签名（与 defineEmits<PreviewerEmits>() 返回结构一致；供状态 composable 参数注入） */
export type PreviewerEmitFn = {
  <K extends keyof PreviewerEmits>(event: K, ...args: PreviewerEmits[K]): void
}

export function useAssetPreviewer(
  props: PreviewerProps,
  emit: PreviewerEmitFn,
  options: { inline?: boolean } = {},
) {
  const inline = options.inline === true
  // 嵌套覆盖层（如弹窗上开预览器）时仅最顶层响应 Esc：Esc 只关预览器，不误关下层弹窗
  const escLayer = registerEscLayer()

  const MAX_TEXT = 1.5 * 1024 * 1024 // 文本预览上限：超出只提供下载
  const JSON_PARSE_MAX = 512 * 1024 // 超过不做格式化/着色，防卡顿
  const MIN_SCALE = 1
  const MAX_SCALE = 8

  const idx = ref(
    Math.min(
      Math.max(props.index ?? 0, 0),
      Math.max(props.assets.length - 1, 0),
    ),
  )
  const cur = computed<Asset | null>(() => props.assets[idx.value] ?? null)
  const hasPrev = computed(() => idx.value > 0)
  const hasNext = computed(() => idx.value < props.assets.length - 1)

  // ===== 类型分派：ext 优先判文本子类型，其次按 kind =====
  type ViewKind =
    'image' | 'video' | 'audio' | 'markdown' | 'json' | 'text' | 'link' | 'file'

  function viewKindOf(a: Asset): ViewKind {
    const ext = (a.ext ?? '').toLowerCase()
    if (ext === 'md' || ext === 'markdown') return 'markdown'
    if (ext === 'json') return 'json'
    if (['txt', 'yaml', 'yml', 'csv', 'log', 'ini', 'toml'].includes(ext))
      return 'text'
    // 网址资产无 ext 也无本地文件，必须先于媒体分支判出（否则落到 file 兜底去请求 /file）
    if (a.kind === 'link') return 'link'
    if (a.kind === 'image') return 'image'
    if (a.kind === 'video') return 'video'
    if (a.kind === 'audio') return 'audio'
    if (a.kind === 'text') return 'text'
    return 'file'
  }

  const vkind = computed<ViewKind>(() =>
    cur.value ? viewKindOf(cur.value) : 'file',
  )
  const isTextLike = computed(() =>
    ['markdown', 'json', 'text'].includes(vkind.value),
  )
  const tooBig = computed(() => (cur.value?.fileSize ?? 0) > MAX_TEXT)

  // ===== 网址资产（kind=link）：出处信息 + 打开目标 + 抓正文入库 =====
  const linkInfo = computed(() =>
    cur.value ? parseAssetLink(cur.value) : null,
  )
  /** 「新标签」目标：网址资产指向外部 URL，其余仍指向服务端文件端点 */
  const openHref = computed(() =>
    linkInfo.value ? linkInfo.value.url : (cur.value?.urls.file ?? '#'),
  )

  const linkFetching = ref(false)
  const linkMsg = ref('')
  const linkErr = ref('')

  /** 抓正文入库：产出的是另一条文本资产（网址资产保持无文件终态），故走 appended 通知宿主刷新列表 */
  async function fetchLinkBody() {
    const a = cur.value
    const info = linkInfo.value
    if (props.readonly || !a || !info || linkFetching.value) return
    linkFetching.value = true
    linkMsg.value = ''
    linkErr.value = ''
    try {
      const r = await assetApi.fetchSource(a.projectId, info.url)
      linkMsg.value = `正文已入库为素材资产「${r.asset.name}」`
      emit('appended', r.asset)
    } catch (e) {
      linkErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      linkFetching.value = false
    }
  }

  const TYPE_ICON: Record<ViewKind, string> = {
    image: 'photo',
    video: 'video',
    audio: 'speaker-wave',
    markdown: 'doc',
    json: 'doc',
    text: 'doc',
    link: 'link',
    file: 'doc',
  }

  const kindLabel = computed(() => {
    const a = cur.value
    if (!a) return ''
    return KIND_TEXT[a.kind] ?? a.kind
  })

  // 合规审核徽章（前端最小面：params.compliance → 状态 + 时间；无标记不渲染）
  const compliance = computed(() =>
    cur.value ? parseAssetCompliance(cur.value) : null,
  )
  const COMPLIANCE_LABEL: Record<string, string> = {
    pass: '合规通过',
    warn: '合规风险',
    block: '合规拦截',
  }
  const complianceLabel = computed(() =>
    compliance.value
      ? (COMPLIANCE_LABEL[compliance.value.status] ?? compliance.value.status)
      : '',
  )
  const complianceTip = computed(() => {
    const c = compliance.value
    if (!c) return ''
    return `合规审核 ${c.status} · 词库命中 ${c.hits} 处 · ${c.checkedAt ? new Date(c.checkedAt).toLocaleString() : '时间未知'}`
  })

  const metaLine = computed(() => {
    const a = cur.value
    if (!a) return ''
    const parts: string[] = []
    if (a.purpose) parts.push(tagText(a.purpose))
    // 网址资产无文件：以域名替代大小与扩展名（这两项对它没有意义）
    if (vkind.value === 'link') {
      if (linkInfo.value?.host) parts.push(linkInfo.value.host)
      parts.push(fmtTime(a.createdAt))
      return parts.join(' · ')
    }
    if (a.ext) parts.push(a.ext.toUpperCase())
    parts.push(fmtSize(a.fileSize))
    // 尺寸优先取资产元数据；缺失时用图片实测值补显
    const dims =
      a.width && a.height
        ? `${a.width}×${a.height}`
        : naturalSize.value
          ? `${naturalSize.value.w}×${naturalSize.value.h}`
          : null
    if (dims) parts.push(dims)
    if (a.duration) parts.push(fmtDur(a.duration))
    parts.push(fmtTime(a.createdAt))
    return parts.join(' · ')
  })

  // ===== 文本类加载（md/json/txt/yaml/csv…） =====
  const text = ref('')
  const textLoading = ref(false)
  const textErr = ref('')
  const jsonHtml = ref('')
  const jsonBad = ref(false)

  async function loadText() {
    const a = cur.value
    if (!a || !isTextLike.value) return
    text.value = ''
    jsonHtml.value = ''
    jsonBad.value = false
    textErr.value = ''
    if ((a.fileSize ?? 0) > MAX_TEXT) return
    textLoading.value = true
    try {
      // no-store：/file 响应带 max-age=3600 缓存，保存后重读必须绕过（编辑预填防陈旧/静默回滚）
      const res = await fetch(a.urls.file, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const raw = await res.text()
      text.value = raw
      if (vkind.value === 'json') buildJsonHtml(raw)
    } catch (e) {
      textErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      textLoading.value = false
    }
  }

  function buildJsonHtml(raw: string) {
    if (raw.length > JSON_PARSE_MAX) {
      jsonHtml.value = escapeHtml(raw)
      return
    }
    try {
      jsonHtml.value = highlightJson(JSON.stringify(JSON.parse(raw), null, 2))
    } catch {
      jsonBad.value = true
      jsonHtml.value = escapeHtml(raw)
    }
  }

  function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }

  /** 轻量 JSON 着色：先转义后着色（键/字符串/数字/布尔/null 五类 token），不引额外依赖 */
  function highlightJson(src: string): string {
    return escapeHtml(src).replace(
      /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      (m: string, str: string | undefined, colon: string | undefined) => {
        if (str !== undefined) {
          return colon
            ? `<span class="jk">${str}</span><span class="jp">${colon}</span>`
            : `<span class="js">${str}</span>`
        }
        if (m === 'true' || m === 'false') return `<span class="jb">${m}</span>`
        if (m === 'null') return `<span class="jn">${m}</span>`
        return `<span class="jnum">${m}</span>`
      },
    )
  }

  const copied = ref(false)
  let copyTimer: number | undefined

  async function copyText() {
    if (!text.value) return
    try {
      await navigator.clipboard.writeText(text.value)
      copied.value = true
      if (copyTimer) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => (copied.value = false), 2000)
    } catch {
      textErr.value = '复制失败，请手动选择文本复制'
    }
  }

  /** 网址资产复制完整地址（复用顶栏「已复制」态） */
  async function copyLink() {
    const info = linkInfo.value
    if (!info) return
    try {
      await navigator.clipboard.writeText(info.url)
      copied.value = true
      if (copyTimer) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => (copied.value = false), 2000)
    } catch {
      linkErr.value = '复制失败，请手动选择地址复制'
    }
  }

  // ===== 图片缩放 / 平移（transform 以舞台中心为原点） =====
  const scale = ref(1)
  const tx = ref(0)
  const ty = ref(0)
  const dragging = ref(false)
  const imgErr = ref(false)
  const naturalSize = ref<{ w: number; h: number } | null>(null)
  const stageEl = ref<HTMLElement | null>(null)
  let dragStart = { x: 0, y: 0, tx: 0, ty: 0 }

  function onImgLoad(e: Event) {
    const img = e.target as HTMLImageElement
    if (img.naturalWidth && img.naturalHeight)
      naturalSize.value = { w: img.naturalWidth, h: img.naturalHeight }
  }

  function resetImage() {
    scale.value = 1
    tx.value = 0
    ty.value = 0
    dragging.value = false
  }

  /** 以 (px,py)（相对舞台中心）为锚点缩放到 next */
  function zoomAt(next: number, px = 0, py = 0) {
    const s0 = scale.value
    const s1 = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next))
    if (s1 === s0) return
    if (s1 === MIN_SCALE) {
      tx.value = 0
      ty.value = 0
    } else {
      const k = s1 / s0
      tx.value = px - (px - tx.value) * k
      ty.value = py - (py - ty.value) * k
    }
    scale.value = s1
  }

  function onWheel(e: WheelEvent) {
    const rect = stageEl.value?.getBoundingClientRect()
    if (!rect) return
    const px = e.clientX - rect.left - rect.width / 2
    const py = e.clientY - rect.top - rect.height / 2
    zoomAt(scale.value * (e.deltaY < 0 ? 1.18 : 1 / 1.18), px, py)
  }

  function zoomBy(f: number) {
    zoomAt(scale.value * f)
  }

  function toggleDouble() {
    if (scale.value > 1) resetImage()
    else zoomAt(2)
  }

  function onPointerDown(e: PointerEvent) {
    if (scale.value <= 1) return
    dragging.value = true
    dragStart = { x: e.clientX, y: e.clientY, tx: tx.value, ty: ty.value }
    ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value) return
    tx.value = dragStart.tx + (e.clientX - dragStart.x)
    ty.value = dragStart.ty + (e.clientY - dragStart.y)
  }

  function onPointerUp() {
    dragging.value = false
  }

  // ===== 图像有效性重检（写回 params.quality；结果同步宿主） =====
  const checkBusy = ref(false)
  const checkMsg = ref('')

  async function doCheck() {
    const a = cur.value
    if (props.readonly || !a || a.kind !== 'image' || checkBusy.value) return
    checkBusy.value = true
    checkMsg.value = ''
    try {
      const r = await assetApi.check(a.id)
      checkMsg.value = `检测完成：${qualityText(parseAssetQuality(r.asset)?.reason)}`
      emit('changed', r.asset)
    } catch (e) {
      checkMsg.value = `检测失败：${e instanceof Error ? e.message : String(e)}`
    } finally {
      checkBusy.value = false
    }
  }

  // ===== 标签编辑（footer 内联；变更即存） =====
  const tagDraft = ref('')
  const tagBusy = ref(false)
  const tagErr = ref('')
  // 本地基准覆盖层：宿主 props 刷新滞后（或未接 @changed）期间，以最近一次成功保存为基准，
  // 避免基于陈旧快照回写「复活」已删标签；资产切换时因 id 不匹配自动失效
  const tagState = ref<{ id: number; tags: string[] } | null>(null)

  /** 当前资产标签（本地覆盖优先） */
  const curTags = computed<string[]>(() => {
    const a = cur.value
    if (!a) return []
    if (tagState.value && tagState.value.id === a.id) return tagState.value.tags
    return a.tags ?? []
  })

  /** 保存标签（覆盖式写入字符串数组）→ 同步本地基准 + 宿主 */
  async function saveTags(next: string[]) {
    const a = cur.value
    if (props.readonly || !a || tagBusy.value) return
    tagBusy.value = true
    tagErr.value = ''
    try {
      const r = await assetApi.updateTags(a.id, next)
      tagState.value = { id: r.asset.id, tags: r.asset.tags ?? next }
      emit('changed', r.asset)
    } catch (e) {
      tagErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      tagBusy.value = false
    }
  }

  /** 回车添加（去重；空白忽略；基准为本地覆盖后的最新值） */
  function addTag() {
    const t = tagDraft.value.trim()
    if (!cur.value || !t) return
    tagDraft.value = ''
    if (curTags.value.includes(t)) return
    void saveTags([...curTags.value, t])
  }

  function removeTag(t: string) {
    if (!cur.value) return
    void saveTags(curTags.value.filter((x) => x !== t))
  }

  // ===== 资产删除（removable 宿主开放；移入回收站可还原；成功即关预览，列表刷新由宿主处理） =====
  const removeBusy = ref(false)
  const removeErr = ref('')

  async function doRemove() {
    const a = cur.value
    if (props.readonly || !a || removeBusy.value) return
    const ok = await confirmDialog({
      title: '删除资产',
      message: `将删除资产「${a.name}」：移入回收站（可在资产页「回收站」还原或彻底删除；磁盘文件保留）。确定删除？`,
      confirmText: '确认删除',
      danger: true,
    })
    if (!ok) return
    removeBusy.value = true
    removeErr.value = ''
    try {
      await assetApi.remove(a.id)
      emit('removed', a)
      emit('close')
    } catch (e) {
      removeErr.value = `删除失败：${e instanceof Error ? e.message : String(e)}`
    } finally {
      removeBusy.value = false
    }
  }

  // ===== G2 文本内容编辑（白名单 purpose 的文本资产 → textarea + 分栏预览 → PATCH 覆写）=====
  // 与服务端 asset-content.ts EDITABLE_PURPOSES 镜像；守卫终裁在后端，前端仅控制入口
  const EDITABLE_PURPOSES = [
    'source',
    'chapters',
    'events',
    'graph',
    'plan',
    'script',
    'text',
    'export',
    'video_analysis',
  ]

  const editing = ref(false)
  const draft = ref('')
  const editSaving = ref(false)
  const editErr = ref('')
  const editDirty = computed(() => editing.value && draft.value !== text.value)

  const canEdit = computed(() => {
    const a = cur.value
    if (props.readonly || !a) return false
    return (
      a.kind === 'text' &&
      !!a.purpose &&
      EDITABLE_PURPOSES.includes(a.purpose) &&
      isTextLike.value &&
      !tooBig.value
    )
  })

  function startEdit() {
    if (!canEdit.value || textLoading.value || !!textErr.value) return
    editErr.value = ''
    draft.value = text.value
    editing.value = true
  }

  /** 退出编辑态（有未保存改动时脏确认）；返回是否已退出 */
  async function stopEdit(): Promise<boolean> {
    if (editDirty.value) {
      const ok = await confirmDialog({
        title: '放弃编辑',
        message: '有未保存的内容修改，确定放弃？',
        confirmText: '放弃修改',
        danger: true,
      })
      if (!ok) return false
    }
    editing.value = false
    draft.value = ''
    editErr.value = ''
    return true
  }

  /** 保存（后端守卫拒绝时留在编辑态展示错误；成功同步预览文本 + 宿主刷新） */
  async function saveEdit() {
    const a = cur.value
    if (props.readonly || !a || editSaving.value) return
    editSaving.value = true
    editErr.value = ''
    try {
      const r = await assetApi.updateContent(a.id, draft.value)
      text.value = draft.value
      if (vkind.value === 'json') buildJsonHtml(draft.value)
      editing.value = false
      draft.value = ''
      emit('changed', r.asset)
    } catch (e) {
      editErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      editSaving.value = false
    }
  }

  // ===== 版本历史 / 下游影响面板（仅可编辑文本资产；还原后重读工作副本） =====
  const showVersions = ref(false)

  /** 面板还原成功回调：宿主同步新资产 + 重读预览文本（no-store 绕过缓存） */
  async function onVersionRestored(asset?: Asset) {
    if (asset) emit('changed', asset)
    await loadText()
  }

  // ===== 多资产切换 / 键盘 =====
  function prev() {
    if (editing.value) return
    if (hasPrev.value) idx.value -= 1
  }

  function next() {
    if (editing.value) return
    if (hasNext.value) idx.value += 1
  }

  /** 关闭入口统一经此：编辑态先退编辑（脏确认在内），否则直接关预览器 */
  async function tryClose() {
    if (editing.value) {
      await stopEdit()
      return
    }
    emit('close')
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (editing.value) {
        // 编辑态中 Esc 先退编辑（脏确认在内），不关预览器
        void stopEdit()
      } else if (escLayer.isTop()) emit('close')
      return
    }
    if (e.key === 'ArrowLeft') prev()
    if (e.key === 'ArrowRight') next()
  }

  /** 下载链接（?download=1 触发附件，见 assets 路由契约） */
  function downloadHref(a: Asset | null): string {
    if (!a) return '#'
    const u = a.urls.file
    return u + (u.includes('?') ? '&' : '?') + 'download=1'
  }

  watch(idx, () => {
    resetImage()
    imgErr.value = false
    naturalSize.value = null
    copied.value = false
    checkMsg.value = ''
    linkMsg.value = ''
    linkErr.value = ''
    tagDraft.value = ''
    tagErr.value = ''
    removeErr.value = ''
    editing.value = false
    draft.value = ''
    editErr.value = ''
    showVersions.value = false
    void loadText()
  })

  let prevOverflow = ''
  onMounted(() => {
    if (!inline) {
      escLayer.hold()
      window.addEventListener('keydown', onKey)
      prevOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    void loadText()
  })

  onBeforeUnmount(() => {
    if (!inline) {
      escLayer.release()
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
    if (copyTimer) window.clearTimeout(copyTimer)
  })

  return {
    MIN_SCALE,
    MAX_SCALE,
    idx,
    cur,
    hasPrev,
    hasNext,
    vkind,
    isTextLike,
    tooBig,
    linkInfo,
    openHref,
    linkFetching,
    linkMsg,
    linkErr,
    fetchLinkBody,
    copyLink,
    TYPE_ICON,
    kindLabel,
    compliance,
    complianceLabel,
    complianceTip,
    metaLine,
    text,
    textLoading,
    textErr,
    jsonHtml,
    jsonBad,
    copied,
    copyText,
    scale,
    tx,
    ty,
    dragging,
    imgErr,
    stageEl,
    onImgLoad,
    resetImage,
    onWheel,
    zoomBy,
    toggleDouble,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    checkBusy,
    checkMsg,
    doCheck,
    tagDraft,
    tagBusy,
    tagErr,
    curTags,
    addTag,
    removeTag,
    removeBusy,
    removeErr,
    doRemove,
    editing,
    draft,
    editSaving,
    editErr,
    editDirty,
    canEdit,
    startEdit,
    stopEdit,
    saveEdit,
    showVersions,
    onVersionRestored,
    tryClose,
    prev,
    next,
    downloadHref,
  }
}
