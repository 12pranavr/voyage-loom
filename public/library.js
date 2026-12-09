import { api, go, h, toast } from "/app.js";
import { formatTime } from "/lib/layout.mjs";

function when(iso) {
	const d = new Date(iso);
	return d.toLocaleString("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

export async function mountLibrary(root) {
	const grid = h("div", { class: "grid" });
	const count = h("span", { class: "muted" });
	const unfinished = h("div", { class: "unfinished" });

	const header = h(
		"header",
		{ class: "topbar" },
		h("div", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), h("span", {}, "Voyage Loom")),
		h("div", { class: "spacer" }),
		h(
			"button",
			{
				class: "btn ghost",
				onClick: () => api("/api/open-folder", { method: "POST", json: { which: "recordings" } }),
			},
			"Open recordings folder",
		),
		h("button", { class: "btn primary", onClick: () => go("#/record") }, "New recording"),
	);

	root.append(
		header,
		h(
			"main",
			{ class: "page" },
			h("div", { class: "page-head" }, h("h1", {}, "Your recordings"), count),
			grid,
			unfinished,
		),
	);

	async function refresh() {
		const { recordings } = await api("/api/recordings");
		const ready = recordings.filter((r) => r.status === "ready");
		count.textContent = ready.length ? `${ready.length} saved on this Mac` : "";
		grid.replaceChildren();
		renderUnfinished(recordings);
		if (!ready.length) {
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
		for (const rec of ready) grid.append(card(rec));
	}

	// Recordings that were interrupted (tab closed, crash) but have video saved.
	function renderUnfinished(recordings) {
		const stuck = recordings.filter(
			(r) => r.status !== "ready" && r.unfinished?.bytes > 50_000 && r.unfinished.idleSeconds > 15,
		);
		unfinished.replaceChildren();
		if (!stuck.length) return;
		unfinished.append(h("h3", {}, "Unfinished recordings"));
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
					h("span", { class: "muted small" }, `${when(rec.createdAt)} · ${(rec.unfinished.bytes / 1e6).toFixed(1)} MB saved`),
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
		const remove = async (event) => {
			event.stopPropagation();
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
			{ class: "card", onClick: open, tabIndex: 0, onKeydown: (e) => e.key === "Enter" && open() },
			h(
				"div",
				{ class: "thumb" },
				rec.thumb ? h("img", { src: rec.thumb, alt: "", loading: "lazy" }) : null,
				h("span", { class: "badge time" }, formatTime(rec.duration)),
				rec.exported ? h("span", { class: "badge done" }, "Exported") : null,
			),
			h(
				"div",
				{ class: "card-body" },
				h("div", { class: "card-title" }, rec.name),
				h("div", { class: "card-meta" }, when(rec.createdAt)),
			),
			h("button", { class: "icon-btn card-del", title: "Move to Trash", onClick: remove }, "✕"),
		);
	}

	await refresh();
	return () => {};
}
