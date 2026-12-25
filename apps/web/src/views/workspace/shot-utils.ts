import type { WorkspaceShot } from '../../lib/types'

/** 镜头标签：优先用镜头自身编号，缺失时按顺序补 s1、s2… */
export function shotLabel(shot: WorkspaceShot, index: number): string {
  const id = typeof shot.id === 'string' ? shot.id.trim() : ''
  return id || `s${index + 1}`
}
