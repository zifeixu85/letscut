import { vi } from "vitest";
// plugin state, projects and caches in a temp dir, set before any module reads it
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-sound-online-test-${process.pid}`;
});
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { creditLine, LICENSES, pickResults, pixabaySearchUrl, popularity, rankSounds, statsLine, toEnglishQuery, type OnlineSound } from "../src/core/sound/online.ts";
import { matchKenney } from "../src/core/sound/kenney.ts";
import { parseFreesound, parseMixkit } from "../src/core/sound/parse.ts";
import { CACHE_DIR, DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { allowedUrl } from "../src/server/sound/net.ts";
import { forgetSearches } from "../src/server/sound/search.ts";
import "../src/server/sound/index.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";

const FS_RESULT = (o: { id: string; title?: string; dur?: string; dl?: string; comments?: string; rating?: string; votes?: string; license?: string; user?: string; desc?: string }) => `
<div class="bw-search__result">
  <div data-sound-id="${o.id}" data-title="${o.title ?? "Whoosh"}" data-username="${o.user ?? "someone"}" data-duration="${o.dur ?? "2.1"}"
    data-mp3="https://cdn.freesound.org/previews/1/${o.id}_1-lq.mp3" data-num-comments="${o.comments ?? "0"}" data-num-downloads="${o.dl ?? "10"}"></div>
  <a href="/people/${o.user ?? "someone"}/sounds/${o.id}/">page</a>
  ${o.rating ? `<span aria-label="Average rating of ${o.rating}"></span><span class="bw-rating__count text-grey">(${o.votes})</span>` : ""}
  <span title="License: ${o.license ?? "Creative Commons 0"}"></span>
  <div class="max-h-60px overflow-hidden" >${o.desc ?? "made with a <b>stick</b>"}</div>
</div>`;

const MIXKIT_ITEM = (id: string, title: string, dur = "0:02") => `<div data-audio-player-item-id-value="${id}"
  data-audio-player-preview-url-value="https://assets.mixkit.co/active_storage/sfx/${id}/${id}-preview.mp3">
  <h2 class="item-grid-card__title"> ${title} </h2><span data-test-id="duration"> ${dur} </span></div>`;

const sound = (o: Partial<OnlineSound> & { key: string }): OnlineSound => ({ source: "freesound", title: "声音", license: "cc0", page: "https://freesound.org/s/1/", score: 0, ...o });

describe("ranking", () => {
  it("trusts many votes over a perfect score from a few people", () => {
    expect(popularity({ rating: 4.4, votes: 380 })).toBeGreaterThan(popularity({ rating: 4.9, votes: 6 }));
  });

  it("counts downloads, likes and comments", () => {
    const base = popularity({ rating: 4, votes: 20, downloads: 100 });
    expect(popularity({ rating: 4, votes: 20, downloads: 10_000 })).toBeGreaterThan(base);
    expect(popularity({ rating: 4, votes: 20, downloads: 100, comments: 30 })).toBeGreaterThan(base);
    expect(popularity({ likes: 3_000 })).toBeGreaterThan(popularity({ likes: 3 }));
  });

  it("gives nothing to a sound nobody has rated", () => {
    expect(popularity(undefined)).toBe(0);
    expect(popularity({})).toBe(0);
  });

  it("puts rated sounds first and fills in unrated sources after them", () => {
    const rows = rankSounds([
      sound({ key: "mixkit:1", source: "mixkit", license: "mixkit" }),
      sound({ key: "freesound:1", stats: { downloads: 10 } }),
      sound({ key: "freesound:2", stats: { downloads: 9_000, rating: 4.6, votes: 90 } }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["freesound:2", "freesound:1", "mixkit:1"]);
    expect(rows[0]!.score).toBeGreaterThan(rows[1]!.score);
  });

  it("keeps room for unrated sources when the list is cut", () => {
    const rated = Array.from({ length: 10 }, (_, i) => sound({ key: `freesound:${i}`, score: 5 + i }));
    const plain = Array.from({ length: 6 }, (_, i) => sound({ key: `kenney:${i}`, source: "kenney" }));
    const picked = pickResults([...rated, ...plain], 8);
    expect(picked).toHaveLength(8);
    expect(picked.filter((r) => r.score > 0).length).toBeGreaterThanOrEqual(5);
    expect(picked.some((r) => r.source === "kenney")).toBe(true);
  });

  it("reads the numbers out in words", () => {
    expect(statsLine({ downloads: 11_470, rating: 4.7, votes: 132, comments: 12 })).toBe("下载 11,470 · 评分 4.7（132 人） · 评论 12");
    expect(statsLine({ likes: 3_100 })).toBe("喜欢 3,100");
    expect(statsLine(undefined)).toBe("");
  });
});

describe("licences and credits", () => {
  it("says which sounds need a credit", () => {
    expect(LICENSES.cc0.needsCredit).toBe(false);
    expect(LICENSES["cc-by"].needsCredit).toBe(true);
  });

  it("writes where a sound came from", () => {
    const line = creditLine(sound({ key: "freesound:9", title: "Door", author: "kim", license: "cc-by", page: "https://freesound.org/people/kim/sounds/9/" }));
    expect(line).toContain("Freesound");
    expect(line).toContain("Door");
    expect(line).toContain("kim");
    expect(line).toContain("https://freesound.org/people/kim/sounds/9/");
  });
});

describe("search words", () => {
  it("turns common Chinese sound words into English", () => {
    expect(toEnglishQuery("快门")).toBe("camera shutter");
    expect(toEnglishQuery("翻页")).toBe("page turn");
    expect(toEnglishQuery("  whoosh ")).toBe("whoosh");
    expect(toEnglishQuery("不认识的词")).toBe("不认识的词");
  });

  it("opens Pixabay's own search page for a person", () => {
    expect(pixabaySearchUrl("camera shutter")).toBe("https://pixabay.com/sound-effects/search/camera%20shutter/");
  });
});

describe("reading the sources' pages", () => {
  it("reads a Freesound result with every popularity number", () => {
    const rows = parseFreesound(FS_RESULT({ id: "520684", title: "Contarex &amp; shutter.wav", dur: "2.303", dl: "7946", comments: "8", rating: "4.8", votes: "122", user: "Tonik1105", desc: "a <i>real</i> camera" }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "freesound:520684", source: "freesound", title: "Contarex & shutter.wav", author: "Tonik1105", seconds: 2.303, license: "cc0",
      preview: "https://cdn.freesound.org/previews/1/520684_1-hq.mp3", file: "https://cdn.freesound.org/previews/1/520684_1-hq.mp3",
      page: "https://freesound.org/people/Tonik1105/sounds/520684/", stats: { downloads: 7946, comments: 8, rating: 4.8, votes: 122 }, note: "a real camera",
    });
  });

  it("marks attribution sounds and drops the ones that forbid commercial use", () => {
    const rows = parseFreesound(FS_RESULT({ id: "1", license: "Attribution" }) + FS_RESULT({ id: "2", license: "Attribution NonCommercial" }) + FS_RESULT({ id: "3", license: "Sampling+" }));
    expect(rows.map((r) => [r.key, r.license])).toEqual([["freesound:1", "cc-by"]]);
  });

  it("keeps a sound with no rating yet", () => {
    expect(parseFreesound(FS_RESULT({ id: "4", dl: "3" }))[0]!.stats).toEqual({ downloads: 3, comments: 0 });
  });

  it("refuses preview links that do not point at Freesound's own file host", () => {
    const html = FS_RESULT({ id: "5" }).replace("https://cdn.freesound.org/previews/1/5_1-lq.mp3", "https://evil.example/a.mp3");
    expect(parseFreesound(html)).toEqual([]);
  });

  it("is not fooled by a title written to look like a licence", () => {
    const rows = parseFreesound(FS_RESULT({ id: "6", title: "License: Creative Commons 0", license: "Attribution" }) + FS_RESULT({ id: "7", title: "License: Creative Commons 0", license: "Attribution NonCommercial" }));
    expect(rows.map((r) => [r.key, r.license])).toEqual([["freesound:6", "cc-by"]]);
  });

  it("cuts long titles and names written by strangers", () => {
    const row = parseFreesound(FS_RESULT({ id: "8", title: "t".repeat(500), user: "u".repeat(500) }))[0]!;
    expect(row.title.length).toBeLessThanOrEqual(120);
    expect(row.author!.length).toBeLessThanOrEqual(60);
  });

  it("reads a Mixkit result", () => {
    const rows = parseMixkit(MIXKIT_ITEM("1489", "Air woosh", "1:02"), "https://mixkit.co/free-sound-effects/whoosh/");
    expect(rows[0]).toMatchObject({
      key: "mixkit:1489", title: "Air woosh", seconds: 62, license: "mixkit", page: "https://mixkit.co/free-sound-effects/whoosh/",
      preview: "https://assets.mixkit.co/active_storage/sfx/1489/1489-preview.mp3", file: "https://assets.mixkit.co/active_storage/sfx/1489/1489.wav",
    });
  });

  it("finds Kenney sounds by the words in their names, one row per sound family", () => {
    const rows = matchKenney("metal impact", 40);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.source === "kenney" && r.license === "cc0" && /metal/i.test(r.title))).toBe(true);
    expect(new Set(rows.map((r) => r.title)).size).toBe(rows.length);
    expect(matchKenney("book flip", 5)[0]!.key).toMatch(/^kenney:rpg-audio\//);
    expect(matchKenney("page turn", 5)[0]!.key).toMatch(/^kenney:rpg-audio\//);
    expect(matchKenney("nothing-like-this", 5)).toEqual([]);
  });
});

describe("which addresses the plugin may reach", () => {
  it("allows only https on the sources' own hosts", () => {
    expect(allowedUrl("https://freesound.org/search/?q=a").hostname).toBe("freesound.org");
    expect(allowedUrl("https://cdn.freesound.org/previews/1/1.mp3").hostname).toBe("cdn.freesound.org");
    for (const bad of ["http://freesound.org/", "https://freesound.org.evil.example/", "https://127.0.0.1/a", "https://pixabay.com/sound-effects/", "file:///etc/passwd", "https://freesound.org:8443/"]) {
      expect(() => allowedUrl(bad), bad).toThrow();
    }
  });
});

describe("the plugin", () => {
  const person = { author: "user" as const, window: true };
  const agent = { author: "claude" as const };
  let services: Services;
  let projectId: string;
  let wav: Buffer;
  let zip: Buffer;
  let requests: string[];
  let pages: Record<string, () => Response>;

  const fake = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push(url);
    for (const [start, page] of Object.entries(pages)) if (url.startsWith(start)) return page();
    return new Response("not found", { status: 404 });
  };
  const html = (body: string) => () => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  const bytes = (b: Buffer) => () => new Response(new Uint8Array(b), { status: 200 });
  const on = () => callTool("online_sound_switch", { enabled: true }, { ...person, services });

  beforeAll(async () => {
    await mkdir(DATA_ROOT, { recursive: true });
    services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
    const file = join(DATA_ROOT, "tone.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.5", "-ar", "48000", "-ac", "2", file]);
    wav = await readFile(file);
    const dir = join(DATA_ROOT, "pack", "Audio");
    await mkdir(dir, { recursive: true });
    // the app's ffmpeg decodes Vorbis but cannot encode it; it reads the file by its content, not its name
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3", "-f", "wav", join(dir, "bookFlip1.ogg")]);
    await run("/usr/bin/zip", ["-q", "-r", join(DATA_ROOT, "pack.zip"), "Audio"], { cwd: join(DATA_ROOT, "pack") });
    zip = await readFile(join(DATA_ROOT, "pack.zip"));
  });

  beforeEach(async () => {
    requests = [];
    pages = {};
    forgetSearches();
    vi.stubGlobal("fetch", fake);
    await rm(join(DATA_ROOT, "online-sounds.json"), { force: true });
    const p = await services.store.create("音效", { width: 1920, height: 1080 });
    projectId = p.id;
  });

  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => rm(DATA_ROOT, { recursive: true, force: true }));

  it("starts switched off and touches no website", async () => {
    const r = (await callTool("search_online_sound", { query: "whoosh" }, { ...agent, services })) as { off?: boolean; sounds: unknown[]; message: string };
    expect(r.off).toBe(true);
    expect(r.sounds).toEqual([]);
    expect(r.message).toContain("第三方");
    expect(requests).toEqual([]);
  });

  it("can only be switched by a person in the app window", async () => {
    await expect(callTool("online_sound_switch", { enabled: true }, { ...agent, services })).rejects.toThrow(/窗口/);
    const st = (await callTool("online_sound_status", {}, { ...agent, services })) as { enabled: boolean; notice: string };
    expect(st.enabled).toBe(false);
    expect(st.notice).toContain("第三方");
    await on();
    expect(((await callTool("online_sound_status", {}, { ...agent, services })) as { enabled: boolean }).enabled).toBe(true);
  });

  it("searches on demand, ranks by popularity and survives a source that fails", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "1", dl: "20" }) + FS_RESULT({ id: "2", dl: "9000", rating: "4.7", votes: "132", comments: "12" }));
    pages["https://mixkit.co/"] = () => new Response("nope", { status: 503 });
    const r = (await callTool("search_online_sound", { query: "whoosh", sources: ["freesound", "mixkit"] }, { ...agent, services })) as { sounds: OnlineSound[]; problems: Array<{ source: string; message: string }> };
    expect(r.sounds.map((s) => s.key)).toEqual(["freesound:2", "freesound:1"]);
    expect(r.problems).toEqual([expect.objectContaining({ source: "mixkit" })]);
  });

  it("does not hit a website again for the same search", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "1" }));
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    const first = requests.length;
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    expect(requests.length).toBe(first);
  });

  it("never requests Pixabay: it hands the search to the person", async () => {
    await on();
    const r = (await callTool("search_online_sound", { query: "camera shutter", sources: ["pixabay"] }, { ...agent, services })) as { sounds: unknown[]; person: Array<{ source: string; url: string; message: string }> };
    expect(requests).toEqual([]);
    expect(r.sounds).toEqual([]);
    expect(r.person[0]).toMatchObject({ source: "pixabay", url: "https://pixabay.com/sound-effects/search/camera%20shutter/" });
  });

  it("skips a source the person switched off", async () => {
    await callTool("online_sound_switch", { enabled: true, sources: { freesound: false } }, { ...person, services });
    pages["https://mixkit.co/"] = html(MIXKIT_ITEM("7", "Whoosh"));
    await callTool("search_online_sound", { query: "whoosh" }, { ...agent, services });
    expect(requests.some((u) => u.includes("freesound"))).toBe(false);
  });

  it("downloads only the chosen sound, into this project, with its source written down", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42", title: "Door", user: "kim", license: "Attribution" }));
    pages["https://cdn.freesound.org/"] = bytes(wav);
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    expect(requests.some((u) => u.startsWith("https://cdn.freesound.org/"))).toBe(false);

    const r = (await callTool("add_online_sound", { projectId, key: "freesound:42", at: [1, 3] }, { ...agent, services })) as { assetId: string; needsCredit: boolean; credit: string; clips: unknown[] };
    expect(r.clips).toHaveLength(2);
    expect(r.needsCredit).toBe(true);
    expect(r.credit).toContain("kim");

    const p = await services.store.get(projectId);
    const asset = p.assets.find((a) => a.id === r.assetId)!;
    expect(asset.path.startsWith(services.store.projectDir(projectId))).toBe(true);
    expect(asset.role).toBe("sfx");
    expect(asset.credit).toContain("kim");
    expect(asset.tags).toContain("在线音效");
    expect(p.tracks.find((t) => t.kind === "sfx")!.clips.map((c) => c.start)).toEqual([1_000_000, 3_000_000]);
  });

  it("uses the same file again instead of a second download", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    pages["https://cdn.freesound.org/"] = bytes(wav);
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await callTool("add_online_sound", { projectId, key: "freesound:42", start: 0 }, { ...agent, services });
    await callTool("add_online_sound", { projectId, key: "freesound:42", start: 2 }, { ...agent, services });
    const p = await services.store.get(projectId);
    expect(p.assets.filter((a) => a.tags.includes("在线音效"))).toHaveLength(1);
    expect(requests.filter((u) => u.startsWith("https://cdn.freesound.org/"))).toHaveLength(1);
  });

  it("throws away a download that is not sound", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    pages["https://cdn.freesound.org/"] = html("<html>blocked</html>");
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await expect(callTool("add_online_sound", { projectId, key: "freesound:42" }, { ...agent, services })).rejects.toThrow(/不是能用的声音/);
    const dir = join(services.store.projectDir(projectId), "online-sounds");
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect((await services.store.get(projectId)).assets).toEqual([]);
  });

  it("refuses a sound it has not searched for, and refuses everything while off", async () => {
    await on();
    await expect(callTool("add_online_sound", { projectId, key: "freesound:999" }, { ...agent, services })).rejects.toThrow(/先搜索/);
    await callTool("online_sound_switch", { enabled: false }, { ...person, services });
    await expect(callTool("add_online_sound", { projectId, key: "freesound:999" }, { ...agent, services })).rejects.toThrow(/没有打开/);
  });

  it("takes one Kenney sound out of its pack and converts it for 剪映", async () => {
    await on();
    const page = () => new Response("<html></html>", { status: 200, headers: { "set-cookie": "kenney=1; path=/" } });
    pages["https://kenney.nl/assets/"] = page;
    pages["https://kenney.nl/download-link/"] = () => new Response(JSON.stringify({ url: "https://kenney.nl/download/abc/def?expires=1" }), { status: 200 });
    pages["https://kenney.nl/download/"] = bytes(zip);
    const found = (await callTool("search_online_sound", { query: "book flip", sources: ["kenney"] }, { ...agent, services })) as { sounds: OnlineSound[] };
    expect(found.sounds.length).toBeGreaterThan(0);
    const key = "kenney:rpg-audio/Audio/bookFlip1.ogg";
    const r = (await callTool("add_online_sound", { projectId, key, start: 1 }, { ...agent, services })) as { assetId: string; needsCredit: boolean };
    expect(r.needsCredit).toBe(false);
    const asset = (await services.store.get(projectId)).assets.find((a) => a.id === r.assetId)!;
    expect(asset.path.endsWith(".wav")).toBe(true);
    expect(asset.credit).toContain("Kenney");
  });

  const kenneyPages = (pack: () => Response) => {
    pages["https://kenney.nl/assets/"] = () => new Response("<html></html>", { status: 200, headers: { "set-cookie": "kenney=1; path=/" } });
    pages["https://kenney.nl/download-link/"] = () => new Response(JSON.stringify({ url: "https://kenney.nl/download/abc/def?expires=1" }), { status: 200 });
    pages["https://kenney.nl/download/"] = pack;
  };

  it("does not keep a pack that is not a zip", async () => {
    await on();
    await rm(join(CACHE_DIR, "online-sounds"), { recursive: true, force: true });
    kenneyPages(html("<html>busy</html>"));
    await callTool("search_online_sound", { query: "book flip", sources: ["kenney"] }, { ...agent, services });
    const key = "kenney:rpg-audio/Audio/bookFlip1.ogg";
    await expect(callTool("add_online_sound", { projectId, key }, { ...agent, services })).rejects.toThrow(/声音包/);
    kenneyPages(bytes(zip));
    await expect(callTool("add_online_sound", { projectId, key }, { ...agent, services })).resolves.toMatchObject({ needsCredit: false });
  });

  it("fetches a pack once when two sounds need it at the same moment", async () => {
    await on();
    await rm(join(CACHE_DIR, "online-sounds"), { recursive: true, force: true });
    kenneyPages(bytes(zip));
    await callTool("search_online_sound", { query: "book flip", sources: ["kenney"] }, { ...agent, services });
    const key = "kenney:rpg-audio/Audio/bookFlip1.ogg";
    const asker = { author: "user" as const, services };
    await Promise.all([callTool("preview_online_sound", { key }, asker), callTool("preview_online_sound", { key }, asker)]);
    expect(requests.filter((u) => u.startsWith("https://kenney.nl/download/"))).toHaveLength(1);
  });

  it("adds a sound once when it is asked for twice at the same moment", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    pages["https://cdn.freesound.org/"] = bytes(wav);
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await Promise.all([callTool("add_online_sound", { projectId, key: "freesound:42", start: 1 }, { ...agent, services }), callTool("add_online_sound", { projectId, key: "freesound:42", start: 2 }, { ...agent, services })]);
    const p = await services.store.get(projectId);
    expect(p.assets).toHaveLength(1);
    expect(requests.filter((u) => u.startsWith("https://cdn.freesound.org/"))).toHaveLength(1);
    expect(p.tracks.filter((t) => t.kind === "sfx").flatMap((t) => t.clips)).toHaveLength(2);
  });

  it("says where this clip went, not where the last one on the track is", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    pages["https://cdn.freesound.org/"] = bytes(wav);
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await callTool("add_online_sound", { projectId, key: "freesound:42", start: 10 }, { ...agent, services });
    const r = (await callTool("add_online_sound", { projectId, key: "freesound:42", start: 2 }, { ...agent, services })) as { clips: Array<{ start: number }> };
    expect(r.clips.map((c) => c.start)).toEqual([2]);
  });

  it("skips the quiet start of a recording so a cue lands on its time", async () => {
    await on();
    const late = join(DATA_ROOT, "late.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.5", "-af", "adelay=300|300", "-ar", "48000", "-ac", "2", late]);
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "43" }));
    pages["https://cdn.freesound.org/"] = bytes(await readFile(late));
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    const r = (await callTool("add_online_sound", { projectId, key: "freesound:43", start: 2 }, { ...agent, services })) as { assetId: string; skippedSeconds: number };
    expect(r.skippedSeconds).toBeCloseTo(0.3, 1);
    const p = await services.store.get(projectId);
    const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.assetId === r.assetId)!;
    expect(clip.start).toBe(2_000_000);
    expect(clip.in / 1e6).toBeCloseTo(0.3, 1);
    expect(clip.in + clip.duration).toBeLessThanOrEqual(p.assets.find((a) => a.id === r.assetId)!.duration);
  });

  it("honours a source the person switched off, even for a sound found earlier", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await callTool("online_sound_switch", { sources: { freesound: false } }, { ...person, services });
    await expect(callTool("add_online_sound", { projectId, key: "freesound:42" }, { ...agent, services })).rejects.toThrow(/关掉/);
  });

  it("keeps the AI off the sites when AI web access is off, but not the person", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "42" }));
    await writeSettings({ webAccess: false });
    try {
      const ai = (await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services })) as { off?: boolean };
      expect(ai.off).toBe(true);
      expect(requests).toEqual([]);
      const me = (await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...person, services })) as { sounds: unknown[] };
      expect(me.sounds).toHaveLength(1);
    } finally {
      await writeSettings({ webAccess: true });
    }
  });

  it("keeps sound bytes out of the AI's context", async () => {
    await on();
    await callTool("search_online_sound", { query: "book flip", sources: ["kenney"] }, { ...agent, services });
    await expect(callTool("preview_online_sound", { key: "kenney:rpg-audio/Audio/bookFlip1.ogg" }, { ...agent, services })).rejects.toThrow(/面板/);
  });

  it("keeps two different downloads apart even when their names start the same", async () => {
    await on();
    const stem = "a-very-long-file-name-that-is-the-same-for-more-than-forty-characters";
    const one = join(DATA_ROOT, `${stem}-one.wav`);
    const two = join(DATA_ROOT, `${stem}-two.wav`);
    await writeFile(one, wav);
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=0.4", "-ar", "48000", "-ac", "2", two]);
    await callTool("add_downloaded_sound", { projectId, path: one, source: "pixabay" }, { ...person, services });
    await callTool("add_downloaded_sound", { projectId, path: two, source: "pixabay" }, { ...person, services });
    expect((await services.store.get(projectId)).assets).toHaveLength(2);
  });

  it("keeps a file the person downloaded themselves, with its source, and leaves the original alone", async () => {
    await on();
    const own = join(DATA_ROOT, "my-download.wav");
    await writeFile(own, wav);
    const r = (await callTool("add_downloaded_sound", { projectId, path: own, source: "pixabay", start: 2 }, { ...person, services })) as { assetId: string };
    const asset = (await services.store.get(projectId)).assets.find((a) => a.id === r.assetId)!;
    expect(asset.path).not.toBe(own);
    expect(asset.path.startsWith(services.store.projectDir(projectId))).toBe(true);
    expect(asset.credit).toContain("Pixabay");
    expect(existsSync(own)).toBe(true);
  });

  it("lists the sounds a project must credit", async () => {
    await on();
    pages["https://freesound.org/search/"] = html(FS_RESULT({ id: "1", title: "Free" }) + FS_RESULT({ id: "2", title: "Credit me", user: "kim", license: "Attribution" }));
    pages["https://cdn.freesound.org/"] = bytes(wav);
    await callTool("search_online_sound", { query: "door", sources: ["freesound"] }, { ...agent, services });
    await callTool("add_online_sound", { projectId, key: "freesound:1" }, { ...agent, services });
    await callTool("add_online_sound", { projectId, key: "freesound:2" }, { ...agent, services });
    const r = (await callTool("online_sound_credits", { projectId }, { ...agent, services })) as { used: string[]; mustCredit: string[] };
    expect(r.used).toHaveLength(2);
    expect(r.mustCredit).toHaveLength(1);
    expect(r.mustCredit[0]).toContain("kim");
  });
});
