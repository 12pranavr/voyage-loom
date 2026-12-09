// /e/<slug>: opens the full Voyage Loom editor in the browser for a recording that was
// shared with an editor. The page loads the same editor the Mac app uses (copied into
// public/ by scripts/build-share.sh) and tells it what to open through window.VL_ONLINE.

const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");

const esc = (value) =>
	String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const megabytes = (bytes) => {
	const mb = (Number(bytes) || 0) / 1e6;
	return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
};

const html = (status, title, body) =>
	new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${esc(title)}</title>
<link rel="icon" href="/icon.svg" />
<link rel="stylesheet" href="/app.css" />
</head>
<body class="theme-light">
${body}
</body>
</html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);

const message = (status, heading, text) =>
	html(status, "Voyage Loom", `<div id="app"><div class="empty"><h2>${esc(heading)}</h2><p>${esc(text)}</p></div></div>`);

export async function GET(request) {
	const url = new URL(request.url);
	const slug = url.searchParams.get("slug") || "";
	if (!BASE || !/^[a-z0-9]{16,40}$/.test(slug)) return message(404, "This link does not work", "It may have been mistyped, or sharing was stopped.");
	const res = await fetch(`${BASE}/v/${slug}/meta.json?t=${Date.now()}`, { cache: "no-store" });
	const meta = res.ok ? await res.json().catch(() => null) : null;
	if (!meta || meta.kind !== "raw") return message(404, "This link does not work", "It may have been mistyped, or sharing was stopped.");

	const editor = meta.editor;
	const project = editor?.project;
	const tracks = project?.tracks && typeof project.tracks === "object" ? project.tracks : null;
	const fine =
		editor &&
		/^e[a-z0-9]{4,16}$/.test(String(editor.dir)) &&
		tracks &&
		Object.entries(tracks).every(([key, t]) => /^(screen|camera|mic|system)$/.test(key) && /^[a-z]+\.(mp4|m4a)$/.test(String(t?.file)));
	// Shared before the online editor existed: only the files page is available.
	if (!fine) return Response.redirect(`${url.origin}/v/${slug}`, 302);

	const title = String(meta.title || project.name || "Recording").slice(0, 200);
	const ours = typeof meta.zip === "string" && meta.zip.startsWith(`${BASE}/v/${slug}/`);
	const id = `${slug}/${editor.dir}`;
	const config = {
		slug,
		id,
		sharedAt: String(meta.sharedAt || ""),
		note: String(meta.note || "").slice(0, 1000),
		zip: ours ? `/media/${meta.zip.slice(BASE.length + 3)}` : "",
		zipSize: ours ? megabytes(meta.bytes) : "",
		project: {
			id,
			status: "ready",
			name: title,
			duration: Number(project.duration) || 0,
			tracks,
			edit: project.edit,
		},
	};
	const data = JSON.stringify(config).replace(/</g, "\\u003c");
	return html(
		200,
		`${title} · Voyage Loom editor`,
		`<div id="app"><div class="empty"><h2>Opening the editor…</h2><p>${esc(title)}</p></div></div>
<div id="toasts" aria-live="polite"></div>
<script>window.VL_ONLINE = ${data};</script>
<script type="module" src="/online.js"></script>`,
	);
}
