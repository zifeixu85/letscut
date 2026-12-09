import { PRODUCT } from "../core/product.ts";
import { BACKDROP_DIM_DEFAULT, BACKDROP_DIM_STEPS, backdropDim } from "../core/visuals/backdrop.ts";
import { z } from "zod";
import { US, clipEnd, formatTime, projectDuration, sourceToTimeline, type Project } from "../core/model.ts";
import type { OpInput } from "../core/ops.ts";
import { sentences } from "../core/speech.ts";
import { joinWords } from "../core/word-text.ts";
import { LISTEN_MAX_SECONDS, listenAgain } from "./asr.ts";
import { BASE_URL } from "./config.ts";
import { requestExternalFollow } from "./external-follow.ts";
import { TOOL_WAIT_MS, type CutMode, type Services, type SourceCut } from "./services.ts";
import { transcriptState } from "../core/transcript-state.ts";
import { tasksOf } from "./base/tasks/kinds.ts";
import { requestPath } from "./base/request-path.ts";
import type { Author } from "./store.ts";
import { keepPlacementSafe } from "../core/safe-area.ts";

export interface ToolContext {
  author: Author;
  turnId?: string;
  services: Services;
  surface?: "app" | "host";
  /** a person clicked in the app window: the request carries its secret (src/server/window-gate.ts); never the AI */
  window?: boolean;
}

export interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  title: string;
  description: string;
  input: S;
  /** true = changes the project */
  mutates?: boolean;
  handler: (ctx: ToolContext, input: z.infer<S>) => Promise<unknown>;
}

const def = <S extends z.ZodTypeAny>(d: ToolDef<S>): ToolDef<S> => d;
const sec = (us: number) => Math.round(us / 1000) / 1000;
const us = (s: number) => Math.round(s * US);
const ProjectId = z.string().describe("项目 id，如 prj_xxx");
/** a cut the AI makes is automatic: an end in running speech is held back for a person (Services.placeCuts) */
const cutMode = (author: Author): CutMode => (author === "user" ? "user" : "auto");
const HELD_WHY = { joined: "两头落在连读里，没有能下刀的停顿", sound: "停顿里有声音（呼吸或轻声），收紧会切到它" } as const;
const HELD_MESSAGE = (n: number) => `有 ${n} 处没有删，要人来判断（每处的原因见 held）：先问用户要不要删`;
/** cutSource ops with their ranges placed (Services.placeCuts); a cut left with no range is dropped. The user's own ops stay as written. */
async function placeCutOps(services: Services, p: Project, ops: OpInput[], mode: CutMode): Promise<{ ops: OpInput[]; held: SourceCut[] }> {
  if (mode === "user") return { ops, held: [] };
  const held: SourceCut[] = [];
  const out: OpInput[] = [];
  for (const op of ops) {
    if (op.type !== "cutSource") { out.push(op); continue; }
    const placed = await services.placeCuts(p, op.ranges.map((r) => ({ assetId: op.assetId, start: r.start, end: r.end })), mode);
    held.push(...placed.held);
    if (placed.cuts.length) out.push({ ...op, ranges: placed.cuts.map((c) => ({ start: c.start, end: c.end })) });
  }
  return { ops: out, held };
}
/** what was not cut and why, for the AI to ask about */
function heldReport(held: ReadonlyArray<SourceCut & { why?: string }>) {
  if (!held.length) return {};
  return { held: held.map((h) => ({ assetId: h.assetId, source: [sec(h.start), sec(h.end)], why: h.why ?? HELD_WHY.joined })), message: HELD_MESSAGE(held.length) };
}

/** Time-valued keys in ops are given in seconds by agents and converted to µs here. */
const TIME_KEYS = new Set(["start", "end", "duration", "in", "fadeIn", "fadeOut", "at", "to"]);
function secondsToMicros(value: unknown, key?: string): unknown {
  if (typeof value === "number" && key && TIME_KEYS.has(key)) return us(value);
  if (Array.isArray(value)) return value.map((v) => secondsToMicros(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "words" ? v : secondsToMicros(v, k)]));
  }
  return value;
}

/** Compact, agent-friendly view of a project (seconds, names instead of raw paths where possible). */
/**
 * 画面声音增强 / 统一人声 cut off by a restart (src/server/enhance/tasks.ts, kind "enhance"; named here as text, since
 * that module registers its tools from this one): said to the AI so it does not take the effect for applied. The
 * latest task of each clip and effect decides: one done since clears it.
 */
function unfinishedEffects(services: Services, p: Project): string[] {
  const latest = new Map<string, ReturnType<ReturnType<typeof tasksOf>["list"]>[number]>();
  for (const t of tasksOf(services).list(p.id)) {
    if (t.kind !== "enhance" || !t.ref) continue;
    const seen = latest.get(t.ref);
    if (!seen || seen.createdAt < t.createdAt) latest.set(t.ref, t);
  }
  return [...latest.values()].filter((t) => t.status === "interrupted").map((t) => t.ref === "match"
    ? `「统一人声」${t.message ?? "上次没做完"}：可以再用 match_voices 做一次，或请用户点「重试」`
    : `「${t.label}」（片段 ${t.ref!.split(":")[1]}）上次没做完（应用中途关了），这个效果还没生效：可以再用 enhance 做一次，或请用户点「重试」`);
}

/**
 * Files whose recognition was cut off by a restart or failed: said to the AI, so it
 * does not take such a file for one without speech. Empty when there are none.
 */
function transcriptNotes(services: Services, p: Project): string[] {
  const tasks = tasksOf(services).list(p.id);
  return p.assets.flatMap((a) => {
    const state = transcriptState(a, tasks);
    if (state === "interrupted") return [`「${a.name}」（${a.id}）的口播识别上次没做完（应用中途关了），不是没有声音：要用它的文稿，先用 transcribe 识别它，或者请用户点「重试」`];
    if (state === "failed") return [`「${a.name}」（${a.id}）上次识别失败：可以用 transcribe 再试一次`];
    return [];
  });
}

export function summarize(p: Project) {
  const assetName = new Map(p.assets.map((a) => [a.id, a.name]));
  return {
    id: p.id,
    name: p.name,
    version: p.version,
    duration: sec(projectDuration(p)),
    settings: { width: p.settings.width, height: p.settings.height, fps: p.settings.fps, duckTo: p.settings.duckTo, ducking: p.settings.ducking !== false, captionStyle: p.settings.captionStyle },
    memory: p.memory,
    assets: p.assets.map((a) => ({ id: a.id, name: a.name, kind: a.kind, role: a.role, duration: sec(a.duration), size: a.width ? `${a.width}x${a.height}` : undefined, transcribed: Boolean(a.words?.length), path: a.path })),
    tracks: p.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      muted: t.muted || undefined,
      locked: t.locked || undefined,
      clips: t.clips.map((c) => ({
        id: c.id,
        start: sec(c.start),
        end: sec(clipEnd(c)),
        ...(c.assetId ? { asset: assetName.get(c.assetId), assetId: c.assetId, in: sec(c.in) } : {}),
        ...(c.text !== undefined ? { text: c.text } : {}),
        ...(c.volume !== 1 ? { volume: c.volume } : {}),
        ...(c.speed !== 1 ? { speed: c.speed } : {}),
        // switched off (停用): on the timeline, but not played or exported
        ...(c.disabled ? { disabled: true } : {}),
        // a blurred copy of the picture fills the bars around it, darkened by backdropDim (背景压暗)
        ...(c.backdrop ? { backdrop: c.backdrop, backdropDim: backdropDim(c) } : {}),
      })),
    })),
  };
}

export function editorUrl(projectId?: string, surface: "app" | "host" = "app"): string {
  const q = new URLSearchParams();
  if (projectId) q.set("project", projectId);
  if (surface === "host") q.set("surface", "host");
  return `${BASE_URL}/?${q}`;
}

export const TOOLS: ToolDef[] = [
  def({
    name: "list_projects",
    title: "列出项目",
    description: `List recent ${PRODUCT.name} projects (id, name, updated time).`,
    input: z.object({}),
    handler: async (ctx) => ctx.services.store.list(),
  }),
  def({
    name: "create_project",
    title: "新建项目",
    description: "Create a video project. Optionally import media files/folders (absolute paths, read-only) and lay them on the timeline; speech is auto-transcribed and captioned in the background. Returns the project and the editor URL.",
    input: z.object({
      name: z.string(),
      aspect: z.enum(["16:9", "9:16", "1:1", "4:3"]).default("16:9"),
      media: z.array(z.string()).optional().describe("absolute file or folder paths to import"),
    }),
    mutates: true,
    handler: async (ctx, i) => {
      const size = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080], "4:3": [1440, 1080] }[i.aspect]!;
      const p = await ctx.services.store.create(i.name, { width: size[0], height: size[1] });
      let imported;
      if (i.media?.length) imported = await ctx.services.importMedia(p.id, i.media, { place: true, author: ctx.author });
      const url = editorUrl(p.id, ctx.surface ?? "host");
      return { projectId: p.id, editorUrl: url, browserHandoff: { required: ctx.surface !== "app", url, preferredMode: "codex-internal-browser" }, imported: imported?.assets.length ?? 0, transcribeJobId: imported?.jobId };
    },
  }),
  def({
    name: "open_editor",
    title: "打开编辑器",
    description: "Get the URL of the visual editor for a project. In Codex, open it in the right-side browser panel so the user sees edits live. surface=host hides the built-in chat (the host conversation replaces it).",
    input: z.object({ projectId: ProjectId.optional() }),
    handler: async (ctx, i) => {
      const url = editorUrl(i.projectId, ctx.surface ?? "host");
      if (ctx.surface === "host" && i.projectId) {
        // A notification failure must leave the browser handoff available.
        await requestExternalFollow(ctx.services.store, i.projectId).catch(() => {});
      }
      return { editorUrl: url, browserHandoff: { required: true, url, preferredMode: "codex-internal-browser" }, hint: "Open browserHandoff.url in the in-app browser panel; edits made through tools appear there instantly." };
    },
  }),
  def({
    name: "get_project",
    title: "读取项目",
    description: "Read the project timeline: tracks (caption/text/overlay/video/voice/music/sfx), clips with start/end in SECONDS, assets, settings and remembered user preferences. Always read before editing.",
    input: z.object({ projectId: ProjectId }),
    handler: async (ctx, i) => {
      const p = await ctx.services.store.get(i.projectId);
      const notes = transcriptNotes(ctx.services, p);
      const unfinished = unfinishedEffects(ctx.services, p);
      return { ...summarize(p), ...(notes.length ? { transcriptNotes: notes } : {}), ...(unfinished.length ? { unfinishedEffects: unfinished } : {}) };
    },
  }),
  def({
    name: "get_editor_state",
    title: "读取编辑器状态",
    description: "What the user is looking at: playhead time (s), selected clip ids and selected transcript text. Use it to resolve 'here', 'this clip', 'this sentence'.",
    input: z.object({ projectId: ProjectId }),
    handler: async (ctx, i) => {
      const s = ctx.services.ui.get(i.projectId);
      return s ? { playhead: sec(s.playhead), selection: s.selection, transcriptSelection: s.transcriptSelection && { ...s.transcriptSelection, start: sec(s.transcriptSelection.start), end: sec(s.transcriptSelection.end) } } : { playhead: 0, selection: [] };
    },
  }),
  def({
    name: "get_transcript",
    title: "读取文字稿",
    description: "Transcript of speech on the timeline as sentences with timeline time (s) and source time (s). Use with cut_transcript to remove spoken content precisely.",
    input: z.object({ projectId: ProjectId }),
    handler: async (ctx, i) => {
      const p = await ctx.services.store.get(i.projectId);
      const out: Array<{ assetId: string; asset: string; sentences: Array<{ text: string; source: [number, number]; timeline: [number, number] | null }> }> = [];
      for (const a of p.assets) {
        if (!a.words?.length) continue;
        const clips = p.tracks.flatMap((t) => t.clips.filter((c) => c.assetId === a.id));
        if (!clips.length) continue;
        const mapT = (s: number) => { for (const c of clips) { const t = sourceToTimeline(c, s); if (t !== null) return t; } return null; };
        out.push({
          assetId: a.id,
          asset: a.name,
          sentences: sentences(a.words).map((s) => {
            const t0 = mapT(s.start);
            const t1 = mapT(s.end);
            return { text: s.text, source: [sec(s.start), sec(s.end)], timeline: t0 !== null && t1 !== null ? [sec(t0), sec(t1)] : null };
          }),
        });
      }
      const notes = transcriptNotes(ctx.services, p);
      if (!notes.length) return out.length ? out : { message: "还没有可用的文字稿（素材未识别或未放到时间线上）。可调用 transcribe。" };
      return out.length ? { transcripts: out, transcriptNotes: notes } : { message: "还没有可用的文字稿。", transcriptNotes: notes };
    },
  }),
  def({
    name: "import_media",
    title: "导入素材",
    description: "Import media files or folders (absolute paths; sources stay read-only). place=true lays footage and pictures end-to-end on the main track (a picture shows 5 s; change it with edit_timeline) and audio by role. Speech is transcribed in the background.",
    input: z.object({ projectId: ProjectId, paths: z.array(requestPath(z.string())).min(1), place: z.boolean().default(false), role: z.enum(["footage", "music", "sfx", "voice", "image"]).optional() }),
    mutates: true,
    handler: async (ctx, i) => {
      const r = await ctx.services.importMedia(i.projectId, i.paths, { place: i.place, role: i.role, author: ctx.author });
      return { imported: r.assets.map((a) => ({ id: a.id, name: a.name, kind: a.kind, duration: sec(a.duration) })), transcribeJobId: r.jobId };
    },
  }),
  def({
    name: "transcribe",
    title: "识别文字",
    description: "Transcribe speech of assets locally (whisper, offline) and wait for completion (up to 25 min per call; a very long recording still running then returns status \"running\" with the job id — not a failure: call wait_job). Captions are generated automatically if the project has none.",
    input: z.object({ projectId: ProjectId, assetIds: z.array(z.string()).min(1) }),
    mutates: true,
    handler: async (ctx, i) => ctx.services.jobs.settle(ctx.services.transcribeAssets(i.projectId, i.assetIds).id, TOOL_WAIT_MS),
  }),
  def({
    name: "relisten",
    title: "重听这段",
    description: `Listen to part of an asset again with the built-in recogniser: on this Mac, free, about a second. A short range catches words the whole-file pass missed, and gives each word's time in source seconds (the source time get_transcript shows). Use it when the transcript has a gap, a word seems missing, or a cut must land exactly between words, before thinking of any other model. It can mishear or repeat words near the edges of the range, so trust it for the word or the time you were after and keep the transcript for the rest. It only listens: nothing changes in the project. Up to ${LISTEN_MAX_SECONDS} seconds a call; language is the speech's (zh, en…).`,
    input: z.object({ projectId: ProjectId, assetId: z.string(), start: z.number().nonnegative(), end: z.number().positive(), language: z.string().regex(/^[a-z]{2}$/).default("zh") }),
    handler: async (ctx, i) => {
      const asset = (await ctx.services.store.get(i.projectId)).assets.find((a) => a.id === i.assetId);
      if (!asset) throw new Error(`项目里没有这个素材：${i.assetId}`);
      if (i.end <= i.start) throw new Error("结束时间要晚于开始时间");
      if (i.end - i.start > LISTEN_MAX_SECONDS) throw new Error(`一次最多重听 ${LISTEN_MAX_SECONDS} 秒，请分段`);
      if (us(i.start) >= asset.duration) throw new Error("开始时间超出了素材长度");
      const r = await listenAgain(asset, us(i.start), us(i.end), i.language);
      return { from: sec(r.from), to: sec(r.to), text: joinWords(r.words.map((w) => w.text)), words: r.words.map((w) => ({ text: w.text, start: sec(w.start), end: sec(w.end) })) };
    },
  }),
  def({
    name: "edit_timeline",
    title: "编辑时间线",
    description: `Apply typed edit operations atomically (all-or-nothing). ALL TIMES ARE SECONDS. Op types:
addClip {trackKind?|trackId?, clip:{assetId?, start, duration, in?, volume?, speed?, fadeIn?, fadeOut?, text?, style?, transform?{x,y,scale,rotation,opacity}}} (text clips: trackKind "text");
updateClip {clipId, patch}; moveClip {clipId, start, trackId?}; trimClip {clipId, side:"start"|"end", to};
splitClip {clipId, at}; removeClips {clipIds, ripple?}; rippleDelete {range:{start,end}} (cuts all tracks, closes gap);
setClipsDisabled {clipIds, disabled} (停用 / 启用, like 剪映: a switched-off clip stays in place but is not played, shown or exported — for comparing the edit with and without it; to get rid of a clip use removeClips, not this; get_project marks switched-off clips disabled:true);
cutSource {assetId, ranges:[{start,end}]} (source time, ripples everywhere the asset is used);
blurred fill (模糊背景) on a picture clip: updateClip patch {backdrop:"blur"} fills the bars around the picture with a blurred copy of it; patch {backdropDim:0–1} is 背景压暗, how much darker that fill is (0 as bright as the picture, 1 black; default ${BACKDROP_DIM_DEFAULT}; ${BACKDROP_DIM_STEPS.map((s) => `${s.name} ${s.dim}`).join(", ")}); unsetClipFields fields:["backdropDim"] goes back to the default. A size version that fills with blur uses the clip's backdropDim;
addTrack {kind,name?}; updateTrack {trackId, patch:{muted?,hidden?,locked?,name?,volume?}} (volume: the whole track, 0–2, 1 = as is); removeTrack {trackId};
moveTrack {trackId, index} (index in the track list, top first; higher picture tracks cover lower ones; the main picture stays under the picture-in-picture tracks);
music ducking (duckTo; updateSettings {ducking:false} switches it off, keeping duckTo) follows the speech that can be heard; updateClip patch {duck:false} keeps a music clip at its level, or keeps a speech clip from lowering the music;
updateSettings {patch:{width?,height?,fps?,duckTo?,ducking?}}; setCaptionStyle {style}; generateCaptions {maxChars?}; setCaptionHold {mode:"read"|"speech"} (how long captions stay: read = long enough to read, bridging short pauses — the default; speech = only while spoken); remember {note}; rename {name}.
Each track holds non-overlapping clips. Provide a short Chinese label describing the change for the user.`,
    input: z.object({ projectId: ProjectId, label: z.string().describe("一句中文说明，如『删掉开头试音』"), ops: z.array(z.record(z.string(), z.unknown())).min(1), baseVersion: z.number().int().optional(), keepPosition: z.boolean().default(false).describe("true only when the user asked for this exact position of captions or text: otherwise positions in a vertical video's platform areas come back to the safe area"),
      reason: z.string().trim().max(80).optional().describe("可选，一句话说为什么改"),
    }),
    mutates: true,
    handler: async (ctx, i) => {
      const typed = secondsToMicros(i.ops) as OpInput[];
      const before = await ctx.services.store.get(i.projectId);
      // speech cuts written by hand get the same placement as the cut tools: an end in running speech waits for a person
      const { ops, held } = await placeCutOps(ctx.services, before, typed, cutMode(ctx.author));
      if (!ops.length) return { version: before.version, ...heldReport(held) };
      // the AI's own choices follow the placement rule; the user's are theirs
      const safe = ctx.author === "user" || i.keepPosition ? { ops, moved: [] } : keepPlacementSafe(before, ops);
      const r = await ctx.services.store.edit(i.projectId, safe.ops, { author: ctx.author, label: i.label, turnId: ctx.turnId, baseVersion: i.baseVersion, reason: i.reason });
      return { version: r.project.version, change: r.tx.diff.summary, duration: sec(projectDuration(r.project)), ...(safe.moved.length ? { movedToSafeArea: safe.moved } : {}), ...heldReport(held) };
    },
  }),
  def({
    name: "cut_transcript",
    title: "按文字剪辑",
    description: "Delete spoken content: either by exact phrases (every occurrence in the transcript is cut) or by source time ranges (s). Video, audio and captions stay in sync.",
    input: z.object({ projectId: ProjectId, assetId: z.string().optional(), phrases: z.array(z.string().trim().min(1)).optional(), ranges: z.array(z.object({ start: z.number(), end: z.number() })).optional(), label: z.string().default("按文字删减") }),
    mutates: true,
    handler: async (ctx, i) => {
      const p = await ctx.services.store.get(i.projectId);
      const cuts: Array<{ assetId: string; start: number; end: number }> = [];
      const onTimeline = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
      const assets = p.assets.filter((a) => a.words?.length && (!i.assetId || a.id === i.assetId) && (i.assetId || onTimeline.has(a.id)));
      for (const r of i.ranges ?? []) {
        const assetId = i.assetId ?? assets[0]?.id;
        if (!assetId) throw new Error("请指定 assetId");
        cuts.push({ assetId, start: us(r.start), end: us(r.end) });
      }
      for (const phrase of i.phrases ?? []) {
        const target = phrase.replace(/\s/g, "");
        if (!target) continue;
        for (const a of assets) {
          const ws = a.words!;
          const text = ws.map((w) => w.text).join("");
          const offsets: number[] = [];
          let acc = 0;
          for (const w of ws) { offsets.push(acc); acc += w.text.length; }
          let from = text.indexOf(target);
          while (from >= 0) {
            const to = from + target.length;
            const first = offsets.findIndex((o, k) => o + ws[k]!.text.length > from);
            let last = first;
            while (last + 1 < ws.length && offsets[last + 1]! < to) last++;
            cuts.push({ assetId: a.id, start: ws[first]!.start, end: ws[last]!.end });
            from = text.indexOf(target, to);
          }
        }
      }
      if (!cuts.length) throw new Error("文字稿里没有找到要删除的内容");
      const r = await ctx.services.applyCuts(i.projectId, cuts, { author: ctx.author, label: i.label, turnId: ctx.turnId }, cutMode(ctx.author));
      return { cuts: cuts.length - r.held.length, version: r.project.version, duration: sec(projectDuration(r.project)), ...heldReport(r.held) };
    },
  }),
  def({
    name: "clean_speech",
    title: "口播精修",
    description: "Find filler words (嗯/呃/那个/就是说…), long pauses and retakes (repeated takes; keeps the last). mode=plan returns suggestions with ids and action delete|check (check = ask the user). mode=apply cuts the given ids, or all 'delete' suggestions when ids is omitted.",
    input: z.object({
      projectId: ProjectId,
      mode: z.enum(["plan", "apply"]).default("plan"),
      ids: z.array(z.string()).optional(),
      kinds: z.array(z.enum(["filler", "pause", "retake"])).optional(),
      pauseOver: z.number().default(0.7).describe("seconds; pauses longer than this are tightened"),
      keepPause: z.number().default(0.25),
    }),
    mutates: true,
    handler: async (ctx, i) => {
      const plan = (await ctx.services.cleanSpeechPlan(i.projectId, { pauseOver: us(i.pauseOver), keepPause: us(i.keepPause) })).filter((s) => !i.kinds || i.kinds.includes(s.kind));
      if (i.mode === "plan") return plan.map((s) => ({ id: s.id, kind: s.kind, action: s.action, text: s.text, reason: s.reason, ...(s.held ? { held: HELD_WHY[s.held] } : {}), source: [sec(s.start), sec(s.end)] }));
      const mode = cutMode(ctx.author);
      const asked = plan.filter((s) => (i.ids ? i.ids.includes(s.id) : s.action === "delete"));
      // what needs a person is not cut on the AI's say-so, even when its id is passed
      const chosen = mode === "auto" ? asked.filter((s) => !s.held) : asked;
      const skipped = asked.filter((s) => !chosen.includes(s));
      if (!chosen.length) return skipped.length ? { applied: 0, ...heldReport(skipped.map((s) => ({ assetId: s.assetId, start: s.start, end: s.end, why: HELD_WHY[s.held!] }))) } : { applied: 0, message: "没有需要删减的内容" };
      const r = await ctx.services.applyCuts(i.projectId, chosen, { author: ctx.author, label: `口播精修：删减 ${chosen.length} 处`, turnId: ctx.turnId }, mode);
      const held = [...skipped.map((s) => ({ assetId: s.assetId, start: s.start, end: s.end, why: HELD_WHY[s.held!] })), ...r.held];
      return { applied: chosen.length - r.held.length, duration: sec(projectDuration(r.project)), version: r.project.version, ...heldReport(held) };
    },
  }),
  def({
    name: "search_library",
    title: "搜索音乐音效",
    description: "Search the music / sound-effect library (built-in CC0 SFX + the user's music folders). Returns items with path for add_audio.",
    input: z.object({ query: z.string().default(""), category: z.enum(["music", "sfx"]).optional() }),
    handler: async (ctx, i) => {
      const q = i.query.toLowerCase();
      return (await ctx.services.library())
        .filter((x) => (!i.category || x.category === i.category) && (!q || x.name.toLowerCase().includes(q) || x.tags.some((t) => t.includes(q))))
        .slice(0, 40)
        .map((x) => ({ name: x.name, category: x.category, tags: x.tags, path: x.path }));
    },
  }),
  def({
    name: "add_audio",
    title: "添加音乐/音效",
    description: "Add music (fills the program by default, fades, auto-ducks under speech), a sound effect at a time, or a voice-over file. Times in seconds.",
    input: z.object({ projectId: ProjectId, path: requestPath(z.string()), role: z.enum(["music", "sfx", "voice"]), start: z.number().optional(), duration: z.number().optional(), volume: z.number().min(0).max(4).optional() }),
    mutates: true,
    handler: async (ctx, i) => {
      const r = await ctx.services.addAudio(i.projectId, { path: i.path, role: i.role, start: i.start !== undefined ? us(i.start) : undefined, duration: i.duration !== undefined ? us(i.duration) : undefined, volume: i.volume }, { author: ctx.author, turnId: ctx.turnId });
      return { change: r.tx.diff.summary, version: r.project.version };
    },
  }),
  def({
    name: "undo",
    title: "撤销",
    description: "Undo the latest change, or the whole latest AI turn when wholeTurn is true.",
    input: z.object({ projectId: ProjectId, wholeTurn: z.boolean().default(false) }),
    mutates: true,
    handler: async (ctx, i) => {
      const p = await ctx.services.store.undo(i.projectId, i.wholeTurn && ctx.turnId ? { turnId: ctx.turnId } : {});
      return { version: p.version, duration: sec(projectDuration(p)) };
    },
  }),
  def({
    name: "get_history",
    title: "修改记录",
    description: "Recent changes (who made them and what changed).",
    input: z.object({ projectId: ProjectId }),
    handler: async (ctx, i) => {
      const h = await ctx.services.store.history(i.projectId);
      return h.undo.slice(0, 20).map((t) => ({ label: t.label, author: t.author, at: t.at, change: t.diff.summary }));
    },
  }),
];

/**
 * Add a tool to the catalog. Names are unique: a second, different tool under a name already taken throws at startup
 * (it used to shadow silently, since callTool takes the first). Registering the same tool again (a workbench's
 * register() run twice, as tests do) replaces it.
 */
export function registerTool<S extends z.ZodTypeAny>(t: ToolDef<S>): void {
  const at = TOOLS.findIndex((x) => x.name === t.name);
  if (at < 0) { TOOLS.push(t as unknown as ToolDef); return; }
  const old = TOOLS[at]!;
  if (old.title !== t.title || old.description !== t.description) throw new Error(`工具重名：${t.name} 已经有了（${old.title}）`);
  TOOLS[at] = t as unknown as ToolDef;
}

export function toolCatalog() {
  return TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: z.toJSONSchema(t.input, { target: "draft-7", io: "input" }) }));
}

export async function callTool(name: string, args: unknown, ctx: ToolContext): Promise<unknown> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`未知工具：${name}`);
  const parsed = t.input.safeParse(args ?? {});
  if (!parsed.success) throw new Error(`参数错误：${parsed.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("；")}`);
  return t.handler(ctx, parsed.data);
}

export { formatTime };
