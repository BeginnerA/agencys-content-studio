/**
 * 剪辑器侧栏的预设真源：文字模板与转场类型。
 * 文字字号按画布像素坐标给出（与渲染侧 drawtext 同量纲），标题/强调档偏大适配竖屏画幅。
 */
import type { EditTextStyle } from '../../lib/types'

export interface TextPreset {
  id: string
  name: string
  desc: string
  text: string
  style: EditTextStyle
  durationSec: number
}

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: 'title',
    name: '主标题',
    desc: '居中 · 3.0s',
    text: '标题文字',
    style: {
      fontSize: 110,
      color: '#ffffff',
      outlineColor: '#0f172a',
      outlineWidth: 0,
      align: 'center',
    },
    durationSec: 3,
  },
  {
    id: 'subtitle',
    name: '底部字幕',
    desc: '底部 · 2.5s',
    text: '字幕文字',
    style: {
      fontSize: 56,
      color: '#ffffff',
      outlineColor: '#000000',
      outlineWidth: 3,
      align: 'bottom',
    },
    durationSec: 2.5,
  },
  {
    id: 'bold',
    name: '强调大字',
    desc: '居中 · 2.0s',
    text: '重点提示',
    style: {
      fontSize: 140,
      color: '#fde047',
      outlineColor: '#000000',
      outlineWidth: 4,
      align: 'center',
    },
    durationSec: 2,
  },
  {
    id: 'note',
    name: '居中说明',
    desc: '居中 · 3.0s',
    text: '说明文字',
    style: {
      fontSize: 48,
      color: '#e2e8f0',
      outlineColor: '#0f172a',
      outlineWidth: 2,
      align: 'center',
    },
    durationSec: 3,
  },
  {
    id: 'top',
    name: '顶部提示',
    desc: '顶部 · 2.5s',
    text: '顶部提示文字',
    style: {
      fontSize: 52,
      color: '#ffffff',
      outlineColor: '#000000',
      outlineWidth: 3,
      align: 'top',
    },
    durationSec: 2.5,
  },
]

export interface TransitionOption {
  type: string
  name: string
  desc: string
}

export const TRANSITION_OPTIONS: TransitionOption[] = [
  { type: 'fade', name: '淡入淡出', desc: '前段渐隐、本段渐显' },
  { type: 'fadeblack', name: '黑场过渡', desc: '经黑场切换镜头' },
  { type: 'dissolve', name: '叠化', desc: '前后画面叠化融合' },
  { type: 'slideleft', name: '向左滑动', desc: '画面从右侧滑入' },
  { type: 'slideright', name: '向右滑动', desc: '画面从左侧滑入' },
]

export type EditorFitMode = 'fit' | 'fill'
