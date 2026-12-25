/** 本产品专属 action 已全部退场，组合根不再注册任何实现。
 *  函数与 bootstrap-actions 的调用链保留：它是「产品侧实现接回基座注册表」的唯一落点，
 *  接回新 action 时只改这一处清单，基座注册表仍不得 import 产品目录。
 *  已退场的 key（如 dialogue_subtitle）在任何槽位都不存在，派发入口取不到实现即抛「未注册」；
 *  实现体文件已随链一起删除，基座通用实现仍可经 default 槽服务同一 action key。 */
export function registerCreationChatActions(): void {}
