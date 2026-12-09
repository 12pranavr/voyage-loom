// Tells Voyage Loom's Import where a raw package lives: /api/meta?slug=...
const BASE = (process.env.BLOB_BASE || "").replace(/\/+$/, "");

const json = (status, body) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function GET(request) {
	const slug = new URL(request.url).searchParams.get("slug") || "";
	if (!BASE || !/^[a-z0-9]{16,40}$/.test(slug)) return json(404, { error: "Not found" });
	const res = await fetch(`${BASE}/v/${slug}/meta.json?t=${Date.now()}`, { cache: "no-store" });
	if (!res.ok) return json(404, { error: "Not found" });
	const meta = await res.json().catch(() => null);
	if (!meta || meta.kind !== "raw" || typeof meta.zip !== "string" || !meta.zip.startsWith(`${BASE}/v/${slug}/`)) {
		return json(404, { error: "This link is not a raw recording." });
	}
	return json(200, { kind: "raw", title: String(meta.title || "").slice(0, 200), zip: meta.zip, bytes: Number(meta.bytes) || 0 });
}
