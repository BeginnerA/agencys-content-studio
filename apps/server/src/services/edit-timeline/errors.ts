/** 多轨剪辑器领域错误（路由层统一映射为 HTTP 状态与稳定错误码） */
export class EditTimelineError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 503,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'EditTimelineError'
  }
}
