// The edit made in the online editor (/e/<slug>).
//   GET  /api/edit?slug=...          -> { edit, by, savedAt } or { edit: null }
//   POST /api/edit { slug, edit, by } -> { savedAt }
// It is stored as edit.json next to the shared recording. Voyage Loom on the owner's
// Mac reads it and offers "Load their edit"; nothing on the owner's Mac changes by itself.

import { put } from "@vercel/blob";
import { strictEdit } from "../public/lib/layout.mjs";

const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");
const recent = new Map(); // best-effort flood guard per visitor

const json = (status, body) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const validSlug = (slug) => typeof slug === "string" && /^[a-z0-9]{16,40}$/.test(slug);

async function readJson(url) {
	const res = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
	if (!res.ok) return null;
	return res.json().catch(() => null);
}

// Only recordings that were shared with the online editor can be edited.
async function loadShare(slug) {
	const meta = await readJson(`${BASE}/v/${slug}/meta.json`);
	const project = meta?.editor?.project;
	if (!meta || meta.kind !== "raw" || !project?.edit || !project.tracks) return null;
	return meta;
}

export async function GET(request) {
	const slug = new URL(request.url).searchParams.get("slug");
	if (!BASE || !validSlug(slug)) return json(404, { error: "Not found" });
	const meta = await loadShare(slug);
	if (!meta) return json(404, { error: "Not found" });
	const saved = await readJson(`${BASE}/v/${slug}/edit.json`);
	// An edit saved before the owner uploaded again belongs to the older upload.
	if (!saved?.edit || typeof saved.savedAt !== "string" || saved.savedAt <= String(meta.sharedAt || "")) return json(200, { edit: null });
	return json(200, { edit: saved.edit, by: String(saved.by || "").slice(0, 60), savedAt: saved.savedAt });
}

export async function POST(request) {
	// Only this site's own pages may save.
	const origin = request.headers.get("origin");
	if (origin && new URL(origin).host !== new URL(request.url).host) return json(403, { error: "Forbidden" });

	const raw = await request.text();
	if (raw.length > 300_000) return json(413, { error: "That edit is too large to save." });
	let body;
	try {
		body = JSON.parse(raw);
	} catch {
		return json(400, { error: "Bad request" });
	}
	if (!BASE || !validSlug(body?.slug) || !body.edit || typeof body.edit !== "object") return json(404, { error: "Not found" });

	const visitor = (request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
	const now = Date.now();
	const times = (recent.get(visitor) || []).filter((t) => now - t < 60_000);
	if (times.length >= 90) return json(429, { error: "Saving too fast. Wait a moment." });
	recent.set(visitor, [...times, now]);

	const meta = await loadShare(body.slug);
	if (!meta) return json(404, { error: "This recording is no longer shared." });
	const project = meta.editor.project;
	// Every field is checked against the recording; anything unknown is dropped.
	const edit = strictEdit(project.edit, body.edit, Number(project.duration) || 0, project.tracks);
	const savedAt = new Date(now).toISOString();
	await put(`v/${body.slug}/edit.json`, JSON.stringify({ edit, by: String(body.by || "").trim().slice(0, 60), savedAt }), {
		access: "public",
		contentType: "application/json",
		addRandomSuffix: false,
		allowOverwrite: true,
		cacheControlMaxAge: 60,
	});
	return json(200, { savedAt });
}
