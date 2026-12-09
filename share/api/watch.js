// Watch page for one shared video: /v/<slug>
// Everything about the video comes from a small meta.json stored next to it.

const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");

const esc = (value) =>
	String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const page = (status, title, body, head = "") =>
	new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${esc(title)}</title>
${head}
<style>
	* { box-sizing: border-box; }
	body { margin: 0; background: #f5f5f2; color: #17181b; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", sans-serif; -webkit-font-smoothing: antialiased; }
	header { display: flex; align-items: center; gap: 10px; padding: 16px 24px; font-weight: 700; letter-spacing: -0.02em; font-size: 17px; }
	header i { width: 26px; height: 26px; border-radius: 8px; background: #17181b; position: relative; display: inline-block; }
	header i::after { content: ""; position: absolute; right: 4px; bottom: 4px; width: 9px; height: 9px; border-radius: 50%; background: #ff5a2b; }
	main { max-width: 1120px; margin: 0 auto; padding: 8px 24px 64px; }
	video { display: block; margin: 0 auto; max-width: 100%; height: auto; border-radius: 16px; background: #000; box-shadow: 0 18px 50px rgba(20, 20, 20, 0.18); }
	.quality { display: inline-flex; padding: 3px; border-radius: 10px; background: #eceae5; }
	.quality button { height: 34px; padding: 0 14px; border: 0; border-radius: 8px; background: transparent; color: #6b6e76; font: inherit; font-weight: 600; cursor: pointer; }
	.quality button.on { background: #fff; color: #17181b; box-shadow: 0 1px 3px rgba(20, 20, 20, 0.14); }
	.side { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
	.row { display: flex; align-items: flex-start; gap: 16px; margin-top: 20px; flex-wrap: wrap; }
	h1 { flex: 1; min-width: 200px; margin: 0; font-size: 24px; line-height: 1.25; letter-spacing: -0.02em; overflow-wrap: anywhere; }
	.meta { margin: 6px 0 0; color: #6b6e76; }
	a.btn { display: inline-flex; align-items: center; height: 40px; padding: 0 16px; border-radius: 10px; border: 1px solid #e4e3de; background: #fff; color: #17181b; font-weight: 600; text-decoration: none; }
	a.btn:hover { background: #f1f0ec; }
	.empty { text-align: center; padding: 18vh 24px; }
	.empty p { color: #6b6e76; }
</style>
</head>
<body>
<header><i></i>Voyage Loom</header>
<main>${body}</main>
</body>
</html>`,
		{
			status,
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": status === 200 ? "public, max-age=0, s-maxage=60" : "no-store",
			},
		},
	);

const notFound = () =>
	page(404, "Video not found", `<div class="empty"><h1>This video is not available</h1><p>The link may be wrong, or the owner stopped sharing it.</p></div>`);

function length(seconds) {
	const s = Math.max(0, Math.round(Number(seconds) || 0));
	const m = Math.floor(s / 60);
	return m ? `${m} min ${s % 60} sec` : `${s} sec`;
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
	// Only ever play files from our own store.
	const ours = (url) => typeof url === "string" && url.startsWith(`${BASE}/v/${slug}/`);
	// Newer shares carry several versions, lightest first; older ones have just one file.
	const sources = (Array.isArray(meta.sources) ? meta.sources : [])
		.filter((s) => s && ours(s.url))
		.map((s) => ({ label: String(s.label || "").slice(0, 10), url: s.url }));
	if (!sources.length && ours(meta.video)) sources.push({ label: "", url: meta.video });
	if (!sources.length) return notFound();
	const first = sources[0];
	const best = sources[sources.length - 1];
	const poster = ours(meta.poster) ? meta.poster : "";
	const title = String(meta.title || "Shared video").slice(0, 200);
	const shared = meta.sharedAt ? new Date(meta.sharedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
	const pageUrl = new URL(request.url).origin + `/v/${slug}`;
	const w = Number(meta.width) || 1920;
	const h = Number(meta.height) || 1080;

	const head = `
<meta property="og:type" content="video.other" />
<meta property="og:site_name" content="Voyage Loom" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:url" content="${esc(pageUrl)}" />
<meta property="og:video" content="${esc(first.url)}" />
<meta property="og:video:type" content="video/mp4" />
<meta property="og:video:width" content="${w}" />
<meta property="og:video:height" content="${h}" />
${poster ? `<meta property="og:image" content="${esc(poster)}" />\n<meta name="twitter:card" content="summary_large_image" />\n<meta name="twitter:image" content="${esc(poster)}" />` : ""}
<meta name="twitter:title" content="${esc(title)}" />`;

	const switcher =
		sources.length > 1
			? `<div class="quality" title="The lighter version plays smoothly on any connection">${sources
					.map((s, n) => `<button type="button" data-src="${esc(s.url)}" class="${n === 0 ? "on" : ""}">${esc(s.label)}</button>`)
					.join("")}</div>`
			: "";
	const body = `
<video controls playsinline preload="metadata" ${poster ? `poster="${esc(poster)}"` : ""} src="${esc(first.url)}" style="aspect-ratio:${w} / ${h};width:min(100%, calc(78vh * ${w} / ${h}))"></video>
<div class="row">
	<div style="flex:1;min-width:200px">
		<h1>${esc(title)}</h1>
		<p class="meta">${esc([length(meta.duration), shared ? `Shared ${shared}` : ""].filter(Boolean).join(" · "))}</p>
	</div>
	<div class="side">
		${switcher}
		<a class="btn" href="${esc(best.url)}?download=1">Download</a>
	</div>
</div>
<script>
	// Switch between versions without losing your place.
	(function () {
		var video = document.querySelector("video");
		var buttons = Array.prototype.slice.call(document.querySelectorAll(".quality button"));
		buttons.forEach(function (button) {
			button.addEventListener("click", function () {
				if (button.classList.contains("on")) return;
				var at = video.currentTime;
				var playing = !video.paused;
				video.src = button.getAttribute("data-src");
				video.addEventListener("loadedmetadata", function () {
					video.currentTime = at;
					if (playing) video.play();
				}, { once: true });
				buttons.forEach(function (other) { other.classList.toggle("on", other === button); });
			});
		});
	})();
</script>`;
	return page(200, `${title} · Voyage Loom`, body, head);
}
