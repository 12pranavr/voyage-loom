// Pages for things shared from Voyage Loom: /v/<slug>
//   kind "client": a presentation page the owner can customise (text, notes, background, comments)
//   kind "raw":    a hand-over page with the raw recording package for another editor
// Everything about a share comes from a small meta.json stored next to its files.

const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");

// Files are played through this site's own address (/media/...), which reaches viewers far
// faster than the storage address does. vercel.json maps /media/<slug>/<file> onto the store.
const viaSite = (url) => (typeof url === "string" && BASE && url.startsWith(`${BASE}/v/`) ? `/media/${url.slice(BASE.length + 3)}` : url);

const esc = (value) =>
	String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const safeLink = (url) => (typeof url === "string" && /^https?:\/\/[^\s<>"']{3,500}$/i.test(url) ? url : "");

// Plain text with line breaks; web addresses become links. Everything is escaped first.
function richText(text) {
	return esc(String(text || "").slice(0, 4000))
		.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>`)
		.replace(/\n/g, "<br />");
}

const clock = (seconds) => {
	const s = Math.max(0, Math.floor(Number(seconds) || 0));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const pad = (n) => String(n).padStart(2, "0");
	return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

function length(seconds) {
	const s = Math.max(0, Math.round(Number(seconds) || 0));
	const m = Math.floor(s / 60);
	return m ? `${m} min ${s % 60} sec` : `${s} sec`;
}

const megabytes = (bytes) => {
	const mb = (Number(bytes) || 0) / 1e6;
	return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
};

const THEMES = {
	light: { page: "#f5f5f2", ink: "#17181b", soft: "#6b6e76" },
	warm: { page: "#f3e9dc", ink: "#2a1d12", soft: "#7a6652" },
	dark: { page: "#0e0f12", ink: "#f2f1ed", soft: "#a3a6ae" },
	navy: { page: "#0d1530", ink: "#eef1fb", soft: "#a9b3d6" },
};

const STYLE = `
	* { box-sizing: border-box; }
	body { margin: 0; min-height: 100vh; background: var(--page); color: #17181b; font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", sans-serif; -webkit-font-smoothing: antialiased; }
	body.image { background-size: cover; background-position: center; background-attachment: fixed; }
	body.image::before { content: ""; position: fixed; inset: 0; background: rgba(8, 9, 12, 0.45); z-index: 0; }
	header, main { position: relative; z-index: 1; }
	header { display: flex; align-items: center; gap: 10px; padding: 16px 24px; font-weight: 700; letter-spacing: -0.02em; font-size: 17px; color: var(--ink); }
	header i { width: 26px; height: 26px; border-radius: 8px; background: #17181b; position: relative; display: inline-block; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.18); }
	header i::after { content: ""; position: absolute; right: 4px; bottom: 4px; width: 9px; height: 9px; border-radius: 50%; background: #ff5a2b; }
	main { max-width: 1120px; margin: 0 auto; padding: 4px 24px 72px; }
	video { display: block; margin: 0 auto; max-width: 100%; height: auto; border-radius: 16px; background: #000; box-shadow: 0 18px 50px rgba(10, 10, 10, 0.28); }
	.card { margin-top: 20px; padding: 24px 26px; border-radius: 18px; background: #fff; border: 1px solid rgba(20, 20, 20, 0.08); box-shadow: 0 10px 30px rgba(10, 10, 10, 0.08); }
	.row { display: flex; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
	h1 { margin: 0; font-size: 26px; line-height: 1.22; letter-spacing: -0.02em; overflow-wrap: anywhere; }
	h2 { margin: 0 0 12px; font-size: 13px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: #6b6e76; }
	.byline { margin: 6px 0 0; font-weight: 600; }
	.meta { margin: 4px 0 0; color: #6b6e76; font-size: 14px; }
	.desc { margin: 18px 0 0; font-size: 16px; overflow-wrap: anywhere; }
	.desc a, .comment a { color: #d94a1c; }
	.side { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
	.btn { display: inline-flex; align-items: center; justify-content: center; height: 42px; padding: 0 18px; border-radius: 11px; border: 1px solid #e4e3de; background: #fff; color: #17181b; font: inherit; font-weight: 650; text-decoration: none; cursor: pointer; }
	.btn:hover { background: #f1f0ec; }
	.btn.primary { background: #ff5a2b; border-color: #ff5a2b; color: #fff; }
	.btn.primary:hover { background: #f04a1c; }
	.quality { display: inline-flex; padding: 3px; border-radius: 11px; background: #eceae5; }
	.quality button { height: 36px; padding: 0 14px; border: 0; border-radius: 8px; background: transparent; color: #6b6e76; font: inherit; font-weight: 600; cursor: pointer; }
	.quality button.on { background: #fff; color: #17181b; box-shadow: 0 1px 3px rgba(20, 20, 20, 0.14); }
	.section { margin-top: 24px; padding-top: 22px; border-top: 1px solid #ecebe6; }
	.notes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
	.notes li { display: flex; gap: 12px; align-items: baseline; }
	.stamp { flex: none; min-width: 52px; padding: 2px 8px; border: 0; border-radius: 7px; background: #fff0ea; color: #d94a1c; font: inherit; font-weight: 650; font-variant-numeric: tabular-nums; cursor: pointer; text-align: center; }
	.stamp:hover { background: #ffe0d4; }
	.dot { flex: none; min-width: 52px; text-align: center; color: #c9c8c2; }
	.comments { display: flex; flex-direction: column; gap: 14px; margin-bottom: 18px; }
	.comment { display: flex; gap: 12px; }
	.avatar { flex: none; width: 34px; height: 34px; border-radius: 50%; background: #17181b; color: #fff; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 14px; }
	.comment strong { font-weight: 650; }
	.comment time { color: #9a9ca3; font-size: 13px; margin-left: 8px; }
	.comment p { margin: 2px 0 0; overflow-wrap: anywhere; }
	.empty-comments { color: #9a9ca3; margin: 0 0 16px; }
	form.add { display: flex; flex-direction: column; gap: 10px; }
	form.add input[type="text"], form.add textarea { width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid #e4e3de; background: #fafaf8; font: inherit; color: inherit; }
	form.add textarea { min-height: 84px; resize: vertical; }
	form.add input:focus, form.add textarea:focus { outline: 2px solid #ff5a2b; outline-offset: 1px; }
	.form-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
	.form-row label { color: #6b6e76; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; }
	.hp { position: absolute; left: -9999px; width: 1px; height: 1px; opacity: 0; }
	.form-note { color: #9a9ca3; font-size: 13px; }
	.files { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.files li { display: flex; justify-content: space-between; gap: 16px; padding: 9px 12px; border-radius: 9px; background: #f6f5f1; font-variant-numeric: tabular-nums; }
	.steps { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; }
	code { padding: 1px 6px; border-radius: 6px; background: #f1f0ec; font: 13px ui-monospace, "SF Mono", Menlo, monospace; }
	.empty { text-align: center; padding: 18vh 24px; color: var(--ink); }
	.empty p { color: var(--soft); }
`;

function page(status, title, body, { head = "", theme = THEMES.light, image = "" } = {}) {
	const bodyAttr = image ? ` class="image" style="background-image:url('${esc(image)}')"` : "";
	return new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${esc(title)}</title>
${head}
<style>:root { --page: ${theme.page}; --ink: ${theme.ink}; --soft: ${theme.soft}; }${STYLE}</style>
</head>
<body${bodyAttr}>
<header><i></i>Voyage Loom</header>
<main>${body}</main>
</body>
</html>`,
		{
			status,
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": status === 200 ? "public, max-age=0, s-maxage=30" : "no-store",
			},
		},
	);
}

const notFound = () =>
	page(404, "Not available", `<div class="empty"><h1>This link is not available</h1><p>It may be wrong, or the owner stopped sharing.</p></div>`);

// ---------- raw hand-over page ----------
function rawPage(meta, slug, ours) {
	if (!ours(meta.zip)) return notFound();
	const title = String(meta.title || "Recording").slice(0, 200);
	const files = (Array.isArray(meta.files) ? meta.files : []).slice(0, 12);
	const body = `
<div class="card">
	<div class="row">
		<div style="flex:1;min-width:220px">
			<h2>Shared for editing</h2>
			<h1>${esc(title)}</h1>
			<p class="meta">${esc([length(meta.duration), megabytes(meta.bytes), meta.sharedAt ? `Shared ${new Date(meta.sharedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""].filter(Boolean).join(" · "))}</p>
		</div>
		${meta.editor ? `<a class="btn primary" href="/e/${esc(slug)}">Open the editor</a>` : ""}
		<a class="btn${meta.editor ? "" : " primary"}" href="${esc(viaSite(meta.zip))}" download>Download the files</a>
	</div>
	${meta.note ? `<p class="desc">${richText(meta.note)}</p>` : ""}
	<div class="section">
		<h2>What is inside</h2>
		<ul class="files">${files.map((f) => `<li><span>${esc(String(f.name).slice(0, 60))} <span style="color:#6b6e76">${esc(String(f.what || "").slice(0, 60))}</span></span><span>${esc(megabytes(f.bytes))}</span></li>`).join("")}</ul>
	</div>
	<div class="section">
		<h2>How to use it</h2>
		<ol class="steps">
			${meta.editor ? `<li><strong>In your browser:</strong> press <strong>Open the editor</strong>. The full Voyage Loom editor opens with this recording and the edit as it was shared. Nothing to install, and what you change is saved for the owner.</li>` : ""}
			<li><strong>In Voyage Loom:</strong> open All recordings, press <strong>Import</strong>, and paste this page's link. The recording opens in your editor with the same edit.</li>
			<li><strong>In any other editor:</strong> download and unzip the package. The screen, camera and microphone are separate files that start at the same moment, so line them up at 0:00.</li>
		</ol>
	</div>
</div>`;
	return page(200, `${title} · raw recording`, body);
}

// ---------- client presentation page ----------
function clientPage(meta, slug, ours, request) {
	const sources = (Array.isArray(meta.sources) ? meta.sources : [])
		.filter((s) => s && ours(s.url))
		.map((s) => ({ label: String(s.label || "").slice(0, 10), url: viaSite(s.url), height: Number(s.height) || 0 }));
	if (!sources.length && ours(meta.video)) sources.push({ label: "", url: viaSite(meta.video), height: 0 });
	if (!sources.length) return notFound();
	const origin = new URL(request.url).origin;
	const best = sources[sources.length - 1];
	// Start on 1080p when there is one; the page steps down by itself if the connection struggles.
	const startIndex = Math.max(0, sources.findIndex((s) => s.label === "1080p"));
	const first = sources[startIndex];
	const poster = ours(meta.poster) ? viaSite(meta.poster) : "";
	const title = String(meta.title || "Shared video").slice(0, 200);
	const shared = meta.sharedAt ? new Date(meta.sharedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
	const pageUrl = `${origin}/v/${slug}`;
	const w = Number(meta.width) || 1920;
	const h = Number(meta.height) || 1080;
	const pageSet = meta.page && typeof meta.page === "object" ? meta.page : {};
	const image = pageSet.background === "image" && ours(pageSet.image) ? viaSite(pageSet.image) : "";
	const theme = image ? THEMES.dark : THEMES[pageSet.background] || THEMES.light;
	const notes = (Array.isArray(pageSet.notes) ? pageSet.notes : [])
		.filter((n) => n && typeof n.text === "string" && n.text.trim())
		.slice(0, 40);
	const cta = pageSet.cta && safeLink(pageSet.cta.url) && String(pageSet.cta.label || "").trim() ? pageSet.cta : null;
	const description = String(pageSet.description || "").trim();
	const byline = String(pageSet.byline || "").trim().slice(0, 120);

	const head = `
<meta property="og:type" content="video.other" />
<meta property="og:site_name" content="Voyage Loom" />
<meta property="og:title" content="${esc(title)}" />
${description ? `<meta property="og:description" content="${esc(description.slice(0, 200))}" />` : ""}
<meta property="og:url" content="${esc(pageUrl)}" />
<meta property="og:video" content="${esc(origin + sources[0].url)}" />
<meta property="og:video:type" content="video/mp4" />
<meta property="og:video:width" content="${w}" />
<meta property="og:video:height" content="${h}" />
${poster ? `<meta property="og:image" content="${esc(origin + poster)}" />\n<meta name="twitter:card" content="summary_large_image" />\n<meta name="twitter:image" content="${esc(origin + poster)}" />` : ""}
<meta name="twitter:title" content="${esc(title)}" />`;

	const switcher =
		sources.length > 1
			? `<div class="quality" title="The lighter version plays smoothly on any connection">${sources
					.map((s, n) => `<button type="button" data-src="${esc(s.url)}" class="${n === startIndex ? "on" : ""}">${esc(s.label)}</button>`)
					.join("")}</div>`
			: "";
	const download = pageSet.allowDownload ? `<a class="btn" href="${esc(best.url)}" download>Download</a>` : "";
	const ctaButton = cta ? `<a class="btn primary" href="${esc(cta.url)}" target="_blank" rel="noopener noreferrer">${esc(String(cta.label).slice(0, 40))}</a>` : "";

	const notesBlock = notes.length
		? `<div class="section"><h2>Notes</h2><ul class="notes">${notes
				.map((n) =>
					Number.isFinite(n.t) && n.t >= 0
						? `<li><button type="button" class="stamp" data-t="${Math.floor(n.t)}">${clock(n.t)}</button><span>${esc(n.text.slice(0, 300))}</span></li>`
						: `<li><span class="dot">•</span><span>${esc(n.text.slice(0, 300))}</span></li>`,
				)
				.join("")}</ul></div>`
		: "";

	const commentsBlock = pageSet.comments
		? `<div class="section" id="comments-section">
	<h2>Comments</h2>
	<div class="comments" id="comments"></div>
	<p class="empty-comments" id="no-comments">No comments yet. Be the first.</p>
	<form class="add" id="add-comment">
		<input type="text" name="name" placeholder="Your name" maxlength="60" autocomplete="name" />
		<textarea name="text" placeholder="Leave a comment" maxlength="1000" required></textarea>
		<input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" />
		<div class="form-row">
			<button class="btn primary" type="submit">Post comment</button>
			<label><input type="checkbox" name="stamp" checked /> At <span id="stamp-time">0:00</span> in the video</label>
			<span class="form-note" id="form-note"></span>
		</div>
	</form>
</div>`
		: "";

	const body = `
<video controls playsinline preload="auto" ${pageSet.allowDownload ? "" : 'controlslist="nodownload" oncontextmenu="return false"'} ${poster ? `poster="${esc(poster)}"` : ""} src="${esc(first.url)}" style="aspect-ratio:${w} / ${h};width:min(100%, calc(74vh * ${w} / ${h}))"></video>
<div class="card">
	<div class="row">
		<div style="flex:1;min-width:220px">
			<h1>${esc(title)}</h1>
			${byline ? `<p class="byline">${esc(byline)}</p>` : ""}
			<p class="meta">${esc([length(meta.duration), shared ? `Shared ${shared}` : ""].filter(Boolean).join(" · "))}</p>
		</div>
		<div class="side">${switcher}${download}${ctaButton}</div>
	</div>
	<p class="meta" id="quality-note" hidden></p>
	${description ? `<p class="desc">${richText(description)}</p>` : ""}
	${notesBlock}
	${commentsBlock}
</div>
<script>
(function () {
	var video = document.querySelector("video");
	var slug = ${JSON.stringify(slug)};
	function clock(s) { s = Math.max(0, Math.floor(s || 0)); var m = Math.floor(s / 60), r = s % 60; return m + ":" + (r < 10 ? "0" : "") + r; }
	function jump(t) { video.currentTime = t; video.play(); video.scrollIntoView({ behavior: "smooth", block: "center" }); }

	// Switch between versions without losing your place.
	var buttons = Array.prototype.slice.call(document.querySelectorAll(".quality button"));
	var qualityNote = document.getElementById("quality-note");
	var pickedByViewer = false;
	function use(button) {
		if (!button || button.classList.contains("on")) return;
		var at = video.currentTime, playing = !video.paused;
		video.src = button.getAttribute("data-src");
		video.addEventListener("loadedmetadata", function () { video.currentTime = at; if (playing) video.play(); }, { once: true });
		buttons.forEach(function (other) { other.classList.toggle("on", other === button); });
	}
	buttons.forEach(function (button) {
		button.addEventListener("click", function () { pickedByViewer = true; qualityNote.hidden = true; use(button); });
	});
	// A slow connection: start lighter, and step down if playback keeps stopping to load.
	function stepDown(reason) {
		var current = buttons.findIndex(function (b) { return b.classList.contains("on"); });
		if (current <= 0) return false;
		use(buttons[current - 1]);
		qualityNote.textContent = "Playing " + buttons[current - 1].textContent + " " + reason + ". You can switch back with the buttons.";
		qualityNote.hidden = false;
		return true;
	}
	var link = navigator.connection;
	if (buttons.length > 1 && link && (link.saveData || (link.downlink && link.downlink < 5))) stepDown("because this connection is slow");
	var stalls = [], seekedAt = 0;
	video.addEventListener("seeking", function () { seekedAt = Date.now(); });
	video.addEventListener("waiting", function () {
		var now = Date.now();
		if (pickedByViewer || video.currentTime < 1 || now - seekedAt < 3000) return;
		stalls = stalls.filter(function (t) { return now - t < 20000; });
		stalls.push(now);
		if (stalls.length >= 2 && stepDown("for smoother playback")) stalls = [];
	});
	Array.prototype.forEach.call(document.querySelectorAll(".stamp[data-t]"), function (b) {
		b.addEventListener("click", function () { jump(Number(b.getAttribute("data-t"))); });
	});

	// Comments
	var list = document.getElementById("comments");
	if (!list) return;
	var none = document.getElementById("no-comments");
	var form = document.getElementById("add-comment");
	var note = document.getElementById("form-note");
	var stampTime = document.getElementById("stamp-time");
	video.addEventListener("timeupdate", function () { stampTime.textContent = clock(video.currentTime); });
	function add(c) {
		none.hidden = true;
		var row = document.createElement("div"); row.className = "comment";
		var avatar = document.createElement("div"); avatar.className = "avatar"; avatar.textContent = (c.name || "G").trim().charAt(0).toUpperCase() || "G";
		var box = document.createElement("div");
		var head = document.createElement("div");
		var name = document.createElement("strong"); name.textContent = c.name || "Guest"; head.appendChild(name);
		if (typeof c.at === "number") {
			var stamp = document.createElement("button"); stamp.type = "button"; stamp.className = "stamp"; stamp.style.marginLeft = "8px"; stamp.textContent = clock(c.at);
			stamp.addEventListener("click", function () { jump(c.at); }); head.appendChild(stamp);
		}
		var when = document.createElement("time"); when.textContent = new Date(c.time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); head.appendChild(when);
		var text = document.createElement("p"); text.textContent = c.text;
		box.appendChild(head); box.appendChild(text); row.appendChild(avatar); row.appendChild(box); list.appendChild(row);
	}
	fetch("/api/comments?slug=" + slug).then(function (r) { return r.json(); }).then(function (data) { (data.comments || []).forEach(add); }).catch(function () {});
	form.addEventListener("submit", function (event) {
		event.preventDefault();
		var data = new FormData(form);
		var button = form.querySelector("button[type=submit]");
		button.disabled = true; note.textContent = "Posting…";
		fetch("/api/comments", {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ slug: slug, name: data.get("name"), text: data.get("text"), website: data.get("website"), at: data.get("stamp") ? Math.floor(video.currentTime) : null })
		}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); }).then(function (res) {
			button.disabled = false;
			if (!res.ok) { note.textContent = res.body.error || "Could not post. Try again."; return; }
			add(res.body.comment); form.elements.text.value = ""; note.textContent = "Posted.";
		}).catch(function () { button.disabled = false; note.textContent = "Could not post. Check your connection."; });
	});
})();
</script>`;
	return page(200, `${title} · Voyage Loom`, body, { head, theme, image });
}

export async function GET(request) {
	const slug = new URL(request.url).searchParams.get("slug") || "";
	if (!BASE || !/^[a-z0-9]{16,40}$/.test(slug)) return notFound();
	let meta;
	try {
		const res = await fetch(`${BASE}/v/${slug}/meta.json`, { cache: "no-store" });
		if (!res.ok) return notFound();
		meta = await res.json();
	} catch {
		return notFound();
	}
	// Only ever serve files from our own store, and only from this share's folder.
	const ours = (url) => typeof url === "string" && url.startsWith(`${BASE}/v/${slug}/`);
	return meta.kind === "raw" ? rawPage(meta, slug, ours) : clientPage(meta, slug, ours, request);
}
