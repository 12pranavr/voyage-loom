// Voyage Loom: local server. Stores recordings on disk, serves the app,
// and runs ffmpeg for clean-up and MP4 export. Listens on this Mac only.

import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import ffmpegPath from "ffmpeg-static";
import {
	FPS,
	cleanSegments,
	defaultEdit,
	outputTimeline,
	mergeEdit,
	strictEdit,
} from "./lib/layout.mjs";
import { planExport } from "./lib/render.mjs";
import {
	cleanPage,
	deleteComment,
	loadShareConfig,
	publish,
	publishRaw,
	readRemoteEdit,
	readComments,
	unpublish,
	unpublishRaw,
	updatePage,
} from "./lib/share.mjs";

const argv = process.argv.slice(2);
const arg = (name) => {
	const i = argv.indexOf(`--${name}`);
	return i >= 0 ? argv[i + 1] : undefined;
};

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(arg("port") || process.env.PORT || 4747);
const DATA_DIR = path.resolve(arg("data") || process.env.VOYAGE_LOOM_DATA || APP_DIR);
const REC_DIR = path.join(DATA_DIR, "Recordings");
const EXP_DIR = path.join(DATA_DIR, "Exports");
const PUBLIC_DIR = path.join(APP_DIR, "public");
const TRACKS = ["screen", "camera", "mic", "system"];
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".json": "application/json",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".m4a": "audio/mp4",
};

const shareConfig = loadShareConfig(APP_DIR);
let videoEncoder = "libx264";
const jobs = new Map();

class HttpError extends Error {
	constructor(status, message, extra = {}) {
		super(message);
		this.status = status;
		this.extra = extra;
	}
}

// ---------- ffmpeg helpers ----------

function runFfmpeg(args, onStdout) {
	return new Promise((resolve) => {
		const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
		let stderr = "";
		child.stdout.on("data", (d) => onStdout?.(d.toString()));
		child.stderr.on("data", (d) => {
			stderr = (stderr + d.toString()).slice(-20000);
		});
		child.on("error", (err) => resolve({ code: -1, stderr: String(err) }));
		child.on("close", (code) => resolve({ code, stderr }));
	});
}

async function probe(file) {
	const { stderr } = await runFfmpeg(["-hide_banner", "-i", file]);
	const info = { duration: 0, video: null, audio: null };
	const d = stderr.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
	if (d) info.duration = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
	const v = stderr.match(/Stream #[^\n]*Video: (\w+)[^\n]*?[ ,](\d{2,5})x(\d{2,5})/);
	if (v) info.video = { codec: v[1], width: Number(v[2]), height: Number(v[3]) };
	const a = stderr.match(/Stream #[^\n]*Audio: (\w+)/);
	if (a) info.audio = { codec: a[1] };
	return info;
}

async function detectEncoder() {
	const result = await runFfmpeg([
		"-hide_banner", "-loglevel", "error",
		"-f", "lavfi", "-i", "color=c=black:s=320x240:r=30:d=0.2",
		"-c:v", "h264_videotoolbox", "-f", "null", "-",
	]);
	videoEncoder = result.code === 0 ? "h264_videotoolbox" : "libx264";
}

// ---------- storage ----------

// ---------- folders ----------
// Folders are labels kept in folders.json; recordings stay where they are on disk.

const FOLDERS_FILE = path.join(DATA_DIR, "folders.json");
const cleanFolderName = (name) =>
	String(name || "")
		.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 60);

async function loadFolders() {
	try {
		const list = JSON.parse(await fsp.readFile(FOLDERS_FILE, "utf8"));
		return Array.isArray(list) ? list.filter((f) => f && f.id && f.name) : [];
	} catch {
		return [];
	}
}

async function saveFolders(list) {
	const tmp = `${FOLDERS_FILE}.tmp`;
	await fsp.writeFile(tmp, JSON.stringify(list, null, "\t"));
	await fsp.rename(tmp, FOLDERS_FILE);
}

async function validFolder(id) {
	if (!id) return null;
	return (await loadFolders()).some((f) => f.id === id) ? id : null;
}

async function createFolder(body) {
	const name = cleanFolderName(body.name);
	if (!name) throw new HttpError(400, "Give the folder a name");
	const folders = await loadFolders();
	if (folders.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
		throw new HttpError(409, `You already have a folder called "${name}"`);
	}
	const folder = { id: `f_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, createdAt: new Date().toISOString() };
	await saveFolders([...folders, folder]);
	return folder;
}

async function renameFolder(id, body) {
	const name = cleanFolderName(body.name);
	if (!name) throw new HttpError(400, "Give the folder a name");
	const folders = await loadFolders();
	const folder = folders.find((f) => f.id === id);
	if (!folder) throw new HttpError(404, "Folder not found");
	if (folders.some((f) => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) {
		throw new HttpError(409, `You already have a folder called "${name}"`);
	}
	folder.name = name;
	await saveFolders(folders);
	return folder;
}

// Removing a folder never removes recordings: they go back to "no folder".
async function removeFolder(id) {
	const folders = await loadFolders();
	if (!folders.some((f) => f.id === id)) throw new HttpError(404, "Folder not found");
	for (const entry of await fsp.readdir(REC_DIR, { withFileTypes: true })) {
		if (!entry.isDirectory() || !validId(entry.name)) continue;
		const project = await loadProject(entry.name).catch(() => null);
		if (project?.folder === id) {
			project.folder = null;
			await saveProject(project);
		}
	}
	await saveFolders(folders.filter((f) => f.id !== id));
}

const validId = (id) => /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/.test(id);
const recDir = (id) => {
	if (!validId(id)) throw new HttpError(400, "Bad recording id");
	return path.join(REC_DIR, id);
};

async function loadProject(id) {
	try {
		return JSON.parse(await fsp.readFile(path.join(recDir(id), "project.json"), "utf8"));
	} catch (err) {
		if (err instanceof HttpError) throw err;
		throw new HttpError(404, "Recording not found");
	}
}

async function saveProject(project) {
	const file = path.join(recDir(project.id), "project.json");
	const tmp = `${file}.tmp`;
	await fsp.writeFile(tmp, JSON.stringify(project, null, "\t"));
	await fsp.rename(tmp, file);
}

function newId() {
	const d = new Date();
	const p = (v) => String(v).padStart(2, "0");
	const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
	let id = base;
	let i = 2;
	while (fs.existsSync(path.join(REC_DIR, id))) id = `${base}_${i++}`;
	return id;
}

function summary(p) {
	return {
		id: p.id,
		name: p.name,
		createdAt: p.createdAt,
		status: p.status,
		folder: p.folder || null,
		duration: p.duration || 0,
		tracks: Object.keys(p.tracks || {}),
		thumb: p.thumb ? `/media/${p.id}/${p.thumb}` : null,
		shared: p.share ? { url: p.share.url, at: p.share.at } : null,
		rawShared: p.rawShare ? { url: p.rawShare.editUrl || p.rawShare.url, at: p.rawShare.at } : null,
		exported: p.lastExport
			? { name: p.lastExport.name, at: p.lastExport.at, duration: p.lastExport.duration }
			: null,
	};
}

// For a recording that never finished: how much was saved, and how long ago.
async function unfinishedInfo(id) {
	let bytes = 0;
	let lastWrite = 0;
	for (const track of TRACKS) {
		const stat = await fsp.stat(path.join(REC_DIR, id, `${track}.raw`)).catch(() => null);
		if (!stat) continue;
		bytes += stat.size;
		lastWrite = Math.max(lastWrite, stat.mtimeMs);
	}
	return { bytes, idleSeconds: lastWrite ? Math.round((Date.now() - lastWrite) / 1000) : null };
}

async function listProjects() {
	const out = [];
	for (const entry of await fsp.readdir(REC_DIR, { withFileTypes: true })) {
		if (!entry.isDirectory() || !validId(entry.name)) continue;
		try {
			const project = await loadProject(entry.name);
			const item = summary(project);
			if (project.status !== "ready") item.unfinished = await unfinishedInfo(project.id);
			out.push(item);
		} catch {
			// A folder without a readable project file is skipped, not deleted.
		}
	}
	return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

// ---------- native whole-screen capture ----------
// A small Mac helper records the display itself, so the floating bubble can be
// left out of the picture. The browser still records the camera and microphone.

const CAPTURE_BIN = path.join(APP_DIR, "bin", "vl-capture");
const captures = new Map();
const nativeCaptureAvailable = () => process.platform === "darwin" && fs.existsSync(CAPTURE_BIN);

// How sharp and how smooth the whole-screen capture is.
const CAPTURE_QUALITY = {
	"1080p": { width: 1920, bitrate: 8_000_000 },
	"1440p": { width: 2560, bitrate: 12_000_000 },
	"4k": { width: 3840, bitrate: 22_000_000 },
};

function startCapture(id, options = {}) {
	const dir = recDir(id);
	if (captures.has(id)) throw new HttpError(409, "This recording is already capturing the screen");
	if (!nativeCaptureAvailable()) throw new HttpError(501, "Whole-screen capture is not installed");
	const quality = CAPTURE_QUALITY[options.quality] || CAPTURE_QUALITY["1440p"];
	const fps = options.fps === 60 ? 60 : 30;
	const child = spawn(
		CAPTURE_BIN,
		[
			"--out", path.join(dir, "screen.native.mp4"),
			"--max-width", String(quality.width),
			"--fps", String(fps),
			"--bitrate", String(Math.round(quality.bitrate * (fps === 60 ? 1.4 : 1))),
		],
		{ stdio: ["pipe", "pipe", "pipe"] },
	);
	const capture = { child, closed: new Promise((resolve) => child.on("close", resolve)) };
	captures.set(id, capture);
	child.on("close", () => captures.delete(id));
	child.stdin.on("error", () => {});
	return new Promise((resolve, reject) => {
		let settled = false;
		let buffer = "";
		const fail = (err) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.kill();
			reject(err);
		};
		const timer = setTimeout(() => fail(new HttpError(504, "The screen capture did not start in time")), 12000);
		child.stdout.on("data", (chunk) => {
			buffer += chunk.toString();
			let nl;
			while ((nl = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				let event;
				try {
					event = JSON.parse(line);
				} catch {
					continue;
				}
				if (event.event === "started" && !settled) {
					settled = true;
					clearTimeout(timer);
					resolve({ wall: event.wall, width: event.width, height: event.height });
				} else if (event.event === "error") {
					fail(
						event.permission
							? new HttpError(403, "macOS has not allowed screen recording for Voyage Loom yet.", { permission: true })
							: new HttpError(500, `Screen capture failed: ${event.message}`),
					);
				}
			}
		});
		child.on("error", (err) => fail(new HttpError(500, `Could not start screen capture: ${err.message}`)));
		child.on("close", () => fail(new HttpError(500, "Screen capture stopped before it started")));
	});
}

// Asks the helper whether macOS allows screen recording (optionally prompting for it).
function screenAccess(request = false) {
	if (!nativeCaptureAvailable()) return Promise.resolve({ available: false, granted: false });
	return new Promise((resolve) => {
		const child = spawn(CAPTURE_BIN, [request ? "--request" : "--check"], { stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		const timer = setTimeout(() => child.kill(), 8000);
		child.stdout.on("data", (d) => {
			out += d.toString();
		});
		child.on("error", () => resolve({ available: true, granted: false }));
		child.on("close", () => {
			clearTimeout(timer);
			let granted = false;
			try {
				granted = !!JSON.parse(out.trim().split("\n").pop()).granted;
			} catch {
				granted = false;
			}
			resolve({ available: true, granted });
		});
	});
}

function tellCapture(id, command) {
	const capture = captures.get(id);
	if (!capture) return false;
	capture.child.stdin.write(`${command}\n`);
	return true;
}

async function stopCapture(id) {
	const capture = captures.get(id);
	if (!capture) return;
	capture.child.stdin.end("stop\n");
	const timer = setTimeout(() => capture.child.kill(), 15000);
	await capture.closed;
	clearTimeout(timer);
}

// ---------- recording ----------

async function createRecording(body) {
	const requested = Object.keys(body.tracks || {}).filter((t) => TRACKS.includes(t));
	if (!requested.length) throw new HttpError(400, "Pick at least one thing to record");
	const id = newId();
	await fsp.mkdir(path.join(REC_DIR, id), { recursive: true });
	const project = {
		version: 1,
		id,
		name: String(body.name || "").trim() || defaultName(),
		createdAt: new Date().toISOString(),
		folder: await validFolder(body.folder),
		status: "recording",
		raw: Object.fromEntries(
			requested.map((t) => [t, { mime: String(body.tracks[t].mime || ""), next: 0 }]),
		),
		tracks: {},
	};
	await saveProject(project);
	return project;
}

function defaultName() {
	return `Recording ${new Date().toLocaleString("en-GB", {
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
	})}`;
}

const chunkLocks = new Map();

async function appendChunk(id, track, seq, req) {
	if (!TRACKS.includes(track)) throw new HttpError(400, "Unknown track");
	const dir = recDir(id);
	// One writer per recording, so tracks never overwrite each other's progress.
	const key = id;
	const previous = chunkLocks.get(key) || Promise.resolve();
	const run = previous.catch(() => {}).then(async () => {
		const project = await loadProject(id);
		const raw = project.raw?.[track];
		if (!raw) throw new HttpError(400, "Track was not announced");
		if (seq < raw.next) return; // A retried chunk that already landed.
		if (seq > raw.next) throw new HttpError(409, "Chunk out of order");
		await pipeline(req, fs.createWriteStream(path.join(dir, `${track}.raw`), { flags: "a" }));
		const fresh = await loadProject(id);
		fresh.raw[track].next = seq + 1;
		await saveProject(fresh);
	});
	chunkLocks.set(key, run);
	try {
		await run;
	} finally {
		if (chunkLocks.get(key) === run) chunkLocks.delete(key);
	}
}

// Rewrites the browser's streaming file into a normal, seekable file.
async function tidyTrack(dir, track) {
	if (track === "screen") {
		const nativeFile = path.join(dir, "screen.native.mp4");
		if (fs.existsSync(nativeFile)) {
			const info = await probe(nativeFile);
			if (info.video && info.duration > 0) {
				await fsp.rename(nativeFile, path.join(dir, "screen.mp4"));
				await fsp.rm(path.join(dir, "screen.raw"), { force: true });
				return { file: "screen.mp4", duration: info.duration, width: info.video.width, height: info.video.height, codec: info.video.codec };
			}
		}
	}
	const rawFile = path.join(dir, `${track}.raw`);
	const stat = await fsp.stat(rawFile).catch(() => null);
	if (!stat || stat.size < 200) return null;
	const info = await probe(rawFile);
	const isVideo = track === "screen" || track === "camera";
	if (isVideo && !info.video) return null;
	if (!isVideo && !info.audio) return null;

	const attempts = [];
	if (isVideo) {
		const ext = info.video.codec === "h264" ? "mp4" : "webm";
		attempts.push({
			file: `${track}.${ext}`,
			args: ["-map", "0:v:0", "-c", "copy", ...(ext === "mp4" ? ["-movflags", "+faststart"] : [])],
		});
		attempts.push({
			file: `${track}.mp4`,
			args: [
				"-map", "0:v:0", "-fps_mode", "cfr", "-r", String(FPS),
				...(videoEncoder === "h264_videotoolbox"
					? ["-c:v", "h264_videotoolbox", "-b:v", "12M", "-allow_sw", "1"]
					: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]),
				"-pix_fmt", "yuv420p", "-movflags", "+faststart",
			],
		});
	} else {
		const ext = info.audio.codec === "aac" ? "m4a" : "webm";
		attempts.push({ file: `${track}.${ext}`, args: ["-map", "0:a:0", "-c", "copy"] });
		attempts.push({ file: `${track}.m4a`, args: ["-map", "0:a:0", "-c:a", "aac", "-b:a", "192k"] });
	}

	for (const attempt of attempts) {
		const out = path.join(dir, attempt.file);
		const result = await runFfmpeg([
			"-y", "-hide_banner", "-loglevel", "error", "-fflags", "+genpts",
			"-i", rawFile, ...attempt.args, out,
		]);
		if (result.code !== 0) {
			await fsp.rm(out, { force: true });
			continue;
		}
		const done = await probe(out);
		if (isVideo ? !done.video : !done.audio) continue;
		await fsp.rm(rawFile, { force: true });
		return {
			file: attempt.file,
			duration: done.duration,
			...(isVideo ? { width: done.video.width, height: done.video.height, codec: done.video.codec } : { codec: done.audio.codec }),
		};
	}
	return null;
}

async function finalizeRecording(id, body) {
	const dir = recDir(id);
	const project = await loadProject(id);
	if (project.status === "ready") return project;
	await stopCapture(id);
	const tracks = {};
	for (const track of TRACKS) {
		const tidy = await tidyTrack(dir, track);
		if (!tidy) continue;
		const offset = Math.max(0, Math.min(5, Number(body.offsets?.[track]) || 0));
		tracks[track] = { ...tidy, offset: Math.round(offset * 1000) / 1000 };
	}
	if (!tracks.screen && !tracks.camera) {
		project.status = "failed";
		await saveProject(project);
		throw new HttpError(422, "No video was captured, so there is nothing to save.");
	}
	const measured = Math.max(
		...Object.values(tracks).map((t) => (t.duration || 0) + t.offset),
	);
	const duration = Math.floor(measured * FPS) / FPS;
	if (duration < 0.5) {
		project.status = "failed";
		await saveProject(project);
		throw new HttpError(422, "The recording was too short to save.");
	}

	const thumbSource = tracks.screen || tracks.camera;
	const thumb = await runFfmpeg([
		"-y", "-hide_banner", "-loglevel", "error",
		"-ss", String(Math.min(1, duration / 2)),
		"-i", path.join(dir, thumbSource.file),
		"-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4",
		path.join(dir, "thumb.jpg"),
	]);

	if (typeof body.name === "string" && body.name.trim()) project.name = body.name.trim();
	project.tracks = tracks;
	project.duration = duration;
	project.thumb = thumb.code === 0 ? "thumb.jpg" : null;
	project.status = "ready";
	project.edit = defaultEdit(
		tracks,
		duration,
		Array.isArray(body.markers) ? body.markers : [],
		body.bubble && typeof body.bubble === "object" ? body.bubble : {},
	);
	delete project.raw;
	await saveProject(project);
	makeFilmstrip(id).catch(() => {});
	return project;
}

// A strip of small frames across the recording, shown behind the timeline.
const FILM = { count: 40, width: 160, height: 90 };
const filmstripJobs = new Map();
const windowsOpen = new Set();

function makeFilmstrip(id) {
	if (filmstripJobs.has(id)) return filmstripJobs.get(id);
	const job = (async () => {
		const dir = recDir(id);
		const project = await loadProject(id);
		const source = project.tracks.screen || project.tracks.camera;
		const out = path.join(dir, "filmstrip.jpg");
		if (!source || fs.existsSync(out)) return;
		const tmp = path.join(dir, "filmstrip.part.jpg");
		const rate = FILM.count / Math.max(1, project.duration);
		const result = await runFfmpeg([
			"-y", "-hide_banner", "-loglevel", "error",
			"-i", path.join(dir, source.file),
			"-vf", `fps=${rate.toFixed(6)}:start_time=0,scale=${FILM.width}:${FILM.height}:force_original_aspect_ratio=increase,crop=${FILM.width}:${FILM.height},tile=${FILM.count}x1`,
			"-frames:v", "1", "-q:v", "5", "-f", "image2", "-update", "1", tmp,
		]);
		if (result.code === 0) await fsp.rename(tmp, out);
		else await fsp.rm(tmp, { force: true });
	})().finally(() => filmstripJobs.delete(id));
	filmstripJobs.set(id, job);
	return job;
}

// A picture of the sound, shown under the timeline so speech and pauses are visible.
const waveJobs = new Map();

function makeWaveform(id) {
	if (waveJobs.has(id)) return waveJobs.get(id);
	const job = (async () => {
		const dir = recDir(id);
		const project = await loadProject(id);
		const source = project.tracks.mic || project.tracks.system;
		const out = path.join(dir, "wave.png");
		if (!source || fs.existsSync(out)) return;
		const tmp = path.join(dir, "wave.part.png");
		const result = await runFfmpeg([
			"-y", "-hide_banner", "-loglevel", "error",
			"-i", path.join(dir, source.file),
			"-filter_complex", "aformat=channel_layouts=mono,showwavespic=s=3000x120:colors=0x4b4f5a:scale=sqrt",
			"-frames:v", "1", "-f", "image2", "-update", "1", tmp,
		]);
		if (result.code === 0) await fsp.rename(tmp, out);
		else await fsp.rm(tmp, { force: true });
	})().finally(() => waveJobs.delete(id));
	waveJobs.set(id, job);
	return job;
}

async function updateProject(id, body) {
	const project = await loadProject(id);
	if (project.status !== "ready") throw new HttpError(409, "Recording is not ready yet");
	if (typeof body.name === "string" && body.name.trim()) project.name = body.name.trim().slice(0, 120);
	if ("folder" in body) project.folder = await validFolder(body.folder);
	if (body.edit && typeof body.edit === "object") project.edit = mergeEdit(project.edit, body.edit, project.duration, project.tracks);
	await saveProject(project);
	return project;
}

async function trashRecording(id) {
	const dir = recDir(id);
	if (!fs.existsSync(dir)) throw new HttpError(404, "Recording not found");
	const project = await loadProject(id).catch(() => null);
	if (project?.share || project?.rawShare) {
		if (!shareConfig.enabled) throw new HttpError(409, "This recording has a share link, but sharing is not set up on this Mac, so the link cannot be removed.");
		try {
			if (project.share) await unpublish({ config: shareConfig, share: project.share });
			if (project.rawShare) await unpublishRaw({ config: shareConfig, share: project.rawShare });
		} catch (err) {
			throw new HttpError(502, `Could not take the share link down, so nothing was deleted. Check your internet and try again. (${err.message})`);
		}
	}
	const trash = path.join(os.homedir(), ".Trash");
	let target = path.join(trash, `Voyage Loom ${id}`);
	let i = 2;
	while (fs.existsSync(target)) target = path.join(trash, `Voyage Loom ${id} ${i++}`);
	await fsp.rename(dir, target);
}

// ---------- export ----------

function safeFileName(name) {
	return (
		name
			.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 100) || "Voyage Loom recording"
	);
}

function freeExportPath(name, folderName) {
	const base = safeFileName(name);
	const dir = folderName ? path.join(EXP_DIR, safeFileName(folderName)) : EXP_DIR;
	let file = path.join(dir, `${base}.mp4`);
	let i = 2;
	while (fs.existsSync(file)) file = path.join(dir, `${base} ${i++}.mp4`);
	return file;
}

function startExport(project) {
	for (const job of jobs.values()) {
		if (job.recording === project.id && job.status === "running") return job;
	}
	const job = {
		id: `job_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
		recording: project.id,
		status: "running",
		progress: 0,
		startedAt: Date.now(),
	};
	jobs.set(job.id, job);
	runExport(project, job).catch((err) => {
		job.status = "failed";
		job.error = err.message || String(err);
	});
	return job;
}

async function runExport(project, job) {
	const dir = recDir(project.id);
	const cacheDir = path.join(dir, ".cache");
	await fsp.mkdir(cacheDir, { recursive: true });
	await fsp.mkdir(EXP_DIR, { recursive: true });
	const folderName = (await loadFolders()).find((f) => f.id === project.folder)?.name;
	const outFile = freeExportPath(project.name, folderName);
	await fsp.mkdir(path.dirname(outFile), { recursive: true });
	const partFile = path.join(cacheDir, "export.part.mp4");
	const plan = planExport({ project, dir, cacheDir, outFile: partFile, encoder: videoEncoder });

	for (const args of plan.prep) {
		const r = await runFfmpeg(args);
		if (r.code !== 0) throw new Error(`Could not prepare the export.\n${r.stderr.slice(-600)}`);
	}
	const result = await runFfmpeg(plan.args, (text) => {
		const m = [...text.matchAll(/out_time_(?:us|ms)=(\d+)/g)].pop();
		if (m) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / plan.duration);
	});
	if (result.code !== 0) {
		await fsp.rm(partFile, { force: true });
		throw new Error(`The export failed.\n${result.stderr.slice(-800)}`);
	}
	await fsp.rename(partFile, outFile);
	await fsp.rm(cacheDir, { recursive: true, force: true });

	const fresh = await loadProject(project.id);
	fresh.lastExport = {
		file: outFile,
		name: path.basename(outFile),
		at: new Date().toISOString(),
		duration: plan.duration,
		width: plan.width,
		height: plan.height,
		fps: plan.fps,
	};
	await saveProject(fresh);
	job.progress = 1;
	job.status = "done";
	job.file = outFile;
	job.name = path.basename(outFile);
	job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10;
}

// ---------- share links ----------

function startShare(project) {
	for (const job of jobs.values()) {
		if (job.recording === project.id && job.kind === "share" && job.status === "running") return job;
	}
	const job = {
		id: `job_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
		kind: "share",
		recording: project.id,
		status: "running",
		progress: 0,
		startedAt: Date.now(),
	};
	jobs.set(job.id, job);
	runShare(project, job).catch((err) => {
		job.status = "failed";
		job.error = err.message || String(err);
	});
	return job;
}

// What a shared video is called, by its height.
const shareLabel = (height) => (height >= 1900 ? "4K" : height >= 1400 ? "1440p" : height >= 1000 ? "1080p" : `${height}p`);

// Re-encodes the export into something that streams smoothly over the internet.
// x264 with a quality target and a firm ceiling: screen content comes out very small,
// and busy camera shots can never exceed what a normal connection carries.
async function makeStreamCopy(source, out, { maxWidth, maxHeight, fps, crf, maxKbps }) {
	const scale = `scale=w='min(iw,${maxWidth})':h='min(ih,${maxHeight})':force_original_aspect_ratio=decrease:force_divisible_by=2`;
	const result = await runFfmpeg([
		"-y", "-hide_banner", "-loglevel", "error", "-i", source,
		"-vf", `${scale},fps=${fps}`,
		"-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-crf", String(crf),
		"-maxrate", `${maxKbps}k`, "-bufsize", `${maxKbps * 2}k`, "-g", String(fps * 2), "-pix_fmt", "yuv420p",
		"-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out,
	]);
	if (result.code !== 0) throw new Error(`Could not prepare the video for sharing.\n${result.stderr.slice(-500)}`);
	const info = await probe(out);
	return { file: out, width: info.video.width, height: info.video.height };
}

async function runShare(project, job) {
	const exportFile = project.lastExport?.file;
	if (!exportFile || !fs.existsSync(exportFile)) throw new Error("Export the video first, then share it.");
	const dir = recDir(project.id);
	const work = path.join(dir, ".share");
	await fsp.mkdir(work, { recursive: true });
	try {
		const info = await probe(exportFile);
		const { width, height } = info.video;
		const fps = project.lastExport.fps === 60 ? 60 : 30;
		job.stage = "Preparing smooth versions";

		// Lightest first. 720p is the safety net for slow connections, 1080p is what most
		// viewers get, and the full-size one is there for anyone who picks it.
		const versions = [];
		const add = (version) => {
			if (!versions.some((x) => x.label === shareLabel(version.height))) versions.push({ label: shareLabel(version.height), ...version });
		};
		add(await makeStreamCopy(exportFile, path.join(work, "720.mp4"), { maxWidth: 1280, maxHeight: 720, fps: 30, crf: 25, maxKbps: 1500 }));
		job.progress = 0.05;
		if (height > 720 || width > 1280) {
			add(await makeStreamCopy(exportFile, path.join(work, "1080.mp4"), { maxWidth: 1920, maxHeight: 1080, fps: 30, crf: 23, maxKbps: 3500 }));
			job.progress = 0.1;
		}
		if (width > 1920 || height > 1080) {
			const ceiling = Math.max(6000, Math.round(((width * height) / (3840 * 2160)) * 14000 * (fps === 60 ? 1.25 : 1)));
			add(await makeStreamCopy(exportFile, path.join(work, "sharp.mp4"), { maxWidth: width, maxHeight: height, fps, crf: 21, maxKbps: ceiling }));
		}
		job.progress = 0.15;
		job.stage = "Uploading";

		const posterFile = path.join(work, "poster.jpg");
		await runFfmpeg([
			"-y", "-hide_banner", "-loglevel", "error",
			"-ss", String(Math.min(1, (project.lastExport.duration || 2) / 2)),
			"-i", exportFile, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", posterFile,
		]);
		const share = await publish({
			config: shareConfig,
			project,
			versions,
			posterFile,
			backgroundFile: backgroundFile(project.id),
			page: cleanPage(project.sharePage, project.name),
			onProgress: (p) => {
				job.progress = 0.15 + p * 0.85;
			},
		});
		const fresh = await loadProject(project.id);
		fresh.share = { ...share, exportAt: fresh.lastExport?.at || null, title: fresh.name };
		await saveProject(fresh);
		job.progress = 1;
		job.status = "done";
		job.url = share.url;
		job.versions = share.sources.map((x) => `${x.label} (${Math.round(x.bytes / 1e5) / 10} MB)`);
		job.megabytes = Math.round(share.bytes / 1e5) / 10;
		job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10;
	} finally {
		await fsp.rm(work, { recursive: true, force: true });
	}
}

// The picture behind a client page, kept next to the recording until it is uploaded.
function backgroundFile(id) {
	const dir = recDir(id);
	return ["share-bg.jpg", "share-bg.png"].map((name) => path.join(dir, name)).find((file) => fs.existsSync(file)) || null;
}

async function saveBackground(id, req) {
	const type = String(req.headers["content-type"] || "");
	const ext = type.includes("png") ? "png" : type.includes("jpeg") || type.includes("jpg") ? "jpg" : null;
	if (!ext) throw new HttpError(415, "Use a JPG or PNG picture.");
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 12 * 1024 * 1024) throw new HttpError(413, "That picture is larger than 12 MB. Use a smaller one.");
		chunks.push(chunk);
	}
	const dir = recDir(id);
	await fsp.rm(path.join(dir, "share-bg.jpg"), { force: true });
	await fsp.rm(path.join(dir, "share-bg.png"), { force: true });
	await fsp.writeFile(path.join(dir, `share-bg.${ext}`), Buffer.concat(chunks));
	return `share-bg.${ext}`;
}

// Saves the page settings; if the video is already shared, the live page changes right away.
async function savePage(id, body) {
	const project = await loadProject(id);
	project.sharePage = cleanPage(body.page, project.name);
	if (project.share) {
		project.share = await updatePage({ config: shareConfig, project, page: project.sharePage, backgroundFile: backgroundFile(id) });
	}
	await saveProject(project);
	return project;
}

// ---------- raw hand-over ----------

function runTool(command, args, options = {}) {
	return new Promise((resolve) => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => {
			stdout = (stdout + d.toString()).slice(-200000);
		});
		child.stderr.on("data", (d) => {
			stderr = (stderr + d.toString()).slice(-20000);
		});
		child.on("error", (err) => resolve({ code: -1, stdout, stderr: String(err) }));
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

const TRACK_NOTES = { screen: "screen recording", camera: "camera", mic: "microphone", system: "computer sound" };

function startRawShare(project, note) {
	for (const job of jobs.values()) {
		if (job.recording === project.id && job.kind === "raw" && job.status === "running") return job;
	}
	const job = { id: `job_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: "raw", recording: project.id, status: "running", progress: 0, startedAt: Date.now(), stage: "Packing the recording" };
	jobs.set(job.id, job);
	runRawShare(project, job, note).catch((err) => {
		job.status = "failed";
		job.error = err.message || String(err);
	});
	return job;
}

// Light copies of every track, plus the timeline pictures, for the online editor.
// Sizes in the project stay the original ones, so the edit means the same thing everywhere.
async function makeEditorFiles(project, dir, work, job) {
	const out = path.join(work, "editor");
	await fsp.mkdir(out, { recursive: true });
	const files = [];
	const tracks = {};
	const entries = Object.entries(project.tracks);
	for (const [index, [key, track]] of entries.entries()) {
		const source = path.join(dir, track.file);
		const isVideo = key === "screen" || key === "camera";
		const name = isVideo ? `${key}.mp4` : `${key}.m4a`;
		const target = path.join(out, name);
		const [maxWidth, maxHeight, maxKbps] = key === "screen" ? [1920, 1080, 3500] : [1280, 1280, 1800];
		const result = await runFfmpeg(
			isVideo
				? [
						"-y", "-hide_banner", "-loglevel", "error", "-i", source, "-an",
						"-vf", `scale=w='min(iw,${maxWidth})':h='min(ih,${maxHeight})':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30`,
						"-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-crf", "24",
						"-maxrate", `${maxKbps}k`, "-bufsize", `${maxKbps * 2}k`, "-g", "30", "-pix_fmt", "yuv420p",
						"-movflags", "+faststart", target,
					]
				: ["-y", "-hide_banner", "-loglevel", "error", "-i", source, "-vn", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", target],
		);
		if (result.code !== 0) throw new Error(`Could not prepare the ${TRACK_NOTES[key] || key} for the online editor.\n${result.stderr.slice(-400)}`);
		files.push({ name, file: target });
		tracks[key] = { ...track, file: name };
		job.progress = 0.02 + ((index + 1) / entries.length) * 0.1;
	}
	await makeFilmstrip(project.id).catch(() => {});
	await makeWaveform(project.id).catch(() => {});
	for (const name of ["filmstrip.jpg", "wave.png"]) {
		if (fs.existsSync(path.join(dir, name))) files.push({ name, file: path.join(dir, name) });
	}
	return { files, project: { name: project.name, duration: project.duration, tracks, edit: project.edit } };
}

async function runRawShare(project, job, note) {
	const dir = recDir(project.id);
	const work = path.join(dir, ".share-raw");
	await fsp.rm(work, { recursive: true, force: true });
	await fsp.mkdir(work, { recursive: true });
	try {
		// What travels: the tracks, the edit, and a thumbnail. No local paths, no links.
		const portable = {
			voyageLoom: 1,
			name: project.name,
			createdAt: project.createdAt,
			duration: project.duration,
			tracks: project.tracks,
			edit: project.edit,
		};
		await fsp.writeFile(path.join(work, "project.json"), JSON.stringify(portable, null, "\t"));
		const names = [...Object.values(project.tracks).map((t) => t.file), project.thumb].filter(Boolean);
		const files = [];
		for (const [key, track] of Object.entries(project.tracks)) {
			files.push({ name: track.file, what: TRACK_NOTES[key] || key, bytes: (await fsp.stat(path.join(dir, track.file))).size });
		}
		files.push({ name: "project.json", what: "the edit, for Voyage Loom", bytes: (await fsp.stat(path.join(work, "project.json"))).size });
		const zipFile = path.join(work, "raw.zip");
		// -0: no compression (video does not shrink), -j: no folders inside.
		const zipped = await runTool("/usr/bin/zip", ["-0", "-j", "-q", zipFile, path.join(work, "project.json"), ...names.map((n) => path.join(dir, n))]);
		if (zipped.code !== 0) throw new Error(`Could not pack the recording.\n${zipped.stderr.slice(-300)}`);
		job.stage = "Preparing the online editor";
		const editor = await makeEditorFiles(project, dir, work, job);
		job.progress = 0.12;
		job.stage = "Uploading";
		const share = await publishRaw({
			config: shareConfig,
			project,
			zipFile,
			files,
			note,
			editor,
			onProgress: (p) => {
				job.progress = 0.12 + p * 0.88;
			},
		});
		const fresh = await loadProject(project.id);
		fresh.rawShare = share;
		await saveProject(fresh);
		job.progress = 1;
		job.status = "done";
		job.url = share.editUrl || share.url;
		job.megabytes = Math.round(share.bytes / 1e5) / 10;
	} finally {
		await fsp.rm(work, { recursive: true, force: true });
	}
}

// ---------- import a raw recording ----------

const IMPORT_FILE = /^(?:(?:screen|camera)\.(?:mp4|webm)|(?:mic|system)\.(?:webm|m4a)|project\.json|thumb\.jpg)$/;

async function importZip(zipFile) {
	const listing = await runTool("/usr/bin/unzip", ["-Z1", zipFile]);
	if (listing.code !== 0) throw new HttpError(422, "That file is not a Voyage Loom recording package.");
	const names = listing.stdout.split("\n").map((n) => n.trim()).filter(Boolean);
	const wanted = names.filter((n) => IMPORT_FILE.test(n));
	if (!wanted.includes("project.json") || !wanted.some((n) => /^(screen|camera)\./.test(n))) {
		throw new HttpError(422, "That file is not a Voyage Loom recording package.");
	}
	const id = newId();
	const dir = path.join(REC_DIR, id);
	await fsp.mkdir(dir, { recursive: true });
	try {
		// Only the expected file names are taken out, flat, so nothing can land outside this folder.
		const unzipped = await runTool("/usr/bin/unzip", ["-j", "-o", "-q", zipFile, ...wanted, "-d", dir]);
		if (unzipped.code !== 0) throw new HttpError(422, "The package could not be opened.");
		const source = JSON.parse(await fsp.readFile(path.join(dir, "project.json"), "utf8"));
		const tracks = {};
		for (const key of TRACKS) {
			const file = source.tracks?.[key]?.file;
			if (typeof file !== "string" || !IMPORT_FILE.test(file) || !file.startsWith(`${key}.`) || !fs.existsSync(path.join(dir, file))) continue;
			const info = await probe(path.join(dir, file));
			const isVideo = key === "screen" || key === "camera";
			if (isVideo ? !info.video : !info.audio) continue;
			tracks[key] = {
				file,
				duration: info.duration,
				offset: Math.max(0, Math.min(5, Number(source.tracks[key].offset) || 0)),
				...(isVideo ? { width: info.video.width, height: info.video.height, codec: info.video.codec } : { codec: info.audio.codec }),
			};
		}
		if (!tracks.screen && !tracks.camera) throw new HttpError(422, "The package has no video in it.");
		const duration = Math.floor(Math.max(...Object.values(tracks).map((t) => t.duration + t.offset)) * FPS) / FPS;
		const base = defaultEdit(tracks, duration, [], source.edit?.bubble && typeof source.edit.bubble === "object" ? source.edit.bubble : {});
		const edit = source.edit && typeof source.edit === "object" ? mergeEdit(base, source.edit, duration, tracks) : base;
		if (!fs.existsSync(path.join(dir, "thumb.jpg"))) {
			const from = tracks.screen || tracks.camera;
			await runFfmpeg(["-y", "-hide_banner", "-loglevel", "error", "-ss", String(Math.min(1, duration / 2)), "-i", path.join(dir, from.file), "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", path.join(dir, "thumb.jpg")]);
		}
		const project = {
			version: 1,
			id,
			name: `${String(source.name || "Imported recording").slice(0, 110)} (imported)`,
			createdAt: new Date().toISOString(),
			folder: null,
			status: "ready",
			tracks,
			duration,
			thumb: fs.existsSync(path.join(dir, "thumb.jpg")) ? "thumb.jpg" : null,
			edit,
			imported: true,
		};
		await saveProject(project);
		makeFilmstrip(id).catch(() => {});
		return project;
	} catch (err) {
		await fsp.rm(dir, { recursive: true, force: true });
		throw err;
	}
}

async function importFromStream(stream) {
	const tmp = path.join(REC_DIR, `.import-${Date.now().toString(36)}.zip`);
	try {
		await pipeline(stream, fs.createWriteStream(tmp));
		return await importZip(tmp);
	} finally {
		await fsp.rm(tmp, { force: true });
	}
}

// Takes a raw share link, asks its site where the package is, and imports it.
async function importFromLink(link) {
	let url;
	try {
		url = new URL(String(link).trim());
	} catch {
		throw new HttpError(400, "Paste the full link, starting with https://");
	}
	const slug = /^\/[ve]\/([a-z0-9]{16,40})\/?$/.exec(url.pathname)?.[1];
	if (url.protocol !== "https:" || !slug) throw new HttpError(400, "That does not look like a Voyage Loom share link.");
	const lookup = await fetch(`${url.origin}/api/meta?slug=${slug}`).catch(() => null);
	const meta = lookup?.ok ? await lookup.json().catch(() => null) : null;
	if (!meta?.zip) throw new HttpError(404, "That link is not a raw recording, or it is no longer shared.");
	const zipUrl = new URL(meta.zip);
	if (zipUrl.protocol !== "https:" || !zipUrl.hostname.endsWith(".public.blob.vercel-storage.com")) {
		throw new HttpError(400, "That link points somewhere unexpected, so it was not imported.");
	}
	const download = await fetch(zipUrl);
	if (!download.ok || !download.body) throw new HttpError(502, "The package could not be downloaded. Try again.");
	const { Readable } = await import("node:stream");
	return importFromStream(Readable.fromWeb(download.body));
}

async function stopSharing(id) {
	const project = await loadProject(id);
	if (!project.share) return project;
	await unpublish({ config: shareConfig, share: project.share });
	delete project.share;
	await saveProject(project);
	return project;
}

// ---------- http ----------

function sendJson(res, status, data) {
	const body = JSON.stringify(data);
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(body),
		"Cache-Control": "no-store",
	});
	res.end(body);
}

async function readJson(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 4 * 1024 * 1024) throw new HttpError(413, "Request too large");
		chunks.push(chunk);
	}
	if (!chunks.length) return {};
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new HttpError(400, "Bad JSON");
	}
}

async function sendFile(req, res, file, { download } = {}) {
	const stat = await fsp.stat(file).catch(() => null);
	if (!stat?.isFile()) throw new HttpError(404, "File not found");
	const headers = {
		"Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
		"Accept-Ranges": "bytes",
		"Cache-Control": "no-cache",
	};
	if (download) {
		headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;
	}
	const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
	if (range && (range[1] || range[2])) {
		let start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
		let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
		end = Math.min(end, stat.size - 1);
		if (start > end || start >= stat.size) {
			res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
			return res.end();
		}
		res.writeHead(206, {
			...headers,
			"Content-Range": `bytes ${start}-${end}/${stat.size}`,
			"Content-Length": end - start + 1,
		});
		if (req.method === "HEAD") return res.end();
		return pipeline(fs.createReadStream(file, { start, end }), res).catch(() => {});
	}
	res.writeHead(200, { ...headers, "Content-Length": stat.size });
	if (req.method === "HEAD") return res.end();
	return pipeline(fs.createReadStream(file), res).catch(() => {});
}

async function route(req, res) {
	const url = new URL(req.url, `http://${req.headers.host}`);
	const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
	const method = req.method;

	if (parts[0] === "api") {
		if (parts[1] === "health") return sendJson(res, 200, { ok: true, app: "voyage-loom" });
		// Every open Voyage Loom window holds this connection, so the Mac app can tell
		// whether a window is already open before it opens another one.
		if (parts[1] === "presence") {
			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
			res.write(": hello\n\n");
			windowsOpen.add(res);
			const beat = setInterval(() => res.write(": beat\n\n"), 25000);
			req.on("close", () => {
				clearInterval(beat);
				windowsOpen.delete(res);
			});
			return;
		}
		if (parts[1] === "windows") return sendJson(res, 200, { open: windowsOpen.size });
		if (parts[1] === "info") {
			return sendJson(res, 200, {
				dataDir: DATA_DIR,
				recordings: REC_DIR,
				exports: EXP_DIR,
				encoder: videoEncoder,
				nativeCapture: nativeCaptureAvailable(),
				shareEnabled: shareConfig.enabled,
			});
		}
		if (parts[1] === "permissions" && method === "GET") {
			return sendJson(res, 200, {
				runner: process.env.VOYAGE_LOOM_RUNNER || "Terminal",
				screen: await screenAccess(false),
				share: { enabled: shareConfig.enabled, site: shareConfig.enabled ? new URL(shareConfig.url).host : null },
			});
		}
		if (parts[1] === "permissions" && parts[2] === "screen" && method === "POST") {
			const result = await screenAccess(true);
			if (!result.granted) {
				spawn("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"], { stdio: "ignore" }).unref();
			}
			return sendJson(res, 200, result);
		}
		if (parts[1] === "open-screen-settings" && method === "POST") {
			spawn("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"], { stdio: "ignore" }).unref();
			return sendJson(res, 200, { ok: true });
		}
		if (parts[1] === "jobs" && parts[2] && method === "GET") {
			const job = jobs.get(parts[2]);
			if (!job) throw new HttpError(404, "Export not found");
			return sendJson(res, 200, job);
		}
		if (parts[1] === "open-folder" && method === "POST") {
			const body = await readJson(req);
			const target = body.which === "exports" ? EXP_DIR : REC_DIR;
			spawn("open", [target], { stdio: "ignore" }).unref();
			return sendJson(res, 200, { ok: true });
		}
		if (parts[1] === "folders") {
			const id = parts[2];
			if (!id && method === "GET") {
				const recordings = (await listProjects()).filter((r) => r.status === "ready");
				const folders = (await loadFolders()).map((f) => ({ ...f, count: recordings.filter((r) => r.folder === f.id).length }));
				return sendJson(res, 200, { folders, total: recordings.length });
			}
			if (!id && method === "POST") return sendJson(res, 201, await createFolder(await readJson(req)));
			if (id && method === "PUT") return sendJson(res, 200, await renameFolder(id, await readJson(req)));
			if (id && method === "DELETE") {
				await removeFolder(id);
				return sendJson(res, 200, { ok: true });
			}
			throw new HttpError(404, "Not found");
		}
		if (parts[1] === "import" && method === "POST") {
			if (parts[2] === "link") {
				const body = await readJson(req);
				return sendJson(res, 201, summary(await importFromLink(body.url)));
			}
			if (parts[2] === "zip") return sendJson(res, 201, summary(await importFromStream(req)));
			throw new HttpError(404, "Not found");
		}
		if (parts[1] === "recordings") {
			const id = parts[2];
			const action = parts[3];
			if (!id) {
				if (method === "GET") return sendJson(res, 200, { recordings: await listProjects() });
				if (method === "POST") {
					const project = await createRecording(await readJson(req));
					return sendJson(res, 201, { id: project.id, name: project.name });
				}
			} else if (!action) {
				if (method === "GET") return sendJson(res, 200, await loadProject(id));
				if (method === "PUT") return sendJson(res, 200, await updateProject(id, await readJson(req)));
				if (method === "DELETE") {
					await trashRecording(id);
					return sendJson(res, 200, { ok: true });
				}
			} else if (action === "chunk" && method === "PUT") {
				const seq = Number(url.searchParams.get("seq"));
				if (!Number.isInteger(seq) || seq < 0) throw new HttpError(400, "Bad chunk number");
				await appendChunk(id, parts[4], seq, req);
				return sendJson(res, 200, { ok: true });
			} else if (action === "capture" && method === "POST") {
				const project = await loadProject(id);
				if (project.status !== "recording") throw new HttpError(409, "This recording is not in progress");
				if (parts[4] === "start") return sendJson(res, 200, await startCapture(id, await readJson(req)));
				if (parts[4] === "pause" || parts[4] === "resume") return sendJson(res, 200, { ok: tellCapture(id, parts[4]) });
				if (parts[4] === "stop") {
					await stopCapture(id);
					return sendJson(res, 200, { ok: true });
				}
				throw new HttpError(404, "Not found");
			} else if (action === "finalize" && method === "POST") {
				return sendJson(res, 200, await finalizeRecording(id, await readJson(req)));
			} else if (action === "export" && method === "POST") {
				const project = await loadProject(id);
				if (project.status !== "ready") throw new HttpError(409, "Recording is not ready yet");
				if (!outputTimeline(project.edit.segments).kept.length) {
					throw new HttpError(422, "Every part is cut, so there is nothing to export.");
				}
				return sendJson(res, 202, startExport(project));
			} else if (action === "share-raw" && parts[4] === "edit" && method === "GET") {
				// What the other editor last saved online, if it is newer than what was already seen here.
				const project = await loadProject(id);
				const remote = project.rawShare ? await readRemoteEdit({ share: project.rawShare }) : null;
				const seen = project.rawShare?.seenAt || project.rawShare?.at || "";
				if (!remote || remote.savedAt <= seen) return sendJson(res, 200, { remote: null });
				return sendJson(res, 200, {
					remote: {
						savedAt: remote.savedAt,
						by: String(remote.by || "").slice(0, 60),
						edit: strictEdit(project.edit, remote.edit, project.duration, project.tracks),
					},
				});
			} else if (action === "share-raw" && parts[4] === "seen" && method === "POST") {
				const project = await loadProject(id);
				const body = await readJson(req);
				if (project.rawShare && typeof body.savedAt === "string" && !Number.isNaN(Date.parse(body.savedAt))) {
					project.rawShare.seenAt = body.savedAt;
					await saveProject(project);
				}
				return sendJson(res, 200, { ok: true });
			} else if (action === "share-raw") {
				if (!shareConfig.enabled) throw new HttpError(501, "Share links are not set up on this Mac yet.");
				const project = await loadProject(id);
				if (method === "POST") {
					if (project.status !== "ready") throw new HttpError(409, "Recording is not ready yet");
					const body = await readJson(req);
					return sendJson(res, 202, startRawShare(project, body.note));
				}
				if (method === "DELETE") {
					if (project.rawShare) {
						try {
							await unpublishRaw({ config: shareConfig, share: project.rawShare });
						} catch (err) {
							throw new HttpError(502, `Could not take the link down. Check your internet and try again. (${err.message})`);
						}
						delete project.rawShare;
						await saveProject(project);
					}
					return sendJson(res, 200, { ok: true });
				}
				throw new HttpError(405, "Method not allowed");
			} else if (action === "share" && parts[4] === "page" && method === "PUT") {
				if (!shareConfig.enabled) throw new HttpError(501, "Share links are not set up on this Mac yet.");
				try {
					return sendJson(res, 200, await savePage(id, await readJson(req)));
				} catch (err) {
					if (err instanceof HttpError) throw err;
					throw new HttpError(502, `The page could not be updated. Check your internet and try again. (${err.message})`);
				}
			} else if (action === "share" && parts[4] === "background") {
				await loadProject(id);
				if (method === "PUT") return sendJson(res, 200, { file: await saveBackground(id, req) });
				if (method === "DELETE") {
					await fsp.rm(path.join(recDir(id), "share-bg.jpg"), { force: true });
					await fsp.rm(path.join(recDir(id), "share-bg.png"), { force: true });
					return sendJson(res, 200, { ok: true });
				}
				throw new HttpError(405, "Method not allowed");
			} else if (action === "share" && parts[4] === "comments") {
				const project = await loadProject(id);
				if (!project.share) return sendJson(res, 200, { comments: [] });
				if (method === "GET") return sendJson(res, 200, { comments: await readComments({ share: project.share }).catch(() => []) });
				if (method === "DELETE" && parts[5]) {
					if (!shareConfig.enabled) throw new HttpError(501, "Share links are not set up on this Mac yet.");
					return sendJson(res, 200, { comments: await deleteComment({ config: shareConfig, share: project.share, commentId: parts[5] }) });
				}
				throw new HttpError(405, "Method not allowed");
			} else if (action === "share") {
				if (!shareConfig.enabled) throw new HttpError(501, "Share links are not set up on this Mac yet.");
				if (method === "POST") {
					const incoming = await readJson(req);
					if (incoming.page && typeof incoming.page === "object") {
						const withPage = await loadProject(id);
						withPage.sharePage = cleanPage(incoming.page, withPage.name);
						await saveProject(withPage);
					}
					const project = await loadProject(id);
					if (project.status !== "ready") throw new HttpError(409, "Recording is not ready yet");
					if (!project.lastExport || !fs.existsSync(project.lastExport.file)) {
						throw new HttpError(422, "Export the video first, then share it.");
					}
					return sendJson(res, 202, startShare(project));
				}
				if (method === "DELETE") {
					try {
						await stopSharing(id);
					} catch (err) {
						if (err instanceof HttpError) throw err;
						throw new HttpError(502, `Could not take the link down. Check your internet and try again. (${err.message})`);
					}
					return sendJson(res, 200, { ok: true });
				}
				throw new HttpError(405, "Method not allowed");
			} else if (action === "reveal" && method === "POST") {
				const project = await loadProject(id);
				const body = await readJson(req);
				const target =
					body.what === "export" && project.lastExport && fs.existsSync(project.lastExport.file)
						? project.lastExport.file
						: path.join(recDir(id), "project.json");
				spawn("open", ["-R", target], { stdio: "ignore" }).unref();
				return sendJson(res, 200, { ok: true });
			}
		}
		throw new HttpError(404, "Not found");
	}

	if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed");

	if (parts[0] === "media" && parts.length === 3) {
		const project = await loadProject(parts[1]);
		const allowed = new Set([
			...Object.values(project.tracks || {}).map((t) => t.file),
			project.thumb,
			"share-bg.jpg",
			"share-bg.png",
		]);
		if (parts[2] === "filmstrip.jpg" && project.status === "ready") {
			await makeFilmstrip(parts[1]);
			return sendFile(req, res, path.join(recDir(parts[1]), "filmstrip.jpg"));
		}
		if (parts[2] === "wave.png" && project.status === "ready") {
			await makeWaveform(parts[1]);
			return sendFile(req, res, path.join(recDir(parts[1]), "wave.png"));
		}
		if (!allowed.has(parts[2])) throw new HttpError(404, "File not found");
		return sendFile(req, res, path.join(recDir(parts[1]), parts[2]));
	}
	if (parts[0] === "exports" && parts.length === 2) {
		const project = await loadProject(parts[1]);
		const file = project.lastExport?.file;
		if (!file || !file.startsWith(EXP_DIR + path.sep)) throw new HttpError(404, "No export yet");
		return sendFile(req, res, file, {
			download: url.searchParams.has("download") ? project.lastExport.name : undefined,
		});
	}
	if (parts[0] === "lib" && parts[1] === "layout.mjs" && parts.length === 2) {
		return sendFile(req, res, path.join(APP_DIR, "lib", "layout.mjs"));
	}
	if (parts[0] === "watch" && parts.length === 2) {
		return sendFile(req, res, path.join(PUBLIC_DIR, "watch.html"));
	}
	const rel = parts.length ? parts.join("/") : "index.html";
	const file = path.join(PUBLIC_DIR, rel);
	if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, "Not found");
	return sendFile(req, res, file);
}

const server = http.createServer(async (req, res) => {
	try {
		// Only pages served by this app, on this Mac, may talk to it.
		if (!ALLOWED_HOSTS.has(req.headers.host || "")) throw new HttpError(403, "Forbidden");
		const origin = req.headers.origin;
		if (origin && !ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ""))) {
			throw new HttpError(403, "Forbidden");
		}
		// Browsers label where a request comes from. Anything started by another site is refused,
		// which also covers a page trying to embed a recording as an image or video.
		if (req.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Forbidden");
		res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
		res.setHeader("X-Content-Type-Options", "nosniff");
		await route(req, res);
	} catch (err) {
		const status = err instanceof HttpError ? err.status : 500;
		if (status === 500) console.error(err);
		if (!res.headersSent) sendJson(res, status, { error: err.message || "Something went wrong", ...(err.extra || {}) });
		else res.destroy();
	}
});

// If the app is shut down mid-recording, close the screen file properly first.
for (const sig of ["SIGTERM", "SIGINT"]) {
	process.on(sig, async () => {
		await Promise.all([...captures.keys()].map((id) => stopCapture(id)));
		process.exit(0);
	});
}

await fsp.mkdir(REC_DIR, { recursive: true });
await fsp.mkdir(EXP_DIR, { recursive: true });
await detectEncoder();
server.listen(PORT, "127.0.0.1", () => {
	console.log(`Voyage Loom is running at http://localhost:${PORT}`);
	console.log(`Recordings: ${REC_DIR}`);
	console.log(`Exports:    ${EXP_DIR}`);
});
