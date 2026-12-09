// Turns a project's edit into ffmpeg commands that produce the final MP4.

import path from "node:path";
import {
	FPS,
	backgroundColors,
	geometry,
	keptRanges,
	layoutIntervals,
	outputTimeline,
} from "./layout.mjs";

const n = (v) => Number(v).toFixed(4);
const hex = (c) => `0x${c.replace("#", "")}`;

// Grey-scale mask of a rounded rectangle (a circle when r = half the size),
// anti-aliased, as an ffmpeg `geq` expression.
function roundedMaskExpr(w, h, r) {
	const cx = n((w - 1) / 2);
	const cy = n((h - 1) / 2);
	const ix = n(w / 2 - r);
	const iy = n(h / 2 - r);
	const qx = `(abs(X-${cx})-${ix})`;
	const qy = `(abs(Y-${cy})-${iy})`;
	const dist = `(hypot(max(${qx},0),max(${qy},0))+min(max(${qx},${qy}),0)-${n(r)})`;
	return `255*clip(0.5-${dist},0,1)`;
}

function envelopeExpr(intervals, fade, total, timeVar) {
	if (!intervals.length) return "0";
	const terms = intervals.map(([a, b]) => {
		const parts = [];
		if (a > 1e-6) parts.push(`clip((${timeVar}-${n(a)})/${n(fade)}+0.5,0,1)`);
		if (b < total - 1e-6)
			parts.push(`clip((${n(b)}-${timeVar})/${n(fade)}+0.5,0,1)`);
		return parts.length ? parts.join("*") : "1";
	});
	return terms.length === 1 ? terms[0] : `min(1,${terms.join("+")})`;
}

function enableExpr(intervals, total) {
	return intervals
		.map(([a, b]) => {
			const from = a > 1e-6 ? `gte(t,${n(a - 0.001)})` : "1";
			const to = b < total - 1e-6 ? `lt(t,${n(b - 0.001)})` : "1";
			return `${from}*${to}`;
		})
		.join("+");
}

export function planExport({ project, dir, cacheDir, outFile, encoder }) {
	const { tracks, edit } = project;
	const g = geometry(edit, tracks);
	const { W, H } = g;
	const tl = outputTimeline(edit.segments);
	const total = tl.duration;
	if (total < 1 / FPS) throw new Error("Nothing left to export: every part is cut.");
	const ranges = keptRanges(tl.kept);
	const fade = Math.min(Math.max(Number(edit.transition) || 0, 0), 1);
	const fps = edit.fps === 60 ? 60 : FPS;
	const hasScreen = !!tracks.screen;
	const hasCamera = !!tracks.camera;
	const camIntervals = hasCamera && hasScreen ? layoutIntervals(tl.kept, "camera") : [];
	const bubIntervals = hasCamera && hasScreen ? layoutIntervals(tl.kept, "bubble") : [];
	const stillLen = n(total + 2);

	const prep = [];
	const inputs = [];
	const filters = [];
	let idx = 0;
	const addInput = (args) => {
		inputs.push(...args);
		return idx++;
	};
	const rawStill = (file, w, h, pixFmt) =>
		addInput([
			"-f", "rawvideo", "-pix_fmt", pixFmt, "-s", `${w}x${h}`,
			"-framerate", String(fps), "-stream_loop", "-1", "-t", stillLen,
			"-i", file,
		]);
	const makeStill = (name, source, pixFmt) => {
		const file = path.join(cacheDir, name);
		prep.push([
			"-y", "-hide_banner", "-loglevel", "error",
			"-f", "lavfi", "-i", source,
			"-frames:v", "1", "-f", "rawvideo", "-pix_fmt", pixFmt, file,
		]);
		return file;
	};
	const mask = (name, w, h, r) =>
		makeStill(
			name,
			`color=c=black:s=${w}x${h}:r=1,format=gray,geq=lum='${roundedMaskExpr(w, h, r)}'`,
			"gray",
		);
	const media = (track) =>
		addInput([
			"-itsoffset", n(track.offset || 0),
			"-i", path.join(dir, track.file),
		]);

	const select = ranges
		.map((r) => `gte(t,${n(r.start - 0.001)})*lt(t,${n(r.end - 0.001)})`)
		.join("+");
	const cutVideo = `fps=${fps}:start_time=0,select='${select}',setpts=N/${fps}/TB`;

	// Background plate.
	const { c0, c1 } = backgroundColors(edit.background);
	const bgSource =
		c0.toLowerCase() === c1.toLowerCase()
			? `color=c=${hex(c0)}:s=${W}x${H}:r=1`
			: `gradients=s=${W}x${H}:c0=${hex(c0)}:c1=${hex(c1)}:x0=0:y0=0:x1=${W}:y1=${H}:nb_colors=2:r=1`;
	const bgIn = rawStill(makeStill("bg.yuv", bgSource, "yuv420p"), W, H, "yuv420p");
	let base = `${bgIn}:v`;

	const screenIn = hasScreen ? media(tracks.screen) : -1;
	const cameraIn = hasCamera ? media(tracks.camera) : -1;

	if (hasScreen) {
		const s = g.screen;
		filters.push(
			`[${screenIn}:v]${cutVideo},scale=${s.w}:${s.h}:flags=lanczos,format=yuv420p[scr]`,
		);
		if (s.r > 0) {
			const m = rawStill(mask("screen-mask.gray", s.w, s.h, s.r), s.w, s.h, "gray");
			filters.push(`[scr][${m}:v]alphamerge[scra]`);
			filters.push(`[${base}][scra]overlay=${s.x}:${s.y}:format=auto[b1]`);
		} else {
			filters.push(`[${base}][scr]overlay=${s.x}:${s.y}[b1]`);
		}
		base = "b1";
	}

	if (hasCamera) {
		const flip = edit.bubble.mirror ? ",hflip" : "";
		const wantBubble = hasScreen && bubIntervals.length > 0;
		const wantFull = !hasScreen || camIntervals.length > 0;
		const fullCover = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H},format=yuv420p`;
		const outs = [];
		if (wantBubble) outs.push("[cb]");
		if (wantFull) outs.push("[cf]");
		if (outs.length) {
			filters.push(
				`[${cameraIn}:v]${cutVideo}${flip}${outs.length > 1 ? `,split=2${outs.join("")}` : outs[0]}`,
			);
		}
		if (wantBubble) {
			const b = g.bubble;
			const m = rawStill(mask("bubble-mask.gray", b.size, b.size, b.r), b.size, b.size, "gray");
			filters.push(
				`[cb]crop='min(iw,ih)':'min(iw,ih)',scale=${b.size}:${b.size}:flags=bicubic,format=yuv420p[bub]`,
			);
			const always = bubIntervals.length === 1 && bubIntervals[0][0] <= 1e-6 && bubIntervals[0][1] >= total - 1e-6;
			if (fade > 0 && !always) {
				filters.push(
					`color=c=black:s=16x16:r=${fps}:d=${stillLen},format=gray,geq=lum='255*${envelopeExpr(bubIntervals, fade, total, "T")}',scale=${b.size}:${b.size}:flags=neighbor[be]`,
				);
				filters.push(`[${m}:v][be]blend=all_mode=multiply[bm]`);
				filters.push(`[bub][bm]alphamerge[buba]`);
				filters.push(`[${base}][buba]overlay=${b.x}:${b.y}:format=auto[b2]`);
			} else {
				filters.push(`[bub][${m}:v]alphamerge[buba]`);
				const en = always ? "" : `:enable='${enableExpr(bubIntervals, total)}'`;
				filters.push(`[${base}][buba]overlay=${b.x}:${b.y}:format=auto${en}[b2]`);
			}
			base = "b2";
		}
		if (wantFull) {
			filters.push(`[cf]${fullCover}[cff]`);
			if (!hasScreen) {
				filters.push(`[${base}][cff]overlay=0:0[b3]`);
			} else if (fade > 0) {
				filters.push(
					`color=c=black:s=16x16:r=${fps}:d=${stillLen},format=gray,geq=lum='255*${envelopeExpr(camIntervals, fade, total, "T")}',scale=${W}:${H}:flags=neighbor[ce]`,
				);
				filters.push(`[cff][ce]alphamerge[cfa]`);
				filters.push(`[${base}][cfa]overlay=0:0:format=auto[b3]`);
			} else {
				filters.push(
					`[${base}][cff]overlay=0:0:enable='${enableExpr(camIntervals, total)}'[b3]`,
				);
			}
			base = "b3";
		}
	}
	filters.push(`[${base}]format=yuv420p[vout]`);

	// Audio: microphone plus system audio, cut at the same points as the video.
	const audioLabels = [];
	const addAudio = (track, volume, label) => {
		const i = media(track);
		filters.push(
			`[${i}:a]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${n(volume)}[${label}]`,
		);
		audioLabels.push(label);
	};
	if (tracks.mic) addAudio(tracks.mic, edit.audio?.mic ?? 1, "amic");
	if (tracks.system) addAudio(tracks.system, edit.audio?.system ?? 1, "asys");
	let hasAudio = audioLabels.length > 0;
	if (hasAudio) {
		let mixed = audioLabels[0];
		if (audioLabels.length > 1) {
			filters.push(
				`${audioLabels.map((l) => `[${l}]`).join("")}amix=inputs=${audioLabels.length}:normalize=0:duration=longest[amix]`,
			);
			mixed = "amix";
		}
		if (ranges.length === 1) {
			filters.push(
				`[${mixed}]atrim=start=${n(ranges[0].start)}:end=${n(ranges[0].end)},asetpts=PTS-STARTPTS[aout]`,
			);
		} else {
			filters.push(
				`[${mixed}]asplit=${ranges.length}${ranges.map((_, i) => `[as${i}]`).join("")}`,
			);
			ranges.forEach((r, i) => {
				filters.push(
					`[as${i}]atrim=start=${n(r.start)}:end=${n(r.end)},asetpts=PTS-STARTPTS[at${i}]`,
				);
			});
			filters.push(
				`${ranges.map((_, i) => `[at${i}]`).join("")}concat=n=${ranges.length}:v=0:a=1[aout]`,
			);
		}
	}

	// About 10 Mbps for 1080p at 30 fps, scaled by picture size, frame rate and the quality choice.
	const megabits = Math.max(
		6,
		Math.round(((W * H) / (1920 * 1080)) * 10 * (fps === 60 ? 1.4 : 1) * (edit.quality === "high" ? 1.6 : 1)),
	);
	const videoCodec =
		encoder === "h264_videotoolbox"
			? ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-b:v", `${megabits}M`, "-allow_sw", "1"]
			: ["-c:v", "libx264", "-preset", "veryfast", "-crf", edit.quality === "high" ? "16" : "19"];

	const args = [
		"-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1",
		...inputs,
		"-filter_complex", filters.join(";"),
		"-map", "[vout]",
		...(hasAudio ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"] : ["-an"]),
		...videoCodec,
		"-r", String(fps), "-pix_fmt", "yuv420p",
		"-t", n(total),
		"-movflags", "+faststart",
		outFile,
	];
	return { prep, args, duration: total, width: W, height: H, fps, megabits };
}
