// Share links. Two kinds:
//   client: an exported video on a page the owner can customise (text, notes, background, comments)
//   raw:    for another editor: the full editor opens from a link, with the original files alongside
// Files go to the Vercel Blob store behind the share site. Nothing is uploaded unless Share is pressed.

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { del, put } from "@vercel/blob";

const BACKGROUNDS = ["light", "warm", "dark", "navy", "image"];

// Reads SHARE_URL and BLOB_READ_WRITE_TOKEN from the app's .env file (never committed).
export function loadShareConfig(appDir) {
	const values = {};
	const file = path.join(appDir, ".env");
	if (fs.existsSync(file)) {
		for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
			const match = /^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/.exec(line);
			if (match) values[match[1]] = match[2];
		}
	}
	const url = (process.env.SHARE_URL || values.SHARE_URL || "").replace(/\/+$/, "");
	const token = process.env.BLOB_READ_WRITE_TOKEN || values.BLOB_READ_WRITE_TOKEN || "";
	return { url, token, enabled: Boolean(url && token) };
}

const newSlug = () => crypto.randomBytes(12).toString("hex");
const text = (value, max) => String(value ?? "").replace(/\r/g, "").trim().slice(0, max);

// "0:45 Pricing" becomes a note that jumps to 0:45; lines without a time are plain notes.
export function parseNotes(notesText) {
	return text(notesText, 6000)
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.slice(0, 40)
		.map((line) => {
			const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+)$/.exec(line);
			if (!m) return { t: null, text: line.slice(0, 300) };
			return { t: Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), text: m[4].slice(0, 300) };
		});
}

// What the owner chose for the client page, made safe and complete.
export function cleanPage(input = {}, fallbackTitle = "") {
	const ctaUrl = text(input.ctaUrl, 500);
	return {
		title: text(input.title, 200) || fallbackTitle,
		description: text(input.description, 4000),
		notesText: text(input.notesText, 6000),
		byline: text(input.byline, 120),
		ctaLabel: text(input.ctaLabel, 40),
		ctaUrl: /^https?:\/\//i.test(ctaUrl) ? ctaUrl : "",
		background: BACKGROUNDS.includes(input.background) ? input.background : "light",
		allowDownload: !!input.allowDownload,
		comments: input.comments !== false,
	};
}

function clientMeta({ project, share, page, imageUrl }) {
	const best = share.sources[share.sources.length - 1];
	return {
		v: 3,
		kind: "client",
		slug: share.slug,
		title: page.title || project.name,
		video: share.sources[0].url,
		sources: share.sources.map(({ label, url, width, height }) => ({ label, url, width, height })),
		poster: share.poster || null,
		duration: share.duration || project.lastExport?.duration || 0,
		width: best.width,
		height: best.height,
		sharedAt: share.at,
		page: {
			description: page.description,
			notes: parseNotes(page.notesText),
			byline: page.byline,
			cta: page.ctaLabel && page.ctaUrl ? { label: page.ctaLabel, url: page.ctaUrl } : null,
			background: page.background === "image" && !imageUrl ? "light" : page.background,
			image: page.background === "image" ? imageUrl || null : null,
			allowDownload: page.allowDownload,
			comments: page.comments,
		},
	};
}

const putJson = (pathname, data, token) =>
	put(pathname, JSON.stringify(data), { access: "public", token, contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 });

async function uploadBackground({ slug, token, file, previous }) {
	if (!file || !fs.existsSync(file)) return previous || null;
	const stat = await fsp.stat(file);
	// Same picture as last time: keep the uploaded copy.
	if (previous?.url && previous.mtime === stat.mtimeMs) return previous;
	const ext = path.extname(file).toLowerCase() === ".png" ? "png" : "jpg";
	const blob = await put(`v/${slug}/bg-${Date.now().toString(36)}.${ext}`, await fsp.readFile(file), {
		access: "public",
		token,
		contentType: ext === "png" ? "image/png" : "image/jpeg",
		addRandomSuffix: false,
	});
	if (previous?.url) await del(previous.url, { token }).catch(() => {});
	return { url: blob.url, mtime: stat.mtimeMs };
}

// `versions` is a list of { label, file, width, height }, lightest first.
// The first one is what plays by default, so shared videos start fast and do not stutter.
export async function publish({ config, project, versions, posterFile, backgroundFile, page, onProgress }) {
	const { token } = config;
	const slug = project.share?.slug || newSlug();
	const stamp = Date.now().toString(36);
	const sizes = await Promise.all(versions.map((v) => fsp.stat(v.file).then((st) => st.size)));
	const total = sizes.reduce((a, b) => a + b, 0) || 1;

	const sources = [];
	let done = 0;
	for (const [index, version] of versions.entries()) {
		const key = version.label.toLowerCase().replace(/[^a-z0-9]/g, "");
		const blob = await put(`v/${slug}/video-${key}-${stamp}.mp4`, fs.createReadStream(version.file), {
			access: "public",
			token,
			contentType: "video/mp4",
			addRandomSuffix: false,
			multipart: true,
			onUploadProgress: ({ loaded }) => onProgress?.(Math.min(0.99, (done + loaded) / total)),
		});
		done += sizes[index];
		sources.push({ label: version.label, url: blob.url, width: version.width, height: version.height, bytes: sizes[index] });
	}
	let poster = null;
	if (posterFile && fs.existsSync(posterFile)) {
		poster = await put(`v/${slug}/poster-${stamp}.jpg`, await fsp.readFile(posterFile), {
			access: "public",
			token,
			contentType: "image/jpeg",
			addRandomSuffix: false,
		});
	}
	const background = page.background === "image" ? await uploadBackground({ slug, token, file: backgroundFile, previous: project.share?.background }) : project.share?.background || null;

	const share = {
		slug,
		url: `${config.url}/v/${slug}`,
		video: sources[0].url,
		sources,
		poster: poster?.url || null,
		background,
		duration: project.lastExport?.duration || 0,
		at: new Date().toISOString(),
		bytes: total,
	};
	const meta = await putJson(`v/${slug}/meta.json`, clientMeta({ project, share, page, imageUrl: background?.url }), token);
	share.meta = meta.url;

	// Replace, don't pile up: drop the previous uploads of this recording.
	const fresh = new Set([...sources.map((x) => x.url), poster?.url]);
	const stale = [project.share?.video, project.share?.poster, ...(project.share?.sources || []).map((x) => x.url)].filter((u) => u && !fresh.has(u));
	if (stale.length) await del([...new Set(stale)], { token }).catch(() => {});
	return share;
}

// Changes the page (text, notes, background, switches) without uploading the video again.
export async function updatePage({ config, project, page, backgroundFile }) {
	const { token } = config;
	const share = { ...project.share };
	if (page.background === "image") {
		share.background = await uploadBackground({ slug: share.slug, token, file: backgroundFile, previous: share.background });
	}
	await putJson(`v/${share.slug}/meta.json`, clientMeta({ project, share, page, imageUrl: share.background?.url }), token);
	return share;
}

export async function unpublish({ config, share }) {
	const base = share.meta ? share.meta.replace(/meta\.json$/, "") : null;
	const urls = [share.meta, share.video, share.poster, share.background?.url, base ? `${base}comments.json` : null, ...(share.sources || []).map((x) => x.url)].filter(Boolean);
	if (urls.length) await del([...new Set(urls)], { token: config.token });
}

// ---------- viewer comments (owner side) ----------

const commentsUrl = (share) => share.meta.replace(/meta\.json$/, "comments.json");

export async function readComments({ share }) {
	const res = await fetch(`${commentsUrl(share)}?t=${Date.now()}`, { cache: "no-store" });
	if (!res.ok) return [];
	const data = await res.json().catch(() => null);
	return Array.isArray(data?.comments) ? data.comments : [];
}

export async function deleteComment({ config, share, commentId }) {
	const comments = (await readComments({ share })).filter((c) => c.id !== commentId);
	await putJson(`v/${share.slug}/comments.json`, { comments }, config.token);
	return comments;
}

// ---------- for an editor: the editor itself, online ----------

const TYPES = { ".mp4": "video/mp4", ".m4a": "audio/mp4", ".jpg": "image/jpeg", ".png": "image/png" };
const editUrlOf = (share) => share.meta.replace(/meta\.json$/, "edit.json");

// `zipFile` holds the original tracks and project.json; `files` describes what is inside.
// `editor` is { project, files: [{ name, file }] }: light copies of the tracks plus the edit,
// which the share site opens in the full editor at /e/<slug>.
export async function publishRaw({ config, project, zipFile, files, note, editor, onProgress }) {
	const { token } = config;
	const slug = project.rawShare?.slug || newSlug();
	const stamp = Date.now().toString(36);
	const editorFiles = editor?.files || [];
	const sizes = await Promise.all([zipFile, ...editorFiles.map((f) => f.file)].map((file) => fsp.stat(file).then((st) => st.size)));
	const total = sizes.reduce((x, y) => x + y, 0) || 1;
	let done = 0;
	const upload = async (pathname, file, contentType, size) => {
		const blob = await put(pathname, fs.createReadStream(file), {
			access: "public",
			token,
			contentType,
			addRandomSuffix: false,
			multipart: size > 8e6,
			onUploadProgress: ({ loaded }) => onProgress?.(Math.min(0.99, (done + loaded) / total)),
		});
		done += size;
		return blob.url;
	};

	// The editor's files first, so the small part that matters most is up early.
	const dir = `e${stamp}`;
	const editorUrls = [];
	for (const [index, f] of editorFiles.entries()) {
		editorUrls.push(await upload(`v/${slug}/${dir}/${f.name}`, f.file, TYPES[path.extname(f.name)] || "application/octet-stream", sizes[index + 1]));
	}
	const zip = await upload(`v/${slug}/raw-${stamp}.zip`, zipFile, "application/zip", sizes[0]);

	const at = new Date().toISOString();
	const meta = await putJson(
		`v/${slug}/meta.json`,
		{
			v: 4,
			kind: "raw",
			slug,
			title: project.name,
			note: text(note, 1000),
			zip,
			bytes: sizes[0],
			files,
			duration: project.duration || 0,
			sharedAt: at,
			editor: editorFiles.length ? { dir, project: editor.project } : null,
		},
		token,
	);
	// Replace, don't pile up: drop the previous upload and any edit saved against it.
	const old = project.rawShare;
	const stale = [old?.zip !== zip ? old?.zip : null, ...(old?.editorFiles || []), old?.meta ? editUrlOf(old) : null].filter(Boolean);
	if (stale.length) await del([...new Set(stale)], { token }).catch(() => {});
	return {
		slug,
		url: `${config.url}/v/${slug}`,
		editUrl: editorFiles.length ? `${config.url}/e/${slug}` : null,
		zip,
		meta: meta.url,
		editorFiles: editorUrls,
		bytes: total,
		at,
	};
}

export async function unpublishRaw({ config, share }) {
	const urls = [share.meta, share.zip, ...(share.editorFiles || []), share.meta ? editUrlOf(share) : null].filter(Boolean);
	if (urls.length) await del([...new Set(urls)], { token: config.token });
}

// What the other editor last saved in the online editor, or null.
export async function readRemoteEdit({ share }) {
	if (!share?.meta) return null;
	const res = await fetch(`${editUrlOf(share)}?t=${Date.now()}`, { cache: "no-store" }).catch(() => null);
	if (!res?.ok) return null;
	const data = await res.json().catch(() => null);
	return data?.edit && typeof data.savedAt === "string" ? data : null;
}
