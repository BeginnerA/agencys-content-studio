/**
 * 品牌操作域（自 BrandSettings.vue script 迁移）：
 * project scope 载入 / 上传·清除 / project 槽·字幕·合规保存 / run 水印参数可编辑性 / 表单→预览实时联动。
 * —— 装配约定：ctx 注入 + 首行同名解构；公共表单字段真源仍在 ./use-brand-form，
 * project 资产 refs 由本域持有并回传模板。
 *
 * 项目层的取数与写数都按「继承优先」：载入时表单填平台层被项目层逐字段覆盖后的生效值
 * （镜像服务端 resolveBrandConfig 的三层合并），保存时只写与平台层真正偏离的字段。
 * 两侧任一退化都会让新项目停在内置默认而非全局配置，或与全局相等的一次保存把值钉成快照。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { brandAssetApi, projectApi, uploadFiles } from '../../lib/api'
import type {
  BrandConfig,
  BrandMaterialSlot,
  BrandSlotKey,
  ComplianceConfig,
  WatermarkConfig,
} from '../../lib/types'
import {
  SLOT_TEXT,
  complianceEffective,
  fileOf,
  mergeFront,
  normBrand,
  pctStore,
  wmDiffPatch,
  wmEffective,
} from './brand-form-helpers'
import { useBrandForm } from './use-brand-form'
import { useBrandAssets } from './use-brand-assets'
import { useBrandPlatform } from './use-brand-platform'
import { useBrandRun } from './use-brand-run'

export function useBrandActions(ctx: {
  props: {
    scope: 'platform' | 'project' | 'run'
    projectId?: number
    runId?: number
  }
  emit: (event: 'preview', data: { brand: BrandConfig; wmFile: string }) => void
  loading: Ref<boolean>
  err: Ref<string>
  busy: Ref<boolean>
  wrap: (fn: () => Promise<void>, okMsg: string) => Promise<void>
  form: ReturnType<typeof useBrandForm>
  assets: ReturnType<typeof useBrandAssets>
  platform: ReturnType<typeof useBrandPlatform>
  run: ReturnType<typeof useBrandRun>
  wmFile: Ref<string>
  introFile: Ref<string>
  outroFile: Ref<string>
}) {
  const {
    props,
    emit,
    loading,
    err,
    busy,
    wrap,
    form,
    assets,
    platform,
    run,
    wmFile,
    introFile,
    outroFile,
  } = ctx
  const {
    fillCommon,
    collectSub,
    subOn,
    subPersisted,
    subFont,
    subSize,
    subColor,
    subOutlineColor,
    subOutline,
    subShadow,
    subMarginV,
    subAlign,
    subBold,
    wmEnabled,
    wmPosition,
    wmOpacity,
    wmWidth,
    wmMargin,
    introEnabled,
    outroEnabled,
    complianceEnabled,
    complianceCheckEnabled,
  } = form
  const { refreshProjectAssets } = assets
  const {
    loadPlatform,
    applyPlatformBrand,
    fetchPlatformBrand,
    platformBrand,
  } = platform
  const { loadRun, wmMode } = run

  const projectSettings = ref<Record<string, unknown>>({})
  const projectBrand = ref<BrandConfig>({})
  const wmAssetId = ref(0) // 0 = 不使用项目资产
  const introAssetId = ref(0)
  const outroAssetId = ref(0)
  // ---------- 加载 ----------

  async function loadProject() {
    const pid = props.projectId ?? 0
    const [p, plat] = await Promise.all([
      projectApi.detail(pid),
      fetchPlatformBrand(),
    ])
    const settings = (p.project.settings ?? {}) as Record<string, unknown>
    projectSettings.value = settings
    const b = normBrand(settings.brand)
    projectBrand.value = b
    applyPlatformBrand(plat)
    wmAssetId.value =
      typeof b.watermark?.asset_id === 'number' ? b.watermark.asset_id : 0
    introAssetId.value =
      typeof b.intro?.asset_id === 'number' ? b.intro.asset_id : 0
    outroAssetId.value =
      typeof b.outro?.asset_id === 'number' ? b.outro.asset_id : 0
    // 生效值 = 平台层被项目层逐字段覆盖；文件路径同样取合并层，项目未自带时回落平台文件，
    // 否则新项目右侧预览只剩内置默认（水印/片头尾明明有全局来源却显示未启用）
    const eff = mergeFront(plat, b)
    wmFile.value = fileOf(eff, 'watermark')
    introFile.value = fileOf(eff, 'intro')
    outroFile.value = fileOf(eff, 'outro')
    // 数值按生效值填，「启用自定义字幕样式」只看项目层——继承来的样式不该显示成项目自己的覆盖
    fillCommon(eff, b.subtitle !== undefined)
    await refreshProjectAssets()
    // 载入后主动发一次预览快照：表单值恰好等于内置默认时 watcher 不触发，右侧会停在空态
    emitPreview()
  }

  onMounted(async () => {
    try {
      if (props.scope === 'platform') await loadPlatform()
      else if (props.scope === 'project') await loadProject()
      else await loadRun()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  })

  // ---------- 上传 / 清除 ----------

  const fileInput = ref<HTMLInputElement | null>(null)
  const pendingSlot = ref<BrandSlotKey>('watermark')

  function pickFile(slot: BrandSlotKey) {
    pendingSlot.value = slot
    void nextTick(() => fileInput.value?.click())
  }

  async function onFilePicked(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    const slot = pendingSlot.value
    const label = SLOT_TEXT[slot]
    if (props.scope === 'platform') {
      await wrap(async () => {
        const r = await brandAssetApi.upload(slot, f)
        applyPlatformBrand(r.brand, slot)
      }, `${label}已上传（重新合成后生效）`)
    } else if (props.scope === 'project') {
      await wrap(async () => {
        const pid = props.projectId ?? 0
        const [a] = await uploadFiles(pid, 'source', [f])
        if (!a) throw new Error('上传失败：未返回资产')
        const want = slot === 'watermark' ? 'image' : 'video'
        if (a.kind !== want)
          throw new Error(
            `${label}需${want === 'image' ? '图片' : '视频'}文件（得到 ${a.kind}）`,
          )
        await refreshProjectAssets()
        if (slot === 'watermark') wmAssetId.value = a.id
        else if (slot === 'intro') introAssetId.value = a.id
        else outroAssetId.value = a.id
      }, `${label}已上传并选中（保存后生效）`)
    }
  }

  function clearSlot(slot: BrandSlotKey) {
    void wrap(async () => {
      const r = await brandAssetApi.clear(slot)
      applyPlatformBrand(r.brand, slot)
    }, `${SLOT_TEXT[slot]}引用已清除（磁盘文件保留；重新合成后生效）`)
  }

  // ---------- 保存 ----------

  /** project 槽保存（读-合并写 projects.settings.brand；与平台层相等的字段不写，保持跟随全局） */
  function saveProjectSlot(slot: 'watermark' | 'intro' | 'outro') {
    const next = JSON.parse(JSON.stringify(projectBrand.value)) as BrandConfig
    let followed = false
    if (slot === 'watermark') {
      const wm: WatermarkConfig = { ...(next.watermark ?? {}) }
      const patch = wmDiffPatch(
        {
          enabled: wmEnabled.value,
          position: wmPosition.value,
          opacity: wmOpacity.value,
          width: wmWidth.value,
          margin: wmMargin.value,
        },
        wmEffective(platformBrand.value.watermark),
      )
      for (const key of [
        'position',
        'opacity',
        'width_pct',
        'margin_px',
        'enabled',
      ] as const)
        delete wm[key]
      Object.assign(wm, patch)
      if (wmAssetId.value > 0) wm.asset_id = wmAssetId.value
      else delete wm.asset_id
      // 本层清空 = 该槽完全由平台层决定；留着任何字段就是项目级覆盖
      followed = Object.keys(wm).length === 0
      if (Object.keys(wm).length) next.watermark = wm
      else delete next.watermark
    } else {
      const s: BrandMaterialSlot = { ...(next[slot] ?? {}) }
      const id = slot === 'intro' ? introAssetId.value : outroAssetId.value
      const en = slot === 'intro' ? introEnabled.value : outroEnabled.value
      const baseSlot = platformBrand.value[slot]
      const baseEn = baseSlot ? baseSlot.enabled !== false : true
      if (id > 0) s.asset_id = id
      else delete s.asset_id
      if (en !== baseEn) s.enabled = en
      else delete s.enabled
      followed = Object.keys(s).length === 0
      if (Object.keys(s).length) next[slot] = s
      else delete next[slot]
    }
    void wrap(
      async () => {
        const pid = props.projectId ?? 0
        const settings = { ...projectSettings.value, brand: next }
        await projectApi.update(pid, { settings })
        projectSettings.value = settings
        projectBrand.value = next
      },
      followed
        ? `项目${SLOT_TEXT[slot]}已改为跟随全局（重新合成后生效）`
        : `项目${SLOT_TEXT[slot]}设置已保存（重新合成后生效）`,
    )
  }

  /** project 字幕样式保存 / 清除（「启用自定义字幕样式」勾选即项目级覆盖，初值已从全局填好） */
  function saveProjectSubtitle() {
    const clearing = !subOn.value
    void wrap(
      async () => {
        const pid = props.projectId ?? 0
        const next = JSON.parse(
          JSON.stringify(projectBrand.value),
        ) as BrandConfig
        if (clearing) {
          delete next.subtitle
          subPersisted.value = false
        } else {
          next.subtitle = collectSub()
          subPersisted.value = true
        }
        const settings = { ...projectSettings.value, brand: next }
        await projectApi.update(pid, { settings })
        projectSettings.value = settings
        projectBrand.value = next
      },
      clearing
        ? '项目字幕样式已清除（回落平台/默认）'
        : '项目字幕样式已保存（重新合成后生效）',
    )
  }

  /** project 合规设置保存（角标 + 内容合规检查；只写与平台层偏离的开关，一致则跟随全局） */
  function saveProjectCompliance() {
    const next = JSON.parse(JSON.stringify(projectBrand.value)) as BrandConfig
    const cur: ComplianceConfig =
      next.compliance && typeof next.compliance === 'object'
        ? { ...next.compliance }
        : {}
    const base = complianceEffective(platformBrand.value.compliance)
    if (complianceEnabled.value !== base.enabled)
      cur.enabled = complianceEnabled.value
    else delete cur.enabled
    if (complianceCheckEnabled.value !== base.checkEnabled)
      cur.check_enabled = complianceCheckEnabled.value
    else delete cur.check_enabled
    const following = Object.keys(cur).length === 0
    if (following) delete next.compliance
    else next.compliance = cur
    void wrap(
      async () => {
        const pid = props.projectId ?? 0
        const settings = { ...projectSettings.value, brand: next }
        await projectApi.update(pid, { settings })
        projectSettings.value = settings
        projectBrand.value = next
      },
      following
        ? '项目合规设置与全局一致，已改为跟随全局（重新合成后生效）'
        : `项目合规设置已保存（角标${complianceEnabled.value ? '启用' : '关闭'} · 检查${complianceCheckEnabled.value ? '启用' : '关闭'}）`,
    )
  }

  // ---------- 派生 ----------

  /** run 模式：水印参数控件可编辑性（仅自定义模式） */
  const wmParamsDisabled = computed(
    () => busy.value || (props.scope === 'run' && wmMode.value !== 'custom'),
  )

  // 表单 → 预览实时联动：监听所有表单字段，变化时 emit preview 供父组件 BrandPreview 即时渲染
  const formWatchSrc = computed(() => ({
    sub: {
      on: subOn.value,
      font: subFont.value,
      size: subSize.value,
      color: subColor.value,
      outlineColor: subOutlineColor.value,
      outline: subOutline.value,
      shadow: subShadow.value,
      marginV: subMarginV.value,
      align: subAlign.value,
      bold: subBold.value,
    },
    wm: {
      enabled: wmEnabled.value,
      position: wmPosition.value,
      opacity: wmOpacity.value,
      width: wmWidth.value,
      margin: wmMargin.value,
    },
    intro: introEnabled.value,
    outro: outroEnabled.value,
    compliance: complianceEnabled.value,
    wmFile: wmFile.value,
    introFile: introFile.value,
    outroFile: outroFile.value,
    // 项目资产来源纳入监听：选择/切换项目资产（asset_id）时预览才会更新
    wmAssetId: wmAssetId.value,
    introAssetId: introAssetId.value,
    outroAssetId: outroAssetId.value,
  }))
  type PreviewSnapshot = typeof formWatchSrc.value
  /** 表单 → 预览载荷装配（字段变化与载入后各发一次，共用同一条避免两份 brand 形状漂移） */
  function brandFromForm(v: PreviewSnapshot): BrandConfig {
    const brand: BrandConfig = {}
    if (v.sub.on) {
      brand.subtitle = {
        font: v.sub.font || undefined,
        size_pct: pctStore(v.sub.size, 0.8, 6),
        color: v.sub.color,
        outline_color: v.sub.outlineColor,
        outline_pct: pctStore(v.sub.outline, 0, 0.5),
        shadow: Math.round(Math.min(8, Math.max(0, Number(v.sub.shadow) || 0))),
        margin_v_pct: pctStore(v.sub.marginV, 0, 10),
        alignment: v.sub.align,
        bold: v.sub.bold,
      }
    }
    brand.watermark = {
      position: v.wm.position,
      opacity: pctStore(v.wm.opacity, 5, 100),
      width_pct: pctStore(v.wm.width, 3, 50),
      margin_px: Math.round(
        Math.min(200, Math.max(0, Number(v.wm.margin) || 0)),
      ),
    }
    // 项目资产来源：asset_id 优先于 file（镜像服务端 resolveMaterialPath 语义）
    if (v.wmAssetId > 0) brand.watermark.asset_id = v.wmAssetId
    if (!v.wm.enabled) brand.watermark.enabled = false
    brand.intro = { enabled: v.intro, file: v.introFile || undefined }
    if (v.introAssetId > 0) brand.intro.asset_id = v.introAssetId
    brand.outro = { enabled: v.outro, file: v.outroFile || undefined }
    if (v.outroAssetId > 0) brand.outro.asset_id = v.outroAssetId
    // 角标缺省即开（仅显式关闭才写 enabled:false），预览才跟得上「合规角标」勾选
    if (!v.compliance) brand.compliance = { enabled: false }
    return brand
  }
  function emitPreview() {
    const v = formWatchSrc.value
    emit('preview', { brand: brandFromForm(v), wmFile: v.wmFile })
  }
  // 表单 → 预览实时联动
  watch(formWatchSrc, () => emitPreview(), { deep: true })

  return {
    wmAssetId,
    introAssetId,
    outroAssetId,
    fileInput,
    pendingSlot,
    pickFile,
    onFilePicked,
    clearSlot,
    saveProjectSlot,
    saveProjectSubtitle,
    saveProjectCompliance,
    wmParamsDisabled,
  }
}
