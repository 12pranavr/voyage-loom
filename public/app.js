// The same file runs in two places: the Voyage Loom app on this Mac, and the online
// editor on the share site (where window.VL_ONLINE is set and only the editor is loaded).
const online = globalThis.VL_ONLINE || null;

const app = document.getElementById("app");
let unmount = null;

export async function api(path, options = {}) {
	if (online) return online.api(path, options);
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

// Replaces an element's children, skipping anything empty (null, undefined, false).
// Always use this instead of replaceChildren, which would print the word "null".
export function fill(el, ...children) {
	el.replaceChildren(...children.flat(Infinity).filter((child) => child != null && child !== false));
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
	move: '<svg viewBox="0 0 24 24"><path d="M3 7.500A2.500 2.500 0 0 1 5.500 5H10l2 2.500h6.500A2.500 2.500 0 0 1 21 10v7a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 17z"/><path d="M10 13.500h5M13 11l2.500 2.500L13 16"/></svg>',
	edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4l10.500-10.500-4-4L4 16z"/><path d="M13.500 6.500l4 4"/></svg>',
	check: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M8.500 12.300l2.400 2.400 4.600-5"/></svg>',
	clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/></svg>',
	import: '<svg viewBox="0 0 24 24"><path d="M12 4v10M8 10.500l4 4 4-4"/><path d="M5 16v2.500A1.500 1.500 0 0 0 6.500 20h11a1.500 1.500 0 0 0 1.500-1.500V16"/></svg>',
	folder: '<svg viewBox="0 0 24 24"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2.5h6.5A2.5 2.5 0 0 1 21 10v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17z"/></svg>',
	film: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4"/></svg>',
	trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
	search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
	lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
};
export const icon = (name) => h("span", { class: "ico", html: ICONS[name] || "" });

// A small dialog that asks for one line of text. Resolves to null if cancelled.
export function askText({ title, label = "", value = "", confirm = "Save" }) {
	return new Promise((resolve) => {
		const input = h("input", { type: "text", value, maxLength: 60, placeholder: label });
		const close = (result) => {
			overlay.remove();
			resolve(result);
		};
		const submit = () => close(input.value.trim() || null);
		const overlay = h(
			"div",
			{ class: "modal", onPointerdown: (e) => e.target === overlay && close(null) },
			h(
				"div",
				{ class: "modal-card" },
				h("h2", {}, title),
				input,
				h(
					"div",
					{ class: "btn-row end" },
					h("button", { class: "btn ghost", onClick: () => close(null) }, "Cancel"),
					h("button", { class: "btn primary", onClick: submit }, confirm),
				),
			),
		);
		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") submit();
			if (e.key === "Escape") close(null);
		});
		document.body.append(overlay);
		input.focus();
		input.select();
	});
}

export async function newFolder() {
	const name = await askText({ title: "New folder", label: "For example: Tata, YouTube, Instagram", confirm: "Create folder" });
	if (!name) return null;
	try {
		const folder = await api("/api/folders", { method: "POST", json: { name } });
		toast(`Folder "${folder.name}" created`);
		return folder;
	} catch (err) {
		toast(err.message, "error");
		return null;
	}
}

// The light dashboard frame: sidebar on the left, page on the right.
// `active` is "library", "record" or a folder id. `onDropRecording(recordingId, folderId)`
// is called when a video card is dropped on a folder in the sidebar.
export function shell(root, active, { onDropRecording, onFoldersChanged } = {}) {
	const badge = h("span", { class: "nav-badge", hidden: true });
	const footer = h("div", { class: "side-card" });
	const folderList = h("div", { class: "nav folder-nav" });
	const item = (key, label, iconName, onClick, extra) =>
		h("button", { class: `nav-item${active === key ? " active" : ""}`, onClick }, icon(iconName), h("span", { class: "nav-label" }, label), extra);
	const openFolder = (which) => () => api("/api/open-folder", { method: "POST", json: { which } }).catch((err) => toast(err.message, "error"));
	const main = h("div", { class: "shell-main" });
	let folders = [];

	const dropTarget = (el, folderId) => {
		if (!onDropRecording) return el;
		el.addEventListener("dragover", (e) => {
			if (!e.dataTransfer.types.includes("text/voyage-recording")) return;
			e.preventDefault();
			el.classList.add("drop");
		});
		el.addEventListener("dragleave", () => el.classList.remove("drop"));
		el.addEventListener("drop", (e) => {
			e.preventDefault();
			el.classList.remove("drop");
			const id = e.dataTransfer.getData("text/voyage-recording");
			if (id) onDropRecording(id, folderId);
		});
		return el;
	};

	// A dot on "Setup checklist" while a permission is still missing.
	const setupDot = h("span", { class: "nav-dot", hidden: true, title: "Something still needs allowing" });
	const setupItem = item("setup", "Setup checklist", "check", () => go("#/setup"), setupDot);
	import("/setup.js")
		.then(({ missingCount, readChecks }) => readChecks().then((checks) => (setupDot.hidden = missingCount(checks) === 0)))
		.catch(() => {});

	const allItem = dropTarget(item("library", "All recordings", "library", () => go("#/"), badge), null);

	async function refreshFolders() {
		const data = await api("/api/folders").catch(() => ({ folders: [], total: 0 }));
		folders = data.folders;
		badge.hidden = !data.total;
		badge.textContent = String(data.total);
		fill(folderList, 
			...folders.map((f) =>
				dropTarget(
					h(
						"button",
						{ class: `nav-item${active === f.id ? " active" : ""}`, onClick: () => go(`#/folder/${f.id}`), title: f.name },
						icon("folder"),
						h("span", { class: "nav-label" }, f.name),
						h("span", { class: "nav-badge" }, f.count ? String(f.count) : ""),
					),
					f.id,
				),
			),
		);
		onFoldersChanged?.(folders);
		return folders;
	}

	root.append(
		h(
			"div",
			{ class: "shell" },
			h(
				"aside",
				{ class: "shell-side" },
				h("div", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), h("span", {}, "Voyage Loom")),
				h("nav", { class: "nav" }, allItem, item("record", "New recording", "record", () => go("#/record"))),
				h(
					"div",
					{ class: "nav-title with-action" },
					h("span", {}, "Folders"),
					h(
						"button",
						{
							class: "nav-add",
							title: "New folder",
							onClick: async () => {
								const folder = await newFolder();
								if (folder) await refreshFolders();
							},
						},
						"+",
					),
				),
				folderList,
				h("div", { class: "nav-title" }, "On this Mac"),
				h("nav", { class: "nav" }, item("", "Recordings folder", "folder", openFolder("recordings")), item("", "Exports folder", "film", openFolder("exports")), setupItem),
				h("div", { class: "spacer" }),
				footer,
			),
			main,
		),
	);
	return {
		main,
		refreshFolders,
		getFolders: () => folders,
		setFooter(...content) {
			fill(footer, ...content);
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
		if (parts[0] === "record") unmount = await (await import("/recorder.js")).mountRecorder(app, params);
		else if (parts[0] === "setup") unmount = await (await import("/setup.js")).mountSetup(app);
		else if (parts[0] === "edit" && parts[1]) unmount = await (await import("/editor.js")).mountEditor(app, parts[1]);
		else unmount = await (await import("/library.js")).mountLibrary(app, parts[0] === "folder" ? parts[1] : null);
	} catch (err) {
		console.error(err);
		fill(app, 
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

if (!online) {
	window.addEventListener("hashchange", render);
	window.addEventListener("beforeunload", (event) => {
		if (leaveGuard?.()) {
			event.preventDefault();
			event.returnValue = "";
		}
	});
	// Tells the Mac app a window is open, so clicking its icon shows this one instead of opening another.
	if (window.top === window && !window.opener) new EventSource("/api/presence");
	render();
}
