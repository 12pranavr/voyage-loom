// Viewer comments for a shared client page.
//   GET  /api/comments?slug=...           -> { enabled, comments }
//   POST /api/comments { slug, name, text, at }  -> { comment }
// Comments live in comments.json next to the shared video. The owner can delete
// them from Voyage Loom, and switching comments off on the page stops new ones.

import { put } from "@vercel/blob";

const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");
const MAX_COMMENTS = 300;
const recent = new Map(); // best-effort flood guard per visitor

const json = (status, body) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const validSlug = (slug) => typeof slug === "string" && /^[a-z0-9]{16,40}$/.test(slug);

async function readJson(url) {
	const res = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
	if (!res.ok) return null;
	return res.json().catch(() => null);
}

async function loadShare(slug) {
	const meta = await readJson(`${BASE}/v/${slug}/meta.json`);
	if (!meta || meta.kind === "raw") return null;
	return meta;
}

async function loadComments(slug) {
	const data = await readJson(`${BASE}/v/${slug}/comments.json`);
	return Array.isArray(data?.comments) ? data.comments : [];
}

export async function GET(request) {
	const slug = new URL(request.url).searchParams.get("slug");
	if (!BASE || !validSlug(slug)) return json(404, { error: "Not found" });
	const meta = await loadShare(slug);
	if (!meta) return json(404, { error: "Not found" });
	if (!meta.page?.comments) return json(200, { enabled: false, comments: [] });
	return json(200, { enabled: true, comments: await loadComments(slug) });
}

export async function POST(request) {
	// Only this site's own pages may post.
	const origin = request.headers.get("origin");
	if (origin && new URL(origin).host !== new URL(request.url).host) return json(403, { error: "Forbidden" });

	const raw = await request.text();
	if (raw.length > 4000) return json(413, { error: "That comment is too long." });
	let body;
	try {
		body = JSON.parse(raw);
	} catch {
		return json(400, { error: "Bad request" });
	}
	if (!BASE || !validSlug(body.slug)) return json(404, { error: "Not found" });
	if (body.website) return json(200, { comment: null }); // hidden field: only bots fill it in

	const text = String(body.text || "").trim().slice(0, 1000);
	const name = String(body.name || "").trim().slice(0, 60) || "Guest";
	if (!text) return json(400, { error: "Write a comment first." });

	const visitor = (request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
	const now = Date.now();
	const times = (recent.get(visitor) || []).filter((t) => now - t < 60_000);
	if (times.length >= 5) return json(429, { error: "Slow down a little, then try again." });
	recent.set(visitor, [...times, now]);

	const meta = await loadShare(body.slug);
	if (!meta) return json(404, { error: "Not found" });
	if (!meta.page?.comments) return json(403, { error: "Comments are turned off for this video." });

	const comments = await loadComments(body.slug);
	if (comments.length >= MAX_COMMENTS) return json(409, { error: "This video has reached its comment limit." });
	const at = Number.isFinite(body.at) && body.at >= 0 && body.at <= (Number(meta.duration) || 0) + 2 ? Math.floor(body.at) : null;
	const comment = { id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), name, text, at, time: new Date(now).toISOString() };

	await put(`v/${body.slug}/comments.json`, JSON.stringify({ comments: [...comments, comment] }), {
		access: "public",
		contentType: "application/json",
		addRandomSuffix: false,
		allowOverwrite: true,
		cacheControlMaxAge: 60,
	});
	return json(201, { comment });
}
