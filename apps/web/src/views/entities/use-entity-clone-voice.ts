/**
 * 素材库角色声线的克隆音色选择片段（自 use-entities 拆出，行为逐字不变）：
 * 表单 voice 写 `clone:{id}` 令牌——下拉选中即回填、清除只移除克隆令牌（手工声线文本不动）；
 * 展示层把令牌翻译为音色名，库中已删的条目显式标注「运行时降级」，不把幽灵引用包装成可用声线。
 */
import { ref } from 'vue'
import { voiceCloneApi } from '../../lib/api'
import type { VoiceCloneItem } from '../../lib/types'

export function useEntityCloneVoice(form: { voice: string }) {
  const clones = ref<VoiceCloneItem[]>([])
  const cloneSel = ref('')

  /** 音色库拉取（失败静默：不阻断其余字段编辑） */
  async function loadClones() {
    try {
      clones.value = (await voiceCloneApi.list()).items
    } catch {
      clones.value = []
    }
  }

  /** voice → 下拉选中态（仅 clone:{id} 且音色仍在库中时回显） */
  function syncCloneSel() {
    const id = /^clone:(\d+)$/.exec(form.voice.trim())?.[1] ?? ''
    cloneSel.value =
      id && clones.value.some((c) => c.id === Number(id)) ? id : ''
  }

  /** 下拉变更：选中 → voice 填 clone:{id}；清除 → 仅移除克隆令牌（手工声线文本不动） */
  function onCloneSelChange() {
    if (!cloneSel.value) {
      if (/^clone:\d+$/.test(form.voice.trim())) form.voice = ''
      return
    }
    form.voice = `clone:${cloneSel.value}`
  }

  /** 声线展示：clone:{id} → 「音色名（克隆）」；库中无此行 → 标注失效（运行时该级自动降级） */
  function voiceLabel(v: string | null | undefined): string {
    const s = (v ?? '').trim()
    const m = /^clone:(\d+)$/.exec(s)
    if (!m) return s
    const c = clones.value.find((x) => x.id === Number(m[1]))
    return c ? `${c.name}（克隆）` : `${s}（音色库无此条目，运行时降级）`
  }

  return {
    clones,
    cloneSel,
    loadClones,
    syncCloneSel,
    onCloneSelChange,
    voiceLabel,
  }
}
