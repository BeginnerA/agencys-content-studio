/**
 * RunFormModal 的跨集剧情连续性簇：专用开关（默认关）、保留槽位过滤、集号有效性提示、
 * 共享承接预览/冻结接线，以及输入/参数/集号变化时的批准即时失效。
 *
 * RESERVED_INPUTS 与提交侧 buildInput 共享同一真源：保留槽位不呈现为普通字段，只由批准包注入。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { manualTarget } from '../../lib/continuity-entry'
import { useCreationContinuity } from '../../views/easy-create/use-creation-continuity'
import { seriesApi } from '../../lib/api'
import type { Episode, TemplateDetail } from '../../lib/types'

export const RESERVED_INPUTS = ['with_continuity', 'continuity_context']

interface AdvFields {
  imageSize: string
  resolution: string
  duration: string
  voice: string
  temperature: string
}

export interface RunFormContinuityOptions {
  projectId: Ref<number>
  tpl: Ref<TemplateDetail | null>
  form: Ref<Record<string, unknown>>
  adv: Ref<AdvFields>
  err: Ref<string>
  notice: Ref<string>
  /** 归一化后的表单输入（连续性目标与最终 run input 同源） */
  buildInput: () => Record<string, unknown> | null
}

export function useRunFormContinuity(opts: RunFormContinuityOptions) {
  const episodes = ref<Episode[]>([])
  const continuity = useCreationContinuity(computed(() => opts.projectId.value))
  const continuityOn = ref(false)
  const showContinuityPreview = ref(false)
  /** 模板声明了 with_continuity（须为 bool 输入）才可启用——与 run-binding 的声明闸门同口径 */
  const supportsContinuity = computed(
    () =>
      opts.tpl.value?.inputs.some(
        (i) => i.key === 'with_continuity' && i.kind === 'bool',
      ) === true,
  )
  /** 保留槽位（with_continuity/continuity_context）不呈现为普通字段，由专用开关与批准包接管 */
  const displayTpl = computed<TemplateDetail | null>(() =>
    opts.tpl.value
      ? {
          ...opts.tpl.value,
          inputs: opts.tpl.value.inputs.filter(
            (i) => !RESERVED_INPUTS.includes(i.key),
          ),
        }
      : null,
  )
  const episodeNumber = computed(() =>
    Number(opts.form.value['episode_number']),
  )
  const episode = computed(
    () => episodes.value.find((e) => e.number === episodeNumber.value) ?? null,
  )
  /** 无效范围（无合法集 / 项目无该集）先提示建剧集，开关不可用 */
  const continuityRangeHint = computed(() => {
    if (!supportsContinuity.value) return ''
    if (!Number.isSafeInteger(episodeNumber.value) || episodeNumber.value <= 0)
      return '当前集号无效：请先在项目中建立剧集（无效范围不允许启用承接）'
    if (!episode.value) return '项目中尚无该集：请先建立剧集再启用承接'
    return ''
  })
  const continuityReady = computed(
    () => supportsContinuity.value && episode.value !== null,
  )

  /** 换模板 / 返回重选：旧批准一律作废，专用开关回到默认关 */
  function resetContinuity(): void {
    continuity.clear()
    continuityOn.value = false
    showContinuityPreview.value = false
  }

  /** 打开共享承接预览面：目标 = 当前模板 + 当前集 + 当前输入（与最终 run input 同源） */
  function openContinuity() {
    opts.err.value = ''
    if (!opts.tpl.value) return
    if (!continuityReady.value || !episode.value) {
      opts.err.value = continuityRangeHint.value
      return
    }
    const fields = opts.buildInput()
    if (!fields) return
    continuity.setTarget(
      manualTarget({
        episodeId: episode.value.id,
        templateKey: opts.tpl.value.key,
        fields,
        withContinuity: true,
      }),
    )
    showContinuityPreview.value = true
    void continuity.state.load()
  }

  /** 专用开关（默认关）：关闭清批准；开启即打开预览（不绕过共享批准面） */
  function onContinuityToggle() {
    opts.err.value = ''
    if (!continuityOn.value) {
      showContinuityPreview.value = false
      continuity.clear()
      return
    }
    if (!continuityReady.value) {
      continuityOn.value = false
      opts.err.value = continuityRangeHint.value
      return
    }
    openContinuity()
  }

  function onFrozen() {
    showContinuityPreview.value = false
    opts.notice.value = '承接包已冻结，可启动本集（批准随输入变化自动失效）'
  }

  // 集号 / brief / 任何输入或 _params 变化 → 旧批准立即失效；面板开着重载免费预览
  watch(
    [opts.form, opts.adv],
    () => {
      continuity.invalidate()
      if (showContinuityPreview.value && continuity.target.value !== null)
        void continuity.state.load()
    },
    { deep: true },
  )

  /** 拉取项目集表供承接判定；集表失败不阻断启动表单（开关回落不可用 + 提示先建剧集） */
  async function loadEpisodes(): Promise<void> {
    try {
      episodes.value = (await seriesApi.get(opts.projectId.value)).episodes
    } catch {
      episodes.value = []
    }
  }

  return {
    continuity,
    continuityOn,
    showContinuityPreview,
    supportsContinuity,
    displayTpl,
    continuityRangeHint,
    resetContinuity,
    openContinuity,
    onContinuityToggle,
    onFrozen,
    loadEpisodes,
  }
}
