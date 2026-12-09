import { api, go, h, icon, shell, toast } from "/app.js";

function ago(iso) {
	const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
	const steps = [
		[60, 1, "second"],
		[3600, 60, "minute"],
		[86400, 3600, "hour"],
		[86400 * 7, 86400, "day"],
	];
	for (const [limit, unit, name] of steps) {
		if (seconds < limit) {
			const n = Math.max(1, Math.floor(seconds / unit));
			return name === "second" && n < 10 ? "Just now" : `${n} ${name}${n === 1 ? "" : "s"} ago`;
		}
	}
	return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function length(seconds) {
	const s = Math.round(seconds);
	const hrs = Math.floor(s / 3600);
	const mins = Math.floor((s % 3600) / 60);
	const secs = s % 60;
	const part = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
	if (hrs) return `${part(hrs, "hr")} ${part(mins, "min")}`;
	if (mins) return secs ? `${part(mins, "min")} ${part(secs, "sec")}` : part(mins, "min");
	return part(secs, "sec");
}

export async function mountLibrary(root) {
	const frame = shell(root, "library");
	const grid = h("div", { class: "grid" });
	const count = h("span", { class: "count" });
	const unfinished = h("div", { class: "unfinished" });
	const search = h("input", { type: "text", class: "search-input", placeholder: "Search recordings…" });
	let all = [];

	const action = (iconName, title, text, onClick, primary) =>
		h(
			"button",
			{ class: `action-card${primary ? " primary" : ""}`, onClick },
			h("span", { class: "action-icon" }, icon(iconName)),
			h("span", { class: "action-text" }, h("strong", {}, title), h("span", {}, text)),
		);
	const openFolder = (which) => () =>
		api("/api/open-folder", { method: "POST", json: { which } }).catch((err) => toast(err.message, "error"));

	frame.main.append(
		h(
			"header",
			{ class: "main-head" },
			h("h1", {}, "My recordings"),
			h("div", { class: "spacer" }),
			h("label", { class: "search" }, icon("search"), search),
		),
		h(
			"main",
			{ class: "page" },
			h(
				"div",
				{ class: "action-row" },
				action("record", "Record screen + camera", "Screen, window or tab, with your face", () => go("#/record"), true),
				action("camera", "Camera only", "Just you, full frame", () => go("#/record?screen=0")),
				action("folder", "Recordings folder", "Raw tracks, saved on this Mac", openFolder("recordings")),
				action("film", "Exports folder", "Your finished MP4 files", openFolder("exports")),
			),
			h("div", { class: "section-head" }, h("h2", {}, "Videos"), count),
			grid,
			unfinished,
		),
	);

	async function refresh() {
		const { recordings } = await api("/api/recordings");
		all = recordings.filter((r) => r.status === "ready");
		frame.setCount(all.length);
		const total = all.reduce((sum, r) => sum + r.duration, 0);
		frame.setFooter(
			h("div", { class: "side-card-title" }, icon("lock"), "Private and local"),
			h(
				"p",
				{},
				all.length
					? `${all.length} recording${all.length === 1 ? "" : "s"} · ${length(total)} in total. Nothing leaves this Mac.`
					: "Recordings stay in your Voyage Loom folder. Nothing leaves this Mac.",
			),
			h("div", { class: "side-card-foot" }, "No time limit"),
		);
		renderUnfinished(recordings);
		renderGrid();
	}

	function renderGrid() {
		const query = search.value.trim().toLowerCase();
		const shown = query ? all.filter((r) => r.name.toLowerCase().includes(query)) : all;
		count.textContent = all.length ? String(shown.length) : "";
		grid.replaceChildren();
		if (!all.length) {
			grid.append(
				h(
					"div",
					{ class: "empty" },
					h("h2", {}, "Nothing recorded yet"),
					h("p", {}, "Record your screen and camera with no time limit. Everything stays in your Voyage Loom folder."),
					h("button", { class: "btn primary", onClick: () => go("#/record") }, "Start your first recording"),
				),
			);
			return;
		}
		if (!shown.length) {
			grid.append(h("div", { class: "empty" }, h("p", {}, `No recording matches "${search.value.trim()}".`)));
			return;
		}
		for (const rec of shown) grid.append(card(rec));
	}
	search.addEventListener("input", renderGrid);

	// Recordings that were interrupted (tab closed, crash) but have video saved.
	function renderUnfinished(recordings) {
		const stuck = recordings.filter(
			(r) => r.status !== "ready" && r.unfinished?.bytes > 50_000 && r.unfinished.idleSeconds > 15,
		);
		unfinished.replaceChildren();
		if (!stuck.length) return;
		unfinished.append(h("div", { class: "section-head" }, h("h2", {}, "Unfinished recordings")));
		for (const rec of stuck) {
			const recover = h("button", { class: "btn small" }, "Recover");
			recover.addEventListener("click", async () => {
				recover.disabled = true;
				recover.textContent = "Recovering…";
				try {
					await api(`/api/recordings/${rec.id}/finalize`, { method: "POST", json: {} });
					toast("Recovered");
				} catch (err) {
					toast(err.message, "error");
				}
				refresh();
			});
			unfinished.append(
				h(
					"div",
					{ class: "unfinished-row" },
					h("span", {}, rec.name),
					h("span", { class: "muted small" }, `${ago(rec.createdAt)} · ${(rec.unfinished.bytes / 1e6).toFixed(1)} MB saved`),
					h("div", { class: "spacer" }),
					recover,
					h(
						"button",
						{
							class: "btn small ghost",
							onClick: async () => {
								if (!confirm(`Move the unfinished recording "${rec.name}" to the Trash?`)) return;
								await api(`/api/recordings/${rec.id}`, { method: "DELETE" }).catch((err) => toast(err.message, "error"));
								refresh();
							},
						},
						"Move to Trash",
					),
				),
			);
		}
	}

	function card(rec) {
		const open = () => go(`#/edit/${rec.id}`);
		const stop = (fn) => (event) => {
			event.stopPropagation();
			fn(event);
		};
		const remove = async () => {
			if (!confirm(`Move "${rec.name}" to the Trash?\n\nYou can put it back from the Trash if you change your mind.`)) return;
			try {
				await api(`/api/recordings/${rec.id}`, { method: "DELETE" });
				toast("Moved to Trash");
				refresh();
			} catch (err) {
				toast(err.message, "error");
			}
		};
		return h(
			"article",
			{ class: "card", onClick: open, tabIndex: 0, onKeydown: (e) => e.key === "Enter" && e.target === e.currentTarget && open() },
			h(
				"div",
				{ class: "thumb" },
				rec.thumb ? h("img", { src: rec.thumb, alt: "", loading: "lazy" }) : null,
				h("span", { class: "badge" }, length(rec.duration)),
			),
			h(
				"div",
				{ class: "card-body" },
				h("div", { class: "card-title" }, rec.name),
				h(
					"div",
					{ class: "card-meta" },
					h("span", { class: `pill${rec.exported ? " done" : ""}` }, rec.exported ? "Exported" : "Not exported yet"),
					h("span", {}, ago(rec.createdAt)),
				),
			),
			h(
				"div",
				{ class: "card-foot" },
				h("button", { class: "btn small", onClick: stop(open) }, "Edit"),
				rec.exported ? h("a", { class: "btn small ghost", href: `/watch/${rec.id}`, target: "_blank", onClick: stop(() => {}) }, "Watch") : null,
				h("div", { class: "spacer" }),
				h("button", { class: "icon-btn plain", title: "Move to Trash", onClick: stop(remove) }, icon("trash")),
			),
		);
	}

	await refresh();
	return () => {};
}
