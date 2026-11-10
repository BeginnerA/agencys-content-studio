/**
 * 反推参考包复用（轻松创作）：把当前会话的反推结果存为参考包，或从参考包开新创作。
 * 两条路径都零模型计费——保存只归档文本；开新创作建 deferred 草稿并带入参考与反推结构，
 * 用户在详情页补充要求后仍需手动点「生成方案」才会进入规划。
 */
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { creationChatApi, newRequestKey } from '../../lib/api'
import { ApiError } from '../../lib/api/core'
import type { CreationReversePackSaved } from '../../lib/types'

/** 开新创作时的默认要求（用户可在详情页改写）：点明沿用参考包，又不替用户决定具体内容 */
export function reversePackDraftContent(title: string): string {
  const t = title.trim().slice(0, 80) || '反推结果'
  return `沿用反推参考包「${t}」里的镜头结构与画面风格，做一条新的短视频。`
}

export function useReverseReuse() {
  const router = useRouter()
  const busy = ref(false)
  const note = ref('')
  const error = ref('')

  function errText(e: unknown): string {
    if (e instanceof ApiError) return e.message
    return e instanceof Error ? e.message : String(e)
  }

  async function saveSession(
    sessionId: number,
  ): Promise<CreationReversePackSaved | null> {
    if (!sessionId || busy.value) return null
    busy.value = true
    error.value = ''
    try {
      const saved = await creationChatApi.saveReversePack(sessionId)
      note.value = saved.created
        ? `已存为参考包「${saved.title}」，之后可在首页「反推参考包」找回。`
        : `这份反推结果已存过参考包「${saved.title}」，直接复用即可。`
      return saved
    } catch (e) {
      error.value = errText(e)
      return null
    } finally {
      busy.value = false
    }
  }

  async function openFromPack(
    packAssetId: number,
    title: string,
  ): Promise<void> {
    if (!packAssetId || busy.value) return
    busy.value = true
    error.value = ''
    try {
      const detail = await creationChatApi.createFromPack({
        packAssetId,
        content: reversePackDraftContent(title),
        requestKey: newRequestKey('pack'),
      })
      await router.push(`/create/${detail.session.id}`)
    } catch (e) {
      error.value = errText(e)
    } finally {
      busy.value = false
    }
  }

  /** 会话内一键复用：先保存（已存过则命中既有资产），再开新创作 */
  async function saveAndApply(sessionId: number): Promise<void> {
    const saved = await saveSession(sessionId)
    if (saved) await openFromPack(saved.assetId, saved.title)
  }

  return { busy, note, error, saveSession, openFromPack, saveAndApply }
}
