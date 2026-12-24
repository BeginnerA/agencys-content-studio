/** 提示词区：列表 / 编辑 / 新建删除；refreshMetas 由装配方注入（删除后刷新模板引用态）。 */
import { computed, ref } from 'vue'
import { promptApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { msg, personaSkeleton } from './internals'
import type { PromptItem, PromptOrigin } from '../../lib/types'

export type PromptOriginFilter = 'all' | 'role' | 'builtin' | 'custom'

/** 角色人设的名字部分：剥掉目录前缀与 .md 后缀，用户只写名字，路径与后缀由界面补齐 */
function roleStem(raw: string): string {
  return raw
    .replace(/^roles\//i, '')
    .replace(/\.md$/i, '')
    .trim()
}

export function usePrompts(deps: { refreshMetas: () => Promise<void> }) {
  const { refreshMetas } = deps

  // ===== 提示词区 =====
  const prompts = ref<PromptItem[]>([])
  const pLoading = ref(true)
  const pListErr = ref('')
  const pSelected = ref<string | null>(null)
  /** 来源筛选档：all 不传参（全量），其余透传服务端 ?origin= */
  const originFilter = ref<PromptOriginFilter>('all')
  /** 过滤前提示词总数（服务端 total），与当前档条数一起显示「X / Y」 */
  const total = ref(0)
  const pText = ref('')
  const pBaseline = ref('')
  const pSaving = ref(false)
  const pErr = ref('')

  const pDirty = computed(
    () => pSelected.value !== null && pText.value !== pBaseline.value,
  )

  /** [内置保护] 当前选中提示词是否系统内置（真源取服务端 prompts.builtin）：内置则只读、不可保存/删除 */
  const currentPromptBuiltin = computed(
    () =>
      prompts.value.find((p) => p.name === pSelected.value)?.builtin === true,
  )

  /** 当前选中提示词的来源分类（真源取服务端 prompts.origin）：只读看 builtin，徽标措辞看它——出厂角色人设两者同时为真 */
  const currentPromptOrigin = computed<PromptOrigin | undefined>(
    () => prompts.value.find((p) => p.name === pSelected.value)?.origin,
  )

  /** 只读拒绝文案里的分类称呼：与列表徽标同一真源，避免界面标「角色」而报错说「内置」 */
  function readonlyKindLabel(name: string): string {
    const hit = prompts.value.find((p) => p.name === name)
    return hit?.origin === 'role' ? '系统角色提示词' : '系统内置提示词'
  }

  async function refreshPrompts() {
    pLoading.value = true
    try {
      const r = await promptApi.list(
        originFilter.value === 'all' ? '' : `?origin=${originFilter.value}`,
      )
      prompts.value = r.items
      total.value = r.total
      pListErr.value = ''
      // 换档后选中项可能不在可见集合里：清空选中与草稿，避免编辑器停留在列表外文件上
      if (
        pSelected.value &&
        !prompts.value.some((x) => x.name === pSelected.value)
      ) {
        pSelected.value = null
        pText.value = ''
        pBaseline.value = ''
      }
    } catch (e) {
      pListErr.value = msg(e)
    } finally {
      pLoading.value = false
    }
  }

  /** 切换来源档 → 重拉当前档；重复点同一档不触发网络 */
  async function setOriginFilter(v: PromptOriginFilter) {
    if (originFilter.value === v) return
    // 换档可能把当前编辑项筛出可见集合并清空选中：有未保存草稿时先确认
    if (pDirty.value) {
      const ok = await confirmDialog({
        title: '放弃未保存修改',
        message: '当前提示词修改尚未保存，切换筛选会离开它，确定放弃？',
        confirmText: '放弃并切换',
      })
      if (!ok) return
    }
    originFilter.value = v
    await refreshPrompts()
  }

  async function openPrompt(name: string) {
    if (pDirty.value) {
      const ok = await confirmDialog({
        title: '放弃未保存修改',
        message: '当前提示词修改尚未保存，确定放弃并切换？',
        confirmText: '放弃并切换',
      })
      if (!ok) return
    }
    pSelected.value = name
    pErr.value = ''
    try {
      const r = await promptApi.get(name)
      pText.value = r.content
      pBaseline.value = r.content
    } catch (e) {
      pErr.value = msg(e)
    }
  }

  async function savePrompt() {
    if (!pSelected.value || pSaving.value) return
    // [内置保护] 内置提示词不可保存（UI 已只读，此处防御性兼顶）
    if (currentPromptBuiltin.value) {
      pErr.value = `${readonlyKindLabel(pSelected.value)}不可修改，请新建自定义提示词并在模板中改引用`
      return
    }
    pSaving.value = true
    pErr.value = ''
    try {
      await promptApi.put(pSelected.value, pText.value)
      pBaseline.value = pText.value
      await refreshPrompts()
    } catch (e) {
      pErr.value = msg(e)
    } finally {
      pSaving.value = false
    }
  }

  async function removePrompt(name: string) {
    // [内置保护] 内置提示词不可删除（UI 已隐藏删除按钮，此处防御性兼顶）
    if (prompts.value.find((p) => p.name === name)?.builtin === true) {
      pErr.value = `提示词「${name}」是${readonlyKindLabel(name)}，不可删除`
      return
    }
    const ok = await confirmDialog({
      title: '删除提示词',
      message: `删除提示词「${name}」？引用它的模板将出现「引用缺失」提示。`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
    pErr.value = ''
    try {
      await promptApi.remove(name)
      if (pSelected.value === name) {
        pSelected.value = null
        pText.value = ''
        pBaseline.value = ''
      }
      await refreshPrompts()
      await refreshMetas()
    } catch (e) {
      pErr.value = msg(e)
    }
  }

  const newPromptDlg = ref(false)
  const newPromptName = ref('')
  const newPromptErr = ref('')
  const newPromptCreating = ref(false)
  /** 新建档位：勾上即按「角色人设」建——路径补 roles/ 前缀、起始内容用三段人设骨架。连建多枚时保留上次勾选 */
  const newPromptRole = ref(false)

  function openNewPrompt() {
    newPromptDlg.value = true
    newPromptName.value = ''
    newPromptErr.value = ''
  }

  async function doCreatePrompt() {
    const raw = newPromptName.value.trim().replace(/\\/g, '/')
    const stem = roleStem(raw)
    const name = newPromptRole.value ? (stem ? `roles/${stem}.md` : '') : raw
    if (!name) {
      newPromptErr.value = newPromptRole.value
        ? '请输入人设名字（如 drama-critic），会自动建到 roles/ 目录并补 .md 后缀'
        : '请输入文件相对路径（如 cover-talking.md 或 sub/dir/name.md）'
      return
    }
    const clash = prompts.value.find((p) => p.name === name)
    if (clash?.builtin) {
      newPromptErr.value = `「${name}」是${readonlyKindLabel(name)}，不可覆盖；请改用其他名字`
      return
    }
    if (clash) {
      newPromptErr.value = `已存在同名提示词「${name}」，继续会清空它的内容`
      const ok = await confirmDialog({
        title: '覆盖同名提示词',
        message: `提示词「${name}」已存在。继续会把它清成空文件，原有内容找不回来。确定覆盖吗？`,
        confirmText: '清空并覆盖',
        danger: true,
      })
      if (!ok) return
    }
    newPromptCreating.value = true
    try {
      if (clash) await promptApi.put(name, '')
      else {
        await promptApi.create(name)
        // 角色人设预填三段骨架：空文件会让人对着光标不知写什么，出厂人设也是同一形状
        if (newPromptRole.value)
          await promptApi.put(name, personaSkeleton(stem))
      }
      newPromptDlg.value = false
      await refreshPrompts()
      await openPrompt(name)
    } catch (e) {
      newPromptErr.value = msg(e)
    } finally {
      newPromptCreating.value = false
    }
  }

  return {
    prompts,
    pLoading,
    pListErr,
    pSelected,
    originFilter,
    total,
    setOriginFilter,
    pText,
    pBaseline,
    pSaving,
    pErr,
    pDirty,
    currentPromptBuiltin,
    currentPromptOrigin,
    refreshPrompts,
    openPrompt,
    savePrompt,
    removePrompt,
    newPromptDlg,
    newPromptName,
    newPromptErr,
    newPromptCreating,
    newPromptRole,
    openNewPrompt,
    doCreatePrompt,
  }
}

export type PromptsApi = ReturnType<typeof usePrompts>
