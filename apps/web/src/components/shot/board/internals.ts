/**
 * 分镜工作台共用契约与纯函数（对外 props/emit 接口 + 转场档位表 TRANSITIONS 与 asTransition 归一）
 * —— 卫生约定：卡片、工作台与剪辑阶段页都从这里取转场真源，不在各自文件里复刻同名判定
 */
import type { ComposeTransition, RunStep } from '../../../lib/types'

// ---- 组件对外契约（board/index.vue 的 defineProps<ShotBoardProps> / defineEmits<ShotBoardEmits> 即这两个接口）----
export interface ShotBoardProps {
  runId: number
  projectId: number
  step: RunStep
  active: boolean
}
export interface ShotBoardEmits {
  changed: []
}

/** emit 签名（与 defineEmits<ShotBoardEmits>() 返回结构一致；供状态 composable 参数注入） */
export type ShotBoardEmitFn = (event: 'changed') => void

// 转场档位（转场 / 时长保存后重新合成生效；剪辑阶段页与分镜工作台共用此真源）
export const TRANSITIONS: Array<{ value: ComposeTransition; label: string }> = [
  { value: 'none', label: '无（硬切）' },
  { value: 'fade', label: '淡入淡出' },
  { value: 'fadeblack', label: '黑场渐变' },
  { value: 'slideleft', label: '左滑' },
  { value: 'slideright', label: '右滑' },
  { value: 'dissolve', label: '溶解' },
]

/** 转场枚举防御（回显未知值降级 none） */
export function asTransition(v: unknown): ComposeTransition {
  return typeof v === 'string' && TRANSITIONS.some((o) => o.value === v)
    ? (v as ComposeTransition)
    : 'none'
}
