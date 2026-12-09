import { api, fill, go, h, toast } from "/app.js";
import {
	BACKGROUNDS,
	FPS,
	LAYOUTS,
	MIN_SEGMENT,
	OUTPUTS,
	SHAPES,
	allowedLayouts,
	backgroundColors,
	clamp,
	cleanSegments,
	envelope,
	formatTime,
	geometry,
	hasBackground,
	layoutIntervals,
	mergeSame,
	normalizeRanges,
	outputSize,
	outputTimeline,
	snap,
	sourceToOutput,
	splitAt,
} from "/lib/layout.mjs";

const LAYOUT_KEYS = { 1: "bubble", 2: "camera", 3: "screen" };
const SHORT = { bubble: "Both", camera: "Me", screen: "Screen" };
const ARROW = '<svg viewBox="0 0 28 20"><path d="M9 2.500l10.500 8.200-4.700.6 2.600 5.300-2.200 1-2.600-5.300-3.600 3z" fill="currentColor"/></svg>';
const SCISSORS = '<svg viewBox="0 0 28 20" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round"><circle cx="8" cy="5.500" r="2.600"/><circle cx="8" cy="14.500" r="2.600"/><path d="M10.200 7l12 8M10.200 13l12-8"/></svg>';
const PICTO = {
	bubble: '<svg viewBox="0 0 28 20"><rect x="1" y="1" width="26" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="20" cy="13" r="3.6" fill="currentColor"/></svg>',
	camera: '<svg viewBox="0 0 28 20"><rect x="1" y="1" width="26" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="14" cy="8" r="3.1" fill="currentColor"/><path d="M7.6 17.6c.8-3.4 3.300-5 6.400-5s5.600 1.600 6.400 5z" fill="currentColor"/></svg>',
	screen: '<svg viewBox="0 0 28 20"><rect x="1" y="1" width="26" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M6 7.500h16M6 12h10" stroke="currentColor" stroke-width="1.800" stroke-linecap="round"/></svg>',
};

// On the share site this same editor runs online: window.VL_ONLINE describes the shared
// recording, saving goes to the share site, and exporting and sharing stay with the owner.
const online = globalThis.VL_ONLINE || null;

export async function mountEditor(root, id) {
	const project = await api(`/api/recordings/${id}`);
	if (project.status !== "ready") throw new Error("This recording is not ready to edit.");
	const { tracks, duration } = project;
	const layouts = allowedLayouts(tracks);
	const hasBoth = layouts.length > 1;

	let edit = structuredClone(project.edit);
	edit.segments = mergeSame(cleanSegments(edit.segments, duration, tracks));
	let name = project.name;
	let lastExport = project.lastExport || null;
	let share = project.share || null;
	const appInfo = await api("/api/info").catch(() => ({}));
	let t = 0;
	let playing = false;
	let sel = []; // selected time ranges: [{ a, b }]
	let inPoint = null; // start mark waiting for its end mark
	let tool = "arrow"; // arrow | bubble | camera | screen | cut
	let paint = null; // range being dragged out with a layout or Cut tool
	let zoom = 1;
	let undoStack = [];
	let redoStack = [];
	let sliding = false;
	let saveTimer = null;
	let savePending = false;
	let saving = Promise.resolve();
	let disposed = false;
	let raf = 0;
	let lastFrame = performance.now();
	let tl;
	let camIntervals;
	let bubIntervals;
	let g;
	let bubbleDrag = null;
	let lastSeg = -1;

	// ---------- media ----------
	const mediaHost = h("div", { class: "media-host" });
	const media = {};
	for (const [key, track] of Object.entries(tracks)) {
		const isVideo = key === "screen" || key === "camera";
		const el = document.createElement(isVideo ? "video" : "audio");
		el.src = `/media/${id}/${track.file}`;
		el.preload = "auto";
		if (isVideo) {
			el.muted = true;
			el.playsInline = true;
		}
		mediaHost.append(el);
		media[key] = { key, el, offset: track.offset || 0, length: track.duration || duration };
	}
	const masterOrder = ["mic", "screen", "camera", "system"].filter((k) => media[k]);

	const canvas = h("canvas", { class: "stage" });
	const ctx = canvas.getContext("2d");
	const lengthLabel = h("span", { class: "muted small length-label" });

	function recompute() {
		tl = outputTimeline(edit.segments);
		camIntervals = layoutIntervals(tl.kept, "camera");
		bubIntervals = layoutIntervals(tl.kept, "bubble");
		g = geometry(edit, tracks);
		const width = Math.min(g.W, 1600);
		const height = Math.round((width * g.H) / g.W);
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
		if (media.mic) media.mic.el.volume = clamp((edit.audio?.mic ?? 1) / 2, 0, 1);
		if (media.system) media.system.el.volume = clamp((edit.audio?.system ?? 1) / 2, 0, 1);
		const cut = duration - tl.duration;
		lengthLabel.textContent =
			cut > 0.05
				? `Final video ${formatTime(tl.duration)} · ${formatTime(cut)} cut`
				: `Final video ${formatTime(tl.duration)}`;
	}

	const inRange = (m) => {
		const local = t - m.offset;
		return local >= 0 && local < m.length - 0.05;
	};

	function syncMedia(force = false) {
		const master = playing ? masterOrder.map((k) => media[k]).find(inRange) : null;
		for (const m of Object.values(media)) {
			const el = m.el;
			const target = t - m.offset;
			if (!inRange(m)) {
				if (!el.paused) el.pause();
				continue;
			}
			const drift = el.currentTime - target;
			if (!playing) {
				if (!el.paused) el.pause();
				if (force || Math.abs(drift) > 0.02) el.currentTime = target;
				continue;
			}
			if (m === master) {
				el.playbackRate = 1;
				if (force) el.currentTime = target;
			} else if (force || Math.abs(drift) > 0.35) {
				el.currentTime = target;
				el.playbackRate = 1;
			} else if (Math.abs(drift) > 0.045) {
				el.playbackRate = drift > 0 ? 0.93 : 1.07;
			} else {
				el.playbackRate = 1;
			}
			if (el.paused) el.play().catch(() => {});
		}
		return master;
	}

	function seek(time, { keepPlaying = true } = {}) {
		t = clamp(time, 0, duration);
		if (!keepPlaying) playing = false;
		syncMedia(true);
		updatePlayButton();
	}

	const firstKeptStart = () => tl.kept[0]?.start ?? 0;

	function togglePlay() {
		if (!tl.kept.length) {
			toast("Every part is cut. Bring one back to play.", "error");
			return;
		}
		playing = !playing;
		if (playing) {
			const lastEnd = tl.kept[tl.kept.length - 1].end;
			if (t >= lastEnd - 0.1) t = firstKeptStart();
			const map = sourceToOutput(tl.kept, t);
			if (map.cut && map.next != null) t = map.next;
		}
		syncMedia(true);
		updatePlayButton();
	}

	// ---------- preview ----------
	function roundedPath(x, y, w, hgt, r) {
		ctx.beginPath();
		ctx.roundRect(x, y, w, hgt, r);
	}

	function drawCover(el, x, y, w, hgt, mirror) {
		const vw = el.videoWidth;
		const vh = el.videoHeight;
		if (!vw || !vh || el.readyState < 2) return;
		const target = w / hgt;
		let sw = vw;
		let sh = vw / target;
		if (sh > vh) {
			sh = vh;
			sw = vh * target;
		}
		const sx = (vw - sw) / 2;
		const sy = (vh - sh) / 2;
		if (mirror) {
			ctx.save();
			ctx.translate(x + w, y);
			ctx.scale(-1, 1);
			ctx.drawImage(el, sx, sy, sw, sh, 0, 0, w, hgt);
			ctx.restore();
		} else {
			ctx.drawImage(el, sx, sy, sw, sh, x, y, w, hgt);
		}
	}

	const segIndexAt = (time) => {
		const i = edit.segments.findIndex((s) => time >= s.start && time < s.end);
		return i < 0 ? edit.segments.length - 1 : i;
	};

	function layerAlphas() {
		const map = tl.kept.length ? sourceToOutput(tl.kept, t) : { cut: true, T: 0 };
		const seg = edit.segments[segIndexAt(t)];
		const inCut = !playing && !!seg?.deleted;
		let cam = 0;
		let bub = 0;
		if (!tracks.screen) cam = 1;
		else if (hasBoth) {
			if (inCut) {
				cam = seg.layout === "camera" ? 1 : 0;
				bub = seg.layout === "bubble" ? 1 : 0;
			} else {
				cam = envelope(camIntervals, map.T, edit.transition, tl.duration);
				bub = envelope(bubIntervals, map.T, edit.transition, tl.duration);
			}
		}
		return { cam, bub, inCut };
	}

	function draw() {
		const scale = canvas.width / g.W;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		ctx.globalAlpha = 1;
		const { c0, c1 } = backgroundColors(edit.background);
		const grad = ctx.createLinearGradient(0, 0, g.W, g.H);
		grad.addColorStop(0, c0);
		grad.addColorStop(1, c1);
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, g.W, g.H);

		const { cam, bub, inCut } = layerAlphas();
		if (g.screen && cam < 1 && media.screen.el.readyState >= 2) {
			const s = g.screen;
			ctx.save();
			roundedPath(s.x, s.y, s.w, s.h, s.r);
			ctx.clip();
			ctx.drawImage(media.screen.el, s.x, s.y, s.w, s.h);
			ctx.restore();
		}
		if (g.bubble && hasBoth && bub > 0) {
			const b = g.bubble;
			ctx.save();
			ctx.globalAlpha = bub;
			roundedPath(b.x, b.y, b.size, b.size, b.r);
			ctx.clip();
			drawCover(media.camera.el, b.x, b.y, b.size, b.size, edit.bubble.mirror);
			ctx.restore();
			if (bubbleDrag) {
				ctx.save();
				ctx.strokeStyle = "#fff";
				ctx.lineWidth = Math.max(3, g.H * 0.004);
				roundedPath(b.x, b.y, b.size, b.size, b.r);
				ctx.stroke();
				ctx.restore();
			}
		}
		if (media.camera && cam > 0) {
			ctx.save();
			ctx.globalAlpha = cam;
			drawCover(media.camera.el, 0, 0, g.W, g.H, edit.bubble.mirror);
			ctx.restore();
		}
		if (inCut) {
			ctx.fillStyle = "rgba(8,9,12,0.66)";
			ctx.fillRect(0, 0, g.W, g.H);
			ctx.fillStyle = "#fff";
			ctx.font = `600 ${Math.round(Math.min(g.W, g.H) * 0.04)}px -apple-system, "Helvetica Neue", sans-serif`;
			ctx.textAlign = "center";
			ctx.fillText("This part is cut", g.W / 2, g.H / 2);
			ctx.textAlign = "start";
		}
	}

	// Drag the camera bubble on the preview to place it anywhere.
	const canvasPoint = (event) => {
		const rect = canvas.getBoundingClientRect();
		return {
			x: ((event.clientX - rect.left) / rect.width) * g.W,
			y: ((event.clientY - rect.top) / rect.height) * g.H,
		};
	};
	const overBubble = (p) => {
		if (!hasBoth || !g.bubble || layerAlphas().bub < 0.5) return false;
		const b = g.bubble;
		return p.x >= b.x && p.x <= b.x + b.size && p.y >= b.y && p.y <= b.y + b.size;
	};
	canvas.addEventListener("pointermove", (event) => {
		if (!bubbleDrag) canvas.style.cursor = overBubble(canvasPoint(event)) ? "grab" : "pointer";
	});
	canvas.addEventListener("pointerdown", (event) => {
		const start = canvasPoint(event);
		if (!overBubble(start)) {
			togglePlay();
			return;
		}
		event.preventDefault();
		canvas.setPointerCapture(event.pointerId);
		canvas.style.cursor = "grabbing";
		const b = g.bubble;
		bubbleDrag = { dx: start.x - (b.x + b.size / 2), dy: start.y - (b.y + b.size / 2), moved: false };
		const move = (e) => {
			const p = canvasPoint(e);
			if (!bubbleDrag.moved) {
				pushUndo();
				bubbleDrag.moved = true;
			}
			const half = g.bubble.size / 2;
			edit.bubble.pos = {
				x: clamp(p.x - bubbleDrag.dx, half, g.W - half) / g.W,
				y: clamp(p.y - bubbleDrag.dy, half, g.H - half) / g.H,
			};
			g = geometry(edit, tracks);
		};
		const up = () => {
			canvas.removeEventListener("pointermove", move);
			canvas.removeEventListener("pointerup", up);
			canvas.style.cursor = "grab";
			const moved = bubbleDrag.moved;
			bubbleDrag = null;
			if (moved) afterEdit();
		};
		canvas.addEventListener("pointermove", move);
		canvas.addEventListener("pointerup", up);
	});

	function frame(now) {
		if (disposed) return;
		const dt = Math.min(0.25, (now - lastFrame) / 1000);
		lastFrame = now;
		if (playing) {
			const master = syncMedia();
			if (!master) t += dt;
			else if (!master.el.seeking && !master.el.paused && master.el.readyState >= 2) {
				t = master.el.currentTime + master.offset;
			}
			const map = sourceToOutput(tl.kept, t);
			if (map.cut) {
				if (map.next != null) {
					t = map.next;
					syncMedia(true);
				} else {
					// Rest on the last frame of the video rather than past it.
					t = Math.max(0, (tl.kept[tl.kept.length - 1]?.end ?? duration) - 1 / FPS);
					playing = false;
					syncMedia(true);
					updatePlayButton();
				}
			}
			followPlayhead();
		}
		const segNow = segIndexAt(t);
		if (segNow !== lastSeg) {
			lastSeg = segNow;
			if (!sel.length) renderActions();
		}
		draw();
		playhead.style.left = `${(t / duration) * 100}%`;
		playheadFlag.textContent = formatTime(t, true);
		const out = tl.kept.length ? sourceToOutput(tl.kept, t).T : 0;
		clockNow.textContent = formatTime(out, true);
		clockTotal.textContent = formatTime(tl.duration);
		raf = requestAnimationFrame(frame);
	}

	// ---------- editing ----------
	function pushUndo() {
		undoStack.push(JSON.stringify(edit));
		if (undoStack.length > 200) undoStack.shift();
		redoStack = [];
	}

	function afterEdit() {
		edit.segments = mergeSame(cleanSegments(edit.segments, duration, tracks));
		recompute();
		renderTimeline();
		renderActions();
		renderSidebar();
		scheduleSave();
	}

	function commit(mutate) {
		pushUndo();
		mutate();
		afterEdit();
	}

	function restore(from, to) {
		if (!from.length) return;
		to.push(JSON.stringify(edit));
		edit = JSON.parse(from.pop());
		afterEdit();
	}

	// Applies a change to the given time ranges, splitting parts at the range edges.
	function applyToRanges(ranges, mutate) {
		commit(() => {
			let segs = edit.segments;
			for (const r of ranges) {
				segs = splitAt(segs, r.a);
				segs = splitAt(segs, r.b);
			}
			for (const s of segs) {
				if (ranges.some((r) => s.start >= r.a - 1e-4 && s.end <= r.b + 1e-4)) mutate(s);
			}
			edit.segments = segs;
		});
	}

	const selectedSegments = () =>
		edit.segments.filter((s) => sel.some((r) => s.end > r.a + 1e-4 && s.start < r.b - 1e-4));

	const toolAction = (name) =>
		name === "cut"
			? (s) => {
					s.deleted = true;
				}
			: (s) => {
					s.layout = name;
					s.deleted = false;
				};

	// The Arrow never changes anything. A layout or Cut is applied to the selection
	// if there is one; otherwise it becomes the active tool and you drag to apply it.
	function pickTool(name) {
		if (name !== "arrow" && name !== "cut" && !(hasBoth && layouts.includes(name))) return;
		if (name === "arrow") {
			tool = "arrow";
		} else if (sel.length) {
			if (name === "cut") {
				const allCut = selectedSegments().every((s) => s.deleted);
				applyToRanges(sel, (s) => {
					s.deleted = !allCut;
				});
			} else {
				applyToRanges(sel, toolAction(name));
			}
			tool = "arrow";
		} else {
			tool = tool === name ? "arrow" : name;
		}
		paint = null;
		renderRanges();
		renderActions();
	}

	function setSelection(ranges) {
		sel = normalizeRanges(ranges, duration);
		renderRanges();
		renderActions();
		renderSidebar();
	}

	// Snap a time to nearby part edges so ranges line up cleanly.
	function magnet(time, pixels = 7) {
		const width = inner.getBoundingClientRect().width || 1;
		const reach = (pixels / width) * duration;
		let best = time;
		let bestDist = reach;
		for (const s of edit.segments) {
			for (const edge of [s.start, s.end]) {
				const d = Math.abs(edge - time);
				if (d < bestDist) {
					best = edge;
					bestDist = d;
				}
			}
		}
		return best;
	}

	function markIn() {
		inPoint = magnet(t, 4);
		renderRanges();
		renderActions();
	}

	function markOut() {
		if (inPoint == null) {
			toast("Mark the start first (press I), then the end (press O).");
			return;
		}
		const end = magnet(t, 4);
		if (Math.abs(end - inPoint) < 0.1) {
			toast("Move the playhead away from the start mark, then mark the end.");
			return;
		}
		const range = { a: inPoint, b: end };
		inPoint = null;
		if (tool === "arrow") {
			setSelection([...sel, range]);
		} else {
			applyToRanges(normalizeRanges([range], duration), toolAction(tool));
			renderRanges();
		}
	}

	// ---------- saving ----------
	const saveLabel = h("span", { class: "muted small save-label" }, (online ? "Saved online" : "All changes saved"));

	function scheduleSave() {
		savePending = true;
		saveLabel.textContent = "Saving…";
		clearTimeout(saveTimer);
		saveTimer = setTimeout(flushSave, 500);
	}

	function flushSave() {
		clearTimeout(saveTimer);
		if (!savePending) return saving;
		savePending = false;
		const body = { name, edit };
		saving = saving
			.then(() => api(`/api/recordings/${id}`, { method: "PUT", json: body }))
			.then(() => {
				if (!savePending) saveLabel.textContent = (online ? "Saved online" : "All changes saved");
			})
			.catch((err) => {
				saveLabel.textContent = "Could not save";
				toast(`Could not save your edit: ${err.message}`, "error");
			});
		return saving;
	}

	// ---------- timeline ----------
	const playheadFlag = h("span", { class: "tl-flag" });
	const playhead = h("div", { class: "tl-playhead" }, playheadFlag);
	const ruler = h("div", { class: "tl-ruler" });
	const layoutTrack = h("div", { class: "tk tk-layout" });
	const filmCuts = h("div", { class: "tk-cuts" });
	const filmTrack = h("div", { class: "tk tk-film", style: `background-image:url(/media/${id}/filmstrip.jpg)` }, filmCuts);
	const hasSound = !!(tracks.mic || tracks.system);
	const waveCuts = h("div", { class: "tk-cuts" });
	const waveTrack = hasSound
		? h("div", { class: "tk tk-wave", style: `background-image:url(/media/${id}/wave.png)` }, waveCuts)
		: null;
	const rangesEl = h("div", { class: "tl-ranges" });
	const tracksEl = h("div", { class: "tl-tracks" }, layoutTrack, filmTrack, waveTrack, rangesEl);
	const inner = h("div", { class: "tl-inner" }, ruler, tracksEl, playhead);
	const scroller = h("div", { class: "tl-scroll" }, inner);
	const pct = (time) => `${(time / duration) * 100}%`;
	const picto = (layout) => h("span", { class: "picto", html: PICTO[layout] });

	function renderRuler() {
		ruler.replaceChildren();
		const width = inner.getBoundingClientRect().width || 1000;
		const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800];
		const wanted = (duration / width) * 90; // one label about every 90px
		const step = steps.find((s) => s >= wanted) || 3600;
		const minor = step / 5;
		for (let i = 0; i * minor <= duration + 1e-6; i++) {
			const time = i * minor;
			const major = i % 5 === 0;
			ruler.append(
				h("span", { class: `tick${major ? " major" : ""}`, style: `left:${pct(time)}` }, major ? formatTime(time, step < 1) : null),
			);
		}
	}

	function renderTimeline() {
		inner.style.width = `${zoom * 100}%`;
		const width = inner.getBoundingClientRect().width || 1000;
		layoutTrack.replaceChildren();
		const cuts = [];
		for (const s of edit.segments) {
			const px = ((s.end - s.start) / duration) * width;
			const full = s.deleted ? "Cut" : LAYOUTS[s.layout].label;
			const length = formatTime(s.end - s.start);
			let label = null;
			if (px >= 170) label = `${full} · ${length}`;
			else if (px >= 118) label = full;
			else if (px >= 64) label = s.deleted ? "Cut" : SHORT[s.layout];
			layoutTrack.append(
				h(
					"div",
					{
						class: `tl-pill layout-${s.layout}${s.deleted ? " deleted" : ""}`,
						style: `left:${pct(s.start)};width:${pct(s.end - s.start)}`,
						title: `${full}: ${formatTime(s.start, true)} to ${formatTime(s.end, true)} (${length}). Double-click to select.`,
					},
					h("div", { class: "pill-in" }, px >= 34 && !s.deleted ? picto(s.layout) : null, label ? h("span", {}, label) : null),
				),
			);
			if (s.deleted) cuts.push(h("div", { class: "cut", style: `left:${pct(s.start)};width:${pct(s.end - s.start)}` }));
		}
		edit.segments.slice(0, -1).forEach((s, i) => {
			layoutTrack.append(
				h("div", {
					class: "tl-handle",
					style: `left:${pct(s.end)}`,
					title: `Change at ${formatTime(s.end, true)}. Drag to move it.`,
					onPointerdown: (e) => startHandleDrag(e, i),
				}),
			);
		});
		fill(filmCuts, ...cuts);
		fill(waveCuts, ...cuts.map((c) => c.cloneNode(true)));
		renderRanges();
	}

	function renderRanges() {
		rangesEl.replaceChildren();
		for (const r of sel) {
			rangesEl.append(
				h(
					"div",
					{ class: "range", style: `left:${pct(r.a)};width:${pct(r.b - r.a)}` },
					h("span", { class: "range-label" }, formatTime(r.b - r.a, true)),
				),
			);
		}
		if (paint) {
			rangesEl.append(
				h(
					"div",
					{ class: `range paint ${tool === "cut" ? "tool-cut" : `layout-${tool}`}`, style: `left:${pct(paint.a)};width:${pct(paint.b - paint.a)}` },
					h("span", { class: "range-label" }, formatTime(paint.b - paint.a, true)),
				),
			);
		}
		if (inPoint != null) {
			rangesEl.append(h("div", { class: "in-mark", style: `left:${pct(inPoint)}` }, h("span", {}, "Start")));
		}
	}

	const timeAt = (clientX) => {
		const rect = inner.getBoundingClientRect();
		return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
	};

	function followPlayhead() {
		if (zoom <= 1) return;
		const x = (t / duration) * inner.scrollWidth;
		if (x < scroller.scrollLeft + 20 || x > scroller.scrollLeft + scroller.clientWidth - 40) {
			scroller.scrollLeft = x - scroller.clientWidth * 0.2;
		}
	}

	function startHandleDrag(event, index) {
		event.preventDefault();
		event.stopPropagation();
		pushUndo();
		const move = (e) => {
			const a = edit.segments[index];
			const b = edit.segments[index + 1];
			const at = snap(clamp(timeAt(e.clientX), a.start + MIN_SEGMENT, b.end - MIN_SEGMENT));
			a.end = at;
			b.start = at;
			recompute();
			renderTimeline();
			seek(at, { keepPlaying: false });
		};
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			afterEdit();
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	}

	// Click = move the playhead. Drag = select a range with the Arrow, or apply the
	// active layout / Cut tool to the dragged range. Shift or Cmd adds to a selection.
	inner.addEventListener("pointerdown", (event) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const startX = event.clientX;
		const startTime = magnet(timeAt(startX));
		const additive = event.shiftKey || event.metaKey;
		const before = t;
		const base = additive ? sel.slice() : [];
		const painting = tool !== "arrow";
		let dragging = false;
		const move = (e) => {
			if (!dragging && Math.abs(e.clientX - startX) < 4) return;
			dragging = true;
			const now = magnet(timeAt(e.clientX));
			if (painting) paint = normalizeRanges([{ a: startTime, b: now }], duration)[0] || null;
			else sel = normalizeRanges([...base, { a: startTime, b: now }], duration);
			seek(now, { keepPlaying: false });
			renderRanges();
			if (!painting) renderActions();
		};
		const up = (e) => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			if (dragging) {
				if (painting) {
					const range = paint;
					paint = null;
					if (range) applyToRanges([range], toolAction(tool));
					else renderRanges();
				}
				return;
			}
			const time = timeAt(e.clientX);
			if (!painting) {
				if (event.shiftKey && Math.abs(time - before) > 0.1) {
					// Shift-click: select from the playhead to here.
					setSelection([...sel, { a: before, b: magnet(time) }]);
				} else if (!additive && sel.length && !sel.some((r) => time >= r.a && time <= r.b)) {
					setSelection([]);
				}
			}
			seek(time, { keepPlaying: false });
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	});

	tracksEl.addEventListener("dblclick", (event) => {
		if (tool !== "arrow") return;
		const s = edit.segments[segIndexAt(timeAt(event.clientX))];
		const range = { a: s.start, b: s.end };
		setSelection(event.shiftKey || event.metaKey ? [...sel, range] : [range]);
	});

	// ---------- transport ----------
	const playBtn = h("button", { class: "play-btn", title: "Play or pause (Space)", onClick: togglePlay }, "▶");
	const clockNow = h("span", { class: "clock-now" }, "0:00.0");
	const clockTotal = h("span", { class: "clock-total" }, "0:00");
	function updatePlayButton() {
		playBtn.textContent = playing ? "❚❚" : "▶";
		playBtn.classList.toggle("on", playing);
	}
	// Full screen shows just the preview and the playback controls.
	const fullBtn = h("button", { class: "skip-btn", title: "Watch the preview full screen (F)" }, "Full screen");
	const toggleFull = () => {
		if (document.fullscreenElement) document.exitFullscreen();
		else centerEl.requestFullscreen().catch(() => toast("Full screen is not available in this browser window.", "error"));
	};
	fullBtn.addEventListener("click", toggleFull);
	const onFullChange = () => {
		fullBtn.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
	};
	document.addEventListener("fullscreenchange", onFullChange);
	const jump = (seconds) => () => {
		seek(t + seconds);
		renderActions();
	};
	const transport = h(
		"div",
		{ class: "ed-transport" },
		h("div", { class: "clock", title: "Position in the final video / final length" }, clockNow, h("span", { class: "clock-total" }, " / "), clockTotal),
		h(
			"div",
			{ class: "transport-mid" },
			h("button", { class: "skip-btn", title: "Back 5 seconds (Shift + ←)", onClick: jump(-5) }, "−5s"),
			playBtn,
			h("button", { class: "skip-btn", title: "Forward 5 seconds (Shift + →)", onClick: jump(5) }, "+5s"),
		),
		h("div", { class: "transport-end" }, lengthLabel, fullBtn),
	);

	const actions = h("div", { class: "actions" });

	function renderActions() {
		const total = sel.reduce((sum, r) => sum + (r.b - r.a), 0);
		const allCut = sel.length > 0 && selectedSegments().every((s) => s.deleted);
		const toolBtn = (name, cls, pictoEl, label, key, title) =>
			h(
				"button",
				{ class: `layout-btn ${cls}${tool === name ? " active" : ""}`, title, onClick: () => pickTool(name) },
				pictoEl,
				h("span", {}, label),
				h("kbd", {}, key),
			);
		// The line under the timeline always says what a click or drag will do.
		if (sel.length) {
			hint.className = "tl-hint on";
			hint.textContent = `${sel.length === 1 ? "1 range" : `${sel.length} ranges`} selected (${formatTime(total, true)}). Pick ${hasBoth ? "1, 2, 3 or Cut" : "Cut"} to apply it, or press Esc to clear.`;
		} else if (tool === "arrow") {
			hint.className = "tl-hint";
			hint.textContent = "Arrow: click and drag freely, nothing changes. Drag to select a range (Shift adds another), then pick 1, 2, 3 or Cut. Or pick a tool first and drag where you want it.";
		} else {
			hint.className = `tl-hint tool-on ${tool === "cut" ? "tool-cut" : `layout-${tool}`}`;
			hint.textContent =
				tool === "cut"
					? "Cut tool: drag on the timeline over the part to remove. Press V or Esc to go back to the Arrow."
					: `${LAYOUTS[tool].label}: drag on the timeline where you want it. Press V or Esc to go back to the Arrow.`;
		}
		const items = [
			toolBtn("arrow", "tool-arrow", h("span", { class: "picto", html: ARROW }), "Arrow", "V", "Select and move around. Nothing changes."),
			h("div", { class: "divider" }),
			...(hasBoth
				? Object.entries(LAYOUT_KEYS).map(([key, layout]) =>
						toolBtn(layout, `layout-${layout}`, picto(layout), LAYOUTS[layout].label, key, LAYOUTS[layout].hint),
					)
				: []),
			toolBtn("cut", "tool-cut", h("span", { class: "picto", html: SCISSORS }), allCut ? "Bring back" : "Cut", "X", "Remove a part from the final video"),
			sel.length || inPoint != null
				? h("button", { class: "btn small ghost", title: "Clear the selection (Esc)", onClick: clearSelection }, "Clear")
				: null,
		];
		fill(actions, ...items.filter(Boolean));
		inner.dataset.tool = tool;
	}

	function clearSelection() {
		inPoint = null;
		setSelection([]);
	}

	function setZoom(value) {
		zoom = clamp(value, 1, 40);
		zoomInput.value = String(zoom);
		renderTimeline();
		renderRuler();
		scroller.scrollLeft = (t / duration) * inner.scrollWidth - scroller.clientWidth / 2;
	}
	const zoomInput = h("input", {
		type: "range", min: 1, max: 40, step: 0.5, value: 1, title: "Zoom the timeline",
		onInput: (e) => setZoom(Number(e.target.value)),
	});

	const tools = h(
		"div",
		{ class: "tl-tools" },
		actions,
		h("div", { class: "spacer" }),
		h(
			"div",
			{ class: "btn-group" },
			h("button", { class: "btn small", title: "Mark the start of a range at the playhead (I)", onClick: markIn }, "Mark start", h("kbd", {}, "I")),
			h("button", { class: "btn small", title: "Mark the end of the range at the playhead (O)", onClick: markOut }, "Mark end", h("kbd", {}, "O")),
		),
		h(
			"div",
			{ class: "zoom" },
			h("button", { class: "btn small ghost", title: "Fit the whole recording", onClick: () => setZoom(1) }, "Fit"),
			zoomInput,
		),
	);
	const hint = h(
		"p",
		{ class: "tl-hint" },
		"With the Arrow, drag across the timeline to select a range (hold Shift to add another), then pick 1, 2, 3 or Cut. Or pick a tool first and drag where you want it.",
	);

	// ---------- side panel ----------
	const sidebar = h("aside", { class: "ed-side" });
	const pctLabel = (v) => `${Math.round(v * 100)}%`;
	const TABS = [
		tracks.camera ? ["camera", "Camera"] : null,
		["style", "Style"],
		hasSound ? ["sound", "Sound"] : null,
		["help", "Shortcuts"],
	].filter(Boolean);
	let tab = TABS[0][0];

	function slider(label, value, min, max, step, format, onValue) {
		const out = h("span", { class: "val" }, format(value));
		return h(
			"label",
			{ class: "field" },
			h("span", { class: "field-head" }, h("span", {}, label), out),
			h("input", {
				type: "range", min, max, step, value,
				onInput: (e) => {
					if (!sliding) {
						pushUndo();
						sliding = true;
					}
					const v = Number(e.target.value);
					out.textContent = format(v);
					onValue(v);
					recompute();
					scheduleSave();
				},
				onChange: () => {
					sliding = false;
				},
			}),
		);
	}
	const group = (title, ...content) => h("section", { class: "group" }, title ? h("h3", {}, title) : null, ...content);
	const choice = (options, current, onPick) =>
		h(
			"div",
			{ class: "choice" },
			options.map(([value, label]) =>
				h("button", { class: value === current ? "active" : "", onClick: () => value !== current && onPick(value) }, label),
			),
		);

	function panelCamera() {
		return [
			hasBoth
				? group(
						"Position",
						h(
							"div",
							{ class: "row" },
							h(
								"div",
								{ class: "corner-pick" },
								["tl", "tr", "bl", "br"].map((corner) =>
									h("button", {
										class: `corner ${corner}${!edit.bubble.pos && edit.bubble.corner === corner ? " active" : ""}`,
										title: { tl: "Top left", tr: "Top right", bl: "Bottom left", br: "Bottom right" }[corner],
										onClick: () =>
											commit(() => {
												edit.bubble.corner = corner;
												edit.bubble.pos = null;
											}),
									}),
								),
							),
							h("p", { class: "muted small" }, edit.bubble.pos ? "Placed by hand. Pick a corner to snap it back." : "Pick a corner, or drag the bubble on the preview to put it anywhere."),
						),
					)
				: null,
			hasBoth
				? group(
						"Bubble",
						slider("Size", edit.bubble.size, 0.12, 0.6, 0.01, pctLabel, (v) => { edit.bubble.size = v; }),
						choice(Object.entries(SHAPES).map(([k, v]) => [k, v.label]), edit.bubble.shape, (shape) => commit(() => { edit.bubble.shape = shape; })),
					)
				: null,
			group(
				hasBoth ? "Options" : "Camera",
				h(
					"label",
					{ class: "row check" },
					h("input", { type: "checkbox", checked: !!edit.bubble.mirror, onChange: (e) => commit(() => { edit.bubble.mirror = e.target.checked; }) }),
					h("span", {}, "Mirror my camera"),
				),
				hasBoth ? slider("Smooth switch between layouts", edit.transition, 0, 0.6, 0.05, (v) => (v ? `${v.toFixed(2)}s` : "Hard cut"), (v) => { edit.transition = v; }) : null,
			),
		];
	}

	function panelStyle() {
		return [
			group(
				"Background",
				h(
					"div",
					{ class: "swatches" },
					Object.entries(BACKGROUNDS).map(([key, bg]) =>
						h("button", {
							class: `swatch${key === "none" ? " none" : ""}${(edit.background.preset || "none") === key ? " active" : ""}`,
							title: key === "none" ? "No background: the video fills the frame" : bg.label,
							style: key === "none" ? "" : `background:linear-gradient(135deg,${bg.c0},${bg.c1})`,
							onClick: () => (edit.background.preset || "none") !== key && commit(() => { edit.background.preset = key; }),
						}),
					),
				),
				h(
					"p",
					{ class: "muted small" },
					hasBackground(edit) ? "A coloured background sits behind your screen." : "No background: your recording fills the whole video.",
				),
			),
			group(
				"Frame shape",
				choice(
					[
						tracks.screen ? ["screen", "Match screen"] : null,
						["wide", "16:9"],
						["vertical", "9:16"],
						["square", "1:1"],
					].filter(Boolean),
					frameShape(),
					setFrameShape,
				),
				h("p", { class: "muted small" }, frameShape() === "screen" ? "The video has the same shape as your screen, so there are no bars." : "A fixed shape. Bars appear where your screen does not fill it."),
			),
			tracks.screen && hasBackground(edit)
				? group(
						"Screen frame",
						slider("Space around the screen", edit.background.padding, 0, 0.12, 0.005, pctLabel, (v) => { edit.background.padding = v; }),
						slider("Rounded corners", edit.background.radius, 0, 0.06, 0.002, (v) => `${Math.round(v * 1000) / 10}`, (v) => { edit.background.radius = v; }),
					)
				: null,
		];
	}

	// "screen" = shaped like the recorded screen; otherwise a fixed 16:9, 9:16 or 1:1 frame.
	function frameShape() {
		if (edit.output === "vertical" || edit.output === "square") return edit.output;
		return edit.fit === "screen" && tracks.screen ? "screen" : "wide";
	}
	function setFrameShape(shape) {
		commit(() => {
			const tier = ["1080p", "1440p", "4k"].includes(edit.output) ? edit.output : edit.lastTier || "1080p";
			if (shape === "vertical" || shape === "square") {
				if (["1080p", "1440p", "4k"].includes(edit.output)) edit.lastTier = edit.output;
				edit.output = shape;
				edit.fit = "fixed";
			} else {
				edit.output = tier;
				edit.fit = shape === "screen" ? "screen" : "fixed";
			}
		});
	}

	function panelSound() {
		return [
			group(
				"Volume",
				tracks.mic ? slider("Microphone", edit.audio.mic, 0, 2, 0.05, pctLabel, (v) => { edit.audio.mic = v; }) : null,
				tracks.system ? slider("Computer sound", edit.audio.system, 0, 2, 0.05, pctLabel, (v) => { edit.audio.system = v; }) : null,
			),
		];
	}

	function panelHelp() {
		const row = (keys, text) => h("div", { class: "key-row" }, h("span", { class: "keys" }, keys.map((k) => h("kbd", {}, k))), h("span", {}, text));
		return [
			group(
				"Playback",
				row(["Space"], "Play or pause"),
				row(["F"], "Full screen preview"),
				row(["←", "→"], "Move 1 second"),
				row(["Shift", "←"], "Move 5 seconds"),
				row(["Option", "←"], "Move 1 frame"),
			),
			group(
				"Selecting",
				row(["Drag"], "Select a range"),
				row(["Shift", "Drag"], "Add another range"),
				row(["I", "O"], "Mark start and end"),
				row(["Cmd", "A"], "Select everything"),
				row(["Esc"], "Clear the selection"),
			),
			group(
				"Editing",
				row(["V"], "Arrow: nothing changes"),
				hasBoth ? row(["1", "2", "3"], "Screen + me, Me full screen, Screen only") : null,
				row(["X"], "Cut tool"),
				row(["⌫"], "Cut or bring back the selection"),
				row(["Cmd", "Z"], "Undo"),
			),
		];
	}

	function renderSidebar() {
		const panels = { camera: panelCamera, style: panelStyle, sound: panelSound, help: panelHelp };
		fill(sidebar, 
			h(
				"div",
				{ class: "tabs" },
				TABS.map(([key, label]) =>
					h(
						"button",
						{
							class: `tab${tab === key ? " active" : ""}`,
							onClick: () => {
								tab = key;
								renderSidebar();
							},
						},
						label,
					),
				),
			),
			h("div", { class: "tab-body" }, panels[tab]().filter(Boolean)),
		);
	}

	// ---------- export ----------
	const exportBtn = h("button", { class: "btn primary" }, "Export video");
	const modal = h("div", { class: "modal", hidden: true });

	function showModal(...content) {
		fill(modal, h("div", { class: "modal-card" }, ...content));
		modal.hidden = false;
	}
	const closeModal = () => {
		modal.hidden = true;
	};

	async function runExport() {
		if (!tl.kept.length) {
			toast("Every part is cut, so there is nothing to export.", "error");
			return;
		}
		playing = false;
		syncMedia(true);
		updatePlayButton();
		exportBtn.disabled = true;
		const bar = h("div", { class: "progress-fill" });
		const label = h("p", { class: "muted" }, "Starting…");
		showModal(h("h2", {}, "Exporting your video"), h("div", { class: "progress" }, bar), label);
		try {
			await flushSave();
			let job = await api(`/api/recordings/${id}/export`, { method: "POST" });
			while (job.status === "running" && !disposed) {
				bar.style.width = `${Math.round(job.progress * 100)}%`;
				label.textContent = `${Math.round(job.progress * 100)}% · final length ${formatTime(tl.duration)}`;
				await new Promise((r) => setTimeout(r, 400));
				job = await api(`/api/jobs/${job.id}`);
			}
			if (job.status === "failed") throw new Error(job.error || "Export failed");
			if (job.status === "done") {
				await refreshMeta();
				watchLink.hidden = false;
				showModal(
					h("h2", {}, "Your video is ready"),
					h("p", { class: "muted" }, `${job.name} · made in ${job.seconds}s`),
					h("p", { class: "muted small" }, "Saved in your Voyage Loom folder, under Exports."),
					h(
						"div",
						{ class: "btn-row" },
						h("button", { class: "btn primary", onClick: () => api(`/api/recordings/${id}/reveal`, { method: "POST", json: { what: "export" } }) }, "Show in Finder"),
						h("a", { class: "btn", href: `/watch/${id}`, target: "_blank" }, "Watch"),
						appInfo.shareEnabled
							? h("button", { class: "btn", onClick: openShare }, share ? "Update share link" : "Create share link")
							: null,
						h("button", { class: "btn ghost", onClick: closeModal }, "Close"),
					),
				);
			}
		} catch (err) {
			showModal(
				h("h2", {}, "The export did not finish"),
				h("pre", { class: "error-text" }, err.message),
				h("button", { class: "btn", onClick: closeModal }, "Close"),
			);
		} finally {
			exportBtn.disabled = false;
		}
	}
	// Asks how to export first, then runs it. Choices are remembered with the recording.
	function openExport() {
		if (!tl.kept.length) {
			toast("Every part is cut, so there is nothing to export.", "error");
			return;
		}
		const pick = {
			tier: ["1080p", "1440p", "4k"].includes(edit.output) ? edit.output : edit.lastTier || "1080p",
			shape: frameShape(),
			fps: edit.fps === 60 ? 60 : 30,
			quality: edit.quality === "high" ? "high" : "standard",
		};
		const chosen = () => ({
			output: pick.shape === "vertical" || pick.shape === "square" ? pick.shape : pick.tier,
			fit: pick.shape === "screen" ? "screen" : "fixed",
		});
		const body = h("div", { class: "export-options" });
		const source = tracks.screen || tracks.camera;
		const render = () => {
			const size = outputSize({ ...edit, ...chosen() }, tracks);
			const out = { width: size.W, height: size.H, label: OUTPUTS[chosen().output].label };
			const megabits = Math.max(6, Math.round(((out.width * out.height) / (1920 * 1080)) * 10 * (pick.fps === 60 ? 1.4 : 1) * (pick.quality === "high" ? 1.6 : 1)));
			const megabytes = Math.round((megabits * tl.duration) / 8);
			const upscaled = source && out.width > source.width * 1.15 && out.height > source.height * 1.15;
			const row = (label, options, key) =>
				h(
					"div",
					{ class: "row" },
					h("span", { class: "label" }, label),
					h(
						"div",
						{ class: "choice" },
						options.map(([value, text]) =>
							h(
								"button",
								{
									class: pick[key] === value ? "active" : "",
									onClick: () => {
										pick[key] = value;
										render();
									},
								},
								text,
							),
						),
					),
				);
			fill(body, 
				pick.shape === "vertical" || pick.shape === "square"
					? null
					: row("Resolution", [["1080p", "1080p"], ["1440p", "1440p"], ["4k", "4K"]], "tier"),
				row("Shape", [tracks.screen ? ["screen", "Match screen"] : null, ["wide", "16:9"], ["vertical", "9:16"], ["square", "1:1"]].filter(Boolean), "shape"),
				row("Frame rate", [[30, "30 fps"], [60, "60 fps"]], "fps"),
				row("Quality", [["standard", "Standard"], ["high", "High"]], "quality"),
				h(
					"p",
					{ class: "muted small" },
					`${out.width} × ${out.height}, ${pick.fps} fps, about ${megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${Math.max(1, megabytes)} MB`} for ${formatTime(tl.duration)}.`,
				),
				upscaled
					? h("p", { class: "muted small warn" }, `This recording was captured at ${source.width} × ${source.height}, so ${out.label.split(" ")[0]} will be a bigger file but not sharper. For true 4K, record with Sharpness set to 4K.`)
					: null,
			);
		};
		render();
		showModal(
			h("h2", {}, "Export video"),
			body,
			h(
				"div",
				{ class: "btn-row end" },
				h("button", { class: "btn ghost", onClick: closeModal }, "Cancel"),
				h(
					"button",
					{
						class: "btn primary",
						onClick: () => {
							const next = chosen();
							if (next.output !== edit.output || next.fit !== (edit.fit || "fixed") || pick.fps !== (edit.fps || 30) || pick.quality !== (edit.quality || "standard")) {
								commit(() => {
									edit.output = next.output;
									edit.fit = next.fit;
									edit.fps = pick.fps;
									edit.quality = pick.quality;
								});
							}
							runExport();
						},
					},
					"Export",
				),
			),
		);
	}
	exportBtn.addEventListener("click", openExport);

	// ---------- sharing: a client page, or the raw recording for another editor ----------
	const shareBtn = h("button", { class: "btn" }, "Share");
	let rawShare = project.rawShare || null;
	let sharePage = project.sharePage || null;
	let shareTab = "client";
	const hasBgFile = { value: false };

	function markShareButton() {
		shareBtn.textContent = share || rawShare ? "Shared" : "Share";
		shareBtn.classList.toggle("shared", !!(share || rawShare));
	}

	async function refreshMeta() {
		const fresh = await api(`/api/recordings/${id}`);
		lastExport = fresh.lastExport || null;
		share = fresh.share || null;
		rawShare = fresh.rawShare || null;
		sharePage = fresh.sharePage || sharePage;
		markShareButton();
	}

	async function copyText(value, button, label = "Copy link") {
		try {
			await navigator.clipboard.writeText(value);
			button.textContent = "Copied";
			setTimeout(() => (button.textContent = label), 1600);
		} catch {
			toast("Could not copy automatically. Select the link and copy it.");
		}
	}

	const linkRow = (url) => {
		const copy = h("button", { class: "btn primary" }, "Copy link");
		copy.addEventListener("click", () => copyText(url, copy));
		return h(
			"div",
			{ class: "link-row" },
			h("input", { type: "text", class: "link-field", readOnly: true, value: url, onFocus: (ev) => ev.target.select() }),
			copy,
			h("a", { class: "btn", href: url, target: "_blank" }, "Open"),
		);
	};

	async function runJob(startPath, json, title) {
		const bar = h("div", { class: "progress-fill" });
		const label = h("p", { class: "muted" }, "Starting…");
		showModal(h("h2", {}, title), h("div", { class: "progress" }, bar), label);
		try {
			await flushSave();
			let job = await api(startPath, { method: "POST", json });
			while (job.status === "running" && !disposed) {
				bar.style.width = `${Math.round(job.progress * 100)}%`;
				label.textContent = `${job.stage || "Working"} · ${Math.round(job.progress * 100)}%`;
				await new Promise((r) => setTimeout(r, 400));
				job = await api(`/api/jobs/${job.id}`);
			}
			if (job.status === "failed") throw new Error(job.error || "Upload failed");
			await refreshMeta();
			openShare();
		} catch (err) {
			showModal(
				h("h2", {}, "The upload did not finish"),
				h("pre", { class: "error-text" }, err.message),
				h("button", { class: "btn", onClick: openShare }, "Back"),
			);
		}
	}

	function clientPanel() {
		if (!lastExport) {
			return h(
				"div",
				{ class: "share-panel" },
				h("p", { class: "muted" }, "A client page plays your finished video, so export it once, then come back here."),
				h("div", { class: "btn-row" }, h("button", { class: "btn primary", onClick: openExport }, "Export video")),
			);
		}
		const page = {
			title: sharePage?.title || name,
			byline: sharePage?.byline || "",
			description: sharePage?.description || "",
			notesText: sharePage?.notesText || "",
			ctaLabel: sharePage?.ctaLabel || "",
			ctaUrl: sharePage?.ctaUrl || "",
			background: sharePage?.background || "light",
			allowDownload: !!sharePage?.allowDownload,
			comments: sharePage ? sharePage.comments !== false : true,
		};
		const field = (label, key, { area = false, placeholder = "", hint = "" } = {}) => {
			const input = h(area ? "textarea" : "input", { ...(area ? {} : { type: "text" }), value: page[key], placeholder, onInput: (e) => (page[key] = e.target.value) });
			if (area) input.value = page[key];
			return h("label", { class: "form-field" }, h("span", { class: "form-label" }, label), input, hint ? h("span", { class: "muted small" }, hint) : null);
		};
		const backgrounds = h("div", { class: "bg-row" });
		const bgNote = h("span", { class: "muted small" });
		const file = h("input", { type: "file", accept: "image/jpeg,image/png", hidden: true });
		const renderBackgrounds = () => {
			const options = [["light", "Light", "#f5f5f2"], ["warm", "Warm", "#f3e9dc"], ["dark", "Dark", "#0e0f12"], ["navy", "Navy", "#0d1530"]];
			fill(backgrounds, 
				...options.map(([key, label, colour]) =>
					h("button", { class: `bg-swatch${page.background === key ? " active" : ""}`, title: label, style: `background:${colour}`, onClick: () => { page.background = key; renderBackgrounds(); } }),
				),
				h(
					"button",
					{
						class: `bg-swatch picture${page.background === "image" ? " active" : ""}`,
						title: "Use your own picture",
						style: hasBgFile.value ? `background-image:url(/media/${id}/${hasBgFile.value}?t=${Date.now()})` : "",
						onClick: () => (hasBgFile.value ? ((page.background = "image"), renderBackgrounds()) : file.click()),
					},
					hasBgFile.value ? "" : "+",
				),
				h("button", { class: "btn small ghost", onClick: () => file.click() }, hasBgFile.value ? "Change picture" : "Add a picture"),
			);
			bgNote.textContent = page.background === "image" ? "Your picture fills the page behind the video." : "";
		};
		file.addEventListener("change", async () => {
			const picked = file.files[0];
			if (!picked) return;
			try {
				const res = await fetch(`/api/recordings/${id}/share/background`, { method: "PUT", headers: { "Content-Type": picked.type }, body: picked });
				const data = await res.json();
				if (!res.ok) throw new Error(data.error);
				hasBgFile.value = data.file;
				page.background = "image";
				renderBackgrounds();
			} catch (err) {
				toast(err.message || "That picture could not be used.", "error");
			}
		});
		renderBackgrounds();

		const toggle = (label, key, hint) =>
			h("label", { class: "row check" }, h("input", { type: "checkbox", checked: page[key], onChange: (e) => (page[key] = e.target.checked) }), h("span", {}, label, hint ? h("span", { class: "muted small" }, ` ${hint}`) : null));

		const commentsBox = h("div", { class: "owner-comments" });
		const loadComments = async () => {
			if (!share) return;
			const { comments } = await api(`/api/recordings/${id}/share/comments`).catch(() => ({ comments: [] }));
			fill(commentsBox, 
				h("span", { class: "form-label" }, comments.length ? `Comments from viewers (${comments.length})` : "No comments from viewers yet"),
				...comments.map((c) =>
					h(
						"div",
						{ class: "owner-comment" },
						h("div", {}, h("strong", {}, c.name), h("span", { class: "muted small" }, ` ${typeof c.at === "number" ? `at ${formatTime(c.at)} · ` : ""}${new Date(c.time).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`), h("p", {}, c.text)),
						h(
							"button",
							{
								class: "btn small ghost danger-ghost",
								onClick: async () => {
									if (!confirm(`Delete this comment from ${c.name}?`)) return;
									await api(`/api/recordings/${id}/share/comments/${c.id}`, { method: "DELETE" }).catch((err) => toast(err.message, "error"));
									loadComments();
								},
							},
							"Delete",
						),
					),
				),
			);
		};
		loadComments();

		const savePage = async (button) => {
			button.disabled = true;
			try {
				await api(`/api/recordings/${id}/share/page`, { method: "PUT", json: { page } });
				await refreshMeta();
				toast(share ? "Page updated. Viewers see it within a minute." : "Page settings saved.");
			} catch (err) {
				toast(err.message, "error");
			}
			button.disabled = false;
		};
		const saveBtn = h("button", { class: "btn" }, share ? "Save page" : "Save for later");
		saveBtn.addEventListener("click", () => savePage(saveBtn));
		const outdated = share && lastExport.at && share.exportAt && lastExport.at !== share.exportAt;

		return h(
			"div",
			{ class: "share-panel" },
			share
				? [linkRow(share.url), outdated ? h("p", { class: "muted small warn" }, "You exported a newer version since sharing. The link still plays the older one until you upload again.") : null]
				: h("p", { class: "muted" }, "Make a page for a client: your video with your own title, description and notes. There is no download button unless you switch it on."),
			h(
				"div",
				{ class: "form-grid" },
				field("Title", "title"),
				field("Presented by", "byline", { placeholder: "Your name or studio" }),
			),
			field("Description", "description", { area: true, placeholder: "What this video is about. Links are clickable." }),
			field("Notes", "notesText", { area: true, placeholder: "0:45 Pricing\n2:10 Timeline\nReply by Friday", hint: "One per line. Start a line with a time like 0:45 and viewers can click it to jump there." }),
			h("div", { class: "form-grid" }, field("Button text", "ctaLabel", { placeholder: "Book a call" }), field("Button link", "ctaUrl", { placeholder: "https://…" })),
			h("div", { class: "form-field" }, h("span", { class: "form-label" }, "Page background"), backgrounds, bgNote, file),
			toggle("Viewers can leave comments", "comments"),
			toggle("Show a Download button", "allowDownload", "(off for clients)"),
			share ? commentsBox : null,
			h(
				"div",
				{ class: "btn-row" },
				share
					? [saveBtn, h("button", { class: "btn", onClick: () => runJob(`/api/recordings/${id}/share`, { page }, "Uploading your video") }, outdated ? "Upload new version" : "Upload again")]
					: [h("button", { class: "btn primary", onClick: () => runJob(`/api/recordings/${id}/share`, { page }, "Uploading your video") }, "Upload and create link"), saveBtn],
				h("div", { class: "spacer" }),
				share
					? h(
							"button",
							{
								class: "btn ghost danger-ghost",
								onClick: async () => {
									if (!confirm("Stop sharing this page?\n\nThe link stops working for everyone, and the uploaded video and its comments are deleted. Your recording and export on this Mac are not touched.")) return;
									try {
										await api(`/api/recordings/${id}/share`, { method: "DELETE" });
										await refreshMeta();
										toast("Sharing stopped. The link no longer works.");
										openShare();
									} catch (err) {
										toast(err.message, "error");
									}
								},
							},
							"Stop sharing",
						)
					: null,
			),
		);
	}

	function rawPanel() {
		let note = "";
		const megabytes = rawShare ? Math.round(rawShare.bytes / 1e6) : null;
		return h(
			"div",
			{ class: "share-panel" },
			rawShare
				? [
						rawShare.editUrl ? h("p", { class: "form-label" }, "Editor link") : null,
						linkRow(rawShare.editUrl || rawShare.url),
						h(
							"p",
							{ class: "muted small" },
							rawShare.editUrl
								? "Opens this editor in their browser with your screen, camera and sound and the edit as it is now. Nothing to install. What they change shows up here the next time you open this recording, and you export the final video."
								: "This link was made before the online editor existed and only offers the files. Press Upload again to turn it into an editor link.",
						),
						h("p", { class: "muted small" }, `Shared ${new Date(rawShare.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}${megabytes ? `, ${megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${megabytes} MB`}` : ""}. The original files can also be downloaded from the link.`),
					]
				: h(
						"p",
						{ class: "muted" },
						"Hand the edit to someone else. They get a link that opens this full editor in their browser, with your screen, camera and sound and the edit as it is now. Nothing to install. Their changes come back to you here. The original files are included too, for anyone who prefers another editor.",
					),
			rawShare
				? null
				: h("label", { class: "form-field" }, h("span", { class: "form-label" }, "Note for the editor (optional)"), h("textarea", { placeholder: "What you need done", onInput: (e) => (note = e.target.value) })),
			h(
				"div",
				{ class: "btn-row" },
				h("button", { class: rawShare ? "btn" : "btn primary", onClick: () => runJob(`/api/recordings/${id}/share-raw`, { note }, "Sharing with an editor") }, rawShare ? "Upload again" : "Upload and create editor link"),
				h("div", { class: "spacer" }),
				rawShare
					? h(
							"button",
							{
								class: "btn ghost danger-ghost",
								onClick: async () => {
									if (!confirm("Stop sharing with the editor?\n\nThe link stops working and everything uploaded for it is deleted, including changes the editor saved that you have not loaded yet. Nothing on this Mac is touched.")) return;
									try {
										await api(`/api/recordings/${id}/share-raw`, { method: "DELETE" });
										await refreshMeta();
										toast("Editor link removed.");
										openShare();
									} catch (err) {
										toast(err.message, "error");
									}
								},
							},
							"Stop sharing",
						)
					: null,
			),
		);
	}

	function openShare() {
		if (!appInfo.shareEnabled) {
			showModal(
				h("h2", {}, "Share links are not set up"),
				h("p", { class: "muted" }, "This Mac has no share site connected yet. The README explains how to connect one."),
				h("button", { class: "btn", onClick: closeModal }, "Close"),
			);
			return;
		}
		const tabButton = (key, label) =>
			h("button", { class: `tab${shareTab === key ? " active" : ""}`, onClick: () => { shareTab = key; openShare(); } }, label, (key === "client" ? share : rawShare) ? h("span", { class: "tab-dot" }) : null);
		showModal(
			h("div", { class: "modal-head" }, h("h2", {}, "Share"), h("button", { class: "btn small ghost", onClick: closeModal }, "Close")),
			h("div", { class: "tabs share-tabs" }, tabButton("client", "For a client"), tabButton("raw", "For an editor")),
			shareTab === "client" ? clientPanel() : rawPanel(),
		);
		modal.firstChild.classList.add("wide");
	}
	shareBtn.addEventListener("click", openShare);
	markShareButton();
	// Is there already a background picture saved for this recording?
	(online ? Promise.resolve({ ok: false }) : fetch(`/media/${id}/share-bg.jpg`, { method: "HEAD" }))
		.then((res) => (res.ok ? "share-bg.jpg" : online ? false : fetch(`/media/${id}/share-bg.png`, { method: "HEAD" }).then((r) => (r.ok ? "share-bg.png" : false))))
		.then((found) => {
			hasBgFile.value = found;
		})
		.catch(() => {});

	// ---------- page ----------
	const nameInput = h("input", {
		class: "name-input", type: "text", value: name, maxLength: 120, title: "Rename",
		onInput: (e) => {
			name = e.target.value;
			scheduleSave();
		},
	});
	if (online) nameInput.readOnly = true;
	const centerEl = h("div", { class: "ed-center" }, h("div", { class: "ed-stage" }, canvas), transport);
	const watchLink = h("a", { class: "btn ghost", href: `/watch/${id}`, target: "_blank", hidden: !lastExport || !!online }, "Last export");

	// A thin bar under the top row: the owner's note online, or "your editor made changes" in the app.
	const notice = h("div", { class: "ed-notice", hidden: true });
	function showNotice(...content) {
		fill(notice, ...content);
		notice.hidden = false;
	}
	const hideNotice = () => {
		notice.hidden = true;
	};
	const when = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

	if (online) {
		// Online, the big button hands the edit back instead of exporting.
		exportBtn.textContent = "Finish";
		exportBtn.removeEventListener("click", openExport);
		exportBtn.addEventListener("click", async () => {
			const who = h("input", { type: "text", maxLength: 60, placeholder: "Your name", value: online.getName() });
			who.addEventListener("input", () => {
				online.setName(who.value);
				scheduleSave();
			});
			const copy = h("button", { class: "btn" }, "Copy link");
			copy.addEventListener("click", () => copyText(location.href, copy, "Copy link"));
			showModal(
				h("h2", {}, "Your edit is saved"),
				h("p", { class: "muted" }, "Every change you make here is saved online as you go. The owner sees your edit the next time they open this recording in Voyage Loom, and exports the final video from there in full quality."),
				h("label", { class: "form-field" }, h("span", { class: "form-label" }, "Your name, so they know whose edit it is"), who),
				h("p", { class: "muted small" }, "This editor plays light copies of the files so it runs smoothly in a browser. The final video is made from the originals."),
				h(
					"div",
					{ class: "btn-row" },
					copy,
					online.zip ? h("a", { class: "btn", href: online.zip, download: "" }, `Download the original files${online.zipSize ? ` (${online.zipSize})` : ""}`) : null,
					h("div", { class: "spacer" }),
					h("button", { class: "btn primary", onClick: closeModal }, "Done"),
				),
			);
			await flushSave();
		});
		if (online.note) {
			showNotice(h("strong", {}, "Note from the owner"), h("span", { class: "ed-notice-text", title: online.note }, online.note), h("button", { class: "btn small ghost", onClick: hideNotice }, "Hide"));
		}
	} else if (rawShare?.editUrl) {
		// Did the other editor save changes online since this was last looked at?
		api(`/api/recordings/${id}/share-raw/edit`)
			.then(({ remote }) => {
				if (!remote || disposed) return;
				const seen = () => api(`/api/recordings/${id}/share-raw/seen`, { method: "POST", json: { savedAt: remote.savedAt } }).catch(() => {});
				showNotice(
					h("strong", {}, "Your editor made changes"),
					h("span", { class: "ed-notice-text" }, `${remote.by ? `${remote.by} saved` : "Saved"} ${when(remote.savedAt)} in the online editor.`),
					h(
						"button",
						{
							class: "btn small primary",
							onClick: () => {
								commit(() => {
									edit = { ...edit, ...structuredClone(remote.edit) };
								});
								seen();
								hideNotice();
								toast("Loaded your editor's changes. Undo brings your own edit back.");
							},
						},
						"Load their edit",
					),
					h("button", { class: "btn small ghost", onClick: () => (seen(), hideNotice()) }, "Keep mine"),
				);
			})
			.catch(() => {});
	}

	root.append(
		h(
			"div",
			{ class: "editor" },
			h(
				"header",
				{ class: "ed-top" },
				online
					? h("div", { class: "brand ed-brand" }, h("img", { src: "/icon.svg", alt: "" }), h("span", {}, "Voyage Loom"))
					: h("button", { class: "btn ghost", onClick: () => go("#/") }, "← Recordings"),
				h("div", { class: "divider" }),
				nameInput,
				h(
					"div",
					{ class: "btn-group" },
					h("button", { class: "btn small ghost", title: "Undo (Cmd+Z)", onClick: () => restore(undoStack, redoStack) }, "Undo"),
					h("button", { class: "btn small ghost", title: "Redo (Shift+Cmd+Z)", onClick: () => restore(redoStack, undoStack) }, "Redo"),
				),
				saveLabel,
				h("div", { class: "spacer" }),
				watchLink,
				appInfo.shareEnabled ? shareBtn : null,
				exportBtn,
			),
			notice,
			h(
				"div",
				{ class: "ed-body" },
				centerEl,
				sidebar,
			),
			h("div", { class: "ed-timeline" }, tools, scroller, hint),
			mediaHost,
			modal,
		),
	);

	function onKey(event) {
		const el = event.target;
		if (el.tagName === "INPUT" && el.type !== "range" && el.type !== "checkbox") return;
		if (el.tagName === "SELECT" || el.tagName === "TEXTAREA") return;
		if (!modal.hidden) {
			if (event.key === "Escape") closeModal();
			return;
		}
		const meta = event.metaKey || event.ctrlKey;
		const key = event.key.toLowerCase();
		if (meta && key === "z") {
			event.preventDefault();
			if (event.shiftKey) restore(redoStack, undoStack);
			else restore(undoStack, redoStack);
			return;
		}
		if (meta && key === "a") {
			event.preventDefault();
			setSelection([{ a: 0, b: duration }]);
			return;
		}
		if (meta || (event.altKey && !event.key.startsWith("Arrow"))) return;
		if (event.key === " ") {
			event.preventDefault();
			togglePlay();
		} else if (LAYOUT_KEYS[event.key] && hasBoth) {
			pickTool(LAYOUT_KEYS[event.key]);
		} else if (key === "v") {
			pickTool("arrow");
		} else if (key === "x") {
			pickTool("cut");
		} else if (key === "f") {
			toggleFull();
		} else if (key === "i") {
			markIn();
		} else if (key === "o") {
			markOut();
		} else if (event.key === "Escape") {
			tool = "arrow";
			paint = null;
			clearSelection();
		} else if (event.key === "Backspace" || event.key === "Delete") {
			event.preventDefault();
			if (sel.length) pickTool("cut");
			else toast("Select a range first, or pick the Cut tool and drag over the part to remove.");
		} else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			const step = event.altKey ? 1 / FPS : event.shiftKey ? 5 : 1;
			seek(t + (event.key === "ArrowLeft" ? -step : step));
			renderActions();
		} else if (event.key === "Home") {
			seek(0);
		} else if (event.key === "End") {
			seek(duration);
		}
	}
	window.addEventListener("keydown", onKey);

	const resizeWatch = new ResizeObserver(() => {
		renderRuler();
		renderTimeline();
	});
	resizeWatch.observe(scroller);

	recompute();
	renderRuler();
	renderTimeline();
	renderActions();
	renderSidebar();
	seek(firstKeptStart(), { keepPlaying: false });
	raf = requestAnimationFrame(frame);

	return async () => {
		disposed = true;
		cancelAnimationFrame(raf);
		resizeWatch.disconnect();
		document.removeEventListener("fullscreenchange", onFullChange);
		if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
		window.removeEventListener("keydown", onKey);
		for (const m of Object.values(media)) {
			m.el.pause();
			m.el.removeAttribute("src");
			m.el.load();
		}
		await flushSave();
	};
}
