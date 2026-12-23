/**
 * run 级品牌覆盖
 * run scope 三态覆盖（继承/禁用/自定义）+ 保存 + 回填；继承值的展示文案在界面侧走 layerSummary。
 * 继承来源是 mergeFront(平台层, 项目层)，顺序与服务端 resolveBrandConfig 一致；
 * 缺省值与 clamp 判据一律走 ./brand-form-helpers，本域不再自带一套默认值。
 * 依赖注入：form（水印参数 refs）、deps（wrap/imgAssets）。
 */
import { computed, ref } from 'vue'
import type { Ref } from 'vue'
import { composeApi, projectApi, settingsApi } from '../../lib/api'
import type {
  Asset,
  BrandConfig,
  BrandMaterialSlot,
  WatermarkConfig,
} from '../../lib/types'
import {
  SLOT_TEXT,
  mergeFront,
  normBrand,
  pctStore,
  wmEffective,
} from './brand-form-helpers'
import type { useBrandForm } from './use-brand-form'

export function useBrandRun(
  props: {
    scope: 'platform' | 'project' | 'run'
    projectId?: number
    runId?: number
  },
  form: Pick<
    ReturnType<typeof useBrandForm>,
    'wmPosition' | 'wmOpacity' | 'wmWidth' | 'wmMargin'
  >,
  deps: {
    wrap: (fn: () => Promise<void>, okMsg: string) => Promise<void>
    imgAssets: Ref<Asset[]>
  },
) {
  const { wmPosition, wmOpacity, wmWidth, wmMargin } = form
  const { wrap, imgAssets } = deps

  const runBrand = ref<BrandConfig>({})
  const inheritBrand = ref<BrandConfig>({})
  const wmMode = ref<'inherit' | 'off' | 'custom'>('inherit')
  const introMode = ref<'inherit' | 'off' | 'on'>('inherit')
  const outroMode = ref<'inherit' | 'off' | 'on'>('inherit')
  const wmAssetIdRun = ref(0) // 0 = 继承

  /** run 覆盖表单回填（来源优先级：run 覆盖值 → 继承值 → 默认） */
  function fillRunForms() {
    const rw = runBrand.value.watermark
    if (!rw) wmMode.value = 'inherit'
    else if (rw.enabled === false) wmMode.value = 'off'
    else wmMode.value = 'custom'
    const src = wmEffective({ ...inheritBrand.value.watermark, ...rw })
    wmPosition.value = src.position
    wmOpacity.value = src.opacity
    wmWidth.value = src.width
    wmMargin.value = src.margin
    wmAssetIdRun.value = typeof rw?.asset_id === 'number' ? rw.asset_id : 0
    const ri = runBrand.value.intro
    introMode.value = !ri ? 'inherit' : ri.enabled === false ? 'off' : 'on'
    const ro = runBrand.value.outro
    outroMode.value = !ro ? 'inherit' : ro.enabled === false ? 'off' : 'on'
  }

  async function loadRun() {
    const rid = props.runId ?? 0
    const pid = props.projectId ?? 0
    const [c, s, p, imgs] = await Promise.all([
      composeApi.getConfig(rid),
      settingsApi.list(),
      pid > 0 ? projectApi.detail(pid) : Promise.resolve(null),
      pid > 0
        ? projectApi.assets(pid, '?kind=image&limit=200')
        : Promise.resolve(null),
    ])
    runBrand.value = normBrand(c.config.brand)
    const plat = normBrand(s.items.find((it) => it.key === 'brand')?.value)
    const proj = normBrand(p?.project.settings?.brand)
    inheritBrand.value = mergeFront(plat, proj)
    imgAssets.value = imgs?.items ?? []
    fillRunForms()
  }

  /** run 水印覆盖保存（三态：继承=清除覆盖 / 禁用 / 自定义参数） */
  function saveRunWatermark() {
    const mode = wmMode.value
    void wrap(
      async () => {
        const rid = props.runId ?? 0
        let patch: WatermarkConfig | null
        if (mode === 'inherit') {
          patch = null
        } else if (mode === 'off') {
          patch = { enabled: false }
        } else {
          patch = {
            position: wmPosition.value,
            opacity: pctStore(wmOpacity.value, 5, 100),
            width_pct: pctStore(wmWidth.value, 3, 50),
            margin_px: Math.round(
              Math.min(200, Math.max(0, Number(wmMargin.value) || 0)),
            ),
          }
          if (wmAssetIdRun.value > 0) patch.asset_id = wmAssetIdRun.value
        }
        const r = await composeApi.updateConfig(rid, {
          brand: { watermark: patch },
        })
        runBrand.value = normBrand(r.config.brand)
        fillRunForms()
      },
      mode === 'inherit'
        ? '水印覆盖已清除（回落继承）'
        : '水印 run 级覆盖已保存（重新合成后生效）',
    )
  }

  /** run 片头/片尾覆盖保存（三态：继承 / 禁用 / 强制启用） */
  function saveRunClip(slot: 'intro' | 'outro') {
    const mode = slot === 'intro' ? introMode.value : outroMode.value
    const patch: BrandMaterialSlot | null =
      mode === 'inherit' ? null : { enabled: mode === 'on' }
    void wrap(
      async () => {
        const rid = props.runId ?? 0
        const r = await composeApi.updateConfig(rid, {
          brand: { [slot]: patch },
        })
        runBrand.value = normBrand(r.config.brand)
        fillRunForms()
      },
      mode === 'inherit'
        ? `${SLOT_TEXT[slot]}覆盖已清除（回落继承）`
        : `${SLOT_TEXT[slot]} run 级覆盖已保存（重新合成后生效）`,
    )
  }

  /** 保存按钮文案（run 水印） */
  const runWmBtnText = computed(() =>
    wmMode.value === 'inherit' ? '清除覆盖（用继承）' : '保存覆盖',
  )

  /** 片头/片尾覆盖模式读写（v-for 内 v-model 不能写三元表达式，改 checked + change） */
  function clipModeOf(slot: 'intro' | 'outro'): 'inherit' | 'off' | 'on' {
    return slot === 'intro' ? introMode.value : outroMode.value
  }
  function setClipMode(
    slot: 'intro' | 'outro',
    mode: 'inherit' | 'off' | 'on',
  ) {
    if (slot === 'intro') introMode.value = mode
    else outroMode.value = mode
  }

  return {
    runBrand,
    inheritBrand,
    wmMode,
    introMode,
    outroMode,
    wmAssetIdRun,
    fillRunForms,
    loadRun,
    saveRunWatermark,
    saveRunClip,
    runWmBtnText,
    clipModeOf,
    setClipMode,
  }
}
