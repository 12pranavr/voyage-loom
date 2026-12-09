import { api, go, h, setLeaveGuard, shell, toast } from "/app.js";
import { LAYOUTS, formatTime } from "/lib/layout.mjs";

const VIDEO_TYPES = [
	"video/webm;codecs=h264",
	"video/webm;codecs=vp9",
	"video/webm;codecs=vp8",
	"video/webm",
	"video/mp4",
];
const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
const CORNERS = { tl: "Top left", tr: "Top right", bl: "Bottom left", br: "Bottom right" };
const pickType = (list) => list.find((t) => MediaRecorder.isTypeSupported(t)) || "";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const prefs = {
	get: (k, fallback) => localStorage.getItem(`vl.${k}`) ?? fallback,
	set: (k, v) => localStorage.setItem(`vl.${k}`, v),
};

const FLOAT_CSS = `
	* { box-sizing: border-box; }
	body { margin: 0; padding: 12px; background: #0c0d10; color: #ecebe6; text-align: center;
		font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
		display: flex; flex-direction: column; align-items: center; gap: 10px; }
	video { width: 150px; height: 150px; border-radius: 50%; object-fit: cover; transform: scaleX(-1); background: #14161b; }
	.time { font-size: 30px; font-weight: 650; font-variant-numeric: tabular-nums; line-height: 1; }
	.status { font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase; color: #8d919c; }
	.status.rec { color: #ff5263; }
	.row { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; }
	button { height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid #272b34; background: #1b1e25;
		color: #ecebe6; font: inherit; font-weight: 550; cursor: pointer; }
	button:hover { background: #242832; }
	button.stop { background: #ff5263; border-color: #ff5263; color: #1c0508; }
	button.on { border-color: #ff6a3d; box-shadow: inset 0 0 0 1px #ff6a3d; }
	button:disabled { opacity: 0.45; cursor: default; }
	.note { font-size: 11px; color: #8d919c; max-width: 220px; }
	[hidden] { display: none !important; }
`;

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
	let float = null; // the floating camera + controls window
	let wholeScreen = false;
	const originalTitle = document.title;

	const elapsed = () =>
		elapsedBefore + (state === "recording" ? (performance.now() - runningSince) / 1000 : 0);

	// ---------- elements ----------
	const preview = h("video", { class: "cam-preview", autoplay: true, muted: true, playsInline: true });
	const previewWrap = h("div", { class: "cam-wrap" }, preview, h("div", { class: "cam-off" }, "Camera off"));
	const cameraOnly = params.get("screen") === "0";
	const useScreen = h("input", { type: "checkbox", checked: !cameraOnly && prefs.get("screen", "1") === "1" });
	const camSelect = h("select", {});
	const micSelect = h("select", {});
	const meterBar = h("div", { class: "meter-fill" });
	const nameInput = h("input", { type: "text", placeholder: "Name (optional)", maxLength: 120 });
	const startBtn = h("button", { class: "btn primary big" }, "Start recording");
	const note = h("p", { class: "muted small" });
	const cornerPick = h("div", { class: "corner-pick" });
	const cornerLabel = h("span", { class: "muted small" });
	const canFloat = "documentPictureInPicture" in window;
	const floatBtns = [];
	const floatButton = () => {
		const b = h("button", { class: "btn", hidden: !canFloat, onClick: openFloat }, "Float camera and controls");
		floatBtns.push(b);
		return b;
	};

	function renderCorners() {
		cornerLabel.textContent = CORNERS[corner];
		cornerPick.replaceChildren(
			...Object.keys(CORNERS).map((c) =>
				h("button", {
					class: `corner ${c}${corner === c ? " active" : ""}`,
					title: CORNERS[c],
					onClick: (e) => {
						e.preventDefault();
						corner = c;
						prefs.set("corner", c);
						renderCorners();
					},
				}),
			),
		);
	}

	const setupOptions = h(
		"div",
		{ class: "rec-options" },
		h("label", { class: "row check" }, useScreen, h("span", {}, "Record my screen")),
		h("label", { class: "row" }, h("span", { class: "label" }, "Camera"), camSelect),
		h(
			"label",
			{ class: "row" },
			h("span", { class: "label" }, "Microphone"),
			h("div", { class: "stack" }, micSelect, h("div", { class: "meter" }, meterBar)),
		),
		h("div", { class: "row" }, h("span", { class: "label" }, "My bubble sits"), cornerPick, cornerLabel),
		h("label", { class: "row" }, h("span", { class: "label" }, "Name"), nameInput),
		h("div", { class: "btn-row" }, startBtn, floatButton()),
		note,
		h(
			"p",
			{ class: "muted small" },
			"No time limit. Screen, camera and sound are saved as separate tracks in your Voyage Loom folder, so you can move the bubble and switch layouts afterwards.",
		),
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
	const stage = h("div", { class: "rec-setup" }, previewWrap, h("div", { class: "rec-side" }, setupOptions, livePanel));

	const frame = shell(root, "record");
	frame.setFooter(
		h("div", { class: "side-card-title" }, "No time limit"),
		h("p", {}, "Record as long as you like. Everything is saved to your Voyage Loom folder as you go."),
	);
	frame.main.append(
		h("header", { class: "main-head" }, h("h1", {}, "New recording")),
		h("main", { class: "page narrow" }, h("div", { class: "panel" }, stage, countdown)),
	);

	// ---------- devices ----------
	const stopStream = (stream) => stream?.getTracks().forEach((t) => t.stop());

	function fillSelect(select, devices, saved, offLabel) {
		select.replaceChildren(h("option", { value: "off" }, offLabel));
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
		try {
			stopStream(await navigator.mediaDevices.getUserMedia({ video: true, audio: true }));
		} catch {
			note.textContent =
				"Camera or microphone access was not allowed. You can still record the screen, or allow access from the icon in Chrome's address bar and reload.";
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
				camStream = demo
					? demo.camera
					: await navigator.mediaDevices.getUserMedia({
							video: {
								deviceId: { exact: camSelect.value },
								width: { ideal: 1920 },
								height: { ideal: 1080 },
								frameRate: { ideal: 30 },
							},
						});
			} catch (err) {
				toast(`Could not open that camera: ${err.message}`, "error");
				camSelect.value = "off";
			}
		}
		preview.srcObject = camStream;
		previewWrap.classList.toggle("off", !camStream);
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
	});

	// ---------- floating window (stays on top of other apps) ----------
	async function openFloat() {
		if (!canFloat) return;
		if (float) {
			float.win.focus();
			return;
		}
		let win;
		try {
			win = await window.documentPictureInPicture.requestWindow({ width: 260, height: camStream ? 360 : 190 });
		} catch (err) {
			toast(`Could not open the floating window: ${err.message}`, "error");
			return;
		}
		const doc = win.document;
		const el = (tag, props = {}, ...kids) => {
			const node = doc.createElement(tag);
			Object.assign(node, props);
			node.append(...kids);
			return node;
		};
		doc.head.append(el("style", { textContent: FLOAT_CSS }));
		doc.title = "Voyage Loom";
		const video = el("video", { autoplay: true, muted: true, playsInline: true });
		const status = el("div", { className: "status" });
		const time = el("div", { className: "time" });
		const pause = el("button", { onclick: togglePause }, "Pause");
		const stop = el("button", { className: "stop", onclick: () => stop_() }, "Stop");
		const layoutRow = el("div", { className: "row" });
		const faceBtn = el("button", {
			onclick: () => {
				float.showFace = !float.showFace;
				updateFloat();
			},
		});
		const noteEl = el("div", { className: "note" });
		doc.body.append(video, status, time, el("div", { className: "row" }, pause, stop), layoutRow, faceBtn, noteEl);
		float = { win, video, status, time, pause, stop, layoutRow, faceBtn, noteEl, showFace: !wholeScreen, el };
		win.addEventListener("pagehide", () => {
			float = null;
			floatBtns.forEach((b) => (b.textContent = "Float camera and controls"));
		});
		floatBtns.forEach((b) => (b.textContent = "Show floating window"));
		updateFloat();
	}
	const stop_ = () => stop();

	function updateFloat() {
		if (!float) return;
		const live = state === "recording" || state === "paused";
		const faceOn = !!camStream && float.showFace;
		float.video.hidden = !faceOn;
		if (faceOn && float.video.srcObject !== camStream) float.video.srcObject = camStream;
		if (!faceOn) float.video.srcObject = null;
		float.status.textContent = state === "recording" ? "● Recording" : state === "paused" ? "Paused" : state === "saving" ? "Saving…" : "Ready";
		float.status.className = `status${state === "recording" ? " rec" : ""}`;
		float.time.textContent = formatTime(elapsed());
		float.pause.textContent = state === "paused" ? "Resume" : "Pause";
		float.pause.disabled = !live;
		float.stop.disabled = !live;
		float.faceBtn.hidden = !camStream;
		float.faceBtn.textContent = float.showFace ? "Hide my face here" : "Show my face here";
		float.noteEl.textContent = !live
			? "Press Start recording in the Voyage Loom tab."
			: wholeScreen
				? "You are recording the whole screen, so this window is in the video too. Drag it where the bubble will sit, or close it."
				: "This window is not in the video.";
		const both = uploaders.screen && uploaders.camera;
		float.layoutRow.hidden = !live || !both;
		float.layoutRow.replaceChildren(
			...(both
				? Object.entries(LAYOUTS).map(([key, info]) =>
						float.el("button", { className: currentLayout === key ? "on" : "", onclick: () => markLayout(key) }, info.label),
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
		layoutBtns.replaceChildren(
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
		const wantScreen = useScreen.checked;
		if (!wantScreen && !camStream) {
			toast("Turn on the screen or a camera to record.", "error");
			return;
		}
		startBtn.disabled = true;
		try {
			if (wantScreen) {
				screenStream = demo
					? demo.screen
					: await navigator.mediaDevices.getDisplayMedia({
							video: { frameRate: { ideal: 30, max: 30 }, width: { max: 2560 }, height: { max: 1600 } },
							audio: true,
							systemAudio: "include",
							selfBrowserSurface: "exclude",
							surfaceSwitching: "include",
						});
			}
		} catch (err) {
			startBtn.disabled = false;
			if (err.name !== "NotAllowedError") toast(`Could not capture the screen: ${err.message}`, "error");
			return;
		}
		wholeScreen = screenStream?.getVideoTracks()[0]?.getSettings?.().displaySurface === "monitor";
		if (float && wholeScreen) float.showFace = false;

		const plan = [];
		const videoType = pickType(VIDEO_TYPES);
		const audioType = pickType(AUDIO_TYPES);
		if (screenStream) {
			plan.push({
				track: "screen",
				stream: new MediaStream(screenStream.getVideoTracks()),
				options: { mimeType: videoType, videoBitsPerSecond: 10_000_000 },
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
				options: { mimeType: videoType, videoBitsPerSecond: 6_000_000 },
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
					tracks: Object.fromEntries(plan.map((p) => [p.track, { mime: p.options.mimeType }])),
				},
			});
			recordingId = created.id;
			recorders = plan.map((p) => {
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
		setupOptions.hidden = true;
		livePanel.hidden = false;

		for (const r of recorders) {
			startedAt[r.track] = performance.now();
			r.rec.start(1000);
		}
		screenStream?.getVideoTracks()[0]?.addEventListener("ended", () => stop());
		currentLayout = uploaders.screen && uploaders.camera ? "bubble" : uploaders.camera ? "camera" : "screen";
		state = "recording";
		runningSince = performance.now();
		liveTip.textContent = wholeScreen
			? "You are recording your whole screen, including this page while it is in front. Switch to what you want to show. To finish, come back here and press Stop, or use Chrome's \"Stop sharing\" button."
			: "Switch to the window you are sharing. To finish, come back here and press Stop, or use Chrome's \"Stop sharing\" button.";
		renderLayoutButtons();
		updateClock();
		updateFloat();
		ticker = setInterval(() => {
			updateClock();
			const broken = Object.values(uploaders).find((u) => u.failed);
			if (broken && state !== "saving") {
				toast("Voyage Loom could not save part of the recording. Stopping to protect what is saved so far.", "error");
				stop();
			}
		}, 250);
	}

	function togglePause() {
		if (state === "recording") {
			elapsedBefore = elapsed();
			state = "paused";
			recorders.forEach((r) => r.rec.state === "recording" && r.rec.pause());
			pauseBtn.textContent = "Resume";
			liveStatus.textContent = "Paused";
			livePanel.classList.add("paused");
		} else if (state === "paused") {
			recorders.forEach((r) => r.rec.state === "paused" && r.rec.resume());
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
		if (!demo) {
			stopStream(screenStream);
			stopStream(camStream);
			stopStream(micStream);
		}
		meter?.stop();
		float?.win.close();

		try {
			await Promise.allSettled(Object.values(uploaders).map((u) => u.flush()));
			const first = Math.min(...Object.values(startedAt));
			const offsets = Object.fromEntries(
				Object.entries(startedAt).map(([track, at]) => [track, (at - first) / 1000]),
			);
			await api(`/api/recordings/${recordingId}/finalize`, {
				method: "POST",
				json: { duration, offsets, markers, bubble: { corner } },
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

	renderCorners();
	await loadDevices();
	await openCamera();
	await openMic();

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
