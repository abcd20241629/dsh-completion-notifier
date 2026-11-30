/**
 * dsh-completion-notifier — host 半边。
 *
 * 这个插件的全部能力都在浏览器侧（client.js）：读会话状态、维护通知表、
 * 渲染顶栏铃铛与浮层。Host 侧只需要一个合法的 cordis 插件入口，因此这里
 * 的 apply 是空实现，不注册工具、不占端口、不写磁盘。
 */

export const name = 'completion-notifier'

export function apply() {}
