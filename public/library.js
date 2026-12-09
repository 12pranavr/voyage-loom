import { api, askText, fill, go, h, icon, newFolder, shell, toast } from "/app.js";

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

export async function mountLibrary(root, folderId = null) {
	const frame = shell(root, folderId || "library", { onDropRecording: moveTo });
	let folders = await frame.refreshFolders();
	const current = folderId ? folders.find((f) => f.id === folderId) : null;
	if (folderId && !current) {
		go("#/");
		return () => {};
	}

	const grid = h("div", { class: "grid" });
	const count = h("span", { class: "count" });
	const unfinished = h("div", { class: "unfinished" });
	const search = h("input", { type: "text", class: "search-input", placeholder: current ? `Search in ${current.name}…` : "Search recordings…" });
	const title = h("h1", {}, current ? current.name : "All recordings");
	let all = [];
	let openMenu = null;

	const action = (iconName, heading, text, onClick, primary) =>
		h(
			"button",
			{ class: `action-card${primary ? " primary" : ""}`, onClick },
			h("span", { class: "action-icon" }, icon(iconName)),
			h("span", { class: "action-text" }, h("strong", {}, heading), h("span", {}, text)),
		);
	const openFolder = (which) => () =>
		api("/api/open-folder", { method: "POST", json: { which } }).catch((err) => toast(err.message, "error"));
	const recordLink = (extra = "") => {
		const query = [extra, current ? `folder=${current.id}` : ""].filter(Boolean).join("&");
		return `#/record${query ? `?${query}` : ""}`;
	};

	// Brings in a recording another person shared for editing: paste their link, or pick the .zip.
	function openImport() {
		const link = h("input", { type: "text", placeholder: "https://…/v/…" });
		const file = h("input", { type: "file", accept: ".zip,application/zip", hidden: true });
		const status = h("p", { class: "muted small" });
		const fromLink = h("button", { class: "btn primary" }, "Import from link");
		const fromFile = h("button", { class: "btn" }, "Choose a .zip file");
		const close = () => overlay.remove();
		const busy = (on, message = "") => {
			fromLink.disabled = on;
			fromFile.disabled = on;
			status.textContent = message;
		};
		const finish = (rec) => {
			close();
			toast(`Imported "${rec.name}"`);
			go(`#/edit/${rec.id}`);
		};
		fromLink.addEventListener("click", async () => {
			if (!link.value.trim()) return link.focus();
			busy(true, "Downloading and importing. Large recordings take a while…");
			try {
				finish(await api("/api/import/link", { method: "POST", json: { url: link.value.trim() } }));
			} catch (err) {
				busy(false, err.message);
			}
		});
		fromFile.addEventListener("click", () => file.click());
		file.addEventListener("change", async () => {
			const picked = file.files[0];
			if (!picked) return;
			busy(true, `Importing ${picked.name}…`);
			try {
				finish(await api("/api/import/zip", { method: "POST", body: picked }));
			} catch (err) {
				busy(false, err.message);
			}
		});
		link.addEventListener("keydown", (e) => e.key === "Enter" && fromLink.click());
		const overlay = h(
			"div",
			{ class: "modal", onPointerdown: (e) => e.target === overlay && close() },
			h(
				"div",
				{ class: "modal-card" },
				h("h2", {}, "Import a recording"),
				h("p", { class: "muted" }, "Paste an editor link from Voyage Loom, or choose the .zip of original files. It opens in your editor with the screen, camera and sound as separate tracks, and the sender's edit."),
				link,
				h("div", { class: "btn-row" }, fromLink, fromFile, h("div", { class: "spacer" }), h("button", { class: "btn ghost", onClick: close }, "Cancel")),
				status,
				file,
			),
		);
		document.body.append(overlay);
		link.focus();
	}

	async function renameCurrent() {
		const name = await askText({ title: "Rename folder", value: current.name, confirm: "Rename" });
		if (!name || name === current.name) return;
		try {
			const updated = await api(`/api/folders/${current.id}`, { method: "PUT", json: { name } });
			current.name = updated.name;
			title.textContent = updated.name;
			await frame.refreshFolders();
		} catch (err) {
			toast(err.message, "error");
		}
	}

	async function removeCurrent() {
		const inside = all.filter((r) => r.folder === current.id).length;
		const detail = inside
			? `Its ${inside} recording${inside === 1 ? "" : "s"} will not be deleted. They go back to "All recordings" with no folder.`
			: "It is empty.";
		if (!confirm(`Remove the folder "${current.name}"?\n\n${detail}`)) return;
		try {
			await api(`/api/folders/${current.id}`, { method: "DELETE" });
			toast("Folder removed");
			go("#/");
		} catch (err) {
			toast(err.message, "error");
		}
	}

	frame.main.append(
		h(
			"header",
			{ class: "main-head" },
			current ? h("span", { class: "head-icon" }, icon("folder")) : null,
			title,
			current
				? h(
						"div",
						{ class: "btn-group" },
						h("button", { class: "btn small ghost", onClick: renameCurrent }, "Rename"),
						h("button", { class: "btn small ghost", onClick: removeCurrent }, "Remove folder"),
					)
				: null,
			h("div", { class: "spacer" }),
			h("label", { class: "search" }, icon("search"), search),
		),
		h(
			"main",
			{ class: "page" },
			h(
				"div",
				{ class: "action-row" },
				action("record", "Record screen + camera", current ? `Saved straight into ${current.name}` : "Screen, window or tab, with your face", () => go(recordLink()), true),
				action("camera", "Camera only", "Just you, full frame", () => go(recordLink("screen=0"))),
				action("folder", "New folder", "Tata, YouTube, Instagram…", async () => {
					const folder = await newFolder();
					if (folder) go(`#/folder/${folder.id}`);
				}),
				action("import", "Import", "A recording someone shared with you", openImport),
			),
			h("div", { class: "section-head" }, h("h2", {}, "Videos"), count),
			grid,
			unfinished,
		),
	);

	async function refresh() {
		const { recordings } = await api("/api/recordings");
		all = recordings.filter((r) => r.status === "ready");
		folders = await frame.refreshFolders();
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

	async function moveTo(recordingId, targetFolder) {
		const rec = all.find((r) => r.id === recordingId);
		if (!rec || (rec.folder || null) === (targetFolder || null)) return;
		try {
			await api(`/api/recordings/${recordingId}`, { method: "PUT", json: { folder: targetFolder } });
			const name = folders.find((f) => f.id === targetFolder)?.name;
			toast(name ? `Moved to ${name}` : "Removed from its folder");
			await refresh();
		} catch (err) {
			toast(err.message, "error");
		}
	}

	function renderGrid() {
		const query = search.value.trim().toLowerCase();
		const inView = current ? all.filter((r) => r.folder === current.id) : all;
		const shown = query ? inView.filter((r) => r.name.toLowerCase().includes(query)) : inView;
		count.textContent = inView.length ? String(shown.length) : "";
		grid.replaceChildren();
		if (!inView.length) {
			grid.append(
				current
					? h(
							"div",
							{ class: "empty" },
							h("h2", {}, `${current.name} is empty`),
							h("p", {}, "Drag a video onto this folder in the sidebar, use the Move button on any video, or record straight into it."),
							h("button", { class: "btn primary", onClick: () => go(recordLink()) }, `Record into ${current.name}`),
						)
					: h(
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
		if (!stuck.length || current) return;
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

	function closeMenu() {
		openMenu?.remove();
		openMenu = null;
	}
	const onDocClick = (event) => {
		if (openMenu && !openMenu.contains(event.target)) closeMenu();
	};
	document.addEventListener("pointerdown", onDocClick, true);

	function showMoveMenu(rec, anchor) {
		closeMenu();
		const option = (label, onPick, checked) =>
			h(
				"button",
				{
					class: `menu-item${checked ? " checked" : ""}`,
					onClick: (e) => {
						e.stopPropagation();
						closeMenu();
						onPick();
					},
				},
				h("span", { class: "menu-check" }, checked ? "✓" : ""),
				label,
			);
		openMenu = h(
			"div",
			{ class: "menu", onClick: (e) => e.stopPropagation() },
			h("div", { class: "menu-title" }, "Move to"),
			...folders.map((f) => option(f.name, () => moveTo(rec.id, f.id), rec.folder === f.id)),
			option("No folder", () => moveTo(rec.id, null), !rec.folder),
			h("div", { class: "menu-line" }),
			option("New folder…", async () => {
				const folder = await newFolder();
				if (folder) {
					folders = await frame.refreshFolders();
					await moveTo(rec.id, folder.id);
				}
			}),
		);
		anchor.closest(".card").append(openMenu);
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
		const folderName = !current && rec.folder ? folders.find((f) => f.id === rec.folder)?.name : null;
		const moveBtn = h("button", { class: "btn small ghost with-icon", title: "Move to a folder" }, icon("move"), "Move");
		moveBtn.addEventListener("click", stop(() => showMoveMenu(rec, moveBtn)));
		return h(
			"article",
			{
				class: "card",
				draggable: true,
				tabIndex: 0,
				onClick: open,
				onKeydown: (e) => e.key === "Enter" && e.target === e.currentTarget && open(),
				onDragstart: (e) => {
					e.dataTransfer.setData("text/voyage-recording", rec.id);
					e.dataTransfer.effectAllowed = "move";
					document.body.classList.add("dragging-card");
				},
				onDragend: () => document.body.classList.remove("dragging-card"),
			},
			h(
				"div",
				{ class: "thumb" },
				rec.thumb ? h("img", { src: rec.thumb, alt: "", loading: "lazy", draggable: false }) : null,
				h("span", { class: "badge" }, length(rec.duration)),
			),
			h(
				"div",
				{ class: "card-body" },
				h("div", { class: "card-title" }, rec.name),
				h(
					"div",
					{ class: "card-meta" },
					folderName ? h("span", { class: "pill folder" }, folderName) : null,
					rec.shared ? h("span", { class: "pill shared" }, "Shared") : null,
					rec.rawShared ? h("span", { class: "pill shared" }, "With an editor") : null,
					h("span", { class: `pill${rec.exported ? " done" : ""}` }, rec.exported ? "Exported" : "Not exported yet"),
				),
				// Length and age are spelled out so "11 minutes ago" is never read as an 11-minute video.
				h(
					"div",
					{ class: "card-facts" },
					h("span", { class: "fact", title: "How long the video is" }, icon("clock"), h("strong", {}, length(rec.duration)), " long"),
					h("span", { class: "fact muted", title: new Date(rec.createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) }, `Recorded ${ago(rec.createdAt).replace(/^Just now$/, "just now")}`),
				),
			),
			h(
				"div",
				{ class: "card-foot" },
				h("button", { class: "btn small", onClick: stop(open) }, "Edit"),
				rec.exported ? h("a", { class: "btn small ghost", href: `/watch/${rec.id}`, target: "_blank", onClick: stop(() => {}) }, "Watch") : null,
				rec.shared
					? h(
							"button",
							{
								class: "btn small ghost",
								title: rec.shared.url,
								onClick: stop(async (e) => {
									const button = e.currentTarget;
									try {
										await navigator.clipboard.writeText(rec.shared.url);
										button.textContent = "Copied";
										setTimeout(() => (button.textContent = "Copy link"), 1600);
									} catch {
										toast(rec.shared.url);
									}
								}),
							},
							"Copy link",
						)
					: null,
				h("div", { class: "spacer" }),
				moveBtn,
				h("button", { class: "icon-btn plain", title: "Move to Trash", onClick: stop(remove) }, icon("trash")),
			),
		);
	}

	await refresh();
	return () => {
		document.removeEventListener("pointerdown", onDocClick, true);
		document.body.classList.remove("dragging-card");
	};
}
