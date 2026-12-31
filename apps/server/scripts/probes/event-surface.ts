/**
 * 只在服务端进程内流通的 StudioEvent 分支登记：键为事件名，值为它不进前端订阅面的事实依据。
 *
 * 事件总线的同一个 `type` 判别联合喂两条投递通道：Socket.IO 房间桥接（`src/index.ts`）与
 * 对话工作区的 SSE 端点（`src/routes/creation-workspace.ts`）。SSE 端点按会话过滤后把总线事件
 * 重新投影成自己的帧形状再下发，浏览器侧看不到总线事件名——这类分支若写进前端事件表，
 * 等于给一条永不触发的订阅留钩子，双向对账反而失真。
 *
 * `probe-realtime-events` 与 `probe-arch` 共用本登记放行这类分支，并反向核验每条登记的分支
 * 确实解析不出任何投递房间：能投递的事件混进来登记即判红，登记位不是万能豁免。
 */
export const BUS_ONLY_EVENTS: Record<string, string> = {
  'creation.event': '对话工作区的轮次事件：仅由 SSE 端点按会话过滤后重新投影为工作区帧下发，不经 Socket.IO 房间投递，浏览器侧不存在该事件名',
  'canvas.agent': '画布创作 Agent 的轮次事件：仅由画布 Agent 的 SSE 端点按画布过滤后重新投影为对话帧下发，不经 Socket.IO 房间投递，浏览器侧不存在该事件名',
  'stage3d.agent': '导演台 Agent 的轮次事件：仅由导演台 Agent 的 SSE 端点按舞台过滤后重新投影为对话帧下发，不经 Socket.IO 房间投递，浏览器侧不存在该事件名',
}
