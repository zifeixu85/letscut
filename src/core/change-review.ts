/**
 * What one AI turn changed, place by place, in words a person reads: 「00:13–00:17 画中画：立体字从右下挪到
 * 左上」, not 「涉及画中画」. Each place can be shown as a before / after clip and switched back on its own
 * (core/change-swap.ts); the turn's original and edited projects are both kept (server/change-review.ts).
 */
import { templateById } from "./captions.ts";
import { clock, spokenDuration } from "./diff.ts";
import { clipEnd, sourceToTimeline, type Clip, type Project, type Settings, type Track, type TrackKind } from "./model.ts";
import { captionYFor } from "./safe-area.ts";
import { joinWords } from "./word-text.ts";

export type ChangeKind = "add" | "remove" | "replace" | "move" | "edit" | "cut" | "captions" | "settings" | "track";

export interface Span { start: number; end: number }

/** One place a turn changed. */
export interface Change {
  id: string;
  kind: ChangeKind;
  /** where it is in the edited version, and where it was in the original (µs) */
  at: Span;
  was: Span;
  summary: string;
  /** it changed what was there before the turn: the original is kept and can come back */
  original: boolean;
  /** clip ids it covers in the original / the edited version */
  before: string[];
  after: string[];
  /** cut: what was taken out of the recording (source µs) */
  cuts?: Array<{ assetId: string; start: number; end: number }>;
  /** main-track edits: fields of the recording's clips, as they were and as the turn left them */
  patches?: Array<{ clipId: string; original: Partial<Clip>; edited: Partial<Clip> }>;
  /** settings keys it covers (captions: the caption look) */
  keys?: string[];
  trackId?: string;
  /** false: it follows from the length the turn changed — only 撤销这一轮 takes it back */
  alone: boolean;
}

const PART: Record<TrackKind, string> = { video: "主画面", overlay: "画中画", text: "文字", caption: "字幕", voice: "人声", music: "音乐", sfx: "音效" };
const CAPTION_KEYS = ["captionTemplate", "captionStyle", "captionLines", "captionHold"] as const;

/** Captions nobody moved go with the canvas (core/ops.ts): part of that one change, not a second one to review. */
function captionsFollowedCanvas(a: Settings, b: Settings): boolean {
  const sameLook = JSON.stringify({ ...a.captionStyle, y: 0 }) === JSON.stringify({ ...b.captionStyle, y: 0 });
  return sameLook && (a.width !== b.width || a.height !== b.height) && b.captionStyle.y === captionYFor(b);
}
/** a clip that rode along with a cut ends up within this of where the cut put it */
const SLACK = 50_000;
/** more caption lines than this changed: one place 「字幕」, not one per line */
const CAPTION_LINES = 3;

interface Placed { clip: Clip; track: Track }

const placed = (p: Project) => new Map(p.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, { clip, track }] as const)));
const mainTrack = (p: Project) => p.tracks.find((t) => t.kind === "video");
const srcEnd = (c: Clip) => c.in + Math.round(c.duration * c.speed);
/** rides along with the recording: cuts on the main track cut it too */
const rides = (h: Placed, p: Project) => h.track === mainTrack(p) || Boolean(h.clip.sync);

interface Segment { from: number; to: number; length: number }

/** Stretches of the recording on the main track that both versions show, in timeline order of `from`. */
function shared(from: Project, to: Project): Segment[] {
  const a = mainTrack(from)?.clips ?? [];
  const b = mainTrack(to)?.clips ?? [];
  const out: Segment[] = [];
  for (const c of a) {
    if (!c.assetId) continue;
    for (const d of b) {
      if (d.assetId !== c.assetId || d.speed !== c.speed) continue;
      const s = Math.max(c.in, d.in);
      const e = Math.min(srcEnd(c), srcEnd(d));
      if (e - s < 1_000) continue;
      out.push({ from: sourceToTimeline(c, s)!, to: sourceToTimeline(d, s)!, length: Math.round((e - s) / c.speed) });
    }
  }
  return out.sort((x, y) => x.from - y.from);
}

/**
 * Where time `t` of `from` is in `to`: it follows the recording on the main track, so what comes after a cut moves up
 * with it, and a moment inside cut-away material lands on the cut.
 */
export function mapTime(from: Project, to: Project, t: number, segments = shared(from, to)): number {
  if (!segments.length) return t;
  let prev: Segment | null = null;
  for (const s of segments) {
    if (t < s.from) return prev ? Math.min(prev.to + prev.length + (t - prev.from - prev.length), s.to) : Math.max(0, s.to - (s.from - t));
    if (t < s.from + s.length) return s.to + (t - s.from);
    prev = s;
  }
  return prev!.to + prev!.length + (t - prev!.from - prev!.length);
}

/** A clip's content, apart from where it sits on the timeline. */
export function content(c: Clip): string {
  const { id: _id, start: _s, duration: _d, in: _in, words, ...rest } = c;
  return JSON.stringify({ ...rest, words: words?.map((w) => w.text) });
}

const mmss = (us: number) => clock(us);
export function spanText(s: Span): string {
  return s.end - s.start < 600_000 ? mmss(s.start) : `${mmss(s.start)}–${mmss(s.end)}`;
}

const short = (text: string, n = 12) => {
  const t = text.replace(/\s+/g, " ").trim();
  return [...t].length > n ? `${[...t].slice(0, n).join("")}…` : t;
};

function nameOf(c: Clip, p: Project): string {
  if (c.label && !/^手改$/.test(c.label)) return c.label;
  if (c.text) return short(c.text);
  const a = p.assets.find((x) => x.id === c.assetId);
  // 「02 Logo 演绎（无版本号）.webm」 reads as 「02 Logo 演绎」
  return a ? short(a.name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\s*[（(][^（）()]*[）)]$/, ""), 14) : "";
}

function partOf(h: Placed, p: Project): string {
  const a = p.assets.find((x) => x.id === h.clip.assetId);
  if (h.track.kind === "overlay" && a?.role === "graphic") return "动态图形";
  return h.track.kind === "video" && h.track !== mainTrack(p) ? "画面" : PART[h.track.kind];
}

/** 左上 / 右下 / 中间… from where the clip's centre sits on the canvas */
function where(c: Clip, kind: TrackKind): string | null {
  if (kind === "caption" || kind === "voice" || kind === "music" || kind === "sfx") return null;
  const x = c.transform?.x ?? 0;
  const y = kind === "text" && c.style?.y !== undefined ? c.style.y - 0.5 : c.transform?.y ?? 0;
  const h = x < -0.15 ? "左" : x > 0.15 ? "右" : "";
  const v = y < -0.15 ? "上" : y > 0.15 ? "下" : "";
  if (!h && !v) return "中间";
  if (h && v) return `${h}${v}`;
  return h ? `${h}边` : `${v}方`;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** What changed in one clip, as short phrases (「从右下挪到左上」「放大到 120%」). */
function facts(a: Placed, b: Placed, moved: number): string[] {
  const x = a.clip;
  const y = b.clip;
  const out: string[] = [];
  if (Math.abs(moved) >= 200_000) out.push(`${moved > 0 ? "往后" : "往前"}挪了 ${spokenDuration(moved)}`);
  const from = where(x, a.track.kind);
  const to = where(y, b.track.kind);
  if (from && to && from !== to) out.push(`从${from}挪到${to}`);
  else if (from && Math.abs((x.transform?.x ?? 0) - (y.transform?.x ?? 0)) + Math.abs((x.transform?.y ?? 0) - (y.transform?.y ?? 0)) > 0.03) out.push("挪了位置");
  const sx = x.transform?.scale ?? 1;
  const sy = y.transform?.scale ?? 1;
  if (Math.abs(sy - sx) > 0.03) out.push(`${sy > sx ? "放大" : "缩小"}到 ${pct(sy)}`);
  if ((x.transform?.rotation ?? 0) !== (y.transform?.rotation ?? 0)) out.push("转了角度");
  if ((x.transform?.opacity ?? 1) !== (y.transform?.opacity ?? 1)) out.push(`透明度改成 ${pct(y.transform?.opacity ?? 1)}`);
  if (Math.abs(y.duration - x.duration) >= 200_000) out.push(`${y.duration > x.duration ? "加长" : "缩短"}到 ${spokenDuration(y.duration)}`);
  if (x.speed !== y.speed) out.push(`速度改成 ${y.speed} 倍`);
  if ((x.text ?? "") !== (y.text ?? "")) out.push(`文字改成「${short(y.text ?? "", 16)}」`);
  if (x.volume !== y.volume) out.push(`音量调到 ${pct(y.volume)}`);
  if (x.fadeIn !== y.fadeIn || x.fadeOut !== y.fadeOut) out.push("改了淡入淡出");
  if (JSON.stringify(x.keywords ?? []) !== JSON.stringify(y.keywords ?? [])) out.push("改了重点词");
  if (JSON.stringify(x.translations ?? {}) !== JSON.stringify(y.translations ?? {})) out.push("改了翻译");
  if (JSON.stringify(x.mask) !== JSON.stringify(y.mask)) out.push(y.mask ? "加了形状遮罩" : "去掉了遮罩");
  if (JSON.stringify(x.transition) !== JSON.stringify(y.transition)) out.push(y.transition ? "加了转场" : "去掉了转场");
  if (!out.length && (JSON.stringify(x.style) !== JSON.stringify(y.style) || x.fit !== y.fit || x.backdrop !== y.backdrop)) out.push("换了样式");
  if (!out.length && content(x) !== content(y)) out.push("改了设置");
  return out;
}

interface Ctx { before: Project; after: Project; seg: Segment[]; a: Map<string, Placed>; b: Map<string, Placed>; cuts: Span[] }

const toAfter = (ctx: Ctx, t: number) => mapTime(ctx.before, ctx.after, t, ctx.seg);
const spanOf = (c: Clip): Span => ({ start: c.start, end: clipEnd(c) });

/** What the turn cut out of the recording, one place per cut (adjacent pieces of a cut are one place). */
function cutChanges(ctx: Ctx): Change[] {
  const after = mainTrack(ctx.after)?.clips ?? [];
  const pieces: Array<{ was: Span; at: number; cut: { assetId: string; start: number; end: number } }> = [];
  for (const c of mainTrack(ctx.before)?.clips ?? []) {
    if (!c.assetId) continue;
    // the parts of this clip's source no clip of the edited main track shows any more
    let gaps: Array<[number, number]> = [[c.in, srcEnd(c)]];
    for (const d of after) {
      if (d.assetId !== c.assetId) continue;
      gaps = gaps.flatMap(([s, e]) => [[s, Math.min(e, d.in)], [Math.max(s, srcEnd(d)), e]] as Array<[number, number]>).filter(([s, e]) => e - s > 0);
    }
    for (const [s, e] of gaps) {
      if (e - s < 40_000) continue;
      const was = { start: sourceToTimeline(c, s)!, end: sourceToTimeline(c, e)! };
      pieces.push({ was, at: toAfter(ctx, was.start), cut: { assetId: c.assetId, start: s, end: e } });
    }
  }
  pieces.sort((x, y) => x.was.start - y.was.start);
  const groups: typeof pieces[] = [];
  for (const p of pieces) {
    const last = groups[groups.length - 1];
    if (last && p.was.start - last[last.length - 1]!.was.end < 100_000) last.push(p);
    else groups.push([p]);
  }
  return groups.map((g, i) => {
    const was = { start: g[0]!.was.start, end: g[g.length - 1]!.was.end };
    const said = joinWords(g.map((p) => spoken(ctx.before, p.cut)));
    return {
      id: `cut${i}`, kind: "cut", at: { start: g[0]!.at, end: g[0]!.at }, was,
      summary: `${mmss(g[0]!.at)} 剪掉 ${spokenDuration(was.end - was.start)}${said ? `：「${short(said, 14)}」` : ""}`,
      original: true, before: [], after: [], cuts: g.map((p) => p.cut), alone: true,
    } satisfies Change;
  });
}

/** The words heard in a stretch of a recording. */
function spoken(p: Project, r: { assetId: string; start: number; end: number }): string {
  const words = p.assets.find((a) => a.id === r.assetId)?.words ?? [];
  return joinWords(words.filter((w) => (w.start + w.end) / 2 >= r.start && (w.start + w.end) / 2 < r.end).map((w) => w.text));
}

/** Changes to the recording's own clips that are not cuts: zoom, volume, speed, shape… (splits alone are not changes). */
function mainEdits(ctx: Ctx): Change[] {
  const out: Change[] = [];
  const before = mainTrack(ctx.before)?.clips ?? [];
  for (const d of mainTrack(ctx.after)?.clips ?? []) {
    if (!d.assetId) continue;
    const c = before.find((x) => x.assetId === d.assetId && x.in < srcEnd(d) && srcEnd(x) > d.in);
    if (!c) {
      const at = spanOf(d);
      const name = nameOf(d, ctx.after);
      out.push({ id: `main${out.length}`, kind: "add", at, was: { start: at.start, end: at.start }, summary: `${spanText(at)} 主画面：加了${name ? `「${name}」` : "一段画面"}`, original: false, before: [], after: [d.id], alone: false });
      continue;
    }
    if (content(c) === content(d)) continue;
    const said = facts({ clip: c, track: mainTrack(ctx.before)! }, { clip: d, track: mainTrack(ctx.after)! }, 0).filter((f) => !/^(加长|缩短)/.test(f));
    if (!said.length) continue;
    const keys = [...new Set([...Object.keys(c), ...Object.keys(d)])].filter((k) => !["id", "start", "duration", "in", "words"].includes(k) && JSON.stringify(c[k as keyof Clip]) !== JSON.stringify(d[k as keyof Clip]));
    const pick = (x: Clip) => Object.fromEntries(keys.map((k) => [k, x[k as keyof Clip]])) as Partial<Clip>;
    const at = spanOf(d);
    out.push({
      id: `main${out.length}`, kind: "edit", at, was: pieceIn(c, d),
      summary: `${spanText(at)} 主画面：${said.join("，")}`, original: true, before: [c.id], after: [d.id],
      patches: [{ clipId: d.id, original: pick(c), edited: pick(d) }], alone: !keys.includes("speed"),
    });
  }
  return out;
}

/** Where the piece `d` of the recording was in the original clip `c`. */
function pieceIn(c: Clip, d: Clip): Span {
  const start = sourceToTimeline(c, Math.max(c.in, d.in)) ?? c.start;
  const end = sourceToTimeline(c, Math.min(srcEnd(c), srcEnd(d))) ?? clipEnd(c);
  return { start, end };
}

/** Clips added, removed, replaced, moved or changed on the other tracks (captions: per line when only a few changed). */
function clipChanges(ctx: Ctx, cutTurn: boolean): Change[] {
  const { a, b } = ctx;
  const added: Placed[] = [];
  const removed: Placed[] = [];
  const changed: Array<[Placed, Placed]> = [];
  for (const [id, h] of b) {
    if (rides(h, ctx.after)) continue;
    const old = a.get(id);
    if (!old) { if (!explained(ctx, h)) added.push(h); continue; }
    const startOk = Math.abs(h.clip.start - toAfter(ctx, old.clip.start)) < SLACK;
    const endOk = Math.abs(clipEnd(h.clip) - toAfter(ctx, clipEnd(old.clip))) < SLACK;
    // a clip across a cut is shortened by it (sometimes by a sliver more): that is the cut, not a change of its own
    if (content(old.clip) !== content(h.clip) || !startOk || !(endOk || crossesCut(ctx, old.clip))) changed.push([old, h]);
  }
  for (const [id, h] of a) if (!b.has(id) && !rides(h, ctx.before) && !(cutTurn && cutAway(ctx, h))) removed.push(h);

  const caption = (h: Placed) => h.track.kind === "caption";
  const captionSettings = CAPTION_KEYS.filter((k) => JSON.stringify(ctx.before.settings[k]) !== JSON.stringify(ctx.after.settings[k]) && !(k === "captionStyle" && captionsFollowedCanvas(ctx.before.settings, ctx.after.settings)));
  const captionCount = added.filter(caption).length + removed.filter(caption).length + changed.filter(([x]) => caption(x)).length;
  const grouped = captionCount > CAPTION_LINES || captionSettings.length > 0;
  const out: Change[] = [];
  if (grouped && (captionCount || captionSettings.length)) out.push(captionChange(ctx, added.filter(caption), removed.filter(caption), changed.filter(([x]) => caption(x)), captionSettings, cutTurn));
  const keep = (h: Placed) => !grouped || !caption(h);

  // a clip removed and another added on the same kind of track at the same time: one was replaced by the other
  const left = added.filter(keep);
  for (const r of removed.filter(keep)) {
    const was = spanOf(r.clip);
    const mapped = { start: toAfter(ctx, was.start), end: toAfter(ctx, was.end) };
    let best: Placed | null = null;
    let most = 0;
    for (const n of left) {
      if (n.track.kind !== r.track.kind) continue;
      const overlap = Math.min(mapped.end, clipEnd(n.clip)) - Math.max(mapped.start, n.clip.start);
      const ratio = overlap / Math.max(1, Math.min(mapped.end - mapped.start, n.clip.duration));
      if (ratio > 0.3 && ratio > most) { best = n; most = ratio; }
    }
    if (best) {
      left.splice(left.indexOf(best), 1);
      const at = spanOf(best.clip);
      const before = nameOf(r.clip, ctx.before);
      const after = nameOf(best.clip, ctx.after);
      out.push({
        id: "", kind: "replace", at, was, original: true, before: [r.clip.id], after: [best.clip.id], alone: true,
        summary: `${spanText(at)} ${partOf(best, ctx.after)}：${before && after && before !== after ? `「${before}」换成「${after}」` : `换成了新的${after ? `「${after}」` : ""}`}`,
      });
    } else {
      const name = nameOf(r.clip, ctx.before);
      out.push({ id: "", kind: "remove", at: mapped, was, original: true, before: [r.clip.id], after: [], alone: true, summary: `${spanText(mapped)} ${partOf(r, ctx.before)}：删掉了${name ? `「${name}」` : "一段"}` });
    }
  }
  for (const n of left) {
    const at = spanOf(n.clip);
    const name = nameOf(n.clip, ctx.after);
    const place = where(n.clip, n.track.kind);
    const text = n.track.kind === "caption" ? `加了一行「${short(n.clip.text ?? "", 14)}」` : `加了${name ? `「${name}」` : "一段"}${place && place !== "中间" ? `，放在${place}` : ""}`;
    out.push({ id: "", kind: "add", at, was: { start: toBefore(ctx, at.start), end: toBefore(ctx, at.end) }, original: false, before: [], after: [n.clip.id], alone: true, summary: `${spanText(at)} ${partOf(n, ctx.after)}：${text}` });
  }
  for (const [x, y] of changed.filter(([h]) => keep(h))) {
    const said = facts(x, y, y.clip.start - toAfter(ctx, x.clip.start));
    if (!said.length) continue;
    const at = spanOf(y.clip);
    const name = nameOf(y.clip, ctx.after);
    const moved = said.length === 1 && /挪/.test(said[0]!);
    out.push({
      id: "", kind: moved ? "move" : "edit", at, was: spanOf(x.clip), original: true, before: [x.clip.id], after: [y.clip.id], alone: true,
      summary: `${spanText(at)} ${partOf(y, ctx.after)}：${name && y.track.kind !== "caption" ? `「${name}」` : ""}${said.join("，")}`,
    });
  }
  return out;
}

const toBefore = (ctx: Ctx, t: number) => mapTime(ctx.after, ctx.before, t);

/** The clip (original timeline) reaches into a stretch the turn cut out. */
const crossesCut = (ctx: Ctx, c: Clip) => ctx.cuts.some((x) => c.start < x.end && clipEnd(c) > x.start);

/** A clip piece the turn's cuts made out of an old one (same media or text, inside where the old one went). */
function explained(ctx: Ctx, h: Placed): boolean {
  for (const old of ctx.a.values()) {
    if (old.track.kind !== h.track.kind) continue;
    if (h.clip.assetId ? old.clip.assetId !== h.clip.assetId : old.clip.text !== h.clip.text) continue;
    if (ctx.b.has(old.clip.id) && content(ctx.b.get(old.clip.id)!.clip) !== content(old.clip)) continue;
    const s = toAfter(ctx, old.clip.start);
    const e = toAfter(ctx, clipEnd(old.clip));
    if (h.clip.start >= s - SLACK && clipEnd(h.clip) <= e + SLACK && content(h.clip) === content(old.clip)) return true;
  }
  return false;
}

/** A clip that sat entirely inside material the turn cut out (it went with the cut). */
function cutAway(ctx: Ctx, h: Placed): boolean {
  const s = toAfter(ctx, h.clip.start);
  const e = toAfter(ctx, clipEnd(h.clip));
  return e - s < SLACK;
}

/** Captions as one place: a new template, regenerated or many changed lines. */
function captionChange(ctx: Ctx, added: Placed[], removed: Placed[], changed: Array<[Placed, Placed]>, keys: string[], cutTurn: boolean): Change {
  const before = [...removed.map((h) => h.clip.id), ...changed.map(([x]) => x.clip.id)];
  const after = [...added.map((h) => h.clip.id), ...changed.map(([, y]) => y.clip.id)];
  const spans = [...added.map((h) => spanOf(h.clip)), ...changed.map(([, y]) => spanOf(y.clip)), ...removed.map((h) => ({ start: toAfter(ctx, h.clip.start), end: toAfter(ctx, clipEnd(h.clip)) }))];
  const at = spans.length ? { start: Math.min(...spans.map((s) => s.start)), end: Math.max(...spans.map((s) => s.end)) } : { start: 0, end: Math.min(8_000_000, Math.max(...ctx.after.tracks.flatMap((t) => t.clips.map(clipEnd)), 0)) };
  const said: string[] = [];
  if (keys.includes("captionTemplate")) said.push(`换成「${templateById(ctx.after.settings.captionTemplate).name}」模板`);
  else if (keys.includes("captionStyle")) said.push("换了样式");
  if (keys.includes("captionLines")) said.push("改了显示的语言");
  if (keys.includes("captionHold")) said.push("改了停留时长");
  const lines = after.length;
  if (added.length && removed.length) said.push(cutTurn ? `跟着剪辑重新排了 ${lines} 行` : `重新生成，共 ${lines} 行`);
  else if (added.length) said.push(`加了 ${added.length} 行`);
  else if (removed.length) said.push(`删了 ${removed.length} 行`);
  if (changed.length && !(added.length && removed.length)) said.push(`改了 ${changed.length} 行`);
  return {
    id: "", kind: "captions", at, was: { start: toBefore(ctx, at.start), end: toBefore(ctx, at.end) },
    summary: `${spanText(at)} 字幕：${said.join("，") || "改了"}`,
    original: before.length > 0 || keys.length > 0, before, after, keys, alone: !(cutTurn && (added.length || removed.length)),
  };
}

const SETTING_WORDS: Record<string, string> = { width: "画布", height: "画布", fps: "帧率", duckTo: "配乐避让", ducking: "配乐避让", formats: "其它尺寸", sourceLang: "原声语言" };

function settingChanges(ctx: Ctx): Change[] {
  const s0 = ctx.before.settings;
  const s1 = ctx.after.settings;
  const keys = Object.keys(SETTING_WORDS).filter((k) => JSON.stringify(s0[k as keyof typeof s0]) !== JSON.stringify(s1[k as keyof typeof s1]));
  if (!keys.length) return [];
  const words = [...new Set(keys.map((k) => SETTING_WORDS[k]!))];
  const canvas = keys.includes("width") || keys.includes("height");
  const at = { start: 0, end: Math.min(6_000_000, Math.max(0, ...ctx.after.tracks.flatMap((t) => t.clips.map(clipEnd)))) };
  return [{
    id: "", kind: "settings", at, was: at, original: true, before: [], after: [], keys, alone: true,
    summary: canvas ? `画布：${ratio(s0.width, s0.height)} → ${ratio(s1.width, s1.height)}${words.length > 1 ? `，还改了${words.filter((w) => w !== "画布").join("、")}` : ""}` : `项目设置：改了${words.join("、")}`,
  }];
}

function ratio(w: number, h: number): string {
  const g = (x: number, y: number): number => (y ? g(y, x % y) : x);
  const d = g(w, h);
  return `${w / d}:${h / d}`;
}

function trackChanges(ctx: Ctx): Change[] {
  const out: Change[] = [];
  const at = { start: 0, end: Math.min(6_000_000, Math.max(0, ...ctx.after.tracks.flatMap((t) => t.clips.map(clipEnd)))) };
  for (const t of ctx.after.tracks) {
    const o = ctx.before.tracks.find((x) => x.id === t.id);
    if (!o) continue;
    const said: string[] = [];
    if (o.muted !== t.muted) said.push(t.muted ? "静音" : "取消静音");
    if (o.hidden !== t.hidden) said.push(t.hidden ? "隐藏" : "显示出来");
    if ((o.volume ?? 1) !== (t.volume ?? 1)) said.push(`整轨音量调到 ${pct(t.volume ?? 1)}`);
    if (!said.length) continue;
    out.push({ id: "", kind: "track", at, was: at, original: true, before: [], after: [], trackId: t.id, alone: true, summary: `「${t.name}」轨道：${said.join("，")}` });
  }
  return out;
}

/** Every place `after` differs from `before` (the project before and after one AI turn), in timeline order. */
export function reviewChanges(before: Project, after: Project): Change[] {
  const ctx: Ctx = { before, after, seg: shared(before, after), a: placed(before), b: placed(after), cuts: [] };
  const cuts = cutChanges(ctx);
  ctx.cuts = cuts.map((c) => c.was);
  const all = [...cuts, ...mainEdits(ctx), ...clipChanges(ctx, cuts.length > 0), ...settingChanges(ctx), ...trackChanges(ctx)];
  return all.sort((x, y) => x.at.start - y.at.start).map((c, i) => ({ ...c, id: `c${i + 1}` }));
}

/** The stretch to show for a change (a second either side, at most `max` long), in the edited and in the original version. */
export function clipWindow(ch: Change, durations: { before: number; after: number }, max = 10_000_000): { before: Span; after: Span } {
  const pad = 1_000_000;
  const win = (s: Span, total: number): Span => {
    const start = Math.max(0, s.start - pad);
    const end = Math.min(total, Math.max(s.end + pad, start + 2 * pad), start + max);
    return { start, end: Math.max(end, Math.min(total, start + 500_000)) };
  };
  return { before: win(ch.was, durations.before), after: win(ch.at, durations.after) };
}
