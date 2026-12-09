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
	if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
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
