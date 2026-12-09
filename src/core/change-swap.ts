/**
 * Switching one change of an AI turn between the original and the edited version (「用回原来的」/「换成改后的」), on its
 * own: the rest of the turn, and whatever came after it, stays as it is.
 */
import { content, mapTime, type Change } from "./change-review.ts";
import { findClip, type Asset, type Clip, type Project } from "./model.ts";
import { applyOps, restoreSourceOps, type OpInput } from "./ops.ts";

export type Version = "original" | "edited";

export interface Swap {
  ops: OpInput[];
  /** something this change touched was changed again after the turn: switching overwrites that */
  changedLater: boolean;
}

const UNSETTABLE = new Set(["mask", "fit", "backdrop", "backdropDim", "focus", "formats", "sync", "group", "transform", "follow", "transition"]);

/**
 * Ops that make change `ch` show `use` in `current`: "original" = as before the turn (`before`), "edited" = as the
 * turn left it (`after`). Times follow the recording, so a change switched back after later cuts lands where it belongs.
 */
export function swapOps(ch: Change, before: Project, after: Project, current: Project, use: Version): Swap {
  if (!ch.alone) throw new Error("这一处跟着这一轮的剪辑走，单独换不回去：请用「撤销这一轮」");
  const to = use === "original" ? before : after;
  const from = use === "original" ? after : before;
  switch (ch.kind) {
    case "cut": return cutOps(ch, current, use);
    case "settings": return settingOps(ch.keys ?? [], to, from, current);
    case "track": return trackOps(ch.trackId!, to, from, current);
    default:
      if (ch.patches) return patchOps(ch, current, use);
      return clipOps(ch, to, from, current, use);
  }
}

/** A cut: put the recording back where it was, or take it out again. */
function cutOps(ch: Change, current: Project, use: Version): Swap {
  const shows = (p: Project, r: { assetId: string; start: number; end: number }) =>
    p.tracks.find((t) => t.kind === "video")?.clips.some((c) => c.assetId === r.assetId && !c.sync && c.in < r.end - 20_000 && c.in + c.duration * c.speed > r.start + 20_000) ?? false;
  const cuts = ch.cuts ?? [];
  if (use === "edited") {
    const left = cuts.filter((r) => shows(current, r));
    const byAsset = new Map<string, Array<{ start: number; end: number }>>();
    for (const r of left) byAsset.set(r.assetId, [...(byAsset.get(r.assetId) ?? []), { start: r.start, end: r.end }]);
    return { ops: [...byAsset].map(([assetId, ranges]) => ({ type: "cutSource" as const, assetId, ranges })), changedLater: false };
  }
  // pieces go back one after another: each finds its place next to the one before it
  let draft = current;
  const ops: OpInput[] = [];
  for (const r of cuts) {
    if (shows(draft, r)) continue;
    let step: OpInput[];
    try { step = restoreSourceOps(draft, r.assetId, r.start, r.end); } catch { throw new Error("找不到这段口播原来的位置（前后的内容后来又被剪过）：请用「撤销这一轮」"); }
    draft = applyOps(draft, step);
    ops.push(...step);
  }
  return { ops, changedLater: false };
}

function settingOps(keys: string[], to: Project, from: Project, current: Project): Swap {
  const get = (p: Project, k: string) => JSON.stringify((p.settings as Record<string, unknown>)[k]);
  const patch = Object.fromEntries(keys.map((k) => [k, (to.settings as Record<string, unknown>)[k]]));
  return { ops: keys.length ? [{ type: "updateSettings", patch }] : [], changedLater: keys.some((k) => get(current, k) !== get(from, k)) };
}

function trackOps(trackId: string, to: Project, from: Project, current: Project): Swap {
  const t = to.tracks.find((x) => x.id === trackId);
  const f = from.tracks.find((x) => x.id === trackId);
  const c = current.tracks.find((x) => x.id === trackId);
  if (!t || !c) throw new Error("这条轨道已经不在了");
  const flags = (x: { muted: boolean; hidden: boolean; volume?: number }) => `${x.muted}|${x.hidden}|${x.volume ?? 1}`;
  return { ops: [{ type: "updateTrack", trackId, patch: { muted: t.muted, hidden: t.hidden, volume: t.volume ?? 1 } }], changedLater: Boolean(f) && flags(c) !== flags(f!) };
}

/** The recording's own clips: their fields go back (the clips themselves stay, cuts and all). */
function patchOps(ch: Change, current: Project, use: Version): Swap {
  const ops: OpInput[] = [];
  let changedLater = false;
  for (const p of ch.patches!) {
    const hit = findClip(current, p.clipId);
    if (!hit) throw new Error("这段画面后来又被剪过或删掉了：请用「撤销这一轮」");
    const want = use === "original" ? p.original : p.edited;
    const was = use === "original" ? p.edited : p.original;
    const keys = Object.keys({ ...p.original, ...p.edited }) as Array<keyof Clip>;
    if (keys.some((k) => JSON.stringify(hit.clip[k]) !== JSON.stringify(was[k]))) changedLater = true;
    const set = Object.fromEntries(keys.filter((k) => want[k] !== undefined).map((k) => [k, want[k]]));
    const unset = keys.filter((k) => want[k] === undefined && UNSETTABLE.has(k));
    if (Object.keys(set).length) ops.push({ type: "updateClip", clipId: p.clipId, patch: set });
    if (unset.length) ops.push({ type: "unsetClipFields", clipId: p.clipId, fields: unset as never });
  }
  return { ops, changedLater };
}

/** Clips: take out what the other version has, put back this version's clips (same ids, same tracks when free). */
function clipOps(ch: Change, to: Project, from: Project, current: Project, use: Version): Swap {
  const fromIds = use === "original" ? ch.after : ch.before;
  const toIds = use === "original" ? ch.before : ch.after;
  let changedLater = false;
  for (const id of fromIds) {
    const now = findClip(current, id);
    const was = findClip(from, id);
    if (!now || (was && content(now.clip) !== content(was.clip))) changedLater = true;
  }
  const ops: OpInput[] = [];
  const present = fromIds.filter((id) => findClip(current, id));
  if (present.length) ops.push({ type: "removeClips", clipIds: present });
  let draft = present.length ? applyOps(current, ops) : current;
  const assets: Asset[] = [];
  for (const id of toIds) {
    const hit = findClip(to, id);
    if (!hit) continue;
    if (findClip(draft, id)) { changedLater = true; continue; }
    const asset = hit.clip.assetId && !draft.assets.some((a) => a.id === hit.clip.assetId) ? to.assets.find((a) => a.id === hit.clip.assetId) : undefined;
    if (asset && !assets.includes(asset)) {
      assets.push(asset);
      const add: OpInput = { type: "addAssets", assets: [asset] };
      draft = applyOps(draft, [add]);
      ops.push(add);
    }
    const clip = { ...hit.clip, start: Math.max(0, mapTime(to, current, hit.clip.start)) };
    const onTrack: OpInput = { type: "addClip", trackId: hit.track.id, clip };
    const anyTrack: OpInput = { type: "addClip", trackKind: hit.track.kind, clip };
    const place = draft.tracks.some((t) => t.id === hit.track.id) ? tryOps(draft, onTrack) : null;
    const step = place ? onTrack : anyTrack;
    draft = place ?? applyOps(draft, [anyTrack]);
    ops.push(step);
  }
  if (ch.keys?.length) {
    const s = settingOps(ch.keys, to, from, current);
    ops.push(...s.ops);
    changedLater ||= s.changedLater;
  }
  return { ops, changedLater };
}

function tryOps(p: Project, op: OpInput): Project | null {
  try { return applyOps(p, [op]); } catch { return null; }
}
