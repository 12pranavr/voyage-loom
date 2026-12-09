import { mountEditor } from "/editor.js";
import { mountLibrary } from "/library.js";
import { mountRecorder } from "/recorder.js";

const app = document.getElementById("app");
let unmount = null;

export async function api(path, options = {}) {
	const init = { method: options.method || "GET", headers: {} };
	if (options.json !== undefined) {
		init.headers["Content-Type"] = "application/json";
		init.body = JSON.stringify(options.json);
	} else if (options.body !== undefined) {
		init.body = options.body;
	}
	if (options.keepalive) init.keepalive = true;
	const res = await fetch(path, init);
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const error = new Error(data.error || `Request failed (${res.status})`);
		error.data = data;
		throw error;
	}
	return data;
}

export function h(tag, attrs = {}, ...children) {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs || {})) {
		if (value === false || value == null) continue;
		if (key === "class") el.className = value;
		else if (key === "html") el.innerHTML = value;
		else if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value);
		else if (key in el && key !== "list") el[key] = value;
		else el.setAttribute(key, value === true ? "" : value);
	}
	for (const child of children.flat()) {
		if (child == null || child === false) continue;
		el.append(child.nodeType ? child : document.createTextNode(String(child)));
	}
	return el;
}

export function toast(message, kind = "info") {
	const el = h("div", { class: `toast ${kind}` }, message);
	document.getElementById("toasts").append(el);
	setTimeout(() => el.classList.add("out"), kind === "error" ? 7000 : 3500);
	setTimeout(() => el.remove(), kind === "error" ? 7400 : 3900);
}

const ICONS = {
	library: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/></svg>',
	record: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
	camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="12" height="10" rx="2.5"/><path d="M15 11l6-3v8l-6-3z"/></svg>',
	folder: '<svg viewBox="0 0 24 24"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2.5h6.5A2.5 2.5 0 0 1 21 10v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17z"/></svg>',
	film: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4"/></svg>',
	trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
	search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
	lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
};
export const icon = (name) => h("span", { class: "ico", html: ICONS[name] || "" });

// The light dashboard frame: sidebar on the left, page on the right.
export function shell(root, active) {
	const badge = h("span", { class: "nav-badge", hidden: true });
	const footer = h("div", { class: "side-card" });
	const item = (key, label, iconName, onClick, extra) =>
		h("button", { class: `nav-item${active === key ? " active" : ""}`, onClick }, icon(iconName), h("span", { class: "nav-label" }, label), extra);
	const openFolder = (which) => () => api("/api/open-folder", { method: "POST", json: { which } }).catch((err) => toast(err.message, "error"));
	const main = h("div", { class: "shell-main" });
	root.append(
		h(
			"div",
			{ class: "shell" },
			h(
				"aside",
				{ class: "shell-side" },
				h("div", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), h("span", {}, "Voyage Loom")),
				h(
					"nav",
					{ class: "nav" },
					item("library", "My recordings", "library", () => go("#/"), badge),
					item("record", "New recording", "record", () => go("#/record")),
					h("div", { class: "nav-title" }, "On this Mac"),
					item("", "Recordings folder", "folder", openFolder("recordings")),
					item("", "Exports folder", "film", openFolder("exports")),
				),
				h("div", { class: "spacer" }),
				footer,
			),
			main,
		),
	);
	return {
		main,
		setCount(n) {
			badge.hidden = !n;
			badge.textContent = String(n);
		},
		setFooter(...content) {
			footer.replaceChildren(...content);
		},
	};
}

export function go(hash) {
	if (location.hash === hash) render();
	else location.hash = hash;
}

let leaveGuard = null;
export function setLeaveGuard(fn) {
	leaveGuard = fn;
}

async function render() {
	const [path, query = ""] = location.hash.replace(/^#/, "").split("?");
	const parts = path.split("/").filter(Boolean);
	const params = new URLSearchParams(query);
	if (unmount) {
		try {
			await unmount();
		} catch (err) {
			console.error(err);
		}
		unmount = null;
	}
	leaveGuard = null;
	document.body.className = "theme-light";
	app.replaceChildren();
	window.scrollTo(0, 0);
	try {
		if (parts[0] === "record") unmount = await mountRecorder(app, params);
		else if (parts[0] === "edit" && parts[1]) unmount = await mountEditor(app, parts[1]);
		else unmount = await mountLibrary(app);
	} catch (err) {
		console.error(err);
		app.replaceChildren(
			h(
				"div",
				{ class: "empty" },
				h("h2", {}, "Something went wrong"),
				h("p", {}, err.message || String(err)),
				h("button", { class: "btn", onClick: () => go("#/") }, "Back to library"),
			),
		);
	}
}

window.addEventListener("hashchange", render);
window.addEventListener("beforeunload", (event) => {
	if (leaveGuard?.()) {
		event.preventDefault();
		event.returnValue = "";
	}
});
render();
