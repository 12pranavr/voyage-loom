import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cleanSegments,
	defaultEdit,
	envelope,
	formatTime,
	geometry,
	hasBackground,
	keptRanges,
	layoutIntervals,
	mergeSame,
	normalizeRanges,
	outputSize,
	outputTimeline,
	sourceToOutput,
	splitAt,
} from "../lib/layout.mjs";
import { planExport } from "../lib/render.mjs";

const tracks = { screen: { width: 2560, height: 1662, file: "screen.mp4" }, camera: { width: 1280, height: 720, file: "camera.mp4" }, mic: { file: "mic.webm" } };
const seg = (start, end, layout = "bubble", deleted = false) => ({ start, end, layout, deleted });

test("default edit: one part, bubble in the chosen corner", () => {
	const edit = defaultEdit(tracks, 60, [], { corner: "tl", size: 0.3, shape: "square", mirror: true });
	assert.equal(edit.segments.length, 1);
	assert.equal(edit.segments[0].layout, "bubble");
	assert.deepEqual({ corner: edit.bubble.corner, size: edit.bubble.size, shape: edit.bubble.shape, mirror: edit.bubble.mirror }, { corner: "tl", size: 0.3, shape: "square", mirror: true });
});

test("default edit: markers become parts, bad bubble input is made safe", () => {
	const edit = defaultEdit(tracks, 30, [{ t: 0, layout: "screen" }, { t: 10, layout: "camera" }, { t: 20, layout: "nonsense" }], { pos: { x: 9, y: -3 }, size: 99, shape: "star" });
	assert.deepEqual(edit.segments.map((s) => s.layout), ["screen", "camera"]);
	assert.deepEqual(edit.bubble.pos, { x: 1, y: 0 });
	assert.equal(edit.bubble.size, 0.6);
	assert.equal(edit.bubble.shape, "circle");
});

test("camera-only and screen-only recordings get the only layout that makes sense", () => {
	assert.equal(defaultEdit({ camera: tracks.camera }, 5).segments[0].layout, "camera");
	assert.equal(defaultEdit({ screen: tracks.screen }, 5).segments[0].layout, "screen");
});

test("cleanSegments always covers the whole recording with no gaps", () => {
	const cleaned = cleanSegments([seg(5, 9, "camera"), seg(1, 4), { start: "x", end: 2 }], 12, tracks);
	assert.equal(cleaned[0].start, 0);
	assert.equal(cleaned.at(-1).end, 12);
	for (let i = 1; i < cleaned.length; i++) assert.equal(cleaned[i].start, cleaned[i - 1].end);
});

test("split, merge and range helpers", () => {
	const parts = splitAt([seg(0, 10)], 4);
	assert.deepEqual(parts.map((p) => [p.start, p.end]), [[0, 4], [4, 10]]);
	assert.equal(splitAt(parts, 4).length, 2, "no second split on an existing boundary");
	assert.equal(mergeSame(parts).length, 1);
	assert.deepEqual(normalizeRanges([{ a: 5, b: 2 }, { a: 4, b: 8 }, { a: 20, b: 20.01 }], 30), [{ a: 2, b: 8 }]);
});

test("cut parts are removed from the output timeline", () => {
	const tl = outputTimeline([seg(0, 4), seg(4, 7, "camera"), seg(7, 9, "screen", true), seg(9, 12, "screen")]);
	assert.equal(tl.duration, 10);
	assert.deepEqual(keptRanges(tl.kept), [{ start: 0, end: 7 }, { start: 9, end: 12 }]);
	assert.deepEqual(layoutIntervals(tl.kept, "camera"), [[4, 7]]);
	assert.equal(sourceToOutput(tl.kept, 10).T, 8);
	assert.equal(sourceToOutput(tl.kept, 8).cut, true);
});

test("layout cross-fade is centred on the change and never fades at the very start or end", () => {
	assert.equal(envelope([[0, 4]], 0, 0.25, 10), 1);
	assert.equal(envelope([[4, 10]], 10, 0.25, 10), 1);
	assert.equal(envelope([[4, 7]], 4, 0.25, 10), 0.5);
	assert.equal(envelope([[4, 7]], 3, 0.25, 10), 0);
	assert.equal(envelope([[4, 7]], 5, 0.25, 10), 1);
});

test("the bubble stays inside the screen frame and inside the canvas", () => {
	const edit = defaultEdit(tracks, 10);
	const g = geometry(edit, tracks);
	assert.ok(g.bubble.x >= g.screen.x && g.bubble.x + g.bubble.size <= g.screen.x + g.screen.w);
	assert.ok(g.bubble.y >= g.screen.y && g.bubble.y + g.bubble.size <= g.screen.y + g.screen.h);
	const dragged = geometry({ ...edit, bubble: { ...edit.bubble, pos: { x: 1.5, y: -1 } } }, tracks);
	assert.ok(dragged.bubble.x + dragged.bubble.size <= dragged.W && dragged.bubble.y >= 0);
});

test("time labels round to tenths instead of dropping them", () => {
	assert.equal(formatTime(0.99999, true), "0:01.0");
	assert.equal(formatTime(119.6), "1:59");
	assert.equal(formatTime(3725.2, true), "1:02:05.2");
});

test("export plan: correct length, both video tracks and the microphone are used", () => {
	const project = { tracks, edit: { ...defaultEdit(tracks, 12), segments: [seg(0, 4), seg(4, 7, "camera"), seg(7, 9, "screen", true), seg(9, 12, "screen")] } };
	const plan = planExport({ project, dir: "/rec", cacheDir: "/rec/.cache", outFile: "/out.mp4", encoder: "libx264" });
	assert.equal(plan.duration, 10);
	assert.deepEqual([plan.width, plan.height, plan.fps], [1664, 1080, 30], "default frame takes the screen's shape");
	const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
	assert.match(graph, /alphamerge/);
	assert.match(graph, /concat=n=2:v=0:a=1/);
	assert.ok(plan.args.includes("/rec/screen.mp4") && plan.args.includes("/rec/camera.mp4") && plan.args.includes("/rec/mic.webm"));
	assert.throws(() => planExport({ project: { tracks, edit: { ...project.edit, segments: [seg(0, 12, "bubble", true)] } }, dir: "/", cacheDir: "/", outFile: "/o.mp4", encoder: "libx264" }), /Nothing left/);
});

test("new recordings fill the frame: no background, frame shaped like the screen", () => {
	const edit = defaultEdit(tracks, 10);
	assert.equal(hasBackground(edit), false);
	const g = geometry(edit, tracks);
	assert.deepEqual([g.screen.x, g.screen.y, g.screen.w, g.screen.h, g.screen.r], [0, 0, g.W, g.H, 0]);
	assert.deepEqual(outputSize({ ...edit, output: "4k" }, tracks), { W: 2560, H: 1662 }, "never larger than what was recorded");
	assert.deepEqual(outputSize({ ...edit, output: "1440p" }, tracks), { W: 2218, H: 1440 });
});

test("a fixed 16:9 frame with a background keeps the padded, rounded look", () => {
	const edit = { ...defaultEdit(tracks, 10), fit: "fixed", background: { preset: "midnight", padding: 0.045, radius: 0.02 } };
	const g = geometry(edit, tracks);
	assert.deepEqual([g.W, g.H], [1920, 1080]);
	assert.ok(g.screen.x > 0 && g.screen.y > 0 && g.screen.r > 0);
	assert.deepEqual(outputSize({ ...edit, output: "vertical", fit: "screen" }, tracks), { W: 1080, H: 1920 }, "vertical ignores match-screen");
});

test("export plan honours 60 fps and High quality", () => {
	const project = { tracks, edit: { ...defaultEdit(tracks, 6), fit: "fixed", output: "4k", fps: 60, quality: "high" } };
	const plan = planExport({ project, dir: "/rec", cacheDir: "/c", outFile: "/o.mp4", encoder: "h264_videotoolbox" });
	assert.deepEqual([plan.width, plan.height, plan.fps], [3840, 2160, 60]);
	assert.ok(plan.megabits > 60, "bigger picture, higher frame rate and High quality all raise the bitrate");
	assert.ok(plan.args.join(" ").includes("-r 60"));
});
