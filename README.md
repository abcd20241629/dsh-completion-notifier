# dsh-completion-notifier

会话顶栏的**完工通知铃铛**。不在当前界面的会话 agent 跑完之后，铃铛右上角亮红点；点开是一张会话清单（会话名 + 该轮最后一条回复的前 40 字 + 相对时间），点条目直接跳到那个会话，跳过去或从左侧栏点开该会话，对应通知就消失。

不写历史、不发系统通知、不响提示音、不闪标签页标题。

---

## 目录

- [装与卸](#装与卸)
- [玩家侧行为](#玩家侧行为)
- [给插件作者的注册 API](#给插件作者的注册-API)
- [数据与持久化](#数据与持久化)
- [设计约束一览](#设计约束一览)
- [已知边界](#已知边界)

---

## 装与卸

包本体在 `D:\插件创造\dsh-completion-notifier`（必须在固定盘，移动硬盘上跑会出问题）。

```powershell
# 安装（热装配，免重启；改动 client.js 后需重新装配才加载新代码）
plugin_manager  action=install_bundle  target="D:\插件创造\dsh-completion-notifier"
```

本地开发闭环：

```powershell
cd "D:\插件创造\dsh-completion-notifier"
npm run check                     # node --check 两个入口
dev_build_plugin  dir="D:\插件创造\dsh-completion-notifier"   # 有编译产物时才需要
dev_inject_plugin dir="D:\插件创造\dsh-completion-notifier"   # 运行时注入，改完即生效
dev_uninject_plugin match="completion-notifier"              # 卸干净
```

装配成功后不需要手动改 `~/.dsh/profiles/web/package.json` 或 `cordis.patch.yml`——`dsh.bundle.patch` 会带上 `cordis.patch.yml` 那一层。**替换已装包之后必须重启 DSH**，客户端 bundle 换了文件名才不会被旧缓存挡住。

文件构成：

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | host 半边，空实现（本插件全部逻辑在浏览器侧） |
| `lib/client.js` | 全部功能：状态机、事件订阅、铃铛与浮层 |
| `index.js` | 根级薄转发（`export * from './lib/index.js'`），装载器固化的 entry 路径指向这里 |
| `lib/locale/zh.json` `lib/locale/en.json` | 插件市场里的标题与描述 |
| `cordis.patch.yml` | bundle patch，entry id 为 `completion-notifier` |
| `tests/smoke.mjs` | 假 ctx + 假 DOM 的冒烟测试，纯 Node 跑，不需要浏览器 |

### 一个必须知道的坑：`exports["./client"]` 必须精确指向真实存在的文件

client bundle 的磁盘路径由 `join(dirname(pkg.json), exports["./client"])` 算出，**不做存在性回退、失败直接抛 `MissingClientBundleError`**。所以：

- `"./client": "./client.js"` 就必须真的有**根级** `client.js`，写成 `./lib/client.js` 就一定指到 `lib/` 下——两者不能混。
- 一旦某次解析失败，`client-modules` 会把 `clientPath: null` 这个结果**缓存进 pkgMeta**，之后即使文件补上了也不会自愈；表现为「`typeof window.__dshCompletionNotifier === 'object'` 但页面上什么都没有」。此时要清缓存重算（重装 / 注入器重载 / 重启宿主），或者按 `client-modules` 的 `table/sources/pkgMeta` 删掉该包的三处缓存再 `flush()`。

---

## 玩家侧行为

**什么时候亮**

- 某个会话「运行中 → 停止」，且**那一刻**它不是你正在看的会话 → 记一条。
- 出错、被中断也算完工，一样记一条（当前版本不区分图标，统一一条）。
- 子 agent（`origin === 'subagent'`）完工**不单报**，等父会话完工统一报一次。
- 已经在当前界面里的会话跑完 → 不报。判据是会话表里的 `retainedBy.mainView` 计数，和侧栏、文件树用的是同一个判据，不依赖路由或 URL。

**红点与数字**

- 铃铛常驻，28×28，角标绝对定位贴在右上角，不参与布局（不会把旁边的控件挤动）。
- 角标显示未读条数，超过 9 显示 `9+`。
- 红点静止，没有脉冲动画。
- 打开面板即全部已读：红点清零，条目仍留在列表里（只是降为次级文字色、去掉左侧强调线）。

**清单里的一条**

- 未读：加粗会话名 + 左侧 2px 强调线；已读：常规字重 + 次级颜色。
- 第二行是该轮最后一条 assistant 回复去掉 markdown 后的前 40 字，两行截断；本轮只有工具调用没有文字，会往前回退到最近一条有文字的回复；彻底没有则显示「本轮无文字输出」。
- 时间格式：`刚刚` → `X 分钟前` → 当天 `HH:MM` → 跨天 `MM-DD`，只在面板打开时每 30 秒重算。
- 悬停条目右侧出现 ✕（触屏设备常驻），点了只删这一条。
- 同一会话连续跑完多轮：合并成一条，刷新时间与摘要并重置为未读，不会再叠一行。

**什么时候消失**

1. 点了条目（跳转即消费），
2. 从左侧栏点开该会话，
3. 该会话再次完工被刷新（旧的没了，新的顶上来），
4. 面板底部「全部清除」（不二次确认），
5. 单条 ✕，
6. 刷新页面 / 关闭标签（生命周期跟着标签页走）。

**跳转**

点条目走 `ctx.uiWorkspace.openSession(sessionId)`——和侧栏点击是同一条路径，因此会保留该会话上次的滚动位置，不强制滚到最新。

**扩展渠道的条目**

不是会话完工、由其它插件推来的通知，同样占一个槽位，点击行为由推送方决定（见下节 `onActivate`）。

---

## 给插件作者的注册 API

这是本插件作为「通知栏」对外的全部契约。它暴露**两个通道**，任选其一，指向同一份表。

### 通道一：cordis 服务 `completionNotifier`（推荐）

```js
// 在你自己插件的 apply(ctx) 里
ctx.inject(['completionNotifier'], (scoped) => {
  const notifier = scoped.completionNotifier

  const handle = notifier.register({
    key: 'trip-today',                 // 稳定键；同一 key 只占一个槽位
    title: '今天 15:00 有会',           // 第一行，必填
    summary: '会议室 B，记得带电脑',     // 第二行，可选
    source: 'trip-planner',            // 来源标记，可选，默认 'external'
    // 点击时做什么：返回 false 表示「我自己处理，不要跳会话」
    onActivate: (item) => {
      openMyRoute(item.payload.meta.target)
      return false
    },
    meta: { target: 'trip:42' },       // 任意数据，原样还给 onActivate
  })

  handle({ summary: '还有一个小时' })   // 刷新同一条（时间跟着刷新）
  handle.dispose()                     // 撤回这条通知

  // fiber 卸载时想自动撤回，就把它挂进 effect：
  ctx.effect(() => () => handle.dispose())
})
```

`register(descriptor)` 返回一个**函数**：调用它 = 刷新同一条通知（返回新的 `id`）；它上面挂着 `.id` 和 `.dispose()`。

**想让点击跳到某个会话**（会话只是你通知的一个落点）：

```js
notifier.notifyOnce({
  key: 'my-job-done',
  title: '构建完成',
  summary: '产物已落盘',
  sessionId: 'SESSION_ID',   // 不给 onActivate 时，点击会 openSession(sessionId)
})
```

### 通道二：全局兜底 `window.__dshCompletionNotifier`

不带 cordis 上下文的脚本、浏览器控制台手测、或者注入进去的临时脚本用这个：

```js
window.__dshCompletionNotifier.register({
  id: 'adhoc-1',
  title: '临时提醒',
  summary: '从控制台推的',
})
```

### 方法表

| 方法 | 说明 |
| --- | --- |
| `register(descriptor) → updater` | 写一条通知，返回刷新函数（带 `.id` / `.dispose()`） |
| `notifyOnce(descriptor) → id` | 推一次就完事的语法糖 |
| `dismiss(id)` | 删一条 |
| `clearAll()` | 清空（不做二次确认） |
| `activateItem(item)` | 手工触发某条的点击行为 |
| `getItems()` | 当前全部条目（已按时间倒序） |
| `subscribe(fn) → dispose` | 订阅表变化，自己做 UI 时用 |
| `unreadCount()` | 未读条数 |
| `store` | 底层 store，一般不需要直接碰 |

### descriptor 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `key` | `string` | 稳定键，同一 key 复用同一槽位；与 `id` 二选一 |
| `id` | `string` | 直接指定条目 id（优先于 `key`） |
| `title` | `string` | 第一行文案，必填（缺省「未命名会话」） |
| `summary` | `string` | 第二行文案 |
| `at` | `number` | 时间戳，默认 `Date.now()` |
| `sessionId` | `string` | 绑定的会话；不写 `onActivate` 时点击就跳它 |
| `source` | `string` | 来源标记，默认 `'external'`，本插件自己产生的用 `'session'` |
| `onActivate` | `(item) => void \| false` | 点击行为；返回 `false` 表示「已自行处理，不要跳会话」 |
| `meta` | `any` | 任意附带数据，原样塞进 `item.payload.meta` |

### 语义约定（做扩展时请遵守）

- **一条通知一个槽位**。同一个 `key` 再次 `register` 是刷新，不是新增。
- **不要自己写 sessionStorage**。表由本插件独占持有，否则刷新后会对不上。
- **`onActivate` 里要跳会话就别自己调 `uiWorkspace`**，留空即可，本插件负责跳。
- **不要指望历史**。通知是「此刻还没处理的提醒」，不是日志；消费掉就没了，这是设计意图。
- 扩展条目不会因为「打开某个会话」被清掉——只有带 `sessionId` 且该会话成为主视图时才会被自动消费。

---

## 数据与持久化

- 单一真相源是本插件自己的表（`Map` 形态的数组），存在 **`sessionStorage`**，键 `dsh-completion-notifier:v1`。
- `sessionStorage` 的取舍：刷新页面不丢（正在等你处理的通知不该被一次误刷新清空），关标签就丢（它不是历史）。
- 官方的 `completionUnread` 只当**新完工事件的触发器**：我们监听它背后的 `api-session/status`，但「未读」这个状态由我们自己判定和清除，不盲从官方清除。
- 上限 50 条，超出丢最旧的。
- 写完必读不到（隐私模式 / 配额不足）时静默降级为内存态，功能不受影响。

---

## 设计约束一览

经过一轮完整拷问定下来的、**不要再改**的取舍：

| 决定 | 为什么 |
| --- | --- |
| 只认 `retainedBy.mainView`，不看浏览器失焦/不看是否滚到底 | 失焦会重复噪音；「没滚到底」在一轮结束时早就被新消息顶走，等于永远算没看见 |
| 子 agent 不单报 | 一个父任务会炸出十几个子会话，全部单报等于刷屏 |
| 一会话一槽位 | 后台连跑多轮时应该是「这条还在等你」，不是十几行 |
| 打开面板即全部已读，但条目留着 | 红点和条目存活是两个状态，混在一起会让「我刚看过但还没处理」的条目消失 |
| 不做通知历史 | 通知是待办，历史会把「待办」稀释成「日志」 |
| 不做桌面通知 / 提示音 / 标题闪烁 / favicon 角标 | 顶栏红点已经够；多通道等于多份打扰 |
| 红点静止 | 动效在常驻控件上是纯噪音 |
| 角标绝对定位 | 铃铛尺寸不能随未读位数变化，否则会把「切换卡」推来推去 |
| 悬停冻结顺序 | 鼠标底下的条目被新通知挤走是最烦人的一类交互 bug |
| 跳转走 `uiWorkspace.openSession` | 与侧栏点击同一条路径，行为一致（保留滚动位置、需要时自动退出面板） |

---

## 已知边界

- 依赖会话表里的 `retainedBy.mainView` 计数来判定「当前会话」。这个字段在类型声明里没写进 `SessionRetainInfo`，但 ui-session、workspace、layout 三处运行时都这么用——如果上游改了计数口径，本插件会跟着一起失灵。
- 摘要取的是**事件窗口里最近一条有文字的 assistant 消息**。极长的会话理论上可能窗口里一条文字都还没加载（`hasMore` 为真），此时会显示「本轮无文字输出」而不是去拉历史。
- 出错 / 中断 / 正常完工目前统一一条通知，只有文案没有区分图标。
- 悬浮面板是自绘的 `position: fixed` 浮层（第三方插件不允许 require primitives），定位、外部点击、Resize 重算都在 `client.js` 里；嵌入到非常规容器（比如被缩放的 iframe）时优先怀疑这里。
- 换 `cordis.patch.yml` 里的 entry id 会让已保存的插件配置找不到命名空间，升级时保持不变。
- **铃铛长在 `conversation.session.header.actions` 里，而那个容器必须由 `conversation.session.header` 的占用者渲染出来**。官方 header 会渲染它；但 `ds-bot` 插件用 `BOT_PRIORITY = -100` 把 `conversation.session.header` 这个 **single** slot 整个顶替成自己的 `.bt-head` 药丸，并且**只读不渲染** `actions` 的子条目 —— 在 ds-bot 的「bot 皮肤」下，铃铛（以及创造模式、切换卡、子智能体）全都会被吞掉。切到「经典 agent 皮肤」（`localStorage['ds-bot:surface'] = 'agent'`）就恢复正常。若将来要在 bot 皮肤下也可见，可另注册一份到 `shell.overlay`（list / root 作用域，必定被 shell 渲染）并自行浮动定位。
- `client-modules` 偶尔会在 `loader.entries()` 里给同一个包留下两条同名 entry（一条来自 bundle 装配、一条来自注入器 `loader.create`），当前不会导致两个铃铛同时出现，但排查装配问题时要知道会看到重复行。

---

MIT
