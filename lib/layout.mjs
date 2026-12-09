// Shared by the browser editor (live preview) and the server (MP4 export),
// so both place the screen, the camera bubble and the full-screen camera
// in exactly the same spot at exactly the same time.

export const FPS = 30;
export const MIN_SEGMENT = 0.3;

export const LAYOUTS = {
	bubble: { label: "Screen + me", hint: "Screen with your camera bubble" },
	camera: { label: "Me full screen", hint: "Your camera fills the frame" },
	screen: { label: "Screen only", hint: "Hide the camera" },
};

// "none" means no background at all: the video fills the whole frame.
export const BACKGROUNDS = {
	none: { label: "None", c0: "#000000", c1: "#000000" },
	midnight: { label: "Midnight", c0: "#0a0d1a", c1: "#1b2140" },
	ember: { label: "Ember", c0: "#160b08", c1: "#4a1f10" },
	forest: { label: "Forest", c0: "#07130f", c1: "#143a2c" },
	dusk: { label: "Dusk", c0: "#140a1f", c1: "#3b1d4f" },
	slate: { label: "Slate", c0: "#111318", c1: "#2a2f3a" },
	black: { label: "Black", c0: "#000000", c1: "#000000" },
	paper: { label: "Paper", c0: "#f3efe7", c1: "#d9d2c3" },
};

export const SHAPES = {
	circle: { label: "Circle", radius: 0.5 },
	rounded: { label: "Rounded", radius: 0.2 },
	square: { label: "Square", radius: 0.07 },
};

export const OUTPUTS = {
	"1080p": { label: "1080p (16:9)", width: 1920, height: 1080 },
	"1440p": { label: "1440p (16:9)", width: 2560, height: 1440 },
	"4k": { label: "4K (16:9)", width: 3840, height: 2160 },
	vertical: { label: "Vertical 1080 x 1920", width: 1080, height: 1920 },
	square: { label: "Square 1080", width: 1080, height: 1080 },
};

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const snap = (t) => Math.round(t * FPS) / FPS;
export const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export function baseLayout(tracks) {
	if (tracks.screen && tracks.camera) return "bubble";
	return tracks.camera ? "camera" : "screen";
}

export function allowedLayouts(tracks) {
	if (tracks.screen && tracks.camera) return ["bubble", "camera", "screen"];
	return [baseLayout(tracks)];
}

export function defaultEdit(tracks, duration, markers = [], bubble = {}) {
	const base = baseLayout(tracks);
	const allowed = allowedLayouts(tracks);
	const points = [{ t: 0, layout: base }];
	for (const m of [...markers].sort((a, b) => a.t - b.t)) {
		if (!allowed.includes(m.layout)) continue;
		const t = snap(clamp(m.t, 0, duration));
		const last = points[points.length - 1];
		if (t - last.t < MIN_SEGMENT) last.layout = m.layout;
		else if (duration - t >= MIN_SEGMENT && last.layout !== m.layout)
			points.push({ t, layout: m.layout });
	}
	const segments = points.map((p, i) => ({
		start: p.t,
		end: i + 1 < points.length ? points[i + 1].t : duration,
		layout: p.layout,
		deleted: false,
	}));
	const edit = {
		segments,
		// What was chosen on the New recording screen carries straight into the edit.
		bubble: {
			corner: ["tl", "tr", "bl", "br"].includes(bubble.corner) ? bubble.corner : "br",
			pos:
				bubble.pos && Number.isFinite(bubble.pos.x) && Number.isFinite(bubble.pos.y)
					? { x: clamp(bubble.pos.x), y: clamp(bubble.pos.y) }
					: null,
			size: Number.isFinite(bubble.size) ? clamp(bubble.size, 0.12, 0.6) : 0.24,
			shape: SHAPES[bubble.shape] ? bubble.shape : "circle",
			mirror: !!bubble.mirror,
		},
		// No background and a frame shaped like the screen: the recording fills the whole video.
		background: { preset: "none", padding: 0.045, radius: 0.02 },
		fit: "screen",
		transition: 0.25,
		audio: { mic: 1, system: 1 },
		output: "1080p",
	};
	// When the whole screen was recorded, the floating camera window is in the
	// picture. Put the bubble exactly over it so the final video shows one clean face.
	const rect = bubble.rect;
	if (rect && tracks.screen && tracks.camera && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) {
		const g0 = geometry(edit, tracks);
		const unit = Math.min(g0.W, g0.H);
		const side = Math.max(rect.w * g0.screen.w, rect.h * g0.screen.h) * 1.04;
		edit.bubble.shape = "square";
		edit.bubble.size = clamp(side / unit, 0.1, 0.6);
		edit.bubble.pos = {
			x: clamp((g0.screen.x + (rect.x + rect.w / 2) * g0.screen.w) / g0.W, 0, 1),
			y: clamp((g0.screen.y + (rect.y + rect.h / 2) * g0.screen.h) / g0.H, 0, 1),
		};
	}
	return edit;
}

// Makes any segment list safe: sorted, gap-free, covering 0..duration.
export function cleanSegments(segments, duration, tracks) {
	const allowed = allowedLayouts(tracks);
	const base = allowed[0];
	const sorted = (Array.isArray(segments) ? segments : [])
		.map((s) => ({
			start: clamp(Number(s.start) || 0, 0, duration),
			end: clamp(Number(s.end) || 0, 0, duration),
			layout: allowed.includes(s.layout) ? s.layout : base,
			deleted: !!s.deleted,
		}))
		.filter((s) => s.end - s.start > 1e-3)
		.sort((a, b) => a.start - b.start);
	if (!sorted.length)
		return [{ start: 0, end: duration, layout: base, deleted: false }];
	sorted[0].start = 0;
	for (let i = 1; i < sorted.length; i++) sorted[i].start = sorted[i - 1].end;
	sorted[sorted.length - 1].end = duration;
	return sorted.filter((s) => s.end - s.start > 1e-3);
}

// Joins neighbouring parts that ended up identical.
export function mergeSame(segments) {
	const out = [];
	for (const s of segments) {
		const last = out[out.length - 1];
		if (last && last.layout === s.layout && !!last.deleted === !!s.deleted) last.end = s.end;
		else out.push({ ...s });
	}
	return out;
}

// Cuts the part containing `time` in two, unless a boundary is already there.
export function splitAt(segments, time) {
	const i = segments.findIndex((s) => time > s.start + 0.5 / FPS && time < s.end - 0.5 / FPS);
	if (i < 0) return segments;
	const s = segments[i];
	const at = snap(time);
	const copy = segments.slice();
	copy.splice(i, 1, { ...s, end: at }, { ...s, start: at });
	return copy;
}

// Sorted, non-overlapping list of selected time ranges.
export function normalizeRanges(ranges, duration) {
	const sorted = ranges
		.map((r) => ({ a: snap(clamp(Math.min(r.a, r.b), 0, duration)), b: snap(clamp(Math.max(r.a, r.b), 0, duration)) }))
		.filter((r) => r.b - r.a >= 2 / FPS)
		.sort((x, y) => x.a - y.a);
	const out = [];
	for (const r of sorted) {
		const last = out[out.length - 1];
		if (last && r.a <= last.b + 1e-6) last.b = Math.max(last.b, r.b);
		else out.push(r);
	}
	return out;
}

export function backgroundColors(bg) {
	const preset = BACKGROUNDS[bg.preset] || BACKGROUNDS.midnight;
	return { c0: bg.c0 || preset.c0, c1: bg.c1 || preset.c1 };
}

export const hasBackground = (edit) => (edit.background?.preset || "none") !== "none";

// The size of the finished video. With fit "screen" the frame takes the shape of
// the recorded screen (so there are no bars), scaled to the chosen resolution and
// never larger than what was recorded.
export function outputSize(edit, tracks = {}) {
	const o = OUTPUTS[edit.output] || OUTPUTS["1080p"];
	const wide = o.width > o.height;
	const source = tracks.screen;
	if (edit.fit === "screen" && wide && source?.width && source?.height) {
		const scale = Math.min(1, o.width / source.width, o.height / source.height);
		return { W: even(source.width * scale), H: even(source.height * scale) };
	}
	return { W: o.width, H: o.height };
}

// Pixel positions of every layer on the output canvas.
export function geometry(edit, tracks) {
	const { W, H } = outputSize(edit, tracks);
	const unit = Math.min(W, H);
	const g = { W, H };
	if (tracks.screen) {
		const pad = hasBackground(edit) ? Math.round(clamp(edit.background.padding, 0, 0.2) * unit) : 0;
		const boxW = W - 2 * pad;
		const boxH = H - 2 * pad;
		const ar = tracks.screen.width / tracks.screen.height;
		let w = boxW;
		let h = boxW / ar;
		if (h > boxH) {
			h = boxH;
			w = boxH * ar;
		}
		w = even(w);
		h = even(h);
		const r =
			pad > 0
				? Math.min(
						Math.round(clamp(edit.background.radius, 0, 0.1) * unit),
						Math.floor(Math.min(w, h) / 2),
					)
				: 0;
		g.screen = {
			x: Math.round((W - w) / 2),
			y: Math.round((H - h) / 2),
			w,
			h,
			r,
		};
	}
	if (tracks.camera) {
		const size = even(clamp(edit.bubble.size, 0.1, 0.6) * unit);
		// The bubble sits inside the screen frame, so it never hangs over its edge.
		const area = g.screen
			? { x: g.screen.x, y: g.screen.y, w: g.screen.w, h: g.screen.h }
			: { x: 0, y: 0, w: W, h: H };
		const m = Math.round(0.025 * unit);
		let x;
		let y;
		const pos = edit.bubble.pos;
		if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
			x = Math.round(pos.x * W - size / 2);
			y = Math.round(pos.y * H - size / 2);
		} else {
			const corner = edit.bubble.corner || "br";
			x = corner.endsWith("l") ? area.x + m : area.x + area.w - m - size;
			y = corner.startsWith("t") ? area.y + m : area.y + area.h - m - size;
		}
		g.bubble = {
			x: Math.round(clamp(x, 0, W - size)),
			y: Math.round(clamp(y, 0, H - size)),
			size,
			r: Math.round(size * (SHAPES[edit.bubble.shape] || SHAPES.circle).radius),
		};
	}
	return g;
}

// The kept (not cut) parts of the recording, laid end to end.
export function outputTimeline(segments) {
	const kept = [];
	let out = 0;
	for (const s of segments) {
		if (s.deleted) continue;
		const start = snap(s.start);
		const end = snap(s.end);
		const len = snap(end - start);
		if (len < 1 / FPS) continue;
		kept.push({
			start,
			end,
			outStart: snap(out),
			outEnd: snap(out + len),
			layout: s.layout,
		});
		out += len;
	}
	return { kept, duration: snap(out) };
}

// Source time ranges to keep, with touching ranges joined.
export function keptRanges(kept) {
	const ranges = [];
	for (const k of kept) {
		const last = ranges[ranges.length - 1];
		if (last && Math.abs(last.end - k.start) < 1e-6) last.end = k.end;
		else ranges.push({ start: k.start, end: k.end });
	}
	return ranges;
}

// Output-time intervals during which a layout is active.
export function layoutIntervals(kept, layout) {
	const out = [];
	for (const k of kept) {
		if (k.layout !== layout) continue;
		const last = out[out.length - 1];
		if (last && Math.abs(last[1] - k.outStart) < 1e-6) last[1] = k.outEnd;
		else out.push([k.outStart, k.outEnd]);
	}
	return out;
}

// 0..1 visibility of a layer at output time T, with a cross-fade of
// `fade` seconds centred on each layout change.
export function envelope(intervals, T, fade, total) {
	let v = 0;
	for (const [a, b] of intervals) {
		const atStart = a <= 1e-6;
		const atEnd = b >= total - 1e-6;
		const rise = atStart
			? 1
			: fade > 0
				? clamp((T - a) / fade + 0.5)
				: T >= a
					? 1
					: 0;
		const fall = atEnd
			? 1
			: fade > 0
				? clamp((b - T) / fade + 0.5)
				: T < b
					? 1
					: 0;
		v += rise * fall;
	}
	return Math.min(1, v);
}

// Where a moment of the raw recording lands in the edited video.
export function sourceToOutput(kept, t) {
	for (const k of kept) {
		if (t < k.start) return { T: k.outStart, cut: true, next: k.start };
		if (t < k.end) return { T: k.outStart + (t - k.start), cut: false };
	}
	const last = kept[kept.length - 1];
	return { T: last ? last.outEnd : 0, cut: true, next: null };
}

export function outputToSource(kept, T) {
	for (const k of kept) {
		if (T < k.outEnd) return k.start + Math.max(0, T - k.outStart);
	}
	const last = kept[kept.length - 1];
	return last ? last.end : 0;
}

export function formatTime(seconds, withFraction = false) {
	// Work in whole tenths so 0.9999s shows as 1.0, not 0.9.
	const tenths = withFraction
		? Math.round(Math.max(0, seconds) * 10)
		: Math.floor(Math.max(0, seconds) + 1e-3) * 10;
	const s = Math.floor(tenths / 10);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	const pad = (n) => String(n).padStart(2, "0");
	const base = h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
	return withFraction ? `${base}.${tenths % 10}` : base;
}

// Takes only the known fields of an incoming edit, on top of the current one.
export function mergeEdit(current, e, duration, tracks) {
	return {
		...current,
		transition: Number.isFinite(e.transition) ? Math.min(1, Math.max(0, e.transition)) : current.transition,
		output: typeof e.output === "string" ? e.output.slice(0, 20) : current.output,
		fit: e.fit === "screen" || e.fit === "fixed" ? e.fit : current.fit || "fixed",
		fps: e.fps === 60 || e.fps === 30 ? e.fps : current.fps || 30,
		quality: e.quality === "high" || e.quality === "standard" ? e.quality : current.quality || "standard",
		segments: cleanSegments(e.segments ?? current.segments, duration, tracks),
		bubble: { ...current.bubble, ...(e.bubble && typeof e.bubble === "object" ? e.bubble : {}) },
		background: { ...current.background, ...(e.background && typeof e.background === "object" ? e.background : {}) },
		audio: { ...current.audio, ...(e.audio && typeof e.audio === "object" ? e.audio : {}) },
	};
}

// The same, for edits that arrive over the internet (the online editor):
// every field is checked and anything unknown is dropped.
export function strictEdit(current, e, duration, tracks) {
	const input = e && typeof e === "object" ? e : {};
	const merged = mergeEdit(current, input, duration, tracks);
	const num = (value, lo, hi, fallback) => (Number.isFinite(value) ? clamp(value, lo, hi) : fallback);
	const b = merged.bubble || {};
	const bg = merged.background || {};
	const a = merged.audio || {};
	const was = { bubble: current.bubble || {}, background: current.background || {}, audio: current.audio || {} };
	return {
		segments: merged.segments.slice(0, 2000),
		bubble: {
			corner: ["tl", "tr", "bl", "br"].includes(b.corner) ? b.corner : was.bubble.corner || "br",
			pos: b.pos && Number.isFinite(b.pos.x) && Number.isFinite(b.pos.y) ? { x: clamp(b.pos.x), y: clamp(b.pos.y) } : null,
			size: num(b.size, 0.05, 0.9, was.bubble.size ?? 0.24),
			shape: SHAPES[b.shape] ? b.shape : was.bubble.shape || "circle",
			mirror: !!b.mirror,
		},
		background: {
			preset: BACKGROUNDS[bg.preset] ? bg.preset : was.background.preset || "none",
			padding: num(bg.padding, 0, 0.3, was.background.padding ?? 0.045),
			radius: num(bg.radius, 0, 0.2, was.background.radius ?? 0.02),
		},
		fit: merged.fit,
		transition: num(merged.transition, 0, 1, 0.25),
		audio: { mic: num(a.mic, 0, 2, was.audio.mic ?? 1), system: num(a.system, 0, 2, was.audio.system ?? 1) },
		output: OUTPUTS[merged.output] ? merged.output : "1080p",
		fps: merged.fps,
		quality: merged.quality,
		...(["1080p", "1440p", "4k"].includes(input.lastTier) ? { lastTier: input.lastTier } : {}),
	};
}
