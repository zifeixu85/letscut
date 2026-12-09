import type { FaceLayer } from "../../core/checkup/faces.ts";
import type { Box } from "../../core/checkup/model.ts";
import { isOpaque } from "../../core/checkup/timeline.ts";
import { US, clipEnd, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { clipGeometry, type ClipGeometry } from "../../core/visuals/layout.ts";
import { vision, visionCapabilities } from "../enhance/vision.ts";

/** Where faces are on the canvas over the timeline, found on this Mac. Each file is looked through once. */

type NormBox = [number, number, number, number];
interface SourceFaces { t: number; faces: Array<{ box: NormBox }> }

/** Look at a file about this often: faces in a talking video hardly move in a second. */
const LOOKS_PER_FILE = 300;
const MIN_STEP = 1;
const MAX_STEP = 5;

const isFootage = (a: Asset) => a.kind === "video" && a.role !== "graphic" && !a.path.endsWith(".webm");

interface Layer { track: Track; depth: number; clip: Clip; asset: Asset }

function layersOf(p: Project): Layer[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  return p.tracks.flatMap((track, depth) => ((track.kind === "video" || track.kind === "overlay") && !track.hidden ? track.clips : []).flatMap((clip) => {
    const asset = clip.assetId ? assets.get(clip.assetId) : undefined;
    return asset && asset.kind !== "audio" ? [{ track, depth, clip, asset }] : [];
  }));
}

const sourceEnd = (c: Clip) => c.in + c.duration * c.speed;

async function facesOfFile(a: Asset, clips: Clip[], signal?: AbortSignal): Promise<SourceFaces[]> {
  const from = Math.min(...clips.map((c) => c.in)) / US;
  const to = Math.max(...clips.map(sourceEnd)) / US;
  const step = Math.min(MAX_STEP, Math.max(MIN_STEP, (to - from) / LOOKS_PER_FILE));
  const out = await vision<{ samples: SourceFaces[] }>(["faces", "--in", a.path, "--start", from.toFixed(3), "--end", to.toFixed(3), "--step", step.toFixed(2)], { signal });
  return out.samples;
}

/** A source-frame face box (0–1, top-left origin) on the canvas. */
function onCanvas(g: ClipGeometry, b: NormBox): Box {
  const full = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  const x = (v: number) => g.box.x + ((v * g.source.width - full.x) * g.box.w) / full.w;
  const y = (v: number) => g.box.y + ((v * g.source.height - full.y) * g.box.h) / full.h;
  return [x(b[0]), y(b[1]), x(b[0] + b[2]), y(b[1] + b[3])];
}

function hidesBelow(l: Layer, g: ClipGeometry, canvas: { width: number; height: number }): boolean {
  return isOpaque(l.asset) && !g.mask && g.opacity >= 1 && !g.rotation && g.box.x <= 1 && g.box.y <= 1 && g.box.x + g.box.w >= canvas.width - 1 && g.box.y + g.box.h >= canvas.height - 1;
}

/** Null when this Mac cannot look for faces. A file the helper cannot open (it reads no .mkv) only loses itself: see `unread`. */
export async function faceLayers(p: Project, opts: { signal?: AbortSignal } = {}): Promise<{ layers: FaceLayer[]; unread: string[] } | null> {
  if (!(await visionCapabilities())?.faces) return null;
  const canvas = { width: p.settings.width, height: p.settings.height };
  const layers = layersOf(p);
  const byFile = new Map<string, Layer[]>();
  for (const l of layers.filter((x) => isFootage(x.asset))) byFile.set(l.asset.id, [...(byFile.get(l.asset.id) ?? []), l]);
  const found = new Map<string, SourceFaces[]>();
  const unread: string[] = [];
  for (const [id, group] of byFile) {
    try {
      found.set(id, await facesOfFile(group[0]!.asset, group.map((l) => l.clip), opts.signal));
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      unread.push(group[0]!.asset.name);
    }
  }
  return { unread, layers: layers.map((l) => {
    const g = clipGeometry(canvas, l.track.kind, l.clip, l.asset);
    const seen = (found.get(l.asset.id) ?? []).filter((s) => s.t * US >= l.clip.in && s.t * US < sourceEnd(l.clip));
    return {
      start: l.clip.start / US,
      end: clipEnd(l.clip) / US,
      cover: hidesBelow(l, g, canvas),
      depth: l.depth,
      samples: seen.map((s) => ({ t: (l.clip.start + (s.t * US - l.clip.in) / l.clip.speed) / US, boxes: s.faces.map((f) => onCanvas(g, f.box)) })),
    };
  }) };
}
