import { vi } from "vitest";
// app data in a temp dir of its own, a platform key from the environment, fast polling (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-storyboard-gen-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});
// the consistency check and the pick ask the user's AI: here it answers as told, and what it was shown is kept
const looked: Array<{ prompt: string; images: number; label?: string }> = [];
let answer: { findings: Array<{ at?: number; what: string; kind: "observed" | "inferred" | "unknown"; fix?: string }> } = { findings: [] };
const pickAnswer = { best: 2, why: "第二版的人物和设定图一样，第一版手变形了" };
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string, _schema: unknown, opts: { images?: Buffer[]; usage?: { label: string } } = {}) => {
    looked.push({ prompt, images: opts.images?.length ?? 0, ...(opts.usage ? { label: opts.usage.label } : {}) });
    return opts.usage?.label.startsWith("挑一版") ? pickAnswer : answer;
  },
}));
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { itemCost, type GenPlan } from "../src/core/generate/plan.ts";
import {
  anchorRef, anchorSheet, castPrompt, castRef, cutPoints, frameReferences, framePrompt, leadsInto, maxReferences, placeRef, referencesNote, segmentPrompt,
  segmentsOf, sheetPrompt, shotPictures, shotRef, slicesOf, unboundNames, videoPrompt, type BoardAnchor,
} from "../src/core/generate/storyboard.ts";
import type { CastRef, PlaceRef, ShotSpec } from "../src/core/storyboard/contract.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { centerFor } from "../src/server/generate/center.ts";
import { boardPieces, checkShot, proposeSheets, proposeShotFrames, proposeShotReroll, proposeShotVideos, shotResult, watchBoard, type BoardPiece } from "../src/server/generate/storyboard.ts";
import { FFMPEG } from "../src/server/media.ts";
import { registerPlatformRoutes } from "../src/server/platform.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";
import { readUsage } from "../src/server/usage.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";
import { waitForPlan } from "./generate-wait.ts";

vi.setConfig({ testTimeout: 30_000 });

const shot = (index: number, over: Partial<ShotSpec> = {}): ShotSpec => ({
  projectId: "p", storyboardId: "sb1", shotId: `s${index}`, index, method: "generate", seconds: 3, width: 1080, height: 1920, fps: 30,
  picture: `第 ${index} 个画面`, narration: "", ...over,
});
const lin: CastRef = { id: "lin", name: "小林", look: "二十多岁的女生，红色短发，蓝色连帽卫衣", refAssetIds: ["lin_front", "lin_side"] };
const lab: PlaceRef = { id: "lab", name: "实验室", look: "白色实验台，左边一排玻璃器皿，冷白光", refAssetIds: ["lab_wide"] };

describe("storyboard shots: what goes to the model", () => {
  it("names shots, characters and places so their results are found again", () => {
    expect(shotRef("sb1", "s2")).toBe("shot:sb1/s2");
    expect(castRef("sb1", "lin")).toBe("cast:sb1/lin");
    expect(placeRef("sb1", "lab")).toBe("place:sb1/lab");
  });

  it("writes the sheet and the shot from the cards, with the camera and no text", () => {
    expect(castPrompt(lin, "写实电影感")).toMatch(/正面半身、侧面、正面全身.*三个表情.*小林：二十多岁的女生，红色短发.*风格：写实电影感.*不要出现任何文字/);
    const spec = shot(2, { camera: "近景，缓慢推近", cast: [lin], place: lab, style: "写实电影感" });
    expect(framePrompt(spec)).toMatch(/分镜第 2 镜：第 2 个画面。景别：近景，缓慢推近。出场的要和参考图一样：@小林（人物，图1、图3）：二十多岁.*；@实验室（地点，图2）：白色实验台/);
    expect(videoPrompt(spec, true)).toMatch(/景别和运镜：近景，缓慢推近.*这些从头到尾不变：@小林：二十多岁.*最后停在下一镜分镜图的画面上/);
    expect(videoPrompt(spec, false)).not.toMatch(/下一镜/);
  });

  it("sends the most important references first, as many as the model takes", () => {
    const spec = shot(2, { cast: [lin, { ...lin, id: "wang", name: "老王", refAssetIds: ["wang_front"] }], place: lab });
    expect(frameReferences(spec, 10, "frame_1")).toEqual(["lin_front", "wang_front", "lab_wide", "lin_side", "frame_1"]);
    expect(frameReferences(spec, 3)).toEqual(["lin_front", "wang_front", "lab_wide"]);
    expect(maxReferences("seedream-5-pro")).toBe(10);
    expect(referencesNote("seedream-5-pro", "Seedream 5.0 Pro", 12)).toBe("Seedream 5.0 Pro 最多带 10 张参考图，只带了最要紧的 10 张（共 12 张）");
    expect(referencesNote("seedream-5-pro", "Seedream 5.0 Pro", 3)).toBeNull();
  });

  it("joins a shot to the next only when the next one says it runs on from it", () => {
    expect(leadsInto(shot(1), shot(2, { previous: { shotId: "s1" }, frameAssetId: "f2" }))).toBe(true);
    expect(leadsInto(shot(1), shot(2, { frameAssetId: "f2" }))).toBe(false);
    expect(leadsInto(shot(1), shot(2, { previous: { shotId: "s1" } }))).toBe(false);
    expect(leadsInto(shot(3), undefined)).toBe(false);
  });
});

const mug: BoardAnchor = { id: "mug", kind: "产品", name: "保温杯", look: "哑光墨绿杯身，银色杯盖，杯身左下角白色小 logo", refAssetIds: ["mug_front", "mug_logo"] };
const palette: BoardAnchor = { id: "pal", kind: "配色", name: "森林配色", look: "墨绿 #1F3D2B、米白 #F3EDE2、点缀橙 #E07A3F", refAssetIds: [] };
const suit: BoardAnchor = { id: "lin-suit", kind: "人物", name: "小林", look: "换上深灰西装、白衬衫", refAssetIds: ["lin_suit"], state: "换上西装", stateOf: "lin" };

describe("anchors: any kind the content needs", () => {
  it("gives each kind its own sheet, and none to a palette or a style", () => {
    expect(["人物", "吉祥物", "产品", "道具", "地点", "室内", "配色", "画风"].map(anchorSheet)).toEqual(["living", "living", "thing", "thing", "place", "place", "none", "none"]);
    expect(anchorRef("sb1", "mug")).toBe("anchor:sb1/mug");
    expect(sheetPrompt(mug)).toMatch(/物件设定图，同一个产品：正面、侧面、45 度、背面.*标志的位置每一格都一样。保温杯：哑光墨绿杯身/);
    // a state is drawn from the anchor as it is, changed only as said
    expect(sheetPrompt(suit, undefined, { name: "小林" })).toMatch(/角色设定图，同一个人.*这是「小林」的另一个状态：换上西装。小林：换上深灰西装、白衬衫。除了这里说的变化，脸、发型、身材和其余部分都和参考图一样/);
  });

  it("binds every anchor of a shot to the pictures that show it, by @名字", () => {
    const spec = shot(4, { anchors: [{ ...lin, kind: "人物" }, mug, palette, { ...lab, kind: "地点" }], picture: "@小林 举起 @保温杯 对着镜头，@小王 在后面" });
    const sent = shotPictures(spec, "frame_3");
    expect(sent.map((p) => [p.assetId, p.what])).toEqual([["lin_front", "@小林"], ["mug_front", "@保温杯"], ["lab_wide", "@实验室"], ["lin_side", "@小林"], ["mug_logo", "@保温杯"], ["frame_3", "上一镜的分镜图"]]);
    const words = framePrompt(spec, sent.slice(0, 5));
    expect(words).toContain("出场的要和参考图一样：@小林（人物，图1、图4）：二十多岁的女生");
    expect(words).toContain("@保温杯（产品，图2、图5）：哑光墨绿杯身");
    expect(words).toContain("照文字保持：@森林配色（配色）：墨绿 #1F3D2B");
    // the previous frame was left out (five pictures): the prompt does not name it
    expect(words).not.toContain("上一镜");
    expect(framePrompt(spec, sent)).toContain("图6 是上一镜的分镜图，只用来接光线和色调");
    expect(unboundNames(spec)).toEqual(["小王"]);
    // a state names its state
    expect(framePrompt(shot(5, { anchors: [suit] }))).toContain("@小林（换上西装）（人物，图1）");
  });
});

describe("several small shots in one call", () => {
  it("groups consecutive small shots, at most four and fifteen seconds a call", () => {
    const secs = (xs: number[]) => xs.map((x, k) => shot(k + 1, { seconds: x }));
    const ids = (groups: ShotSpec[][]) => groups.map((g) => g.map((s) => s.index));
    expect(ids(segmentsOf(secs([3, 3, 3, 3, 3]), { most: 4, seconds: 15 }))).toEqual([[1, 2, 3, 4], [5]]);
    expect(ids(segmentsOf(secs([4, 5, 5, 2]), { most: 4, seconds: 15 }))).toEqual([[1, 2, 3], [4]]);
    // a long shot goes on its own, and so does the one after it when the two would not fit
    expect(ids(segmentsOf(secs([3, 9, 3, 3]), { most: 4, seconds: 15 }))).toEqual([[1], [2], [3, 4]]);
    expect(slicesOf(secs([3, 2.5, 4]), 10)).toEqual([{ from: 0, to: 3 }, { from: 3, to: 5.5 }, { from: 5.5, to: 10 }]);
  });

  it("writes one line per time slice, and says which shot runs on without a cut", () => {
    const specs = [shot(1, { camera: "全景" }), shot(2, { camera: "近景" }), shot(3, { previous: { shotId: "s2" } })].map((s) => ({ ...s, anchors: [{ ...lin, kind: "人物" }] }));
    const words = segmentPrompt(specs, 9, true);
    expect(words.split("\n")).toEqual(expect.arrayContaining([
      "一段 9 秒的视频，3 个镜头，按时间切换，镜头之间干净地硬切。",
      "0–3 秒，镜头 1，就是首帧这张分镜图：第 1 个画面；全景。",
      "3–6 秒，切到镜头 2：第 2 个画面；近景。",
      "6–9 秒，镜头 3，接着上一个镜头，不切：第 3 个画面。",
      "最后停在尾帧这张图的画面上，动作连贯。",
    ]));
    expect(words).toContain("这些从头到尾不变：@小林：二十多岁的女生");
  });

  it("cuts each shot where the video really cuts, near the planned point", () => {
    // planned 3 and 6 of 9 seconds; the model made 9.2 s and cut at 3.4 and 5.9
    expect(cutPoints([3, 6], 9, 9.2, [0.2, 3.4, 5.9])).toEqual([3.4, 5.9]);
    // nothing measured near: the plan, scaled to what was made
    expect(cutPoints([3, 6], 9, 4.5, [])).toEqual([1.5, 3]);
    // one cut near two planned points is used once; the points stay in order with half a second at least per shot
    expect(cutPoints([2.5, 3.5], 6, 6, [3])).toEqual([3, 3.5]);
    expect(cutPoints([2, 2.2], 6, 6, [2.4, 1.9])).toEqual([1.9, 2.4]);
    expect(cutPoints([5.8], 6, 6, [])).toEqual([5.5]);
  });
});

// ---------- a stand-in 平台: two picture models (Seedream takes references), two video models ----------

const param = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const MODELS = [
  { key: "evolink-image", kind: "image", display_name: "GPT Image 2.5 Flare", per_tier: { "1K·medium": 0.66 }, params: [param("resolution", ["1K", "2K"], "1K"), param("quality", ["low", "medium", "high"], "medium")] },
  { key: "seedream-5-pro", kind: "image", display_name: "Seedream 5.0 Pro", per_image: 3, params: [param("resolution", ["1K", "1.5K", "2K"], "1K")] },
  { key: "wan3.0", kind: "video", display_name: "万相 3.0", modes: ["text", "image"], per_second: { "480p": 3.5, "720p": 7 },
    params: [param("resolution", ["480p", "720p"], "720p"), param("duration", Array.from({ length: 29 }, (_, i) => i + 2), 5), param("aspect_ratio", ["adaptive", "16:9", "9:16"], "adaptive"), param("audio", [true, false], true)] },
  { key: "seedance-2.5", kind: "video", display_name: "Seedance 2.5", modes: ["text", "image"], per_second: { "480p": 15, "720p": 30 },
    params: [param("resolution", ["480p", "720p"], "720p"), param("duration", Array.from({ length: 27 }, (_, i) => i + 4), 5), param("aspect_ratio", ["adaptive", "16:9", "9:16"], "adaptive"), param("audio", [true, false], true)] },
];
let server: Server;
let base = "";
let MP4: Buffer;
let PNG: Buffer;
const submitted: Array<Record<string, unknown> & { kind: string }> = [];
const polls = new Map<string, number>();

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const url = req.url ?? "";
  if (url.startsWith("/files/")) { res.setHeader("content-type", url.endsWith(".png") ? "image/png" : "video/mp4"); res.end(url.endsWith(".png") ? PNG : MP4); return; }
  res.setHeader("content-type", "application/json");
  const send = (x: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(x)); };
  if (url === "/v1/models") return send({ choice: true, defaults: { video: "seedance-2.5", image: "evolink-image" }, models: MODELS, data: [{ id: "video", kind: "video", label: "视频" }, { id: "image", kind: "image", label: "图片" }] });
  if (url === "/v1/images/estimate") return send({ model: body.model, credits: body.model === "seedream-5-pro" ? 3 : 0.66 });
  if (url === "/v1/videos/estimate") {
    const m = MODELS.find((x) => x.key === body.model) ?? MODELS[3]!;
    return send({ model: body.model, credits: (m.per_second as Record<string, number>)[String(body.resolution ?? "720p")]! * Number(body.duration ?? 5) });
  }
  if (url === "/v1/videos/generations" || url === "/v1/images/generations") {
    const kind = url.includes("videos") ? "video" : "image";
    submitted.push({ ...body, kind });
    return send({ id: `${kind === "video" ? "vt" : "it"}_${submitted.length}`, status: "queued" });
  }
  const m = /^\/v1\/(videos|images)\/generations\/([\w-]+)$/.exec(url);
  if (m) {
    const n = (polls.get(m[2]!) ?? 0) + 1;
    polls.set(m[2]!, n);
    if (n < 2) return send({ id: m[2], status: "running", progress: 40 });
    return send({ id: m[2], status: "succeeded", ...(m[1] === "videos" ? { videos: [{ url: `${base}/files/${m[2]}.mp4` }] } : { images: [{ url: `${base}/files/${m[2]}.png` }] }), billing: { credits: 3, balance: 500, model: "fake" } });
  }
  send({ code: "not_found" }, 404);
}

let services: Services;
let app: ReturnType<typeof createApp>;
const WINDOW = "w".repeat(64);

beforeAll(async () => {
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10", "-t", "3", "-c:v", "mpeg4", "-q:v", "5", join(media, "clip.mp4")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(media, "still.png")]);
  [MP4, PNG] = await Promise.all([readFile(join(media, "clip.mp4")), readFile(join(media, "still.png"))]);
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 400, generationMaxPerDay: 2000 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerPlatformRoutes(a, services));
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

/** the user's click in the app window */
const confirm = async (pid: string, planId: string) => {
  const plan = await centerFor(services).get(pid, planId);
  const r = await app.request(`/api/generation/${pid}/plans/${planId}/approve`, {
    method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", [WINDOW_HEADER]: WINDOW },
    body: JSON.stringify({ items: plan.items.map((i) => ({ id: i.id, credits: i.credits })), expectTotal: plan.items.reduce((s, i) => s + itemCost(i), 0) }),
  });
  expect(r.status).toBe(200);
  return waitForPlan(centerFor(services), pid, planId, (p: GenPlan) => p.items.every((i) => i.results.length > 0 && i.results.every((t) => t.status === "done" || t.status === "failed")), 20_000);
};

describe("角色卡 → 3 镜分镜图 → 3 镜视频 → 一致性检查 → 重抽一镜 (on a stand-in platform)", () => {
  it("goes the whole way, spending only on the user's confirmation", async () => {
    const { projectId: pid } = await callTool("create_project", { name: "分镜生成", aspect: "9:16" }, { author: "user", services }) as { projectId: string };
    const heard: BoardPiece[][] = [];
    const stop = watchBoard(services, pid, "sb1", (p) => heard.push(p));

    // ① the sheets: one card, a picture per character and place, on the model that takes references
    const sheets = await proposeSheets(services, { projectId: pid, storyboardId: "sb1", cast: [{ ...lin, refAssetIds: [] }], places: [{ ...lab, refAssetIds: [] }], style: "写实电影感" });
    expect(sheets.items.map((i) => [i.label, i.ref, i.part])).toEqual([["角色卡：小林", "cast:sb1/lin", "cast"], ["场景卡：实验室", "place:sb1/lab", "place"]]);
    expect(submitted).toHaveLength(0);
    await confirm(pid, sheets.planId);
    let pieces = await boardPieces(services, pid, "sb1");
    const castSheet = pieces.find((p) => p.ref === "cast:sb1/lin")!.assetId!;
    const placeSheet = pieces.find((p) => p.ref === "place:sb1/lab")!.assetId!;
    expect(castSheet && placeSheet).toBeTruthy();
    // the storyboard heard the sheets being made
    await vi.waitFor(() => expect(heard.at(-1)?.every((p) => p.status === "done")).toBe(true));
    stop();

    // ② three storyboard frames on one card, each priced and each with the sheets as references
    const cast: CastRef[] = [{ ...lin, refAssetIds: [castSheet] }];
    const place: PlaceRef = { ...lab, refAssetIds: [placeSheet] };
    const specs = [1, 2, 3].map((n) => shot(n, { projectId: pid, cast, place, camera: n === 1 ? "全景，固定机位" : "近景，缓慢推近", style: "写实电影感", ...(n > 1 ? { previous: { shotId: `s${n - 1}` } } : {}) }));
    const frames = await proposeShotFrames(services, specs);
    const frameCard = await centerFor(services).get(pid, frames.planId);
    expect(frameCard.title).toBe("分镜图：3 镜");
    expect(frameCard.items.map((i) => [i.label, i.model, i.references?.length, i.credits])).toEqual([["镜 1 分镜图", "seedream-5-pro", 2, 3], ["镜 2 分镜图", "seedream-5-pro", 2, 3], ["镜 3 分镜图", "seedream-5-pro", 2, 3]]);
    const sentBefore = submitted.length;
    await confirm(pid, frames.planId);
    const frameRequests = submitted.slice(sentBefore);
    expect(frameRequests.every((b) => b.kind === "image" && (b.reference_images as string[]).length === 2)).toBe(true);
    pieces = await boardPieces(services, pid, "sb1");
    const frameOf = (n: number) => pieces.find((p) => p.ref === shotRef("sb1", `s${n}`) && p.part === "frame")!.assetId!;
    const confirmed = specs.map((s) => ({ ...s, frameAssetId: frameOf(s.index) }));

    // ③ video from each confirmed frame, one shot per call; a shot the next one runs on from ends on the next shot's frame
    const videos = await proposeShotVideos(services, confirmed, undefined, { together: "off" });
    const videoCard = await centerFor(services).get(pid, videos.planId);
    expect(videoCard.items.map((i) => [i.label, Boolean(i.first), Boolean(i.last), i.params.duration, i.params.audio])).toEqual([["镜 1", true, true, 4, false], ["镜 2", true, true, 4, false], ["镜 3", true, false, 4, false]]);
    expect(videoCard.items[1]!.prompt).toContain("景别和运镜：近景，缓慢推近");
    const videoSent = submitted.length;
    await confirm(pid, videos.planId);
    const videoRequests = submitted.slice(videoSent);
    expect(videoRequests.map((b) => [Boolean(b.first_frame), Boolean(b.last_frame)])).toEqual([[true, true], [true, true], [true, false]]);
    const first = await shotResult(services, confirmed[1]!);
    expect(first).toMatchObject({ shotId: "s2" });
    expect(first!.seconds).toBeGreaterThan(2);

    // ④ the check: three frames of shot 2 beside the sheets; the AI says the hair changed and how to fix it
    answer = { findings: [{ at: 1.5, what: "小林的头发从红色短发变成了黑色长发", kind: "observed", fix: "红色短发，发型和设定图一样" }] };
    const review = await checkShot(services, { projectId: pid, assetId: first!.assetId, label: "镜 2", cast, place });
    expect(review.findings).toEqual(answer.findings);
    expect(looked.at(-1)).toMatchObject({ images: 2 + 3, label: "一致性检查：镜 2" });
    expect(looked.at(-1)!.prompt).toContain("人物「小林」的设定图");
    expect(review.sheet && existsSync(review.sheet)).toBe(true);

    // ⑤ only that shot again, with the fix in its prompt: a card for one item, its versions numbering on
    const again = await proposeShotReroll(services, { projectId: pid, storyboardId: "sb1", shotId: "s2", part: "video", fix: review.findings[0]!.fix });
    const rerollCard = await centerFor(services).get(pid, again.planId);
    expect(rerollCard.items).toHaveLength(1);
    expect(rerollCard.items[0]).toMatchObject({ label: "镜 2", board: { ref: "shot:sb1/s2", part: "video" } });
    expect(rerollCard.items[0]!.prompt).toContain("这次要改：红色短发，发型和设定图一样");
    expect(rerollCard.items[0]!.first?.file).toBe(videoCard.items[1]!.first?.file);
    await confirm(pid, again.planId);
    pieces = await boardPieces(services, pid, "sb1");
    const shot2 = pieces.find((p) => p.ref === "shot:sb1/s2" && p.part === "video")!;
    expect(shot2.versions.map((v) => v.n)).toEqual([1, 2]);
    expect((await shotResult(services, confirmed[1]!))!.assetId).toBe(shot2.versions[1]!.assetId);
    // the other shots keep their one version
    expect(pieces.find((p) => p.ref === "shot:sb1/s1" && p.part === "video")!.versions).toHaveLength(1);
    // what was made is in the ledger, picture or video
    const ledger = (await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "generate");
    expect(ledger.filter((e) => e.what === "image")).toHaveLength(5);
    expect(ledger.filter((e) => e.what === "video")).toHaveLength(4);
  });

  it("sends a picture once however often it is named, and refuses video without a confirmed frame", async () => {
    const { projectId: pid } = await callTool("create_project", { name: "分镜参考太多", aspect: "9:16" }, { author: "user", services }) as { projectId: string };
    const sheets = await proposeSheets(services, { projectId: pid, storyboardId: "sb2", cast: [{ ...lin, refAssetIds: [] }] });
    await confirm(pid, sheets.planId);
    const sheet = (await boardPieces(services, pid, "sb2"))[0]!.assetId!;
    // eleven pictures of one person: Seedream takes ten
    const many: CastRef = { ...lin, refAssetIds: Array.from({ length: 11 }, () => sheet) };
    const spec = shot(1, { projectId: pid, storyboardId: "sb2", cast: [many, { ...lin, id: "b", name: "小B", refAssetIds: [sheet] }] });
    const card = await proposeShotFrames(services, [spec]);
    // the same picture counts once
    expect(card.items[0]!.notes ?? []).toEqual([]);
    await expect(proposeShotVideos(services, [spec])).rejects.toThrow("镜 1 还没有确认过的分镜图");
    await expect(proposeShotReroll(services, { projectId: pid, storyboardId: "sb2", shotId: "s9", part: "video" })).rejects.toThrow("还没有生成过");
  });
});

/** storyboard frames made and confirmed for shots of these seconds (no anchors): specs ready for video */
async function framed(pid: string, sb: string, seconds: number[]): Promise<ShotSpec[]> {
  const specs = seconds.map((x, k) => shot(k + 1, { projectId: pid, storyboardId: sb, seconds: x }));
  const card = await proposeShotFrames(services, specs);
  await confirm(pid, card.planId);
  const pieces = await boardPieces(services, pid, sb);
  return specs.map((s) => ({ ...s, frameAssetId: pieces.find((p) => p.ref === shotRef(sb, s.shotId) && p.part === "frame")!.assetId! }));
}

const newProject = async (name: string) => (await callTool("create_project", { name, aspect: "9:16" }, { author: "user", services }) as { projectId: string }).projectId;

describe("第二轮 on the stand-in platform", () => {
  it("makes a sheet for any anchor that needs one, a state from the anchor as it is, and refuses pictures that are not real", async () => {
    const pid = await newProject("通用锚点");
    const first = await proposeSheets(services, { projectId: pid, storyboardId: "sb3", anchors: [{ ...mug, refAssetIds: [] }, palette, { ...lin, kind: "人物", refAssetIds: [] }, { ...suit, refAssetIds: [] }] });
    expect(first.items.map((i) => [i.label, i.ref, i.part])).toEqual([["产品：保温杯", "anchor:sb3/mug", "anchor"], ["人物：小林", "anchor:sb3/lin", "anchor"]]);
    expect(first.skipped).toEqual([
      { ref: "anchor:sb3/pal", name: "森林配色", why: "配色、画风这类照文字保持，不出图" },
      { ref: "anchor:sb3/lin-suit", name: "小林（换上西装）", why: "等「小林」的设定图做好再出这个状态" },
    ]);
    const firstCard = await centerFor(services).get(pid, first.planId);
    expect(firstCard.title).toBe("设定图：2 张");
    expect(firstCard.items.map((i) => i.use)).toEqual(["product", "people"]);
    expect(firstCard.items[0]!.prompt).toContain("物件设定图，同一个产品");
    await confirm(pid, first.planId);
    const linSheet = (await boardPieces(services, pid, "sb3")).find((p) => p.ref === "anchor:sb3/lin")!.assetId!;

    // the state, once 小林 has a sheet: drawn from it
    const state = await proposeSheets(services, { projectId: pid, storyboardId: "sb3", anchors: [{ ...suit, refAssetIds: [] }], known: [{ ...lin, kind: "人物", refAssetIds: [linSheet] }] });
    const stateItem = (await centerFor(services).get(pid, state.planId)).items[0]!;
    expect(stateItem).toMatchObject({ label: "人物：小林（换上西装）", board: { ref: "anchor:sb3/lin-suit", part: "anchor" } });
    expect(stateItem.references).toHaveLength(1);
    expect(stateItem.prompt).toContain("这是「小林」的另一个状态：换上西装");

    // a name or a path is not a picture: refused before anything is sent, all of them said at once
    await expect(proposeSheets(services, { projectId: pid, storyboardId: "sb3", anchors: [{ ...mug, refAssetIds: ["保温杯.png"] }, { ...lin, kind: "人物", refAssetIds: ["/Users/x/小林.jpg", linSheet] }] }))
      .rejects.toThrow("@保温杯 的参考图（「保温杯.png」不是这个项目里的素材）；@小林 的参考图（「/Users/x/小林.jpg」不是这个项目里的素材）");
    await expect(proposeShotFrames(services, [shot(1, { projectId: pid, storyboardId: "sb3", anchors: [mug] })])).rejects.toThrow("镜 1 里 @保温杯 的参考图（「mug_front」不是这个项目里的素材）");
    await expect(proposeShotVideos(services, [shot(1, { projectId: pid, storyboardId: "sb3", frameAssetId: "镜1.png" })])).rejects.toThrow("镜 1 的分镜图（「镜1.png」不是这个项目里的素材）");
  });

  it("puts small shots into one call, cuts the video per shot, and remakes one shot alone", async () => {
    const pid = await newProject("一次几镜");
    const specs = await framed(pid, "sb4", [3, 3, 3]);
    // one call per shot unless asked (the storyboard places a shot by its in / out first)
    expect((await proposeShotVideos(services, specs)).items.map((i) => i.label)).toEqual(["镜 1", "镜 2", "镜 3"]);
    const sent = submitted.length;
    const card = await proposeShotVideos(services, specs, undefined, { together: "auto" });
    const item = (await centerFor(services).get(pid, card.planId)).items;
    expect(item.map((i) => [i.label, i.model, i.params.duration, Boolean(i.first), Boolean(i.last)])).toEqual([["镜 1–3（一次出 3 镜）", "seedance-2.5", 9, true, false]]);
    expect(card.items[0]!.refs).toEqual(["shot:sb4/s1", "shot:sb4/s2", "shot:sb4/s3"]);
    expect(item[0]!.prompt).toContain("3–6 秒，切到镜头 2：第 2 个画面");
    expect(item[0]!.notes?.[0]).toBe("一次出 3 个小镜头，提示词按时间切片写；镜 2、镜 3 的分镜图只按文字参考（一次调用只收首尾两张图）");
    await confirm(pid, card.planId);
    expect(submitted.slice(sent).map((b) => [b.kind, Boolean(b.first_frame)])).toEqual([["video", true]]);

    // the stand-in makes 3 seconds whatever is asked: the nine planned seconds, scaled, give each shot its second
    const video = async (n: number) => (await boardPieces(services, pid, "sb4")).find((p) => p.ref === shotRef("sb4", `s${n}`) && p.part === "video")!;
    const one = await video(1);
    expect(await Promise.all([1, 2, 3].map(async (n) => { const v = await video(n); return [v.assetId === one.assetId, v.in, v.out, v.status]; })))
      .toEqual([[true, 0, 1, "done"], [true, 1, 2, "done"], [true, 2, 3, "done"]]);
    expect(await shotResult(services, specs[1]!)).toMatchObject({ shotId: "s2", assetId: one.assetId, in: 1, out: 2, seconds: 1 });
    // the check looks within the shot's part
    answer = { findings: [] };
    await checkShot(services, { projectId: pid, assetId: one.assetId!, label: "镜 2", anchors: [palette], in: 1, out: 2 });
    expect(looked.at(-1)!.prompt).toMatch(/这一镜第 0.2 秒[\s\S]*照文字守住：@森林配色/);

    // shot 2 again: alone, from its own frame
    const again = await proposeShotReroll(services, { projectId: pid, storyboardId: "sb4", shotId: "s2", part: "video", fix: "手别变形" });
    const alone = (await centerFor(services).get(pid, again.planId)).items[0]!;
    expect(alone).toMatchObject({ label: "镜 2", model: "seedance-2.5", board: { ref: "shot:sb4/s2", part: "video" } });
    expect(alone.board!.slices).toBeUndefined();
    expect(alone.first?.file).toBe(item[0]!.board!.slices![1]!.first.file);
    expect(alone.prompt).toMatch(/^从这张分镜图开始：第 2 个画面.*这次要改：手别变形$/);
    expect(alone.notes?.[0]).toBe("原来和镜 1、镜 2、镜 3 一起出的，这次单独重抽这一镜");
    await confirm(pid, again.planId);
    const after = await video(2);
    expect(after.versions.map((v) => v.n)).toEqual([1, 2]);
    expect(after.assetId).toBe(after.versions[1]!.assetId);
    expect(after.in).toBeUndefined();
    expect((await video(3)).versions).toHaveLength(1);

    // the storyboard may say which shots go together, within the limits; off makes one call per shot
    await expect(proposeShotVideos(services, specs, undefined, { together: [["s1", "s3"], ["s2"]] })).rejects.toThrow("together 要按镜头顺序");
    const split = await proposeShotVideos(services, specs, undefined, { together: [["s1"], ["s2", "s3"]] });
    expect(split.items.map((i) => i.label)).toEqual(["镜 1", "镜 2–3（一次出 2 镜）"]);
    await expect(proposeShotVideos(services, specs, undefined, { together: [["s1", "s2", "s3"], []] })).rejects.toThrow("together 要按镜头顺序");
    // a long shot goes alone, on the model recommended for it, at its own length
    const long = [...specs.slice(0, 2), { ...specs[2]!, seconds: 20 }];
    const mixed = await centerFor(services).get(pid, (await proposeShotVideos(services, long, undefined, { together: "auto" })).planId);
    expect(mixed.items.map((i) => [i.label, i.params.duration])).toEqual([["镜 1–2（一次出 2 镜）", 6], ["镜 3", 20]]);
  });

  it("makes a few versions for the AI to pick from only when asked, says what they cost, and asks once", async () => {
    const pid = await newProject("挑一版");
    const card = await proposeShotFrames(services, [shot(1, { projectId: pid, storyboardId: "sb5" })], undefined, { best: 2 });
    expect(card.items[0]).toMatchObject({ takes: 2, credits: 3, notes: ["出 2 版让 AI 挑一版：多花 3 积分"] });
    await confirm(pid, card.planId);
    await vi.waitFor(async () => expect((await boardPieces(services, pid, "sb5"))[0]!.why).toBe(pickAnswer.why));
    const piece = (await boardPieces(services, pid, "sb5"))[0]!;
    expect(piece.versions).toHaveLength(2);
    expect(piece).toMatchObject({ status: "done", assetId: piece.versions[1]!.assetId });
    expect(looked.at(-1)).toMatchObject({ label: "挑一版：镜 1 分镜图", images: 2 });
    const asked = looked.filter((l) => l.label?.startsWith("挑一版")).length;
    await boardPieces(services, pid, "sb5");
    expect(looked.filter((l) => l.label?.startsWith("挑一版")).length).toBe(asked);
    // off by default
    expect((await proposeShotFrames(services, [shot(2, { projectId: pid, storyboardId: "sb5" })])).items[0]!.takes).toBe(1);
  });
});
