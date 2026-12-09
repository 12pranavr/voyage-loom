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

export async function publish({ config, project, exportFile, posterFile, onProgress }) {
	const { token } = config;
	const slug = project.share?.slug || crypto.randomBytes(12).toString("hex");
	const stamp = Date.now().toString(36);
	const { size } = await fsp.stat(exportFile);

	const video = await put(`v/${slug}/video-${stamp}.mp4`, fs.createReadStream(exportFile), {
		access: "public",
		token,
		contentType: "video/mp4",
		addRandomSuffix: false,
		multipart: true,
		onUploadProgress: ({ loaded }) => onProgress?.(Math.min(0.97, (loaded / size) * 0.97)),
	});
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
	const meta = await put(
		`v/${slug}/meta.json`,
		JSON.stringify({
			v: 1,
			slug,
			title: project.name,
			video: video.url,
			poster: poster?.url || null,
			duration: project.lastExport?.duration || 0,
			width: project.lastExport?.width || 1920,
			height: project.lastExport?.height || 1080,
			sharedAt,
		}),
		{ access: "public", token, contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 },
	);

	// Replace, don't pile up: drop the previous upload of this recording.
	const stale = [project.share?.video, project.share?.poster].filter((u) => u && u !== video.url && u !== poster?.url);
	if (stale.length) await del(stale, { token }).catch(() => {});

	return {
		slug,
		url: `${config.url}/v/${slug}`,
		video: video.url,
		poster: poster?.url || null,
		meta: meta.url,
		at: sharedAt,
		bytes: size,
	};
}

export async function unpublish({ config, share }) {
	const urls = [share.meta, share.video, share.poster].filter(Boolean);
	if (urls.length) await del(urls, { token: config.token });
}
