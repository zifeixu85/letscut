import { boxArea, clockOf, findingOf, lasting, overlapArea, quote, type Box, type Finding, type TextSample } from "./model.ts";

/** A picture on the timeline and the faces seen in it, in canvas px. Layers are listed top first. */
export interface FaceLayer {
  start: number;
  end: number;
  /** nothing under this picture can be seen */
  cover: boolean;
  /** its track, counted from the top */
  depth: number;
  samples: Array<{ t: number; boxes: Box[] }>;
}

/** Text over this share of a face counts: a caption brushing a chin does not. */
const FACE_SHARE = 0.2;
/** a face seen this long (seconds) from the text says nothing about it */
const NEAR = 2.5;

/** The faces under text at `t`: down from the text through the pictures, until one covers the rest. */
function facesUnder(layers: readonly FaceLayer[], text: TextSample): Box[] {
  const found: Box[] = [];
  for (const l of layers) {
    if (text.t < l.start || text.t >= l.end || l.depth <= (text.depth ?? -1)) continue;
    const near = l.samples.filter((s) => Math.abs(s.t - text.t) <= NEAR).sort((a, b) => Math.abs(a.t - text.t) - Math.abs(b.t - text.t))[0];
    if (near) found.push(...near.boxes);
    if (l.cover) break;
  }
  return found;
}

export function faceFindings(samples: readonly TextSample[], layers: readonly FaceLayer[]): Finding[] {
  const over = samples.filter((s) => facesUnder(layers, s).some((f) => overlapArea(s.rect, f) / Math.max(1, boxArea(f)) >= FACE_SHARE));
  return findingOf("suggest", "face", "文字盖脸", lasting(over).map((s) => ({ t: s.t, note: `${clockOf(s.t)} ${quote(s.text)}挡住了人脸` })));
}
