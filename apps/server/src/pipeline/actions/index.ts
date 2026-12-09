import { registerAction } from '../action-registry'
import { aiImage } from './ai-image'
import { aiText } from './ai-text'
import { aiVideo } from './ai-video'
// 一致性回查 + 视频解析骨架（契约纯函数已实装，action 体分别随批 2/批 3 接线）
import { adaptAudit } from './adapt-audit'
import { characterSync } from './character-sync'
// 摘要压缩 + 合规审核两 action 注册（与 loader.KNOWN_ACTIONS 同步）
import { complianceCheck } from './compliance-check'
import { entitySync } from './entity-sync'
import { ffmpegMerge } from './ffmpeg-merge'
import { imageAnalyze } from './image-analyze'
import { literal } from './literal'
import { manualIngest } from './manual-ingest'
// 复盘回灌专用：发布记录直接入库（取代导出 CSV 再上传）
import { publicationIngest } from './publication-ingest'
import { memoryRecall } from './memory-recall'
import { memorySummary } from './memory-summary'
import { memoryWrite } from './memory-write'
import { research } from './research'
import { tts } from './tts'
import { subtitle } from './subtitle'
import { textSplit } from './text-split'
import { videoAnalyze } from './video-analyze'

// 对外可导入名保持不变：引擎与探针仍从这里取 getAction/listActionKeys 及类型，
// 实际注册机制住在 ../action-registry（中立 Map，产品实现由组合根注入）。
export type { StepContext } from '../context'
export type { StepResult } from '../types'
export type { ActionFn } from '../action-registry'
export { getAction, listActionKeys } from '../action-registry'

// 基座通用 action：import 本模块即完成注册（与 loader.KNOWN_ACTIONS 声明清单同步维护）。
// 产品专属 action（如 dialogue_subtitle）不在此注册——由组合根 bootstrap-actions 注入，
// 基座因此不 import 任何产品目录。
registerAction('manual_ingest', manualIngest)
registerAction('publication_ingest', publicationIngest)
registerAction('literal', literal)
registerAction('ai_text', aiText)
registerAction('ai_image', aiImage)
registerAction('ffmpeg_merge', ffmpegMerge)
registerAction('ai_video', aiVideo)
registerAction('tts', tts)
registerAction('subtitle', subtitle)
registerAction('memory_write', memoryWrite)
registerAction('memory_recall', memoryRecall)
registerAction('memory_summary', memorySummary)
registerAction('compliance_check', complianceCheck)
registerAction('research', research)
registerAction('character_sync', characterSync)
registerAction('entity_sync', entitySync)
registerAction('text_split', textSplit)
registerAction('adapt_audit', adaptAudit)
registerAction('video_analyze', videoAnalyze)
registerAction('image_analyze', imageAnalyze)
