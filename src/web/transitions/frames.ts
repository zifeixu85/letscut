import { useEffect, useState } from "react";
import type { Asset, Project } from "../../core/model.ts";
import { sourceAt, type Cut } from "../../core/transitions/timing.ts";
import { mediaUrl } from "../lib/api.ts";

/**
 * Still frames of the two clips at a cut (the last frame before it, the first after it), for the library tiles
 * and the inspector: drawn from the media in the browser, kept for the session.
 */

const cache = new Map<string, Promise<string | null>>();
const WIDTH = 480;

function grab(url: string, seconds: number): Promise<string | null> {
  const key = `${url}@${seconds.toFixed(3)}`;
  let hit = cache.get(key);
  if (hit) return hit;
  hit = new Promise<string | null>((resolve) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    const done = (out: string | null) => {
      clearTimeout(timer);
      v.removeAttribute("src");
      v.load();
      resolve(out);
    };
    const timer = setTimeout(() => done(null), 10_000);
    v.onloadedmetadata = () => { v.currentTime = Math.max(0, Math.min(seconds, (v.duration || seconds) - 0.04)); };
    v.onseeked = () => {
      const h = Math.max(1, Math.round((WIDTH * v.videoHeight) / Math.max(1, v.videoWidth)));
      const c = document.createElement("canvas");
      c.width = WIDTH;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) return done(null);
      // see-through graphics sit on black, as they do on an empty canvas
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, WIDTH, h);
      ctx.drawImage(v, 0, 0, WIDTH, h);
      done(c.toDataURL("image/jpeg", 0.82));
    };
    v.onerror = () => done(null);
    v.src = url;
  });
  cache.set(key, hit);
  return hit;
}

function frameOf(projectId: string, asset: Asset | undefined, seconds: number): Promise<string | null> {
  if (!asset || asset.kind === "audio") return Promise.resolve(null);
  if (asset.kind === "image") return Promise.resolve(mediaUrl(projectId, asset.id));
  return grab(mediaUrl(projectId, asset.id), seconds);
}

/** The frames either side of a cut; null while loading or when there is no picture. */
export function useCutFrames(p: Project | null, cut: Cut | null): { a: string | null; b: string | null } {
  const [frames, setFrames] = useState<{ key: string; a: string | null; b: string | null }>({ key: "", a: null, b: null });
  const asset = (id?: string) => (id && p ? p.assets.find((x) => x.id === id) : undefined);
  const aAsset = asset(cut?.a.assetId);
  const bAsset = asset(cut?.b.assetId);
  const frame = 1e6 / (p?.settings.fps ?? 30);
  const ta = cut ? sourceAt(cut.a, aAsset, cut.at - frame, p?.settings.fps ?? 30) / 1e6 : 0;
  const tb = cut ? sourceAt(cut.b, bAsset, cut.at, p?.settings.fps ?? 30) / 1e6 : 0;
  const key = cut && p ? `${p.id}:${aAsset?.id}@${ta.toFixed(3)}:${bAsset?.id}@${tb.toFixed(3)}` : "";
  useEffect(() => {
    if (!key || !p) return;
    let live = true;
    void Promise.all([frameOf(p.id, aAsset, ta), frameOf(p.id, bAsset, tb)]).then(([a, b]) => { if (live) setFrames({ key, a, b }); });
    return () => { live = false; };
    // the key covers the assets and times
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return frames.key === key ? frames : { a: null, b: null };
}
