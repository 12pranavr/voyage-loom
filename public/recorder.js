import { api, fill, go, h, setLeaveGuard, shell, toast } from "/app.js";
import { LAYOUTS, SHAPES, formatTime, geometry } from "/lib/layout.mjs";
import { checklist } from "/setup.js";

const VIDEO_TYPES = [
	"video/webm;codecs=h264",
	"video/webm;codecs=vp9",
	"video/webm;codecs=vp8",
	"video/webm",
	"video/mp4",
];
const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
// Recording sharpness. The screen is never recorded larger than it really is.
const QUALITY = {
	"1080p": { label: "1080p", width: 1920, height: 1200, screenBits: 8_000_000, cameraWidth: 1920, cameraBits: 6_000_000 },
	"1440p": { label: "1440p", width: 2560, height: 1600, screenBits: 12_000_000, cameraWidth: 1920, cameraBits: 6_000_000 },
	"4k": { label: "4K", width: 3840, height: 2400, screenBits: 22_000_000, cameraWidth: 3840, cameraBits: 14_000_000 },
};
const CORNERS = { tl: "Top left", tr: "Top right", bl: "Bottom left", br: "Bottom right" };
const pickType = (list) => list.find((t) => MediaRecorder.isTypeSupported(t)) || "";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const prefs = {
	get: (k, fallback) => localStorage.getItem(`vl.${k}`) ?? fallback,
	set: (k, v) => localStorage.setItem(`vl.${k}`, v),
};

const FLOAT_CSS = `
	* { box-sizing: border-box; }
	html, body { height: 100%; }
	body { margin: 0; background: #101114; color: #fff; overflow: hidden; position: relative;
		font: 12px/1.3 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; }
	.face { position: absolute; inset: 0; }
	.face video { width: 100%; height: 100%; object-fit: cover; display: block; }
	.face video.flip { transform: scaleX(-1); }
	.timer { position: absolute; top: 8px; left: 8px; display: flex; align-items: center; gap: 6px; padding: 4px 10px 4px 8px;
		border-radius: 999px; background: rgba(12, 13, 16, 0.72); backdrop-filter: blur(8px);
		font-size: 15px; font-weight: 650; font-variant-numeric: tabular-nums; }
	.dot { width: 9px; height: 9px; border-radius: 50%; background: #8d919c; }
	.dot.rec { background: #ff4a5c; animation: pulse 1.2s infinite; }
	@keyframes pulse { 50% { opacity: 0.3; } }
	.controls { position: absolute; left: 0; right: 0; bottom: 0; padding: 26px 8px 8px; display: flex; flex-direction: column; gap: 5px;
		background: linear-gradient(transparent, rgba(8, 9, 12, 0.78)); }
	.row { display: flex; gap: 5px; }
	.row > button { flex: 1; }
	.more { opacity: 0; max-height: 0; overflow: hidden; transition: opacity 0.15s, max-height 0.15s; display: flex; flex-direction: column; gap: 5px; }
	body:hover .more { opacity: 1; max-height: 80px; }
	button { height: 28px; padding: 0 8px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.18);
		background: rgba(24, 26, 32, 0.78); color: #fff; font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; }
	button:hover { background: rgba(44, 48, 58, 0.9); }
	button.stop { background: #ff4a5c; border-color: #ff4a5c; }
	button.on { border-color: #ff7a52; box-shadow: inset 0 0 0 1px #ff7a52; }
	button:disabled { opacity: 0.45; cursor: default; }
	body.no-face { display: flex; flex-direction: column; justify-content: center; }
	body.no-face .timer { position: static; align-self: center; margin-bottom: 8px; background: none; font-size: 26px; }
	body.no-face .controls { position: static; background: none; padding: 0 8px; }
	body.no-face .more { opacity: 1; max-height: 80px; }
	[hidden] { display: none !important; }
`;
const FLOAT_SIZES = { S: [210, 210], M: [270, 270], L: [350, 350] };

function makeUploader(id, track) {
	let seq = 0;
	let failed = null;
	let chain = Promise.resolve();
	const send = async (blob, n) => {
		let lastError;
		for (let attempt = 0; attempt < 5; attempt++) {
			try {
				const res = await fetch(`/api/recordings/${id}/chunk/${track}?seq=${n}`, {
					method: "PUT",
					body: blob,
				});
				if (res.ok) return;
				lastError = new Error(`Saving failed (${res.status})`);
			} catch (err) {
				lastError = err;
			}
			await wait(300 * (attempt + 1));
		}
		throw lastError;
	};
	return {
		push(blob) {
			const n = seq++;
			chain = chain.then(async () => {
				if (failed) return;
				try {
					await send(blob, n);
				} catch (err) {
					failed = err;
				}
			});
		},
		async flush() {
			await chain;
			if (failed) throw failed;
		},
		get failed() {
			return failed;
		},
	};
}

// Stand-in picture and sound, used only by the built-in self test (?demo).
function demoStreams() {
	const timers = [];
	const makeCanvas = (w, hgt, draw) => {
		const c = document.createElement("canvas");
		c.width = w;
		c.height = hgt;
		const ctx = c.getContext("2d");
		const t0 = performance.now();
		const tick = () => draw(ctx, (performance.now() - t0) / 1000, w, hgt);
		tick();
		timers.push(setInterval(tick, 33));
		return c.captureStream(30);
	};
	const screen = makeCanvas(2560, 1600, (ctx, t, w, hgt) => {
		ctx.fillStyle = "#f4f1ea";
		ctx.fillRect(0, 0, w, hgt);
		ctx.fillStyle = "#1d2330";
		ctx.fillRect(0, 0, w, 90);
		ctx.fillStyle = "#3b6cff";
		ctx.fillRect(120 + ((t * 300) % (w - 640)), 400, 400, 260);
		ctx.fillStyle = "#1d2330";
		ctx.font = "bold 160px -apple-system, sans-serif";
		ctx.fillText(`SCREEN ${t.toFixed(1)}s`, 120, 1100);
	});
	const camera = makeCanvas(1280, 720, (ctx, t, w, hgt) => {
		ctx.fillStyle = "#3a2418";
		ctx.fillRect(0, 0, w, hgt);
		ctx.fillStyle = "#e8b48a";
		ctx.beginPath();
		ctx.arc(w / 2 + Math.sin(t * 2) * 60, hgt / 2, 190, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = "#fff";
		ctx.font = "bold 80px -apple-system, sans-serif";
		ctx.fillText(`CAM ${t.toFixed(1)}s`, 60, 110);
	});
	const audio = new AudioContext();
	const osc = audio.createOscillator();
	const gain = audio.createGain();
	const dest = audio.createMediaStreamDestination();
	osc.frequency.value = 440;
	gain.gain.value = 0.15;
	osc.connect(gain).connect(dest);
	osc.start();
	return {
		screen,
		camera,
		mic: dest.stream,
		stop() {
			timers.forEach(clearInterval);
			osc.stop();
			if (audio.state !== "closed") audio.close();
		},
	};
}

export async function mountRecorder(root, params) {
	const demoMode = params.get("demo");
	const demo = demoMode ? demoStreams() : null;

	let state = "setup"; // setup | countdown | recording | paused | saving
	let camStream = null;
	let micStream = null;
	let screenStream = null;
	let meter = null;
	let recorders = [];
	let uploaders = {};
	let startedAt = {};
	let recordingId = null;
	let markers = [];
	let currentLayout = "bubble";
	let corner = prefs.get("corner", "br");
	let elapsedBefore = 0;
	let runningSince = 0;
	let ticker = null;
	let disposed = false;
	let nativeScreen = false; // the Mac helper is recording the screen (bubble left out)
	let nativeOk = false;
	let screenMode = prefs.get("screenMode", "whole"); // whole | pick
	let quality = QUALITY[prefs.get("quality", "1440p")] ? prefs.get("quality", "1440p") : "1440p";
	let fps = prefs.get("fps", "30") === "60" ? 60 : 30;
	let float = null; // the floating bubble window
	let floatRect = null;
	let wholeScreen = false;
	const originalTitle = document.title;

	const elapsed = () =>
		elapsedBefore + (state === "recording" ? (performance.now() - runningSince) / 1000 : 0);

	// ---------- elements ----------
	const preview = h("video", { class: "cam-preview", autoplay: true, muted: true, playsInline: true });
	const previewWrap = h("div", { class: "cam-wrap", hidden: true }, preview, h("div", { class: "cam-off" }, "Camera off"));
	const cameraOnly = params.get("screen") === "0";
	const useScreen = h("input", { type: "checkbox", checked: !cameraOnly && prefs.get("screen", "1") === "1" });
	const camSelect = h("select", {});
	const micSelect = h("select", {});
	const folderSelect = h("select", {});
	const meterBar = h("div", { class: "meter-fill" });
	const nameInput = h("input", { type: "text", placeholder: "Name (optional)", maxLength: 120 });
	const startBtn = h("button", { class: "btn primary big" }, "Start recording");
	const note = h("p", { class: "muted small" });
	const problem = h("div", { class: "problem", hidden: true });
	const canFloat = "documentPictureInPicture" in window;
	const useFloat = h("input", { type: "checkbox", checked: prefs.get("float", "1") === "1" });
	useFloat.addEventListener("change", () => prefs.set("float", useFloat.checked ? "1" : "0"));
	const floatBtns = [];
	const floatButton = () => {
		const b = h("button", { class: "btn", hidden: true, onClick: openFloat }, "Show floating bubble");
		floatBtns.push(b);
		return b;
	};

	// ----- the bubble as it will appear in the video -----
	const bubble = {
		on: prefs.get("bubbleOn", "1") === "1",
		corner,
		pos: (() => {
			try {
				return JSON.parse(prefs.get("bubblePos", "null"));
			} catch {
				return null;
			}
		})(),
		size: Number(prefs.get("bubbleSize", "0.24")) || 0.24,
		shape: SHAPES[prefs.get("bubbleShape", "circle")] ? prefs.get("bubbleShape", "circle") : "circle",
		mirror: prefs.get("bubbleMirror", "0") === "1",
	};
	const saveBubble = () => {
		prefs.set("bubbleOn", bubble.on ? "1" : "0");
		prefs.set("corner", bubble.corner);
		prefs.set("bubblePos", JSON.stringify(bubble.pos));
		prefs.set("bubbleSize", String(bubble.size));
		prefs.set("bubbleShape", bubble.shape);
		prefs.set("bubbleMirror", bubble.mirror ? "1" : "0");
	};
	// Same maths as the editor and the export, so the preview is what you get.
	const previewGeometry = () =>
		geometry(
			{
				bubble,
				background: { preset: "none", padding: 0.045, radius: 0.02 },
				fit: "screen",
				output: "1080p",
			},
			{ screen: { width: window.screen.width || 16, height: window.screen.height || 10 }, camera: {} },
		);

	const pvBubbleVideo = h("video", { autoplay: true, muted: true, playsInline: true });
	const pvBubble = h("div", { class: "pv-bubble", title: "Drag to place your bubble" }, pvBubbleVideo);
	const pvFullVideo = h("video", { class: "pv-full", autoplay: true, muted: true, playsInline: true });
	const pvScreen = h(
		"div",
		{ class: "pv-screen" },
		h("div", { class: "pv-bar" }, h("i", {}), h("i", {}), h("i", {})),
		h("div", { class: "pv-lines" }, h("b", {}), h("b", {}), h("b", {}), h("b", {})),
		h("span", { class: "pv-tag" }, "Your screen"),
	);
	const pvNote = h("div", { class: "pv-note" });
	const pv = h("div", { class: "pv" }, pvScreen, pvFullVideo, pvBubble);
	const pvWrap = h("div", { class: "pv-wrap" }, h("div", { class: "pv-title" }, "How your video will look"), pv, pvNote);

	const bubbleToggle = h("input", { type: "checkbox", checked: bubble.on });
	const cornerPick = h("div", { class: "corner-pick" });
	const sizeValue = h("span", { class: "val" });
	const sizeInput = h("input", { type: "range", min: 0.12, max: 0.5, step: 0.01, value: bubble.size });
	const shapeChoice = h("div", { class: "choice" });
	const mirrorToggle = h("input", { type: "checkbox", checked: bubble.mirror });
	const bubbleControls = h(
		"div",
		{ class: "bubble-controls" },
		h("div", { class: "row" }, h("span", { class: "label" }, "Position"), cornerPick, h("span", { class: "muted small" }, "or drag it on the preview")),
		h("label", { class: "row" }, h("span", { class: "label" }, "Size"), sizeInput, sizeValue),
		h("div", { class: "row" }, h("span", { class: "label" }, "Shape"), shapeChoice),
	);
	const bubbleCard = h(
		"section",
		{ class: "opt-card" },
		h("h3", {}, "Your bubble in the video"),
		h("label", { class: "row check" }, bubbleToggle, h("span", {}, "Show my face in a bubble over the screen")),
		bubbleControls,
		h("label", { class: "row check" }, mirrorToggle, h("span", {}, "Mirror my camera")),
		h("p", { class: "muted small" }, "This is only the starting point. Everything here can be changed later in the editor."),
	);

	function renderBubble() {
		const hasScreen = useScreen.checked;
		const hasCam = !!camStream;
		const g = previewGeometry();
		const pct = (v, total) => `${(v / total) * 100}%`;
		pv.classList.toggle("no-screen", !hasScreen);
		pv.style.aspectRatio = hasScreen ? `${g.W} / ${g.H}` : "16 / 9";
		pvScreen.hidden = !hasScreen;
		Object.assign(pvScreen.style, {
			left: pct(g.screen.x, g.W), top: pct(g.screen.y, g.H), width: pct(g.screen.w, g.W), height: pct(g.screen.h, g.H),
		});
		pvScreen.style.borderRadius = g.screen.r ? "2.2% / 3.6%" : "0";
		const showBubble = hasScreen && hasCam && bubble.on;
		pvBubble.hidden = !showBubble;
		Object.assign(pvBubble.style, {
			left: pct(g.bubble.x, g.W), top: pct(g.bubble.y, g.H), width: pct(g.bubble.size, g.W), height: pct(g.bubble.size, g.H),
			borderRadius: `${SHAPES[bubble.shape].radius * 100}%`,
		});
		pvFullVideo.hidden = hasScreen || !hasCam;
		for (const v of [pvBubbleVideo, pvFullVideo]) {
			v.classList.toggle("flip", bubble.mirror);
			if (v.srcObject !== camStream) v.srcObject = camStream;
		}
		pvNote.textContent = !hasScreen
			? hasCam ? "Camera only: you fill the whole frame." : "Turn on the screen or a camera to record."
			: !hasCam ? "Screen only: no camera is selected."
			: bubble.on ? "Drag the bubble to place it. Use Size and Shape on the right."
			: "Screen only to start with. Your camera is still recorded, so you can bring yourself in later in the editor.";

		bubbleCard.hidden = !(hasScreen && hasCam);
		bubbleControls.classList.toggle("off", !bubble.on);
		sizeValue.textContent = `${Math.round(bubble.size * 100)}%`;
		fill(cornerPick, 
			...Object.keys(CORNERS).map((c) =>
				h("button", {
					class: `corner ${c}${!bubble.pos && bubble.corner === c ? " active" : ""}`,
					title: CORNERS[c],
					onClick: (e) => {
						e.preventDefault();
						bubble.corner = c;
						bubble.pos = null;
						saveBubble();
						renderBubble();
					},
				}),
			),
		);
		fill(shapeChoice, 
			...Object.entries(SHAPES).map(([key, shape]) =>
				h(
					"button",
					{
						class: bubble.shape === key ? "active" : "",
						onClick: (e) => {
							e.preventDefault();
							bubble.shape = key;
							saveBubble();
							renderBubble();
						},
					},
					shape.label,
				),
			),
		);
	}
	bubbleToggle.addEventListener("change", () => {
		bubble.on = bubbleToggle.checked;
		saveBubble();
		renderBubble();
	});
	mirrorToggle.addEventListener("change", () => {
		bubble.mirror = mirrorToggle.checked;
		saveBubble();
		renderBubble();
	});
	sizeInput.addEventListener("input", () => {
		bubble.size = Number(sizeInput.value);
		saveBubble();
		renderBubble();
	});
	// Drag the bubble on the preview to place it anywhere. Near a corner it snaps there.
	pvBubble.addEventListener("pointerdown", (event) => {
		event.preventDefault();
		pvBubble.setPointerCapture(event.pointerId);
		const rect = pv.getBoundingClientRect();
		const box = pvBubble.getBoundingClientRect();
		const dx = event.clientX - (box.left + box.width / 2);
		const dy = event.clientY - (box.top + box.height / 2);
		const move = (e) => {
			bubble.pos = {
				x: Math.min(1, Math.max(0, (e.clientX - dx - rect.left) / rect.width)),
				y: Math.min(1, Math.max(0, (e.clientY - dy - rect.top) / rect.height)),
			};
			renderBubble();
		};
		const up = () => {
			pvBubble.removeEventListener("pointermove", move);
			pvBubble.removeEventListener("pointerup", up);
			const placed = previewGeometry().bubble;
			for (const c of Object.keys(CORNERS)) {
				const snap = geometry(
					{ bubble: { ...bubble, corner: c, pos: null }, background: { preset: "none", padding: 0.045, radius: 0.02 }, fit: "screen", output: "1080p" },
					{ screen: { width: window.screen.width || 16, height: window.screen.height || 10 }, camera: {} },
				).bubble;
				if (Math.hypot(snap.x - placed.x, snap.y - placed.y) < 60) {
					bubble.corner = c;
					bubble.pos = null;
				}
			}
			saveBubble();
			renderBubble();
		};
		pvBubble.addEventListener("pointermove", move);
		pvBubble.addEventListener("pointerup", up);
	});

	const qualityChoice = h("div", { class: "choice" });
	const fpsChoice = h("div", { class: "choice" });
	const qualityNote = h("p", { class: "muted small" });
	function renderQuality() {
		const pick = (container, options, current, onPick) =>
			fill(container, 
				...options.map(([value, label]) =>
					h(
						"button",
						{
							class: value === current ? "active" : "",
							onClick: (e) => {
								e.preventDefault();
								if (value !== current) onPick(value);
							},
						},
						label,
					),
				),
			);
		pick(qualityChoice, Object.entries(QUALITY).map(([k, q]) => [k, q.label]), quality, (value) => {
			const cameraChanged = QUALITY[value].cameraWidth !== QUALITY[quality].cameraWidth;
			quality = value;
			prefs.set("quality", value);
			renderQuality();
			if (cameraChanged && !demo) openCamera();
		});
		pick(fpsChoice, [[30, "30 fps"], [60, "60 fps"]], fps, (value) => {
			fps = value;
			prefs.set("fps", String(value));
			renderQuality();
		});
		// What this Mac's screen can actually give.
		const realWidth = Math.round(window.screen.width * (window.devicePixelRatio || 1));
		const realHeight = Math.round(window.screen.height * (window.devicePixelRatio || 1));
		const got = Math.min(realWidth, QUALITY[quality].width);
		qualityNote.textContent =
			got < QUALITY[quality].width
				? `Your screen is ${realWidth} × ${realHeight}, so ${QUALITY[quality].label} records every pixel of it (${got} wide). ${fps === 60 ? "60 fps is smoother but makes bigger files." : ""}`
				: `Records the screen ${got} pixels wide. ${fps === 60 ? "60 fps is smoother but makes bigger files." : "Pick 4K for the sharpest text."}`;
	}

	const modeChoice = h("div", { class: "choice" });
	const modeNote = h("p", { class: "muted small" });
	const modeRow = h("div", { class: "mode-row", hidden: true }, modeChoice, modeNote);
	function renderMode() {
		modeRow.hidden = !nativeOk || !useScreen.checked;
		fill(modeChoice, 
			...[
				["whole", "Whole screen"],
				["pick", "A window or tab"],
			].map(([value, label]) =>
				h(
					"button",
					{
						class: screenMode === value ? "active" : "",
						onClick: (e) => {
							e.preventDefault();
							screenMode = value;
							prefs.set("screenMode", value);
							renderMode();
						},
					},
					label,
				),
			),
		);
		modeNote.textContent =
			screenMode === "whole"
				? "Records everything on your screen. Your floating bubble stays out of the video: only you see it."
				: "Chrome asks which window or tab to record. The floating bubble is not in the video.";
	}

	// Shows only what still needs allowing; reloads the devices when something is granted.
	const setupChecks = checklist({
		compact: true,
		onChange: async (now, before) => {
			if (!before || demo) return;
			if (now.camera !== before.camera || now.microphone !== before.microphone) {
				await loadDevices();
				await openCamera();
				await openMic();
			}
		},
	});

	const setupOptions = h(
		"div",
		{ class: "rec-options" },
		setupChecks.el,
		h(
			"section",
			{ class: "opt-card" },
			h("h3", {}, "What to record"),
			h("label", { class: "row check" }, useScreen, h("span", {}, "Record my screen")),
			modeRow,
			h("div", { class: "row" }, h("span", { class: "label" }, "Sharpness"), qualityChoice),
			h("div", { class: "row" }, h("span", { class: "label" }, "Smoothness"), fpsChoice),
			qualityNote,
			h("label", { class: "row" }, h("span", { class: "label" }, "Camera"), camSelect),
			h(
				"label",
				{ class: "row" },
				h("span", { class: "label" }, "Microphone"),
				h("div", { class: "stack" }, micSelect, h("div", { class: "meter" }, meterBar)),
			),
		),
		bubbleCard,
		h(
			"section",
			{ class: "opt-card" },
			h("h3", {}, "Save as"),
			h("label", { class: "row" }, h("span", { class: "label" }, "Folder"), folderSelect),
			h("label", { class: "row" }, h("span", { class: "label" }, "Name"), nameInput),
		),
		canFloat
			? h("label", { class: "row check" }, useFloat, h("span", {}, "Show my floating bubble while recording (face, timer, Pause and Stop). Only you see it."))
			: null,
		h("div", { class: "btn-row" }, startBtn, h("span", { class: "muted small" }, "No time limit")),
		problem,
		note,
	);

	const bigTime = h("div", { class: "live-time" }, "0:00");
	const liveStatus = h("div", { class: "live-status" }, "Recording");
	const pauseBtn = h("button", { class: "btn" }, "Pause");
	const stopBtn = h("button", { class: "btn danger big" }, "Stop and edit");
	const layoutBtns = h("div", { class: "seg-buttons" });
	const layoutBox = h(
		"div",
		{ class: "live-layout" },
		h("div", { class: "muted small" }, "Optional: mark the layout as you go. You can also do it later in the editor."),
		layoutBtns,
	);
	const liveTip = h("p", { class: "muted small" });
	const livePanel = h(
		"div",
		{ class: "rec-live", hidden: true },
		h("div", { class: "live-head" }, h("div", { class: "live-dot" }), liveStatus),
		bigTime,
		h("div", { class: "live-actions" }, pauseBtn, stopBtn),
		layoutBox,
		floatButton(),
		liveTip,
	);
	const countdown = h("div", { class: "countdown", hidden: true });
	const stage = h(
		"div",
		{ class: "rec-setup" },
		h("div", { class: "rec-left" }, pvWrap, previewWrap),
		h("div", { class: "rec-side" }, setupOptions, livePanel),
	);

	const frame = shell(root, "record");
	frame.setFooter(
		h("div", { class: "side-card-title" }, "No time limit"),
		h("p", {}, "Record as long as you like. Everything is saved to your Voyage Loom folder as you go."),
	);
	frame.main.append(
		h("header", { class: "main-head" }, h("h1", {}, "New recording")),
		h("main", { class: "page" }, h("div", { class: "panel" }, stage, countdown)),
	);
	frame.refreshFolders().then((folders) => {
		const wanted = params.get("folder") || "";
		fill(folderSelect, 
			h("option", { value: "" }, "No folder"),
			...folders.map((f) => h("option", { value: f.id, selected: f.id === wanted }, f.name)),
		);
	});

	// ---------- devices ----------
	const stopStream = (stream) => stream?.getTracks().forEach((t) => t.stop());

	function fillSelect(select, devices, saved, offLabel) {
		fill(select, h("option", { value: "off" }, offLabel));
		devices.forEach((d, i) => {
			select.append(h("option", { value: d.deviceId }, d.label || `Device ${i + 1}`));
		});
		const values = [...select.options].map((o) => o.value);
		select.value = values.includes(saved) ? saved : devices[0]?.deviceId || "off";
	}

	async function loadDevices() {
		if (demo) {
			fillSelect(camSelect, [{ deviceId: "demo", label: "Self-test camera" }], "demo", "No camera");
			fillSelect(micSelect, [{ deviceId: "demo", label: "Self-test microphone" }], "demo", "No microphone");
			return;
		}
		const state = async (name) => {
			try {
				return (await navigator.permissions.query({ name })).state;
			} catch {
				return "prompt";
			}
		};
		const video = (await state("camera")) === "granted";
		const audio = (await state("microphone")) === "granted";
		if (video || audio) {
			try {
				stopStream(await navigator.mediaDevices.getUserMedia({ video, audio }));
			} catch {
				// The checklist above the options explains what is missing.
			}
		}
		const devices = await navigator.mediaDevices.enumerateDevices();
		fillSelect(camSelect, devices.filter((d) => d.kind === "videoinput" && d.deviceId), prefs.get("cam", ""), "No camera");
		fillSelect(micSelect, devices.filter((d) => d.kind === "audioinput" && d.deviceId), prefs.get("mic", ""), "No microphone");
	}

	async function openCamera() {
		if (!demo) stopStream(camStream);
		camStream = null;
		if (camSelect.value !== "off") {
			try {
				// Always ask for a normal wide 16:9 picture. Asking for more than the camera has
				// can make Chrome hand back a tall, cropped picture instead.
				camStream = demo
					? demo.camera
					: await navigator.mediaDevices.getUserMedia({
							video: {
								deviceId: { exact: camSelect.value },
								width: { ideal: 1920 },
								height: { ideal: 1080 },
								aspectRatio: { ideal: 16 / 9 },
								frameRate: { ideal: 30 },
							},
						});
				if (!demo) {
					const track = camStream.getVideoTracks()[0];
					const caps = track.getCapabilities?.() || {};
					// Only go to 4K when this camera really has it.
					if (quality === "4k" && caps.width?.max >= 3840 && caps.height?.max >= 2160) {
						await track.applyConstraints({ width: { ideal: 3840 }, height: { ideal: 2160 }, aspectRatio: { ideal: 16 / 9 } }).catch(() => {});
					}
					const got = track.getSettings();
					if (got.height > got.width) {
						await track.applyConstraints({ width: { exact: 1920 }, height: { exact: 1080 } }).catch(() => {});
					}
				}
			} catch (err) {
				toast(`Could not open that camera: ${err.message}`, "error");
				camSelect.value = "off";
			}
		}
		preview.srcObject = camStream;
		previewWrap.classList.toggle("off", !camStream);
		renderBubble();
		updateFloat();
	}

	async function openMic() {
		if (!demo) stopStream(micStream);
		micStream = null;
		meter?.stop();
		meter = null;
		meterBar.style.width = "0%";
		if (micSelect.value === "off") return;
		try {
			micStream = demo
				? demo.mic
				: await navigator.mediaDevices.getUserMedia({
						audio: {
							deviceId: { exact: micSelect.value },
							echoCancellation: false,
							noiseSuppression: true,
							autoGainControl: true,
						},
					});
		} catch (err) {
			toast(`Could not open that microphone: ${err.message}`, "error");
			micSelect.value = "off";
			return;
		}
		const ctx = new AudioContext();
		const analyser = ctx.createAnalyser();
		analyser.fftSize = 512;
		ctx.createMediaStreamSource(micStream).connect(analyser);
		const data = new Uint8Array(analyser.fftSize);
		let raf = 0;
		const loop = () => {
			analyser.getByteTimeDomainData(data);
			let peak = 0;
			for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
			meterBar.style.width = `${Math.min(100, peak * 160)}%`;
			raf = requestAnimationFrame(loop);
		};
		loop();
		meter = {
			stop() {
				cancelAnimationFrame(raf);
				if (ctx.state !== "closed") ctx.close();
			},
		};
	}

	camSelect.addEventListener("change", () => {
		prefs.set("cam", camSelect.value);
		openCamera();
	});
	micSelect.addEventListener("change", () => {
		prefs.set("mic", micSelect.value);
		openMic();
	});
	useScreen.addEventListener("change", () => {
		if (!cameraOnly) prefs.set("screen", useScreen.checked ? "1" : "0");
		renderMode();
		renderBubble();
	});

	// ---------- floating bubble (stays on top of every app) ----------
	function openFloat() {
		if (!canFloat) return Promise.resolve();
		if (float) {
			float.win.focus();
			return Promise.resolve();
		}
		const [width, height] = FLOAT_SIZES[prefs.get("floatSize", "M")] || FLOAT_SIZES.M;
		return window.documentPictureInPicture
			.requestWindow({ width, height: camStream ? height : 130 })
			.then(buildFloat)
			.catch(() => {
				// Chrome only opens it straight after a click. The button on the page is the fallback.
				floatBtns.forEach((b) => (b.hidden = false));
			});
	}

	function buildFloat(win) {
		const doc = win.document;
		const el = (tag, props = {}, ...kids) => {
			const node = doc.createElement(tag);
			Object.assign(node, props);
			node.append(...kids);
			return node;
		};
		doc.head.append(el("style", { textContent: FLOAT_CSS }));
		doc.title = "Voyage Loom";
		const video = el("video", { autoplay: true, muted: true, playsInline: true, className: "flip" });
		const face = el("div", { className: "face" }, video);
		const dot = el("span", { className: "dot" });
		const time = el("span", {}, "0:00");
		const pause = el("button", { onclick: togglePause }, "Pause");
		const stopBtn2 = el("button", { className: "stop", onclick: () => stop() }, "Stop");
		const layoutRow = el("div", { className: "row" });
		const sizeBtn = (name) =>
			el(
				"button",
				{
					title: `Bubble size ${name}`,
					onclick: () => {
						prefs.set("floatSize", name);
						try {
							// Keep the window's title bar: change only the picture area.
							const chrome = win.outerHeight - win.innerHeight;
							win.resizeTo(FLOAT_SIZES[name][0], FLOAT_SIZES[name][1] + chrome);
						} catch {
							// Older Chrome: resize the window by dragging its edge instead.
						}
					},
				},
				name,
			);
		const flip = el("button", { title: "Flip the preview", onclick: () => video.classList.toggle("flip") }, "Flip");
		const sizes = el("div", { className: "row" }, sizeBtn("S"), sizeBtn("M"), sizeBtn("L"), flip);
		const more = el("div", { className: "more" }, layoutRow, sizes);
		doc.body.append(
			face,
			el("div", { className: "timer" }, dot, time),
			el("div", { className: "controls" }, more, el("div", { className: "row" }, pause, stopBtn2)),
		);
		float = { win, doc, video, face, dot, time, pause, stop: stopBtn2, layoutRow, sizes, el };
		win.addEventListener("pagehide", () => {
			float = null;
			floatBtns.forEach((b) => {
				b.hidden = false;
				b.textContent = "Show floating bubble";
			});
		});
		floatBtns.forEach((b) => (b.hidden = true));
		updateFloat();
	}

	// Where the floating window sits, as a share of the screen it is on.
	function readFloatRect() {
		if (!float) return;
		const { win } = float;
		const scr = win.screen;
		if (!scr?.width || !scr?.height) return;
		const left = scr.isExtended ? scr.availLeft || 0 : 0;
		const top = scr.isExtended ? scr.availTop || 0 : 0;
		floatRect = {
			x: (win.screenX - left) / scr.width,
			y: (win.screenY - top) / scr.height,
			w: win.outerWidth / scr.width,
			h: win.outerHeight / scr.height,
		};
	}

	function updateFloat() {
		if (!float) return;
		const live = state === "recording" || state === "paused";
		float.face.hidden = !camStream;
		float.doc.body.classList.toggle("no-face", !camStream);
		if (camStream && float.video.srcObject !== camStream) float.video.srcObject = camStream;
		float.dot.className = `dot${state === "recording" ? " rec" : ""}`;
		float.time.textContent = state === "saving" ? "Saving…" : formatTime(elapsed());
		float.pause.textContent = state === "paused" ? "Resume" : "Pause";
		float.pause.disabled = !live;
		float.stop.disabled = !live;
		const both = uploaders.screen && uploaders.camera;
		float.layoutRow.hidden = !live || !both;
		fill(float.layoutRow, 
			...(both
				? Object.entries({ bubble: "Both", camera: "Me", screen: "Screen" }).map(([key, label]) =>
						float.el("button", { className: currentLayout === key ? "on" : "", title: LAYOUTS[key].label, onclick: () => markLayout(key) }, label),
					)
				: []),
		);
	}

	// ---------- recording ----------
	function markLayout(key) {
		if (currentLayout === key || state === "saving") return;
		currentLayout = key;
		markers.push({ t: elapsed(), layout: key });
		renderLayoutButtons();
		updateFloat();
	}

	function renderLayoutButtons() {
		const both = uploaders.screen && uploaders.camera;
		layoutBox.hidden = !both;
		fill(layoutBtns, 
			...(both
				? Object.entries(LAYOUTS).map(([key, info]) =>
						h("button", { class: `seg-btn layout-${key}${currentLayout === key ? " active" : ""}`, onClick: () => markLayout(key) }, info.label),
					)
				: []),
		);
	}

	function updateClock() {
		const label = formatTime(elapsed());
		bigTime.textContent = label;
		document.title = `${state === "paused" ? "Paused" : "● REC"} ${label}`;
		if (float) float.time.textContent = label;
	}

	async function start() {
		if (state !== "setup") return;
		problem.hidden = true;
		const wantScreen = useScreen.checked;
		if (!wantScreen && !camStream) {
			toast("Turn on the screen or a camera to record.", "error");
			return;
		}
		startBtn.disabled = true;
		// Both of these must be asked for straight from the click, so no awaiting in between.
		const demoNative = !!demo && params.get("native") === "1";
		nativeScreen = wantScreen && nativeOk && (demoNative || (!demo && screenMode === "whole"));
		const screenRequest =
			wantScreen && !demo && !nativeScreen
				? navigator.mediaDevices.getDisplayMedia({
						video: { frameRate: { ideal: fps, max: fps }, width: { max: QUALITY[quality].width }, height: { max: QUALITY[quality].height } },
						audio: true,
						systemAudio: "include",
						selfBrowserSurface: "exclude",
						surfaceSwitching: "include",
					})
				: null;
		const openedForThis = canFloat && useFloat.checked && !float;
		const floatReady = openedForThis ? openFloat() : Promise.resolve();
		try {
			if (wantScreen && !nativeScreen) screenStream = demo ? demo.screen : await screenRequest;
		} catch (err) {
			startBtn.disabled = false;
			await floatReady;
			if (openedForThis) float?.win.close();
			if (err.name !== "NotAllowedError") toast(`Could not capture the screen: ${err.message}`, "error");
			return;
		}
		await floatReady;
		wholeScreen = demo
			? params.get("whole") === "1"
			: screenStream?.getVideoTracks()[0]?.getSettings?.().displaySurface === "monitor";

		const plan = [];
		if (nativeScreen) plan.push({ track: "screen", native: true, options: { mimeType: "native" } });
		const videoType = pickType(VIDEO_TYPES);
		const audioType = pickType(AUDIO_TYPES);
		if (screenStream) {
			plan.push({
				track: "screen",
				stream: new MediaStream(screenStream.getVideoTracks()),
				options: { mimeType: videoType, videoBitsPerSecond: Math.round(QUALITY[quality].screenBits * (fps === 60 ? 1.4 : 1)) },
			});
			if (screenStream.getAudioTracks().length) {
				plan.push({
					track: "system",
					stream: new MediaStream(screenStream.getAudioTracks()),
					options: { mimeType: audioType, audioBitsPerSecond: 160_000 },
				});
			}
		}
		if (camStream) {
			plan.push({
				track: "camera",
				stream: new MediaStream(camStream.getVideoTracks()),
				options: { mimeType: videoType, videoBitsPerSecond: QUALITY[quality].cameraBits },
			});
		}
		if (micStream) {
			plan.push({
				track: "mic",
				stream: new MediaStream(micStream.getAudioTracks()),
				options: { mimeType: audioType, audioBitsPerSecond: 160_000 },
			});
		}

		try {
			const created = await api("/api/recordings", {
				method: "POST",
				json: {
					name: nameInput.value,
					folder: folderSelect.value || null,
					tracks: Object.fromEntries(plan.map((p) => [p.track, { mime: p.options.mimeType }])),
				},
			});
			recordingId = created.id;
			if (nativeScreen) uploaders.screen = { failed: null, flush: async () => {} };
			recorders = plan.filter((p) => !p.native).map((p) => {
				const rec = new MediaRecorder(p.stream, p.options);
				const uploader = makeUploader(recordingId, p.track);
				uploaders[p.track] = uploader;
				rec.ondataavailable = (e) => e.data.size && uploader.push(e.data);
				rec.onerror = (e) => toast(`Recording problem on ${p.track}: ${e.error?.message || "unknown"}`, "error");
				return { track: p.track, rec };
			});
		} catch (err) {
			startBtn.disabled = false;
			if (!demo) stopStream(screenStream);
			screenStream = null;
			toast(err.message, "error");
			return;
		}

		setLeaveGuard(() => state !== "setup");
		state = "countdown";
		stage.hidden = true;
		countdown.hidden = false;
		for (let i = demo ? 0 : 3; i > 0; i--) {
			countdown.textContent = String(i);
			document.title = `Starting in ${i}`;
			await wait(1000);
			if (disposed) return;
		}
		countdown.hidden = true;
		stage.hidden = false;
		pvWrap.hidden = true;
		previewWrap.hidden = false;
		setupOptions.hidden = true;
		livePanel.hidden = false;

		if (nativeScreen) {
			try {
				const capture = await api(`/api/recordings/${recordingId}/capture/start`, { method: "POST", json: { quality, fps } });
				startedAt.screen = capture.wall;
			} catch (err) {
				backToSetup();
				showCaptureProblem(err);
				return;
			}
		}
		for (const r of recorders) {
			startedAt[r.track] = Date.now();
			r.rec.start(1000);
		}
		screenStream?.getVideoTracks()[0]?.addEventListener("ended", () => stop());
		const bothTracks = uploaders.screen && uploaders.camera;
		currentLayout = bothTracks ? (bubble.on ? "bubble" : "screen") : uploaders.camera ? "camera" : "screen";
		if (bothTracks && !bubble.on) markers.push({ t: 0, layout: "screen" });
		state = "recording";
		runningSince = performance.now();
		liveTip.textContent = nativeScreen
			? "Recording your whole screen. The floating bubble is not in the video, only you can see it. Switch to what you want to show. Stop from the bubble or from here."
			: wholeScreen
			? "You are recording your whole screen, including this page while it is in front. Switch to what you want to show, and park the floating bubble where you want your face: the final video puts a clean bubble on that spot. Stop from the bubble, from here, or with Chrome's \"Stop sharing\" button."
			: "Switch to the window you are sharing. Stop from the floating bubble, from here, or with Chrome's \"Stop sharing\" button.";
		renderLayoutButtons();
		updateClock();
		updateFloat();
		if (canFloat && !float) floatBtns.forEach((b) => (b.hidden = false));
		ticker = setInterval(() => {
			updateClock();
			readFloatRect();
			const broken = Object.values(uploaders).find((u) => u.failed);
			if (broken && state !== "saving") {
				toast("Voyage Loom could not save part of the recording. Stopping to protect what is saved so far.", "error");
				stop();
			}
		}, 250);
	}

	function backToSetup() {
		clearInterval(ticker);
		state = "setup";
		recorders = [];
		uploaders = {};
		startedAt = {};
		markers = [];
		countdown.hidden = true;
		stage.hidden = false;
		pvWrap.hidden = false;
		previewWrap.hidden = true;
		livePanel.hidden = true;
		setupOptions.hidden = false;
		startBtn.disabled = false;
		setLeaveGuard(null);
		document.title = originalTitle;
		updateFloat();
	}

	function showCaptureProblem(err) {
		const needsPermission = !!err.data?.permission;
		fill(problem, 
			h("strong", {}, needsPermission ? "macOS needs your OK to record the screen" : "Whole-screen recording could not start"),
			h(
				"p",
				{},
				needsPermission
					? "Open the Setup checklist in the sidebar and press Allow screen recording. It shows exactly which switch to turn on."
					: err.message,
			),
			h(
				"div",
				{ class: "btn-row" },
				needsPermission
					? h("button", { class: "btn small", onClick: () => api("/api/open-screen-settings", { method: "POST" }) }, "Open Screen Recording settings")
					: null,
				h(
					"button",
					{
						class: "btn small ghost",
						onClick: () => {
							screenMode = "pick";
							renderMode();
							problem.hidden = true;
						},
					},
					"Use \"A window or tab\" instead",
				),
			),
		);
		problem.hidden = false;
	}

	function togglePause() {
		if (state === "recording") {
			elapsedBefore = elapsed();
			state = "paused";
			recorders.forEach((r) => r.rec.state === "recording" && r.rec.pause());
			if (nativeScreen) api(`/api/recordings/${recordingId}/capture/pause`, { method: "POST" }).catch(() => {});
			pauseBtn.textContent = "Resume";
			liveStatus.textContent = "Paused";
			livePanel.classList.add("paused");
		} else if (state === "paused") {
			recorders.forEach((r) => r.rec.state === "paused" && r.rec.resume());
			if (nativeScreen) api(`/api/recordings/${recordingId}/capture/resume`, { method: "POST" }).catch(() => {});
			state = "recording";
			runningSince = performance.now();
			pauseBtn.textContent = "Pause";
			liveStatus.textContent = "Recording";
			livePanel.classList.remove("paused");
		}
		updateClock();
		updateFloat();
	}

	async function stop(navigate = true) {
		if (state !== "recording" && state !== "paused") return;
		const duration = elapsed();
		elapsedBefore = duration;
		state = "saving";
		clearInterval(ticker);
		liveStatus.textContent = "Saving…";
		livePanel.classList.add("saving");
		pauseBtn.disabled = true;
		stopBtn.disabled = true;
		document.title = "Saving…";
		updateFloat();

		await Promise.all(
			recorders.map(
				({ rec }) =>
					new Promise((resolve) => {
						if (rec.state === "inactive") return resolve();
						rec.addEventListener("stop", resolve, { once: true });
						rec.stop();
					}),
			),
		);
		if (nativeScreen) await api(`/api/recordings/${recordingId}/capture/stop`, { method: "POST" }).catch(() => {});
		if (!demo) {
			stopStream(screenStream);
			stopStream(camStream);
			stopStream(micStream);
		}
		meter?.stop();
		readFloatRect();
		const bubbleChoice = { corner: bubble.corner, pos: bubble.pos, size: bubble.size, shape: bubble.shape, mirror: bubble.mirror };
		if (wholeScreen && float && floatRect) bubbleChoice.rect = floatRect;
		float?.win.close();

		try {
			await Promise.allSettled(Object.values(uploaders).map((u) => u.flush()));
			const first = Math.min(...Object.values(startedAt));
			const offsets = Object.fromEntries(
				Object.entries(startedAt).map(([track, at]) => [track, (at - first) / 1000]),
			);
			await api(`/api/recordings/${recordingId}/finalize`, {
				method: "POST",
				json: { duration, offsets, markers, bubble: bubbleChoice },
			});
			state = "setup";
			setLeaveGuard(null);
			document.title = originalTitle;
			window.focus();
			if (navigate && !disposed) go(`#/edit/${recordingId}`);
		} catch (err) {
			state = "setup";
			setLeaveGuard(null);
			document.title = originalTitle;
			toast(err.message, "error");
			if (navigate && !disposed) go("#/");
		}
	}

	startBtn.addEventListener("click", start);
	pauseBtn.addEventListener("click", togglePause);
	stopBtn.addEventListener("click", () => stop());

	// Start stays off until the camera and microphone are ready, so a recording
	// can never begin without them by accident.
	startBtn.disabled = true;
	startBtn.textContent = "Getting camera and microphone…";
	const waitingNote = setTimeout(() => {
		if (startBtn.disabled && !note.textContent) {
			note.textContent = "Still waiting for the camera and microphone. If Chrome is asking for permission, choose Allow.";
		}
	}, 4000);
	renderBubble();
	renderQuality();
	nativeOk = await api("/api/info").then((info) => !!info.nativeCapture).catch(() => false);
	renderMode();
	await loadDevices();
	await openCamera();
	await openMic();
	clearTimeout(waitingNote);
	if (!demo) setupChecks.refresh();
	if (note.textContent.startsWith("Still waiting")) note.textContent = "";
	startBtn.disabled = false;
	startBtn.textContent = "Start recording";

	if (demoMode === "auto") {
		const secs = Number(params.get("secs")) || 6;
		start().then(async () => {
			await wait((secs * 1000) / 3);
			if (state === "recording") markLayout("camera");
			await wait((secs * 1000) / 3);
			if (state === "recording") markLayout("bubble");
			await wait((secs * 1000) / 3);
			stop();
		});
	}

	return async () => {
		disposed = true;
		clearInterval(ticker);
		if (state === "recording" || state === "paused") await stop(false);
		if (!demo) {
			stopStream(screenStream);
			stopStream(camStream);
			stopStream(micStream);
		}
		meter?.stop();
		float?.win.close();
		demo?.stop();
		setLeaveGuard(null);
		document.title = originalTitle;
	};
}
