import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { autoKeywords } from "../core/captions.ts";
import { shiftWords } from "../core/derived.ts";
import { US, clipEnd, projectDuration, type Asset, type Clip, type Project } from "../core/model.ts";
import { mergeRanges, type OpInput } from "../core/ops.ts";
import { canvasForFootage } from "../core/project.ts";
import { captionFixOps, timelineFixes, wordChanges } from "../core/proofread.ts";
import { isVoiceover, misheard, wordsFromScript } from "../core/script-words.ts";
import { analyzeSpeech, type CleanOptions, type CleanSuggestion } from "../core/speech.ts";
import { placeCut, tierAt, tightenPause, type CutTier, type Envelope } from "../core/cut-points.ts";
import { hardSeams } from "../core/seams.ts";
import { envelopeFor } from "./envelope.ts";
import { SFX_DIR } from "./config.ts";
import { asrAvailable, transcribe } from "./asr.ts";
import { audioRoleByName, listenForRole } from "./audio-role.ts";
import { probe, scanMedia } from "./media.ts";
import { voiceoverWords } from "./voiceover-words.ts";
import type { Author, ProjectStore, StoreEvent } from "./store.ts";
import { Jobs, type Job } from "./jobs.ts";
import { defineKinds } from "./base/tasks/kinds.ts";
import type { TaskContext, TaskPart } from "./base/tasks/types.ts";
import { TRANSCRIBE_KIND } from "../core/transcript-state.ts";
import { readProjectMeta, updateProjectMeta, type ProjectMeta } from "./project-meta.ts";
import { readSettings } from "./settings.ts";
import { defineKeptKinds } from "./base/tasks/kept.ts";
import { assertOnThisComputer } from "./base/request-path.ts";
import { fileBaseName } from "../core/file-names.ts";

// moved out 2026-11-13; importers keep using services.ts
export { Jobs, TOOL_WAIT_MS, type Job } from "./jobs.ts";
export { AppSettings, readSettings, userCodexModel, writeSettings } from "./settings.ts";
export { ProjectMeta, readProjectMeta } from "./project-meta.ts";


/** UI state mirrored from the editor so agents can say "this clip" / "here". */
export interface UiState { playhead: number; selection: string[]; transcriptSelection?: { assetId: string; start: number; end: number; text: string } }

export interface LibraryItem { id: string; name: string; path: string; category: "sfx" | "music"; tags: string[]; duration?: number; license?: string }
/** A cut of an asset's source (µs). */
export interface SourceCut { assetId: string; start: number; end: number }
/** user: someone chose this cut (in the transcript, in the cleanup list); auto: the AI or a plan made it on its own */
export type CutMode = "user" | "auto";
/** An automatic cut not made because an end would fall in running speech: a person decides. */
export interface HeldCut extends SourceCut { tiers: [CutTier, CutTier] }
/** A cleanup suggestion; `held` says why it needs a person: "joined" = its ends run into speech, "sound" = the pause has sound in it. */
export type PlannedClean = CleanSuggestion & { assetId: string; id: string; held?: "joined" | "sound" };
/** A hard seam where speech runs into the cut on one side or both. */
export interface SpeechSeam { at: number; trackId: string; left: { clipId: string; tier: CutTier }; right: { clipId: string; tier: CutTier } }

/** Label of the automatic emphasis edit (the editor undoes it together with the edit that caused it). */
export const AUTO_EMPHASIS_LABEL = "自动标出重点";

interface SfxCatalog { license: string; attribution: string; entries: Array<{ file: string; name: string; category: string; tags: string[] }> }

/** what a recognition task keeps on disk */
interface TranscribeInput { projectId: string; assetIds: string[]; alignOnly?: boolean }

export class Services {
  readonly ui = new Map<string, UiState>();
  private libraryCache: LibraryItem[] | null = null;

  private pendingEmphasis = new Map<string, Set<string>>();
  /** per project: keywords of each caption line last seen, and words worth stressing again on regenerated lines */
  private captionMemo = new Map<string, { lines: Map<string, string[]>; vocab: Set<string> }>();
  /** offline recognition runs one file at a time, whichever job asks */
  private asrChain: Promise<unknown> = Promise.resolve();
  /** the job already working on an asset (`projectId:assetId`): asking again joins it instead of doing it twice */
  /** "<project>:<asset>" → the id of the task recognizing it */
  private transcribing = new Map<string, string>();
  /** voiceovers waiting for background alignment, per project */
  private alignQueue = new Map<string, { ids: Set<string>; timer?: ReturnType<typeof setTimeout> }>();
  /**
   * A line from the app itself in a project's editor chat, outside a turn (分镜: the film did not come out, where and why).
   * The chat hub (agent.ts) is connected here at startup (index.ts); null where there is no chat (tests, the MCP process).
   */
  chatNote: ((projectId: string, text: string) => Promise<void>) | null = null;

  constructor(readonly store: ProjectStore, readonly jobs: Jobs) {
    // kinds kept on disk that modules declared (base/tasks/kept.ts): known before the runner recovers what the last run left
    defineKeptKinds(this);
    store.on("change", (e: StoreEvent) => this.watchCaptions(e));
    // 口播识别: kept on disk, one part per file; after a restart what was cut off says
    // 「上次没做完，可以重试」 and nothing starts by itself (recognition takes minutes of CPU); a retry does only the files
    // not finished then; one file is recognized at a time (lane "asr"; lining up voiceovers needs no recognizer)
    defineKinds(this, "media.transcribe", (runner) => runner.define<TranscribeInput, { transcribed: number }>(TRANSCRIBE_KIND, {
      persist: true,
      onRestart: "interrupt",
      keepQueue: false,
      retry: true,
      lane: (i) => (i.alignOnly ? undefined : "asr"),
      retryInput: (i, last) => ({ ...i, assetIds: i.assetIds.filter((id) => last.parts?.find((p) => p.id === id)?.status !== "done") }),
      run: (ctx) => this.runTranscription(ctx),
    }));
  }

  async meta(projectId: string): Promise<ProjectMeta> {
    return readProjectMeta(this.store, projectId);
  }

  /** Update the project's meta and tell open editors (as an instant, quiet "meta" job carrying the new value). */
  async setMeta(projectId: string, patch: Partial<ProjectMeta>): Promise<ProjectMeta> {
    // read and write under the file's lock: two changes at once both land
    const next = await updateProjectMeta(this.store, projectId, patch);
    this.jobs.start(projectId, "meta", "项目设置", async () => next, { quiet: true });
    return next;
  }

  /**
   * Default emphasis: caption lines that appear without keywords (new captions, regenerated lines) get key
   * points marked right away — words the project already emphasises first, then the local heuristic. The local
   * AI refines them once per project in the background when it is available.
   */
  private watchCaptions(e: StoreEvent): void {
    this.rememberKeywords(e);
    if (e.reason !== "edit" || !e.tx || e.tx.label === AUTO_EMPHASIS_LABEL) return;
    const added = new Set(e.tx.diff.added);
    const fresh = e.project.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).filter((c) => added.has(c.id) && c.text && !c.keywords?.length);
    if (!fresh.length) return;
    const id = e.project.id;
    const queued = this.pendingEmphasis.get(id);
    if (queued) { for (const c of fresh) queued.add(c.id); return; }
    this.pendingEmphasis.set(id, new Set(fresh.map((c) => c.id)));
    // background: a failure leaves the captions as they are (the next caption change tries again), but it is logged
    setTimeout(() => { void this.applyEmphasis(id, e.tx?.turnId).catch((err: unknown) => console.error("自动标重点没做成", id, err)); }, 250);
  }

  /**
   * Words that were emphasised on lines that later went away (cut, regenerated, rewritten) stay in the vocabulary
   * so the new lines get them again; a word the user removed from a line that still exists is forgotten.
   */
  private rememberKeywords(e: StoreEvent): void {
    const now = new Map(e.project.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).map((c) => [c.id, c.keywords ?? []] as const));
    const memo = this.captionMemo.get(e.project.id);
    if (!memo) {
      this.captionMemo.set(e.project.id, { lines: now, vocab: new Set([...now.values()].flat()) });
      return;
    }
    for (const id of e.tx?.diff.removed ?? []) for (const k of memo.lines.get(id) ?? []) memo.vocab.add(k);
    for (const [id, before] of memo.lines) {
      const after = now.get(id);
      if (after) for (const k of before) if (!after.includes(k)) memo.vocab.delete(k);
    }
    for (const kws of now.values()) for (const k of kws) memo.vocab.add(k);
    memo.lines = now;
    if (memo.vocab.size > 300) memo.vocab = new Set([...memo.vocab].slice(-300));
  }

  private async applyEmphasis(projectId: string, turnId?: string): Promise<void> {
    const ids = this.pendingEmphasis.get(projectId) ?? new Set<string>();
    this.pendingEmphasis.delete(projectId);
    const meta = await this.meta(projectId);
    if (meta.emphasis === "off") return;
    const p = await this.store.get(projectId);
    const caps = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
    const todo = caps.filter((c) => ids.has(c.id) && c.text && !c.keywords?.length);
    if (!todo.length) return;
    const items = emphasisFor(todo, caps, [...(this.captionMemo.get(projectId)?.vocab ?? [])]);
    if (!items.some((x) => x.keywords.length)) return;
    await this.store.edit(projectId, [{ type: "setCaptionKeywords", items }], { author: "system", label: AUTO_EMPHASIS_LABEL, turnId });
    if (!meta.aiEmphasis && todo.length >= 6) void this.refineEmphasis(projectId);
  }

  /** One background pass by the local AI over the default emphasis (quiet: no runtime, no fuss). */
  private async refineEmphasis(projectId: string): Promise<void> {
    const settings = await readSettings();
    const { probeRuntime } = await import("./runtimes.ts");
    const rt = await probeRuntime(settings.agent).catch(() => null);
    if (!rt?.installed || !rt.loggedIn) return;
    await this.setMeta(projectId, { aiEmphasis: true });
    const { pickKeywordsJob } = await import("./captions-ai.ts");
    pickKeywordsJob(this, projectId, { quiet: true });
  }

  /** Turn default emphasis on (marks every line now) or off (removes all emphasis and stops adding it). */
  async setEmphasis(projectId: string, mode: "auto" | "off", meta: { author: Author; turnId?: string }): Promise<{ lines: number }> {
    await this.setMeta(projectId, { emphasis: mode });
    const p = await this.store.get(projectId);
    const caps = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).filter((c) => c.text);
    if (!caps.length) return { lines: 0 };
    const items = mode === "off" ? caps.map((c) => ({ clipId: c.id, keywords: [] })) : emphasisFor(caps, []);
    await this.store.edit(projectId, [{ type: "setCaptionKeywords", items }], { author: meta.author, label: mode === "off" ? "去掉全部重点" : "重新标出重点", turnId: meta.turnId });
    return { lines: items.filter((x) => x.keywords.length).length };
  }

  /**
   * Probe files/folders, add them as assets and (optionally) lay them out; transcribes speech in the background.
   * The first footage of a project sets its canvas (see canvasFromFootage) unless `keepCanvas` is set.
   * `tags` go on the new assets in the same edit (e.g. ai-generated), so tagging is no undo step of its own.
   */
  async importMedia(projectId: string, paths: string[], opts: { place?: boolean; role?: Asset["role"]; transcribe?: boolean; author?: Author; keepCanvas?: boolean; tags?: string[] } = {}): Promise<{ assets: Asset[]; jobId?: string }> {
    // the page's import, the AI's import_media and the app's own callers alike: nothing on another computer (Windows)
    for (const p of paths) assertOnThisComputer(p);
    const files = await scanMedia(paths);
    if (!files.length) throw new Error("没有找到可导入的视频、音频或图片");
    const project = await this.store.get(projectId);
    const known = new Set(project.assets.map((a) => a.path));
    const assets: Asset[] = [];
    for (const f of files) {
      if (known.has(f)) continue;
      try {
        const probed = await probe(f, opts.role);
        // 6–45 s of audio with no hint in its name: listen whether people talk in it (src/server/audio-role.ts)
        const a = !opts.role && probed.kind === "audio" && !audioRoleByName(f, probed.duration / US).sure ? { ...probed, role: await listenForRole(f) } : probed;
        assets.push(opts.tags?.length ? { ...a, tags: [...new Set([...a.tags, ...opts.tags])] } : a);
      } catch { /* unreadable files are skipped */ }
    }
    if (!assets.length) return { assets: [] };
    const ops: OpInput[] = [{ type: "addAssets", assets }];
    const canvas = opts.keepCanvas ? null : await this.canvasFromFootage(project, assets);
    if (canvas) ops.push({ type: "updateSettings", patch: canvas });
    if (opts.place) ops.push(...placementOps(project, assets));
    await this.store.edit(projectId, ops, { author: opts.author ?? "user", label: `导入 ${assets.length} 个素材` });
    if (canvas) await this.setMeta(projectId, { canvas: "footage" });
    let jobId: string | undefined;
    const speech = assets.filter((a) => (a.kind === "video" && a.hasAudio) || (a.kind === "audio" && a.role === "voice"));
    if ((opts.transcribe ?? true) && speech.length && asrAvailable().ok) {
      jobId = this.transcribeAssets(projectId, speech.map((a) => a.id)).id;
    }
    return { assets, jobId };
  }

  /**
   * The canvas takes the shape of the first footage (no aspect step when starting): when the project has no
   * footage yet and its canvas is still the untouched default, or the project is marked to follow its footage.
   */
  async canvasFromFootage(p: Project, assets: Asset[]): Promise<{ width: number; height: number } | null> {
    if (p.assets.some((a) => a.role === "footage" && (a.kind === "video" || a.kind === "image"))) return null;
    const first = assets.find((a) => a.role === "footage" && (a.kind === "video" || a.kind === "image") && a.width && a.height);
    if (!first) return null;
    const meta = await this.meta(p.id);
    const untouched = p.settings.width === 1920 && p.settings.height === 1080;
    if (meta.canvas === "manual" || (meta.canvas !== "footage" && !untouched)) return null;
    const size = canvasForFootage(first.width!, first.height!);
    return size.width === p.settings.width && size.height === p.settings.height ? null : size;
  }

  /**
   * Word timings for assets (「识别」 / 「重新识别」, imports). AI voiceovers are timed from their script, the rest is
   * recognized offline, one file at a time. A file already being recognized is not asked for twice: its job comes back.
   */
  transcribeAssets(projectId: string, requested: string[]): Job {
    const key = (id: string) => `${projectId}:${id}`;
    const assetIds = requested.filter((id) => !this.transcribing.has(key(id)));
    const running = requested.map((id) => this.transcribing.get(key(id))).map((id) => (id ? this.jobs.get(id) : undefined)).find((j) => j?.status === "running");
    if (!assetIds.length && running) return running;
    const alignOnly = assetIds.every((id) => id.startsWith("ast_vo_"));
    // the files are parts from the start: one still waiting in line when the app stops is 「上次没识别完」 too
    const parts: TaskPart[] = assetIds.map((id) => ({ id, label: id, status: "queued", progress: null }));
    const view = this.jobs.runner.start<TranscribeInput>(TRANSCRIBE_KIND, { topic: projectId, label: alignOnly ? "对齐配音文字" : "识别口播文字", input: { projectId, assetIds, ...(alignOnly ? { alignOnly } : {}) }, parts });
    for (const id of assetIds) this.transcribing.set(key(id), view.id);
    return this.jobs.get(view.id)!;
  }

  private async runTranscription(ctx: TaskContext<TranscribeInput>): Promise<{ transcribed: number }> {
    const { projectId, assetIds } = ctx.input;
    const key = (id: string) => `${projectId}:${id}`;
    // a retry after a restart: the files are known again here (the map lives in memory)
    for (const id of assetIds) this.transcribing.set(key(id), ctx.id);
    try {
      const r = await this.transcribeEach(projectId, assetIds, (f, m) => ctx.report(f, m), (parts) => ctx.update({ parts }));
      if (r.recognized.length) setTimeout(() => void this.proofreadSoon(projectId, r.recognized), 0);
      // voiceovers respelled for the voice get their written names back, on the timings just settled
      setTimeout(() => void this.writtenSoon(projectId, assetIds).catch((e: unknown) => console.error("配音稿没能换回原写法", e)), 0);
      return { transcribed: r.transcribed };
    } finally {
      for (const id of assetIds) if (this.transcribing.get(key(id)) === ctx.id) this.transcribing.delete(key(id));
    }
  }

  private async transcribeEach(projectId: string, assetIds: string[], report: (progress: number, message?: string) => void, parted: (parts: TaskPart[]) => void = () => {}): Promise<{ transcribed: number; recognized: string[] }> {
    const start = await this.store.get(projectId);
    const voiceovers = start.assets.filter((a) => assetIds.includes(a.id) && isVoiceover(a)).map((a) => a.id);
    const others = assetIds.filter((id) => !voiceovers.includes(id));
    // one part per file, kept with the task: after a restart it says which files were finished
    const parts: TaskPart[] = assetIds.map((id) => ({ id, label: start.assets.find((a) => a.id === id)?.name ?? id, status: "queued", progress: null }));
    const mark = (ids: string[], status: TaskPart["status"]) => { for (const p of parts) if (ids.includes(p.id)) p.status = status; parted(parts.map((p) => ({ ...p }))); };
    mark([], "queued");
    const share = voiceovers.length / assetIds.length;
    let done = 0;
    if (voiceovers.length) {
      mark(voiceovers, "running");
      done = await this.timeVoiceovers(projectId, voiceovers, (f, message) => report(f * share, message));
      mark(voiceovers, "done");
    }
    const recognized: string[] = [];
    for (const id of others) {
      const p = await this.store.get(projectId);
      const asset = p.assets.find((a) => a.id === id);
      if (!asset) { mark([id], "done"); continue; }
      report(done / assetIds.length, `正在识别「${asset.name}」`);
      mark([id], "running");
      let words;
      try {
        words = await this.serialAsr(() => transcribe(asset, undefined, (f) => report((done + f) / assetIds.length, `正在识别「${asset.name}」${Math.round(f * 100)}%`)));
      } catch (e) {
        mark([id], "error");
        await this.store.edit(projectId, [{ type: "updateAsset", assetId: id, patch: { tags: [...asset.tags, "asr-failed"] } }], { author: "system", label: `识别失败：${asset.name}` });
        throw e;
      }
      const next = await this.store.get(projectId);
      const ops: OpInput[] = [{ type: "updateAsset", assetId: id, patch: { words } }];
      // processed copies (voice cleanup, background…) carry the same speech, shifted to their own time
      for (const d of next.assets) {
        if (d.derivedFrom?.assetId === id) ops.push({ type: "updateAsset", assetId: d.id, patch: { words: shiftWords(words, d.derivedFrom.offset, d.duration) } });
      }
      // auto captions when the project has none yet
      if (!next.tracks.some((t) => t.kind === "caption" && t.clips.length)) ops.push({ type: "generateCaptions" });
      else ops.push({ type: "alignCaptionWords" });
      await this.store.edit(projectId, ops, { author: "system", label: `识别文字：${asset.name}` });
      // measured now, from the copy recognition just made, so the first cut does not wait for it
      void this.envelopeOf(asset);
      mark([id], "done");
      recognized.push(id);
      done++;
    }
    return { transcribed: done, recognized };
  }

  /** Recognized recordings get one AI proofreading pass in the background, when the local AI is there. */
  private async proofreadSoon(projectId: string, assetIds: string[]): Promise<void> {
    if (!(await this.localAiReady())) return;
    const { proofreadJob } = await import("./proofread.ts");
    proofreadJob(this, projectId, assetIds, "system");
  }

  private async localAiReady(): Promise<boolean> {
    const settings = await readSettings();
    const { probeRuntime } = await import("./runtimes.ts");
    const rt = await probeRuntime(settings.agent).catch(() => null);
    return Boolean(rt?.installed && rt.loggedIn);
  }

  /**
   * Voiceovers whose script was respelled for the voice (eel MEE-oh teh-ZOH-roh) get their written names back in the
   * background, once each: from the project's 读音表, or found by the local AI. Null when there is
   * nothing to do — none is respelled, all were handled, or the AI is not there for names the table does not know.
   */
  async writtenSoon(projectId: string, assetIds: string[], again = false): Promise<Job | null> {
    const { writtenJob, writtenWork } = await import("./readings.ts");
    if (!(await writtenWork(this, projectId, assetIds, true, again)).length) return null;
    // without the local AI only names the table already knows are written back; nothing else to do is no job at all
    const ai = await this.localAiReady();
    const ids = await writtenWork(this, projectId, assetIds, ai, again);
    return ids.length ? writtenJob(this, projectId, ids, { ai, again }) : null;
  }

  private serialAsr<T>(work: () => Promise<T>): Promise<T> {
    const next = this.asrChain.then(work, work);
    this.asrChain = next.catch(() => {});
    return next;
  }

  /**
   * AI voiceovers get word timings from their script: those without any are first spread over where
   * the file has sound, so the transcript shows them at once; then all are aligned to offline recognition. One edit
   * per pass; a voiceover whose words were changed meanwhile (edited in the transcript) is left as it is. Voiceovers
   * recognized like recordings before that (the recognizer's 他 for the script's 它) get the script's words on the
   * times they have (声音还是旧的 was a false alarm there).
   */
  private async timeVoiceovers(projectId: string, ids: string[], report: (fraction: number, message: string) => void): Promise<number> {
    const before = await this.store.get(projectId);
    const fresh = before.assets.filter((a) => ids.includes(a.id) && isVoiceover(a) && !a.words?.length);
    const misread = before.assets.filter((a) => ids.includes(a.id) && misheard(a));
    if (fresh.length || misread.length) {
      report(0, `正在给 ${fresh.length + misread.length} 段配音排上文字`);
      const ops: OpInput[] = [];
      for (const a of fresh) ops.push({ type: "updateAsset", assetId: a.id, patch: { words: (await voiceoverWords(a, a.code!, { recognize: false })).words } });
      for (const a of misread) {
        const words = wordsFromScript(a.code!, a.words!, a.duration);
        // captions made from the recognized words get the script's characters too (ones made from the script stay)
        ops.push({ type: "updateAsset", assetId: a.id, patch: { words } }, ...captionFixOps(before, timelineFixes(before, a.id, wordChanges(a.words!, words))));
      }
      const label = misread.length ? `配音文字按原稿改正：${misread.length} 段` : `配音文字：${fresh.length} 段`;
      await this.store.edit(projectId, [...ops, ...this.captionWordOps(before)], { author: "system", label });
    }
    // the corrected ones keep the times recognition gave them: no need to recognize them again
    const list = (await this.store.get(projectId)).assets.filter((a) => ids.includes(a.id) && isVoiceover(a) && !misread.some((m) => m.id === a.id));
    if (!asrAvailable().ok) return list.length + misread.length;
    const aligned = new Map<string, Asset["words"]>();
    for (const [k, a] of list.entries()) {
      report(k / list.length, `正在对齐配音文字「${a.name}」`);
      const r = await this.serialAsr(() => voiceoverWords(a, a.code!, { recognize: true }));
      if (r.aligned) aligned.set(a.id, r.words);
    }
    const now = await this.store.get(projectId);
    const unchanged = (id: string) => JSON.stringify(now.assets.find((a) => a.id === id)?.words) === JSON.stringify(list.find((a) => a.id === id)?.words);
    const ops: OpInput[] = [...aligned].filter(([id]) => unchanged(id)).map(([assetId, words]) => ({ type: "updateAsset", assetId, patch: { words } }));
    if (ops.length) await this.store.edit(projectId, [...ops, ...this.captionWordOps(now)], { author: "system", label: `对齐配音文字：${ops.length} 段` });
    return list.length + misread.length;
  }

  /** Captions pick up new word timings (keyword effects need them); a voiceover never re-generates them. */
  private captionWordOps(p: Project): OpInput[] {
    return p.tracks.some((t) => t.kind === "caption" && t.clips.length) ? [{ type: "alignCaptionWords" }] : [];
  }

  /** Align voiceovers just made in the background — the AI often adds a dozen in a row, so after a short pause, in one job. */
  alignVoiceoversSoon(projectId: string, assetIds: string[]): void {
    if (!assetIds.length) return;
    if (!asrAvailable().ok) { void this.writtenSoon(projectId, assetIds).catch((e: unknown) => console.error("配音稿没能换回原写法", e)); return; }
    const q = this.alignQueue.get(projectId) ?? { ids: new Set<string>() };
    for (const id of assetIds) q.ids.add(id);
    clearTimeout(q.timer);
    q.timer = setTimeout(() => {
      this.alignQueue.delete(projectId);
      this.transcribeAssets(projectId, [...q.ids]);
    }, 2000);
    q.timer.unref?.();
    this.alignQueue.set(projectId, q);
  }

  /**
   * Suggest cuts for every transcribed asset that is on the timeline, with their ends where they sound clean
   * (src/core/cut-points.ts). A pause is tightened only inside its longest quiet stretch; one with no room (a breath or
   * a soft word fills it), and a filler or retake whose ends would fall in running speech, becomes "check".
   */
  async cleanSpeechPlan(projectId: string, opts: CleanOptions = {}): Promise<PlannedClean[]> {
    const p = await this.store.get(projectId);
    const used = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
    const assets = p.assets.filter((a) => a.words?.length && used.has(a.id));
    const envs = await this.envelopes(p, assets.map((a) => a.id));
    // the same pause analyzeSpeech keeps when it is not told otherwise
    const keep = opts.keepPause ?? 250_000;
    return assets.flatMap((a) => analyzeSpeech(a.words!, opts).map((s, i): PlannedClean => {
      const planned: PlannedClean = { ...s, assetId: a.id, id: `${a.id}:${s.kind}:${i}` };
      const env = envs.get(a.id);
      if (!env) return planned;
      if (s.kind === "pause") {
        const tight = tightenPause(env, a.words!, s.start, s.end, keep);
        return tight ? { ...planned, ...tight } : { ...planned, action: "check", held: "sound" };
      }
      const placed = placeCut(env, a.words!, s.start, s.end);
      return placed.tiers.includes("speech") ? { ...planned, action: "check", held: "joined" } : { ...planned, start: placed.start, end: placed.end };
    }));
  }

  /** where an asset's loudness envelope comes from (src/server/envelope.ts); tests hand in a measured one */
  envelopeOf: (asset: Asset) => Promise<Envelope | null> = envelopeFor;

  /** The loudness envelopes of some assets; an asset without one is left out. */
  private async envelopes(p: Project, assetIds: readonly string[]): Promise<Map<string, Envelope>> {
    const out = new Map<string, Envelope>();
    await Promise.all([...new Set(assetIds)].map(async (id) => {
      const asset = p.assets.find((a) => a.id === id);
      const env = asset ? await this.envelopeOf(asset) : null;
      if (env) out.set(id, env);
    }));
    return out;
  }

  /**
   * Cuts with their ends moved to where they sound clean (src/core/cut-points.ts). An automatic cut with an end in
   * running speech is held back for a person; a cut someone chose keeps such an end where it was. Without a
   * measurable sound a cut stays as given.
   */
  async placeCuts(p: Project, cuts: readonly SourceCut[], mode: CutMode): Promise<{ cuts: SourceCut[]; held: HeldCut[] }> {
    const envs = await this.envelopes(p, cuts.map((c) => c.assetId));
    const out: SourceCut[] = [];
    const held: HeldCut[] = [];
    for (const c of cuts) {
      const env = envs.get(c.assetId);
      const words = p.assets.find((a) => a.id === c.assetId)?.words ?? [];
      if (!env) { out.push(c); continue; }
      const placed = placeCut(env, words, c.start, c.end);
      if (mode === "auto" && placed.tiers.includes("speech")) held.push({ ...c, tiers: placed.tiers });
      else out.push({ assetId: c.assetId, start: placed.start, end: placed.end });
    }
    return { cuts: out, held };
  }

  /** Cut source ranges out everywhere they play, ends placed by placeCuts; `held` lists the automatic cuts not made. */
  async applyCuts(projectId: string, cuts: readonly SourceCut[], meta: { author: Author; label: string; turnId?: string }, mode: CutMode = "user"): Promise<{ project: Project; held: HeldCut[] }> {
    const p = await this.store.get(projectId);
    const placed = await this.placeCuts(p, cuts, mode);
    if (!placed.cuts.length) return { project: p, held: placed.held };
    const byAsset = new Map<string, Array<[number, number]>>();
    for (const c of placed.cuts) byAsset.set(c.assetId, [...(byAsset.get(c.assetId) ?? []), [c.start, c.end]]);
    const ops: OpInput[] = [...byAsset].map(([assetId, rs]) => ({ type: "cutSource" as const, assetId, ranges: mergeRanges(rs).map(([start, end]) => ({ start, end })) }));
    if (shouldRegenerateCaptions(p)) ops.push({ type: "generateCaptions" });
    const r = await this.store.edit(projectId, ops, meta);
    return { project: r.project, held: placed.held };
  }

  /**
   * Hard seams on the timeline where either side runs into speech (src/core/cut-points.ts tierAt): a listener should
   * check them. Read-only; recomputed from the current timeline, so trims and moves are always reflected.
   */
  async speechSeams(projectId: string): Promise<SpeechSeam[]> {
    const p = await this.store.get(projectId);
    const seams = p.tracks.flatMap((t) => hardSeams(p, t).map((s) => ({ ...s, trackId: t.id })));
    const envs = await this.envelopes(p, seams.flatMap((s) => [s.left.assetId!, s.right.assetId!]));
    const out: SpeechSeam[] = [];
    for (const s of seams) {
      const le = envs.get(s.left.assetId!);
      const re = envs.get(s.right.assetId!);
      if (!le || !re) continue;
      const left = tierAt(le, s.left.in + Math.round(s.left.duration * s.left.speed));
      const right = tierAt(re, s.right.in);
      if (left === "speech" || right === "speech") out.push({ at: s.at, trackId: s.trackId, left: { clipId: s.left.id, tier: left }, right: { clipId: s.right.id, tier: right } });
    }
    return out;
  }

  async library(): Promise<LibraryItem[]> {
    if (this.libraryCache) return this.libraryCache;
    const items: LibraryItem[] = [];
    const catalogFile = join(SFX_DIR, "catalog.json");
    if (existsSync(catalogFile)) {
      const cat = JSON.parse(await readFile(catalogFile, "utf8")) as SfxCatalog;
      for (const e of cat.entries) items.push({ id: `sfx:${e.file}`, name: e.name, path: join(SFX_DIR, e.file), category: "sfx", tags: e.tags, license: cat.license });
    }
    const settings = await readSettings();
    for (const f of await scanMedia(settings.musicFolders, 300)) {
      const name = fileBaseName(f);
      items.push({ id: `music:${f}`, name: name.replace(/\.[^.]+$/, ""), path: f, category: /sfx|音效/i.test(f) ? "sfx" : "music", tags: [] });
    }
    this.libraryCache = items;
    return items;
  }

  invalidateLibrary() { this.libraryCache = null; }

  /** Add a library item or file as music/sfx at a time (music defaults to full length under the video). */
  async addAudio(projectId: string, input: { path: string; role: "music" | "sfx" | "voice"; start?: number; duration?: number; volume?: number; fadeIn?: number; fadeOut?: number }, meta: { author: Author; label?: string; turnId?: string }) {
    const p = await this.store.get(projectId);
    let asset = p.assets.find((a) => a.path === input.path);
    const ops: OpInput[] = [];
    if (!asset) {
      asset = await probe(input.path, input.role);
      ops.push({ type: "addAssets", assets: [asset] });
    }
    const start = input.start ?? 0;
    const programEnd = projectDuration(p) || asset.duration;
    const wanted = input.duration ?? (input.role === "music" ? Math.max(US, programEnd - start) : asset.duration);
    const duration = Math.min(wanted, asset.duration);
    ops.push({
      type: "addClip",
      trackKind: input.role,
      clip: {
        assetId: asset.id,
        start,
        duration,
        volume: input.volume ?? (input.role === "music" ? 0.6 : 1),
        fadeIn: input.fadeIn ?? (input.role === "music" ? 1_000_000 : 0),
        fadeOut: input.fadeOut ?? (input.role === "music" ? 2_000_000 : 0),
      },
    });
    return this.store.edit(projectId, ops, { author: meta.author, label: meta.label ?? `添加${input.role === "music" ? "音乐" : input.role === "sfx" ? "音效" : "配音"}：${asset.name}`, turnId: meta.turnId });
  }
}

/** Keywords for caption lines: words already emphasised elsewhere in the project, else the local heuristic. */
export function emphasisFor(lines: Clip[], all: Clip[], remembered: string[] = []): Array<{ clipId: string; keywords: string[] }> {
  const vocab = [...new Set([...all.flatMap((c) => c.keywords ?? []), ...remembered])].sort((a, b) => b.length - a.length);
  const fresh = new Set(lines.map((c) => c.id));
  const auto = autoKeywords(lines.map((c) => ({ id: c.id, text: c.text ?? "" })), all.filter((c) => !fresh.has(c.id)).map((c) => c.text ?? ""));
  return lines.map((c) => {
    const text = c.text ?? "";
    const known = vocab.filter((k) => text.includes(k)).slice(0, 2);
    return { clipId: c.id, keywords: known.length ? known : auto.get(c.id) ?? [] };
  });
}

/** Auto captions follow transcript edits unless the user hand-edited a caption (label "手改"). */
export function shouldRegenerateCaptions(p: Project): boolean {
  const caps = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
  return caps.length > 0 && !caps.some((c) => c.label === "手改");
}

/** Default layout for newly imported media: footage and pictures end-to-end on the main track (in import order), audio by role. */
export function placementOps(p: Project, assets: Asset[]): OpInput[] {
  const ops: OpInput[] = [];
  const main = p.tracks.find((t) => t.kind === "video");
  let cursor = main ? Math.max(0, ...main.clips.map(clipEnd)) : 0;
  for (const a of assets) {
    if (a.kind === "video" || a.kind === "image") {
      ops.push({ type: "addClip", trackKind: "video", trackId: main?.id, clip: { assetId: a.id, start: cursor, duration: a.duration } });
      cursor += a.duration;
    }
  }
  for (const a of assets) {
    if (a.kind === "audio" && (a.role === "music" || a.role === "sfx" || a.role === "voice")) {
      const dur = a.role === "music" ? Math.min(a.duration, Math.max(cursor, US)) : a.duration;
      ops.push({ type: "addClip", trackKind: a.role, clip: { assetId: a.id, start: 0, duration: dur, volume: a.role === "music" ? 0.6 : 1 } });
    }
  }
  return ops;
}
