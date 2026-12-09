import { api, go, h, shell, toast } from "/app.js";

async function browserPermission(name) {
	try {
		return (await navigator.permissions.query({ name })).state; // granted | prompt | denied
	} catch {
		return "prompt";
	}
}

// Everything Voyage Loom needs before a first recording, read fresh each time.
export async function readChecks() {
	const [camera, microphone, server] = await Promise.all([
		browserPermission("camera"),
		browserPermission("microphone"),
		api("/api/permissions").catch(() => ({ runner: "Terminal", screen: { available: false, granted: false }, share: { enabled: false, site: null } })),
	]);
	return {
		camera,
		microphone,
		runner: server.runner || "Terminal",
		screen: server.screen,
		share: server.share,
		float: "documentPictureInPicture" in window,
	};
}

export const missingCount = (c) =>
	(c.camera !== "granted" ? 1 : 0) + (c.microphone !== "granted" ? 1 : 0) + (c.screen.available && !c.screen.granted ? 1 : 0);

// The checklist itself. `compact` shows only what still needs doing.
export function checklist({ compact = false, onChange } = {}) {
	const el = h("div", { class: `checklist${compact ? " compact" : ""}`, hidden: compact });
	let checks = null;
	let busy = false;

	async function refresh() {
		const before = checks;
		checks = await readChecks();
		render();
		onChange?.(checks, before);
		return checks;
	}

	async function allowDevice(kind) {
		if (busy) return;
		busy = true;
		try {
			const stream = await navigator.mediaDevices.getUserMedia(kind === "camera" ? { video: true } : { audio: true });
			stream.getTracks().forEach((t) => t.stop());
		} catch {
			toast(`Chrome did not get access to your ${kind}. You can allow it from the icon at the left of the address bar.`, "error");
		}
		busy = false;
		await refresh();
	}

	async function allowScreen() {
		if (busy) return;
		busy = true;
		try {
			const result = await api("/api/permissions/screen", { method: "POST" });
			if (!result.granted) toast(`macOS opened Screen Recording settings. Turn on ${checks?.runner || "Terminal"} there, then press Check again.`);
		} catch (err) {
			toast(err.message, "error");
		}
		busy = false;
		await refresh();
	}

	const item = ({ state, title, detail, action, optional }) =>
		h(
			"div",
			{ class: `check-row ${state}` },
			h("span", { class: "check-mark" }, state === "ok" ? "✓" : state === "optional" ? "–" : "!"),
			h("div", { class: "check-text" }, h("strong", {}, title, optional ? h("span", { class: "check-optional" }, "Optional") : null), h("span", {}, detail)),
			action || null,
		);

	function deviceRow(kind, state) {
		const label = kind === "camera" ? "Camera" : "Microphone";
		if (state === "granted") return item({ state: "ok", title: label, detail: "Allowed in Chrome." });
		if (state === "denied") {
			return item({
				state: "todo",
				title: label,
				detail: `Blocked in Chrome. Click the icon at the left of the address bar, set ${label} to Allow, then reload this page.`,
			});
		}
		return item({
			state: "todo",
			title: label,
			detail: kind === "camera" ? "Needed to record your face." : "Needed to record your voice.",
			action: h("button", { class: "btn small primary", onClick: () => allowDevice(kind) }, `Allow ${label.toLowerCase()}`),
		});
	}

	function render() {
		const rows = [deviceRow("camera", checks.camera), deviceRow("microphone", checks.microphone)];
		if (!checks.screen.available) {
			rows.push(
				item({
					state: "optional",
					optional: true,
					title: "Whole-screen recording",
					detail: "The Mac helper is not installed. \"A window or tab\" still works through Chrome.",
				}),
			);
		} else if (checks.screen.granted) {
			rows.push(item({ state: "ok", title: "Whole-screen recording", detail: "Allowed in macOS. Your floating bubble stays out of the video." }));
		} else {
			rows.push(
				item({
					state: "todo",
					title: "Whole-screen recording",
					detail: `macOS must allow it once: in Screen & System Audio Recording, turn on ${checks.runner}. Then press Check again.`,
					action: h(
						"div",
						{ class: "btn-group" },
						h("button", { class: "btn small primary", onClick: allowScreen }, "Allow screen recording"),
						h("button", { class: "btn small", onClick: refresh }, "Check again"),
					),
				}),
			);
		}
		const missing = missingCount(checks);
		if (compact) {
			const todo = rows.filter((r) => r.classList.contains("todo"));
			el.hidden = !todo.length;
			el.replaceChildren(
				h("div", { class: "check-head" }, h("strong", {}, "Before you record"), h("span", { class: "muted small" }, `${missing} thing${missing === 1 ? "" : "s"} to allow`)),
				...todo,
			);
			return;
		}
		rows.push(
			item({
				state: checks.float ? "ok" : "optional",
				optional: !checks.float,
				title: "Floating bubble",
				detail: checks.float
					? "Ready. Your face, timer, Pause and Stop float above every app while you record."
					: "Open Voyage Loom in Google Chrome to get the floating bubble.",
			}),
			item({
				state: checks.share.enabled ? "ok" : "optional",
				optional: !checks.share.enabled,
				title: "Share links",
				detail: checks.share.enabled ? `Connected to ${checks.share.site}.` : "Not connected on this Mac. Recording, editing and export work without it.",
			}),
		);
		el.hidden = false;
		el.replaceChildren(
			h(
				"div",
				{ class: "check-head" },
				h("strong", {}, missing ? `${missing} thing${missing === 1 ? "" : "s"} left to allow` : "You are all set"),
				h("button", { class: "btn small ghost", onClick: refresh }, "Check again"),
			),
			...rows,
		);
	}

	return { el, refresh, getChecks: () => checks };
}

export async function mountSetup(root) {
	const frame = shell(root, "setup");
	frame.refreshFolders();
	frame.setFooter(
		h("div", { class: "side-card-title" }, "Private and local"),
		h("p", {}, "Permissions only let this Mac record. Nothing is uploaded unless you press Share."),
	);
	const list = checklist({
		onChange: (checks) => {
			startBtn.hidden = missingCount(checks) > 0;
		},
	});
	const startBtn = h("button", { class: "btn primary big", hidden: true, onClick: () => go("#/record") }, "Start a recording");
	frame.main.append(
		h("header", { class: "main-head" }, h("h1", {}, "Setup checklist")),
		h(
			"main",
			{ class: "page narrow" },
			h("p", { class: "lead" }, "Voyage Loom needs a few permissions the first time. Each one is asked once and remembered."),
			list.el,
			h("div", { class: "btn-row", style: "margin-top:18px" }, startBtn),
		),
	);
	await list.refresh();
	// Pick up changes made in System Settings when you come back to this tab.
	const onFocus = () => list.refresh();
	window.addEventListener("focus", onFocus);
	return () => window.removeEventListener("focus", onFocus);
}
