/**
 * 质量门禁展示词表：把服务端的机读代码翻译成中文文案。
 *
 * 机读代码（checker / dimension / evidence 键与枚举值）在数据库与接口里保持原样，
 * 这里只负责用户可见的标签；未登记的代码回落到中文兜底，避免面板出现中英混排。
 */

const CHECKER_LABELS: Record<string, string> = {
  'content.completeness': '内容完整性',
  'continuity.confirmed': '剧情连续性确认',
  'snapshot.coverage': '执行快照覆盖',
  'qc.subtitle_alignment': '字幕对齐核验',
  'review.findings': '审片问题处理',
  'qc.verdict': '成片质检结论',
  'delivery.cert': '交付包认证',
  'quality.score': '质量评分',
  'quality.citation': '引文完整度评分',
  'quality.consistency': '角色一致性评分',
  'quality.coherence': '剧情连贯度评分',
  'quality.cost': '费用效率评分',
  'character.consistency': '角色一致性',
  'qc.file_readable': '成片文件可读性',
  'qc.stream_spec': '音视频规格',
  'qc.duration_vs_timeline': '时长与时间轴一致性',
  'qc.timeline_source': '时间轴来源',
  'qc.rework_receipt_consistency': '返修记录一致性',
  'qc.shot_duration_applied': '镜头时长应用',
  'qc.subtitle_alignment_present': '字幕对齐记录',
  'qc.audio_peak': '音频峰值',
  'qc.delivery_flag': '交付标记',
  'qc.manual_quality_review': '人工质量复核',
  'delivery.package_present': '交付包存在性',
  'delivery.project_file_wellformed': '工程文件完整性',
  'delivery.duration_math_consistent': '时长计算一致性',
  'delivery.cross_format_consistency': '跨格式一致性',
  'delivery.media_refs_resolvable': '媒体引用可解析',
  'delivery.timeline_source_bound': '时间轴来源绑定',
  'delivery.subtitle_delivery_bound': '字幕交付绑定',
  'delivery.editor_import_certified': '剪辑软件导入认证',
  'runtime.voice_retry_exhausted': '配音重试耗尽',
}

const DIMENSION_LABELS: Record<string, string> = {
  'content.completeness': '内容完整性',
  'continuity.confirmed': '剧情连续性',
  'snapshot.coverage': '快照覆盖',
  'qc.subtitle_alignment': '字幕对齐',
  'review.findings': '审片问题',
  technical: '技术质量',
  delivery: '交付质量',
  citation: '引文完整度',
  consistency: '角色一致性',
  coherence: '剧情连贯度',
  cost: '费用效率',
  voice: '配音',
}

const SEVERITY_LABELS: Record<string, string> = {
  blocking: '阻断',
  warning: '警告',
  info: '提示',
}

const EVIDENCE_KEY_LABELS: Record<string, string> = {
  key: '检查项',
  status: '状态',
  value: '实测值',
  reason: '原因',
  score: '得分',
  threshold: '阈值',
  runId: '运行编号',
  projectId: '项目编号',
  versionCount: '内容版本数',
  totalEntries: '台账条目数',
  confirmedCount: '已确认条目数',
  confirmationRate: '确认率（%）',
  snapshotCount: '快照数',
  unresolvedCount: '未处理问题数',
  findings: '问题明细',
  entityId: '角色编号',
  entityName: '角色名',
  note: '说明',
  normalized: '归一化得分',
  assetTotal: '参考图总数',
  assetSampled: '抽样参考图数',
}

/** 证据里出现频率较高的枚举值（核验状态与原因代码）。 */
const EVIDENCE_VALUE_LABELS: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  not_tested: '未测试',
  unsupported: '不支持',
  not_applicable: '不适用',
  stale: '已过期',
  run_not_found: '运行记录不存在',
  no_final_video: '无成片文件',
  not_evaluated: '未评价',
}

export function checkerLabel(checker: string): string {
  return CHECKER_LABELS[checker] ?? '其他检查项'
}

export function dimensionLabel(dimension: string): string {
  return DIMENSION_LABELS[dimension] ?? '其他维度'
}

export function severityLabel(severity: string): string {
  return SEVERITY_LABELS[severity] ?? '未知级别'
}

/**
 * 生成中文证据摘要（最多 3 项）。
 * 数组只显示条数，避免把英文键名的 JSON 直接摊在面板上；未知键名与键值原样保留，供排障使用。
 */
export function evidenceSummary(evidence: unknown): string {
  if (
    evidence == null ||
    typeof evidence !== 'object' ||
    Array.isArray(evidence)
  )
    return ''
  const entries = Object.entries(evidence).slice(0, 3)
  if (entries.length === 0) return ''
  return entries
    .map(
      ([key, value]) =>
        `${EVIDENCE_KEY_LABELS[key] ?? '其他信息'}：${formatEvidenceValue(key, value)}`,
    )
    .join('；')
}

function formatEvidenceValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return '无'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return `${value.length} 条`
  if (typeof value === 'object') return '—'
  const text = String(value)
  if (key === 'key') return checkerLabel(text)
  const translated = EVIDENCE_VALUE_LABELS[text]
  if (translated) return translated
  return text.length > 40 ? `${text.slice(0, 40)}...` : text
}
