/**
 * 冒烟测试：不启动 DSH，直接在 Node 里把 client bundle 拉起来。
 *
 * 目的不是渲染，而是证明三件在真实浏览器里崩掉才会被发现的事：
 *   1. bundle 外壳能被 __ModuleLoader__ 正确接管，factory 返回 inject + apply；
 *   2. apply(ctx) 在最小可用的假 ctx 上跑完不抛；
 *   3. slots.register 收到的是合法的 slot 名、合法 order，且组件是函数。
 *
 * 运行：node tests/smoke.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, "..", "lib", "client.js");
const source = fs.readFileSync(bundlePath, "utf8");

const failures = [];
const notes = [];

function check(name, condition, detail) {
  if (condition) {
    notes.push("PASS  " + name);
  } else {
    failures.push(name + (detail ? " — " + detail : ""));
  }
}

/* ---------------- 浏览器环境最小替身 ---------------- */

const styleNodes = [];
const storage = new Map();

globalThis.window = {
  sessionStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1440,
  innerHeight: 900,
};

globalThis.document = {
  head: {
    appendChild(node) {
      styleNodes.push(node);
      return node;
    },
  },
  body: {},
  createElement(tag) {
    return {
      tagName: String(tag).toUpperCase(),
      dataset: {},
      textContent: "",
      remove() {
        const index = styleNodes.indexOf(this);
        if (index >= 0) styleNodes.splice(index, 1);
      },
    };
  },
  addEventListener() {},
  removeEventListener() {},
};

let registration = null;
globalThis.window.__ModuleLoader__ = {
  load(reg) {
    registration = reg;
  },
};

/* ---------------- react / react-dom 替身 ---------------- */

const ReactStub = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: "Fragment",
  useState: (init) => [typeof init === "function" ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useCallback: (fn) => fn,
};

const requireStub = (name) => {
  if (name === "react") return ReactStub;
  if (name === "react-dom") return { createPortal: (node) => node };
  throw new Error("bundle 请求了未预期的模块: " + name);
};

/* ---------------- 执行 bundle ---------------- */

try {
  // eslint-disable-next-line no-new-func
  new Function("window", "document", source)(globalThis.window, globalThis.document);
} catch (error) {
  failures.push("bundle 执行抛异常: " + String(error && error.stack ? error.stack : error));
}

check("bundle 外壳调用了 __ModuleLoader__.load", registration !== null);
check("registration.id 正确", registration?.id === "dsh-completion-notifier", String(registration?.id));

let exported = null;
try {
  exported = registration.factory(requireStub);
} catch (error) {
  failures.push("factory 抛异常: " + String(error));
}

check("factory 返回 apply 函数", typeof exported?.apply === "function");
check("factory 返回 inject 数组", Array.isArray(exported?.inject));
check(
  "inject 含 slots（cordis 服务契约）",
  Array.isArray(exported?.inject) && exported.inject.includes("slots"),
  JSON.stringify(exported?.inject)
);
check(
  "inject 含 sessions / remote / locale",
  ["sessions", "remote", "locale"].every((key) => exported?.inject?.includes(key)),
  JSON.stringify(exported?.inject)
);

/* ---------------- 假 ctx ---------------- */

const stateListeners = new Set();
const statusListeners = new Set();
const effects = [];
let registeredSlot = null;
let registeredComponent = null;
let providedService = null;

const sessionListState = {
  ids: ["s-main", "s-other", "s-sub"],
  phase: "ready",
  byId: {
    "s-main": { id: "s-main", displayTitle: "正在看的会话", running: false, retainedBy: { mainView: 1 } },
    "s-other": { id: "s-other", displayTitle: "后台跑完的会话", running: false, retainedBy: {} },
    "s-sub": { id: "s-sub", displayTitle: "子 agent", running: false, origin: "subagent", retainedBy: {} },
  },
};

const ctx = {
  locale: {
    getLocale: () => "zh",
    register: () => {},
  },
  effect(fn) {
    const disposer = fn();
    effects.push(disposer);
    return () => {};
  },
  inject(_deps, callback) {
    callback({
      uiWorkspace: { openSession: (id) => notes.push("openSession(" + id + ")") },
    });
    return () => {};
  },
  provide(name, value) {
    providedService = { name, value };
    return () => {};
  },
  sessions: {
    list: {
      getSnapshot: () => sessionListState,
      subscribe(fn) {
        stateListeners.add(fn);
        return () => stateListeners.delete(fn);
      },
    },
    binding: () => undefined,
    using: async (_target, _options, op) =>
      op({
        binding: {
          eventSource: {
            getSnapshot: () => ({
              entries: [
                {
                  type: "event",
                  event: {
                    type: "assistant/message",
                    seq: 1,
                    time: Date.now(),
                    data: { message: { content: [{ type: "text", text: "**已经**把 `README` 写完了，顺手补了注册说明。" }] } },
                  },
                },
              ],
              hasMore: false,
              revision: 1,
            }),
          },
        },
      }),
  },
  remote: {
    $on(name, fn) {
      if (name === "api-session/status") statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
  },
  slots: {
    inject(name, callback) {
      notes.push("slots.inject(" + name + ")");
      callback();
      return () => {};
    },
    register(descriptor, component) {
      registeredSlot = descriptor;
      registeredComponent = component;
      return () => {};
    },
  },
};

try {
  exported.apply(ctx);
  notes.push("PASS  apply(ctx) 未抛异常");
} catch (error) {
  failures.push("apply 抛异常: " + String(error && error.stack ? error.stack : error));
}

check("注册了 slot", registeredSlot !== null);
check(
  "slot 名是 conversation.session.header.actions",
  registeredSlot?.name === "conversation.session.header.actions",
  String(registeredSlot?.name)
);
check("slot id 是 completion-notifier", registeredSlot?.id === "completion-notifier", String(registeredSlot?.id));
check("order 排在「切换卡」=40 之后", typeof registeredSlot?.order === "number" && registeredSlot.order > 40, String(registeredSlot?.order));
check("组件是函数", typeof registeredComponent === "function");
check("注入的 props 带 notifier", typeof registeredSlot?.inject?.()?.notifier?.register === "function");

check("对外服务名为 completionNotifier", providedService?.name === "completionNotifier", String(providedService?.name));
check(
  "对外 API 暴露 register / notifyOnce / activateItem",
  ["register", "notifyOnce", "activateItem", "dismiss", "clearAll"].every(
    (key) => typeof providedService?.value?.[key] === "function"
  )
);
check("全局兜底同样挂上", typeof globalThis.__dshCompletionNotifier?.register === "function");
check("样式已注入", styleNodes.length === 1, String(styleNodes.length));

/* ---------------- 行为：完工信号 → 通知表 ---------------- */

const notifier = providedService.value;

/* 当前会话完工 → 不该记。 */
for (const listener of statusListeners) listener("s-main", false);
/* 子 agent 完工 → 不该记。 */
for (const listener of statusListeners) listener("s-sub", false);

check("当前会话完工不记通知", notifier.getItems().length === 0, JSON.stringify(notifier.getItems()));

/* 后台会话完工 → 记一条。 */
for (const listener of statusListeners) listener("s-other", false);
check("后台会话完工记一条", notifier.getItems().length === 1, String(notifier.getItems().length));
check("条目带上会话名", notifier.getItems()[0]?.title === "后台跑完的会话", String(notifier.getItems()[0]?.title));

/* 摘要要等异步取回，给它一个 tick。 */
await new Promise((resolve) => setTimeout(resolve, 60));
const summary = notifier.getItems()[0]?.summary ?? "";
check("摘要已填充", summary.length > 0, JSON.stringify(summary));
check("摘要去掉了 markdown 记号", !summary.includes("**") && !summary.includes("`"), JSON.stringify(summary));
check("摘要截断在 40 字（含省略号）", Array.from(summary).length <= 41, String(Array.from(summary).length));

/* 同一会话再完工 → 合并，不新增。 */
for (const listener of statusListeners) listener("s-other", false);
await new Promise((resolve) => setTimeout(resolve, 60));
check("同一会话连续完工合并为一条", notifier.getItems().length === 1, String(notifier.getItems().length));

/* 进会话 → 消费。 */
sessionListState.byId["s-other"].retainedBy = { mainView: 1 };
for (const listener of stateListeners) listener();
check("进入会话后对应通知消失", notifier.getItems().length === 0, JSON.stringify(notifier.getItems()));

/* ---------------- 行为：外部注册 ---------------- */

const handle = notifier.register({
  key: "external-smoke",
  title: "外部提醒",
  summary: "来自别的插件",
  onActivate: () => false,
});
check("外部注册产生一条", notifier.getItems().length === 1, String(notifier.getItems().length));
check("外部条目 source 标记为 external", notifier.getItems()[0]?.source === "external", String(notifier.getItems()[0]?.source));

handle({ summary: "刷新后的文案" });
check("外部条目刷新不新增", notifier.getItems().length === 1, String(notifier.getItems().length));
check("外部条目文案已更新", notifier.getItems()[0]?.summary === "刷新后的文案", String(notifier.getItems()[0]?.summary));

notifier.activateItem(notifier.getItems()[0]);
check("onActivate 返回 false 时不跳会话", !notes.some((n) => n.startsWith("openSession(")));

handle.dispose();
check("dispose 后条目消失", notifier.getItems().length === 0, JSON.stringify(notifier.getItems()));

/* ---------------- 持久化 ---------------- */

notifier.register({ id: "persist-check", title: "落盘检查" });
const raw = storage.get("dsh-completion-notifier:v1");
check("写入了 sessionStorage", typeof raw === "string" && raw.includes("persist-check"));
check("持久化键名正确", storage.has("dsh-completion-notifier:v1"));

/* ---------------- 收尾 ---------------- */

for (const disposer of effects) {
  if (typeof disposer === "function") {
    try {
      disposer();
    } catch (error) {
      failures.push("清理 disposer 抛异常: " + String(error));
    }
  }
}

console.log(notes.join("\n"));
if (failures.length > 0) {
  console.error("\n===== FAILED (" + failures.length + ") =====");
  for (const failure of failures) console.error("- " + failure);
  process.exit(1);
}
console.log("\n===== 全部通过（" + notes.length + " 项）=====");
