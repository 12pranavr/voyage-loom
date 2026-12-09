// Starts the online editor on the share site. The page (api/open.js) puts the shared
// recording in window.VL_ONLINE; this adds what the editor needs to load and save it,
// then mounts the very same editor the Mac app uses.

const cfg = window.VL_ONLINE;
const app = document.getElementById("app");
const EDIT_KEY = `voyage-loom-edit-${cfg.slug}`;
const NAME_KEY = "voyage-loom-editor-name";

const read = (key) => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};
const write = (key, value) => {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Private windows may refuse storage; saving online still works.
	}
};

let by = read(NAME_KEY) || "";
cfg.getName = () => by;
cfg.setName = (value) => {
	by = String(value || "").trim().slice(0, 60);
	write(NAME_KEY, by);
};

function fail(heading, text) {
	const box = document.createElement("div");
	box.className = "empty";
	const h2 = document.createElement("h2");
	h2.textContent = heading;
	const p = document.createElement("p");
	p.textContent = text;
	box.append(h2, p);
	app.replaceChildren(box);
}

async function start() {
	// Pick up where the last person left off: the newest edit saved online, or the copy
	// this browser kept (it can be a few seconds ahead of what the site returns).
	const remote = await fetch(`/api/edit?slug=${cfg.slug}`, { cache: "no-store" })
		.then((res) => (res.ok ? res.json() : null))
		.catch(() => null);
	let local = null;
	try {
		local = JSON.parse(read(EDIT_KEY) || "null");
	} catch {
		local = null;
	}
	let latest = null;
	for (const candidate of [remote, local]) {
		if (!candidate?.edit || typeof candidate.savedAt !== "string" || candidate.savedAt <= cfg.sharedAt) continue;
		if (!latest || candidate.savedAt > latest.savedAt) latest = candidate;
	}
	if (latest) cfg.project.edit = { ...cfg.project.edit, ...latest.edit };

	// The editor talks to "the app"; online, these are the only three things it needs.
	cfg.api = async (path, options = {}) => {
		const method = options.method || "GET";
		if (path === "/api/info") return { online: true, shareEnabled: false };
		if (path.startsWith("/api/recordings/") && method === "GET") return structuredClone(cfg.project);
		if (path.startsWith("/api/recordings/") && method === "PUT") {
			const edit = options.json?.edit;
			write(EDIT_KEY, JSON.stringify({ edit, savedAt: new Date().toISOString() }));
			const res = await fetch("/api/edit", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ slug: cfg.slug, edit, by }),
				keepalive: true,
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Could not save (${res.status})`);
			if (data.savedAt) write(EDIT_KEY, JSON.stringify({ edit, savedAt: data.savedAt }));
			return data;
		}
		throw new Error("That is not available in the online editor.");
	};

	const { mountEditor } = await import("/editor.js");
	app.replaceChildren();
	const unmount = await mountEditor(app, cfg.id);
	// Closing the tab: send whatever has not been saved yet.
	window.addEventListener("pagehide", () => unmount());
}

if (window.innerWidth < 860) {
	fail("Open this on a computer", "The Voyage Loom editor needs a wider screen than this one. Open the same link on a laptop or desktop.");
} else {
	start().catch((err) => {
		console.error(err);
		fail("The editor could not open", err?.message || String(err));
	});
}
