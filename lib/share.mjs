// Share links: uploads an exported video to the Vercel Blob store behind the
// share site, and removes it again. Nothing is uploaded unless Share is pressed.

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { del, put } from "@vercel/blob";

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

// `versions` is a list of { label, file, width, height }, lightest first.
// The first one is what plays by default, so shared videos start fast and do not stutter.
export async function publish({ config, project, versions, posterFile, onProgress }) {
	const { token } = config;
	const slug = project.share?.slug || crypto.randomBytes(12).toString("hex");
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
	const sharedAt = new Date().toISOString();
	const best = sources[sources.length - 1];
	const meta = await put(
		`v/${slug}/meta.json`,
		JSON.stringify({
			v: 2,
			slug,
			title: project.name,
			video: sources[0].url,
			sources: sources.map(({ label, url, width, height }) => ({ label, url, width, height })),
			poster: poster?.url || null,
			duration: project.lastExport?.duration || 0,
			width: best.width,
			height: best.height,
			sharedAt,
		}),
		{ access: "public", token, contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 },
	);

	// Replace, don't pile up: drop the previous uploads of this recording.
	const fresh = new Set([...sources.map((x) => x.url), poster?.url]);
	const stale = [project.share?.video, project.share?.poster, ...(project.share?.sources || []).map((x) => x.url)].filter((u) => u && !fresh.has(u));
	if (stale.length) await del([...new Set(stale)], { token }).catch(() => {});

	return {
		slug,
		url: `${config.url}/v/${slug}`,
		video: sources[0].url,
		sources,
		poster: poster?.url || null,
		meta: meta.url,
		at: sharedAt,
		bytes: total,
	};
}

export async function unpublish({ config, share }) {
	const urls = [share.meta, share.video, share.poster, ...(share.sources || []).map((x) => x.url)].filter(Boolean);
	if (urls.length) await del([...new Set(urls)], { token: config.token });
}
