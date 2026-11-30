window.__ModuleLoader__.load({
	id: "dsh-completion-notifier",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require("react");
		const ReactDOM = require("react-dom");

		const NS = "completion-notifier";
		const SERVICE = "completionNotifier";
		const STORAGE_KEY = "dsh-completion-notifier:v1";
		const MAX_ITEMS = 50;
		const SUMMARY_LIMIT = 40;
		const MENU_GAP = 6;
		const VIEWPORT_MARGIN = 12;
		const CLOCK_TICK = 30000;
		const HISTORY_BOOT_MS = 1600;
		const HISTORY_POLL_MS = 150;

		/* ------------------------------------------------------------------ *
		 * 文案：自己持有字典，不赌框架的插值语法，只用 getLocale() 选语言。
		 * ------------------------------------------------------------------ */
		const DICT = {
			zh: {
				trigger: "完工通知",
				title: "完工通知",
				empty: "暂无新完工",
				clearAll: "全部清除",
				dismiss: "清除这条",
				untitled: "未命名会话",
				noText: "本轮无文字输出",
				justNow: "刚刚",
				minutesAgo: "{n} 分钟前",
				markRead: "标记已读",
			},
			en: {
				trigger: "Completion notices",
				title: "Completion notices",
				empty: "Nothing new",
				clearAll: "Clear all",
				dismiss: "Dismiss",
				untitled: "Untitled session",
				noText: "No text output this turn",
				justNow: "just now",
				minutesAgo: "{n} min ago",
				markRead: "Mark read",
			},
		};

		function makeTranslator(getLocale) {
			const pick = () => {
				const raw = String(getLocale() || "zh").toLowerCase();
				return raw.startsWith("zh") ? DICT.zh : DICT.en;
			};
			const t = (key, vars) => {
				const table = pick();
				let text = table[key] ?? DICT.zh[key] ?? key;
				if (vars) {
					for (const name of Object.keys(vars)) {
						text = text.split("{" + name + "}").join(String(vars[name]));
					}
				}
				return text;
			};
			return t;
		}

		/* ------------------------------------------------------------------ *
		 * 文本处理：从 assistant 消息里取可见正文，去掉 markdown 记号后截断。
		 * ------------------------------------------------------------------ */
		function collectText(message) {
			const blocks = message?.content;
			if (!Array.isArray(blocks)) return "";
			const parts = [];
			for (const block of blocks) {
				if (block && block.type === "text" && typeof block.text === "string") {
					parts.push(block.text);
				}
			}
			return parts.join("\n");
		}

		function stripMarkdown(input) {
			let text = String(input || "");
			text = text.replace(/```[\s\S]*?```/g, " ");
			text = text.replace(/`([^`]*)`/g, "$1");
			text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
			text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
			text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
			text = text.replace(/^\s{0,3}>\s?/gm, "");
			text = text.replace(/^\s{0,3}[-*+]\s+/gm, "");
			text = text.replace(/^\s{0,3}\d+\.\s+/gm, "");
			text = text.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1");
			text = text.replace(/<[^>]+>/g, " ");
			text = text.replace(/\s+/g, " ").trim();
			return text;
		}

		function truncate(text, limit) {
			const chars = Array.from(text);
			if (chars.length <= limit) return text;
			return chars.slice(0, limit).join("") + "…";
		}

		function toSummary(raw) {
			const text = stripMarkdown(raw);
			if (!text) return "";
			return truncate(text, SUMMARY_LIMIT);
		}

		/**
		 * 倒序扫描事件窗口，取最近一条带可见文字的 assistant 消息。
		 * 本轮只有工具调用时自然回退到更早的轮次；全无文字返回空串。
		 */
		function lastAssistantText(windowSnapshot) {
			const entries = windowSnapshot?.entries;
			if (!Array.isArray(entries)) return "";
			for (let i = entries.length - 1; i >= 0; i -= 1) {
				const entry = entries[i];
				if (!entry || entry.type !== "event") continue;
				const event = entry.event;
				if (!event || event.type !== "assistant/message") continue;
				const text = collectText(event.data?.message);
				if (text.trim()) return text;
			}
			return "";
		}

		function pad2(value) {
			return value < 10 ? "0" + value : String(value);
		}

		/** 刚刚 / X 分钟前 / 当天 HH:MM / 跨天 MM-DD */
		function formatTime(at, t) {
			const now = Date.now();
			const diff = now - at;
			if (diff < 60000) return t("justNow");
			if (diff < 3600000) return t("minutesAgo", { n: Math.floor(diff / 60000) });
			const then = new Date(at);
			const today = new Date(now);
			const sameDay =
				then.getFullYear() === today.getFullYear() &&
				then.getMonth() === today.getMonth() &&
				then.getDate() === today.getDate();
			if (sameDay) return pad2(then.getHours()) + ":" + pad2(then.getMinutes());
			return pad2(then.getMonth() + 1) + "-" + pad2(then.getDate());
		}

		/* ------------------------------------------------------------------ *
		 * 样式
		 * ------------------------------------------------------------------ */
		const CSS = `
.dcn-trigger{position:relative;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:color .12s,background-color .12s}
.dcn-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dcn-trigger:focus-visible{outline:var(--dsw-focus-ring-width,.2rem) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px}
.dcn-trigger[data-open="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dcn-trigger[data-unread="true"]{color:var(--dsw-alias-label-secondary)}
.dcn-badge{position:absolute;top:-2px;right:-2px;box-sizing:border-box;min-width:14px;height:14px;padding:0 3px;border-radius:7px;border:1.5px solid var(--dsw-alias-bg-base,#fff);background:var(--dsw-alias-state-error-primary,#e5484d);color:#fff;font-size:10px;line-height:11px;font-weight:600;font-variant-numeric:tabular-nums;text-align:center;pointer-events:none}
.dcn-panel{position:fixed;z-index:120;box-sizing:border-box;width:340px;max-width:min(360px,calc(100vw - 24px));max-height:min(60vh,440px);display:flex;flex-direction:column;overflow:hidden;border:.5px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-2,#fff));box-shadow:var(--dsw-elevation-prominent,0 6px 24px rgba(0,0,0,.18));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,blur(40px) saturate(150%));backdrop-filter:var(--dsw-menu-backdrop-filter,blur(40px) saturate(150%))}
.dcn-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
.dcn-headTitle{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dcn-clear{flex:none;border:0;background:0 0;padding:3px 6px;border-radius:var(--dsw-radius-xs,4px);font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dcn-clear:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dcn-clear:focus-visible{outline:var(--dsw-focus-ring-width,.2rem) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px}
.dcn-body{flex:1;min-height:0;margin:0;padding:4px;list-style:none;display:flex;flex-direction:column;gap:2px;overflow-y:auto;overscroll-behavior:contain}
.dcn-empty{padding:22px 12px 26px;text-align:center;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dcn-item{position:relative;display:flex;align-items:flex-start;gap:8px;padding:8px 8px 8px 11px;border-radius:var(--dsw-radius-sm,8px);cursor:pointer;background:0 0;border:0;text-align:left;width:100%;font:inherit;color:inherit;animation:dcn-in .16s ease-out both}
.dcn-item::before{content:"";position:absolute;left:3px;top:9px;bottom:9px;width:2px;border-radius:1px;background:var(--dsw-alias-state-business-primary,#4d6bfe);opacity:0}
.dcn-item[data-unread="true"]::before{opacity:1}
.dcn-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcn-item:focus-visible{outline:var(--dsw-focus-ring-width,.2rem) solid var(--dsw-focus-ring-color,currentColor);outline-offset:-1px}
.dcn-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.dcn-rowTop{display:flex;align-items:baseline;gap:8px;min-width:0}
.dcn-name{flex:1;min-width:0;font-size:13px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcn-item[data-unread="true"] .dcn-name{font-weight:600;color:var(--dsw-alias-label-primary)}
.dcn-time{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dcn-summary{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.dcn-item[data-unread="true"] .dcn-summary{color:var(--dsw-alias-label-secondary)}
.dcn-dismiss{flex:none;width:20px;height:20px;margin-top:-1px;padding:0;border:0;border-radius:var(--dsw-radius-xs,4px);background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;opacity:0;transition:opacity .12s,background-color .12s}
.dcn-item:hover .dcn-dismiss,.dcn-dismiss:focus-visible{opacity:1}
.dcn-dismiss:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(229,72,77,.12));color:var(--dsw-alias-state-error-primary,#e5484d)}
.dcn-dismiss:focus-visible{outline:var(--dsw-focus-ring-width,.2rem) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px}
@media (hover:none){.dcn-dismiss{opacity:1}}
@keyframes dcn-in{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.dcn-item{animation:none}}
`;

		function injectStyles() {
			const style = document.createElement("style");
			style.dataset.source = NS;
			style.textContent = CSS;
			document.head.appendChild(style);
			return () => {
				style.remove();
			};
		}

		/* ------------------------------------------------------------------ *
		 * 图标
		 * ------------------------------------------------------------------ */
		function BellIcon() {
			return React.createElement(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: 16,
					height: 16,
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.4,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				React.createElement("path", {
					d: "M8 2.2a3.5 3.5 0 0 0-3.5 3.5c0 2.05-.5 3.05-1.06 3.8-.2.27-.01.66.33.66h8.46c.34 0 .53-.39.33-.66C11.99 8.75 11.5 7.75 11.5 5.7A3.5 3.5 0 0 0 8 2.2Z",
				}),
				React.createElement("path", { d: "M6.6 12.3a1.5 1.5 0 0 0 2.8 0" })
			);
		}

		function CloseIcon() {
			return React.createElement(
				"svg",
				{
					viewBox: "0 0 12 12",
					width: 11,
					height: 11,
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.4,
					strokeLinecap: "round",
					"aria-hidden": "true",
				},
				React.createElement("path", { d: "M3 3l6 6M9 3l-6 6" })
			);
		}

		/* ------------------------------------------------------------------ *
		 * 通知表：唯一渲染真相，sessionStorage 全量持久化。
		 * ------------------------------------------------------------------ */
		function createStore(t) {
			let items = [];
			let listeners = new Set();

			function load() {
				try {
					const raw = window.sessionStorage.getItem(STORAGE_KEY);
					if (!raw) return [];
					const parsed = JSON.parse(raw);
					if (!parsed || !Array.isArray(parsed.items)) return [];
					return parsed.items.filter((item) => item && typeof item.id === "string");
				} catch (error) {
					return [];
				}
			}

			function persist() {
				try {
					window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ items }));
				} catch (error) {
					/* 隐私模式或配额不足时静默，内存态仍然可用。 */
				}
			}

			function notify() {
				persist();
				for (const listener of listeners) listener();
			}

			function sortByTime(list) {
				return list.slice().sort((a, b) => b.at - a.at);
			}

			items = sortByTime(load());

			const store = {
				getSnapshot() {
					return items;
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
				unreadCount() {
					let count = 0;
					for (const item of items) if (item.unread) count += 1;
					return count;
				},
				has(id) {
					return items.some((item) => item.id === id);
				},
				get(id) {
					return items.find((item) => item.id === id);
				},
				/**
				 * 写入或刷新一条通知。同一 id 只保留一个槽位，重复完工刷新时间与摘要。
				 * @param patch - 完整或增量字段，必须含 id。
				 */
				upsert(patch) {
					const now = Date.now();
					const next = items.filter((item) => item.id !== patch.id);
					const previous = items.find((item) => item.id === patch.id);
					next.push({
						id: patch.id,
						sessionId: patch.sessionId,
						title: patch.title ?? previous?.title ?? t("untitled"),
						summary: patch.summary ?? previous?.summary ?? "",
						at: patch.at ?? now,
						unread: patch.unread ?? true,
						source: patch.source ?? previous?.source ?? "session",
						payload: patch.payload ?? previous?.payload,
					});
					items = sortByTime(next).slice(0, MAX_ITEMS);
					notify();
				},
				/** 只改字段，不动时间与未读状态（用于摘要晚到）。 */
				patch(id, fields) {
					let changed = false;
					items = items.map((item) => {
						if (item.id !== id) return item;
						changed = true;
						return { ...item, ...fields };
					});
					if (changed) notify();
				},
				remove(id) {
					const next = items.filter((item) => item.id !== id);
					if (next.length === items.length) return;
					items = next;
					notify();
				},
				removeBySession(sessionId) {
					const next = items.filter((item) => item.sessionId !== sessionId);
					if (next.length === items.length) return;
					items = next;
					notify();
				},
				markAllRead() {
					if (!items.some((item) => item.unread)) return;
					items = items.map((item) => (item.unread ? { ...item, unread: false } : item));
					notify();
				},
				clearAll() {
					if (!items.length) return;
					items = [];
					notify();
				},
			};

			return store;
		}

		/* ------------------------------------------------------------------ *
		 * 顶栏铃铛 + 浮层
		 * ------------------------------------------------------------------ */
		function useSnapshot(store) {
			return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
		}

		function useAnchor(open, triggerRef, panelRef) {
			const [position, setPosition] = React.useState(null);
			React.useLayoutEffect(() => {
				if (!open) {
					setPosition(null);
					return undefined;
				}
				const place = () => {
					const anchor = triggerRef.current?.getBoundingClientRect();
					if (!anchor) return;
					const panel = panelRef.current?.getBoundingClientRect();
					const width = panel?.width || 340;
					const height = panel?.height || 0;
					const maxLeft = window.innerWidth - width - VIEWPORT_MARGIN;
					const left = Math.max(VIEWPORT_MARGIN, Math.min(anchor.right - width, maxLeft));
					let top = anchor.bottom + MENU_GAP;
					if (height && top + height > window.innerHeight - VIEWPORT_MARGIN) {
						top = Math.max(VIEWPORT_MARGIN, anchor.top - MENU_GAP - height);
					}
					setPosition({ left, top });
				};
				place();
				const frame = window.requestAnimationFrame(place);
				window.addEventListener("resize", place);
				window.addEventListener("scroll", place, true);
				return () => {
					window.cancelAnimationFrame(frame);
					window.removeEventListener("resize", place);
					window.removeEventListener("scroll", place, true);
				};
			}, [open, triggerRef, panelRef]);
			return position;
		}

		function BellAction(props) {
			const { notifier, t } = props;
			const store = notifier.store;
			const items = useSnapshot(store);
			const [open, setOpen] = React.useState(false);
			const [now, setNow] = React.useState(() => Date.now());
			const [hoveredId, setHoveredId] = React.useState(null);
			const frozenRef = React.useRef(null);
			const triggerRef = React.useRef(null);
			const panelRef = React.useRef(null);
			const position = useAnchor(open, triggerRef, panelRef);
			const unread = items.reduce((count, item) => count + (item.unread ? 1 : 0), 0);

			/* 打开面板即全部已读：红点清零，条目仍在。 */
			React.useEffect(() => {
				if (open) store.markAllRead();
			}, [open, store]);

			/* 相对时间只在面板打开期间重算。 */
			React.useEffect(() => {
				if (!open) return undefined;
				setNow(Date.now());
				const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK);
				return () => window.clearInterval(timer);
			}, [open]);

			/* 点击外部 / 按 Escape 关闭。 */
			React.useEffect(() => {
				if (!open) return undefined;
				const onPointerDown = (event) => {
					if (triggerRef.current?.contains(event.target)) return;
					if (panelRef.current?.contains(event.target)) return;
					setOpen(false);
				};
				const onKeyDown = (event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						setOpen(false);
					}
				};
				document.addEventListener("pointerdown", onPointerDown, true);
				document.addEventListener("keydown", onKeyDown);
				return () => {
					document.removeEventListener("pointerdown", onPointerDown, true);
					document.removeEventListener("keydown", onKeyDown);
				};
			}, [open]);

			/*
			 * 悬停期间冻结顺序：悬停的那条不许被挤走，但新到达的通知
			 * 仍然插到顶部并播淡入，符合「实时到达 + 不打扰正在看的条目」。
			 */
			if (hoveredId) {
				if (!frozenRef.current) frozenRef.current = items.map((item) => item.id);
			} else {
				frozenRef.current = null;
			}
			const visible = React.useMemo(() => {
				const frozen = frozenRef.current;
				if (!frozen) return items;
				const known = new Set(frozen);
				const fresh = items.filter((item) => !known.has(item.id));
				const kept = frozen.map((id) => items.find((item) => item.id === id)).filter(Boolean);
				return fresh.concat(kept);
			}, [items, hoveredId]);

			const activate = (item) => {
				store.remove(item.id);
				setOpen(false);
				notifier.activate(item);
			};

			const label = unread > 0 ? t("trigger") + " (" + unread + ")" : t("trigger");

			const trigger = React.createElement(
				"button",
				{
					ref: triggerRef,
					type: "button",
					className: "dcn-trigger",
					"data-open": open ? "true" : "false",
					"data-unread": unread > 0 ? "true" : "false",
					"aria-label": label,
					"aria-haspopup": "dialog",
					"aria-expanded": open ? "true" : "false",
					title: label,
					onClick: () => setOpen((value) => !value),
				},
				React.createElement(BellIcon, null),
				unread > 0
					? React.createElement(
							"span",
							{ className: "dcn-badge", "aria-hidden": "true" },
							unread > 9 ? "9+" : String(unread)
					  )
					: null
			);

			if (!open) return trigger;

			const rows =
				visible.length === 0
					? [React.createElement("li", { key: "empty", className: "dcn-empty" }, t("empty"))]
					: visible.map((item) =>
							React.createElement(
								"li",
								{ key: item.id, style: { display: "contents" } },
								React.createElement(
									"div",
									{
										className: "dcn-item",
										role: "button",
										tabIndex: 0,
										"data-unread": item.unread ? "true" : "false",
										onMouseEnter: () => setHoveredId(item.id),
										onMouseLeave: () => setHoveredId(null),
										onClick: () => activate(item),
										onKeyDown: (event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												activate(item);
											}
										},
									},
									React.createElement(
										"span",
										{ className: "dcn-main" },
										React.createElement(
											"span",
											{ className: "dcn-rowTop" },
											React.createElement("span", { className: "dcn-name" }, item.title || t("untitled")),
											React.createElement("span", { className: "dcn-time" }, formatTime(item.at, t))
										),
										React.createElement(
											"span",
											{ className: "dcn-summary" },
											item.summary || t("noText")
										)
									),
									React.createElement(
										"button",
										{
											type: "button",
											className: "dcn-dismiss",
											"aria-label": t("dismiss"),
											title: t("dismiss"),
											onClick: (event) => {
												event.stopPropagation();
												store.remove(item.id);
											},
										},
										React.createElement(CloseIcon, null)
									)
								)
							)
					  );

			const panel = React.createElement(
				"div",
				{
					ref: panelRef,
					className: "dcn-panel",
					role: "dialog",
					"aria-label": t("title"),
					style: position
						? { left: position.left, top: position.top }
						: { left: 0, top: 0, visibility: "hidden" },
				},
				React.createElement(
					"div",
					{ className: "dcn-head" },
					React.createElement("span", { className: "dcn-headTitle" }, t("title")),
					visible.length > 0
						? React.createElement(
								"button",
								{
									type: "button",
									className: "dcn-clear",
									onClick: () => store.clearAll(),
								},
								t("clearAll")
						  )
						: null
				),
				React.createElement("ul", { className: "dcn-body" }, rows)
			);

			return React.createElement(
				React.Fragment,
				null,
				trigger,
				ReactDOM.createPortal(panel, document.body)
			);
		}

		/* ------------------------------------------------------------------ *
		 * 插件本体
		 * ------------------------------------------------------------------ */
		const inject = ["slots", "sessions", "remote", "locale"];

		/**
		 * `locale.getLocale()` 返回的是快照对象 `{ active, locales, revision }`，
		 * 不是语言字符串。取 active 再兜底到浏览器语言，避免整块文案掉到英文。
		 */
		function readLocaleId(locale) {
			try {
				const snapshot = locale?.getLocale?.();
				if (snapshot && typeof snapshot === "object" && typeof snapshot.active === "string") {
					return snapshot.active;
				}
				if (typeof snapshot === "string") return snapshot;
			} catch (error) {
				/* 服务尚未就绪时退回浏览器语言。 */
			}
			const nav = typeof navigator !== "undefined" ? navigator.language : "";
			return nav || "zh";
		}

		function apply(ctx) {
			const t = makeTranslator(() => readLocaleId(ctx.locale));

			/* 单语种 untyped 注册：命名空间只用来自述插件名，不参与自己的查表。 */
			for (const [locale, dict] of [
				["zh", { title: "完工通知", description: "会话完工时在顶栏铃铛提示，点击跳转。" }],
				["en", { title: "Completion notifier", description: "Bell in the session header for finished conversations." }],
			]) {
				try {
					ctx.locale.register(NS, locale, dict);
				} catch (error) {
					/* 重复注册或框架差异都不应打断功能。 */
				}
			}

			ctx.effect(() => injectStyles());

			const store = createStore(t);
			let openSession = null;

			/* 跳转入口：与侧栏点击同一条路径（uiWorkspace.openSession）。 */
			ctx.inject(["uiWorkspace"], (scoped) => {
				openSession = (sessionId) => {
					try {
						scoped.uiWorkspace.openSession(sessionId);
					} catch (error) {
						/* 会话已失效时保持静默，通知已经被消费掉了。 */
					}
				};
			});

			/* ---------------- 会话侧状态读取 ---------------- */

			const summaryOf = (sessionId) => ctx.sessions.list.getSnapshot().byId[sessionId];

			/** 当前激活会话：与 ui-session、workspace 使用同一判据。 */
			const isMain = (sessionId) => (summaryOf(sessionId)?.retainedBy?.mainView ?? 0) > 0;

			const isSubagent = (sessionId) => summaryOf(sessionId)?.origin === "subagent";

			const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

			/** 读该会话最近一条可见 assistant 文本；优先借用已保留的 binding。 */
			const readLastText = async (sessionId) => {
				const ready = ctx.sessions.binding(sessionId);
				if (ready) {
					const text = lastAssistantText(ready.eventSource.getSnapshot());
					if (text) return text;
				}
				try {
					return await ctx.sessions.using(
						sessionId,
						{ source: "controllerOperation" },
						async (reference) => {
							const source = reference.binding.eventSource;
							let text = lastAssistantText(source.getSnapshot());
							const deadline = Date.now() + HISTORY_BOOT_MS;
							while (!text && Date.now() < deadline) {
								await sleep(HISTORY_POLL_MS);
								text = lastAssistantText(source.getSnapshot());
							}
							return text;
						}
					);
				} catch (error) {
					return "";
				}
			};

			/** 记一条会话完工通知。 */
			const recordCompletion = async (sessionId) => {
				if (isSubagent(sessionId)) return;
				const id = "session:" + sessionId;
				const summary = summaryOf(sessionId);
				store.upsert({
					id,
					sessionId,
					title: summary?.displayTitle || summary?.title || t("untitled"),
					summary: "",
					at: Date.now(),
					unread: true,
					source: "session",
				});
				const text = await readLastText(sessionId);
				if (store.has(id)) store.patch(id, { summary: toSummary(text) });
			};

			/* ---------------- 事件订阅 ---------------- */

			ctx.effect(() => {
				const disposers = [];

				/* 完工信号：running → false 且当时不在该会话。 */
				disposers.push(
					ctx.remote.$on("api-session/status", (sessionId, running) => {
						if (running) return;
						if (!sessionId) return;
						if (isMain(sessionId)) return;
						if (isSubagent(sessionId)) return;
						if (!summaryOf(sessionId)) {
							/* 会话表还没就绪，稍后再判一次。 */
							window.setTimeout(() => {
								if (isMain(sessionId) || isSubagent(sessionId)) return;
								if (!summaryOf(sessionId)) return;
								void recordCompletion(sessionId);
							}, 400);
							return;
						}
						void recordCompletion(sessionId);
					})
				);

				/* 消费：进入该会话（点条目或侧栏点开）即清掉对应通知。 */
				disposers.push(
					ctx.sessions.list.subscribe(() => {
						const active = new Set();
						for (const item of store.getSnapshot()) {
							if (item.sessionId && isMain(item.sessionId)) active.add(item.sessionId);
						}
						for (const sessionId of active) store.removeBySession(sessionId);
					})
				);

				/* 会话被移除时同步清理。 */
				disposers.push(
					ctx.remote.$on("api-session/removed", (sessionId) => {
						if (sessionId) store.removeBySession(sessionId);
					})
				);

				return () => {
					for (const dispose of disposers) {
						if (typeof dispose === "function") dispose();
					}
				};
			});

			/* ---------------- 对外注册 API ---------------- */

			let externalSeq = 0;

			const activate = (item) => {
				if (item.payload && typeof item.payload.onActivate === "function") {
					try {
						const result = item.payload.onActivate(item);
						if (result === false) return;
					} catch (error) {
						return;
					}
					return;
				}
				if (item.sessionId && openSession) openSession(item.sessionId);
			};

			const api = {
				store,
				getItems: () => store.getSnapshot(),
				subscribe: store.subscribe,
				unreadCount: store.unreadCount,
				/**
				 * 注册一条（或一类）通知。其它插件在主界面需要提醒时调用它。
				 * @param descriptor - 见 README：{ id?, key?, title, summary?, at?, sessionId?, onActivate? }
				 * @returns 生产函数：再次调用可刷新同一条通知；返回的 disposer 用于撤回。
				 */
				register(descriptor) {
					const baseId =
						descriptor.id ||
						(descriptor.key ? "ext:" + descriptor.key : "ext:" + (externalSeq += 1));
					const push = (patch) => {
						store.upsert({
							id: baseId,
							sessionId: patch.sessionId ?? descriptor.sessionId,
							title: patch.title ?? descriptor.title ?? t("untitled"),
							summary: patch.summary ?? descriptor.summary ?? "",
							at: patch.at ?? descriptor.at ?? Date.now(),
							unread: patch.unread ?? true,
							source: descriptor.source || "external",
							payload: {
								onActivate: patch.onActivate ?? descriptor.onActivate,
								meta: patch.meta ?? descriptor.meta,
							},
						});
						return baseId;
					};
					push({});
					const updater = (patch) => push(patch || {});
					updater.dispose = () => store.remove(baseId);
					updater.id = baseId;
					return updater;
				},
				/** 只想推一次、不需要保留刷新函数的场景。 */
				notifyOnce(descriptor) {
					const updater = api.register(descriptor);
					return updater.id;
				},
				dismiss: (id) => store.remove(id),
				clearAll: () => store.clearAll(),
				/** 触发一条通知的默认点击行为（会话跳转 / 自定义 onActivate）。 */
				activate,
				activateItem: activate,
			};

			/*
			 * 对外通道一：cordis 服务。其它插件用
			 *   ctx.inject(["completionNotifier"], (c) => c.completionNotifier.register({...}))
			 * 或 ctx.get("completionNotifier") 取到同一份表。fiber 卸载即自动注销。
			 */
			try {
				ctx.provide(SERVICE, api);
			} catch (error) {
				/* 已有同名 provider 时退到全局兜底，不打断自身功能。 */
			}

			/* 对外通道二：全局兜底，浏览器控制台与无 cordis 上下文的脚本也能用。 */
			globalThis.__dshCompletionNotifier = api;

			ctx.effect(() => () => {
				if (globalThis.__dshCompletionNotifier === api) {
					delete globalThis.__dshCompletionNotifier;
				}
			});

			const injected = { notifier: api, t };

			/* 注意：register 的第一个实参必须是紧跟的内联对象字面量——
			 * 注入器的骨架校验用 register({...name:'<slot>'...}) 正则做兜底检查，
			 * 抽成变量会被判成「缺合法 name」。 */
			ctx.slots.inject("conversation.session.header.actions", () =>
				ctx.slots.register({ name: "conversation.session.header.actions", id: NS, order: 60, inject: () => injected }, BellAction)
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
